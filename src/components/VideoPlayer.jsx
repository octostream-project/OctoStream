import { useEffect, useRef, useState, useCallback } from 'react'
import { sanitizeUrl, sanitizeHttpUrl } from '../utils/sanitizeUrl.js'
import { inferStreamType } from '../utils/streamType.js'
import { nlog } from '../utils/nativeLog.js'
import { parseStreamLang } from '../utils/streamMeta.js'
import { isAndroidNative, isElectron } from '../utils/platform.js'
import { resolveYouTubeStream } from '../utils/youtube.js'
import { setPlayerOpen, markPlayerClosed } from '../utils/tvNavigation.js'
import {
  playStream, stopPlayback, pausePlayback, resumePlayback, seekTo,
  isExoPlayerAvailable, isDesktopPlayerAvailable, playRelay,
  resolveEmbed, setChannels, setEpisodes, setNextEpisode,
  setCastRequestListener, setBookmarkRequestListener, setLoadingText, setPlaybackStateListener, setZapListener,
  isMpvEmbedded, mpvOscState, mpvOscMenu, mpvMouse, mpvKey, mpvPip, mpvClick,
  isPlayerActive, isPipActive, osdMessage,
} from '../utils/exoPlayer.js'
import { getTorrentEngine } from '../utils/torrentEngine.js'
import { reserveDownloadsForPlayback } from '../utils/downloadQueue.js'
import { recordStreamOutcome } from '../utils/streamReliability.js'
import { resolveEmbed as resolveEmbedJs } from '../plugins/bundled/plurtasko/resolver.js'
import { pluginManager, PluginManager } from '../plugins/manager.js'
import { ExoPlayer } from '@octostream/exo-player'
import { useStore } from '../store/useStore.js'
import { addBookmark, getBookmarks, mediaKeyFor } from '../utils/bookmarks.js'
import { playbackHelpForError, sanitizePlaybackError } from '../utils/playbackDiagnostics.js'
import { X, ExternalLink, Captions, Bookmark } from 'lucide-react'
import CastIcon from './CastIcon.jsx'
import CastMenu from './CastMenu.jsx'
import { sendStop, sendWatchPartyState } from '../utils/remotePlay.js'
import { isWarpConnected, isWarpPlaneHeld, waitForWarp } from '../utils/warpStatus.js'
import LogoLoader from './LogoLoader.jsx'
import { getItemSync } from '../utils/storage.js'

// Log solo host — las URLs de stream llevan tokens firmados.
const urlHost = (u) => { try { return new URL(u).host } catch { return 'unknown' } }
// Cuenta atrás pre-emisión de deportes (FCTV): kickoff + 90 min como tope
// para el resolver/relay oculto. Centralizado para que Android y escritorio
// calculen exactamente la misma ventana.
const embedWaitUntilFor = (s) => {
  const kickoff = s?._fctvItem?._matchDate || 0
  return kickoff > Date.now() ? kickoff + 90 * 60 * 1000 : 0
}
const headerValue = (headers, name) => {
  if (!headers) return ''
  const lower = String(name).toLowerCase()
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower) return v
  return ''
}

const fmtBytes = b => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`
const fmtRate = b => b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : `${Math.round(b / 1e3)} KB/s`

// Aviso P2P↔WARP mostrado una sola vez por sesión de app.
let _p2pWarned = false

// Texto de progreso del motor P2P — compartido entre el overlay de carga y
// el overlay nativo (vía setLoadingText).
function torrentStatusText(ev) {
  if (!ev || ev.state === 'metadata' || ev.state === 'connecting') {
    return `Conectando a peers…${ev?.peers ? ` (${ev.peers})` : ''}`
  }
  const pct = Math.round((ev.progress || 0) * 100)
  const parts = [`${fmtRate(ev.downloadRate || 0)} ↓`]
  parts.push(`${ev.seeds || 0} seeds · ${ev.peers || 0} peers`)
  if (ev.totalSize > 0) parts.push(`${fmtBytes(ev.totalDone || 0)} / ${fmtBytes(ev.totalSize)}`)
  if (ev.fileName) parts.push(ev.fileName)
  return `Descargando torrent… ${pct}%\n${parts.join(' · ')}`
}

function VideoPlayerInner({ mode = 'vod', stream, title, onClose, onEnded, meta, startTime = 0, channels = null, channelIndex = -1, onZapChannel = null, nextEpisode = null, onPlayNext = null, episodes = null, onPlayEpisode = null, onLoadSeason = null, partyId = '', onRequestAlternative = null, onYoutubeAction = null }) {
  const updateProgress = useStore(s => s.updateProgress)
  const [loading, setLoading] = useState(true)
  const [resolvingEmbed, setResolvingEmbed] = useState(false)
  const [torrentProgress, setTorrentProgress] = useState(null)
  const [error, setError] = useState(null)
  // 'exo' | 'mpv' | null — qué reproductor nativo está sirviendo el stream.
  const [nativeKind, setNativeKind] = useState(null)
  // mpv embebido con --wid: monta el forwarder de input para el OSC.
  const [mpvEmb, setMpvEmb] = useState(false)
  // Resultados OpenSubtitles servidos al menú del OSC (subpick por índice).
  const oscSubsRef = useRef(null)
  const pipRef = useRef(false) // PiP de escritorio (ventana mini siempre-encima)
  // Callbacks inline del padre: sin refs re-registran listeners cada render.
  const onZapRef = useRef(onZapChannel)
  onZapRef.current = onZapChannel
  const onCloseCbRef = useRef(onClose)
  onCloseCbRef.current = onClose
  // Ocultar el cursor tras idle cuando mpv está embebido (como un player).
  const [cursorHidden, setCursorHidden] = useState(false)
  const cursorTimerRef = useRef(null)
  const copiedTimerRef = useRef(null)
  // Temporizador de apagado del OSC de escritorio. A diferencia de Android
  // (que cierra la app entera), en Electron se cierra la reproducción por el
  // camino normal; no hay API segura de quit desde el renderer.
  const sleepTimerRef = useRef(null)
  const sleepTimerMinutesRef = useRef(0)
  const sleepTimerAtRef = useRef(0)
  const oscCloseFallbackTimerRef = useRef(null)
  // Copia optimista del estado inicial stream.youtubeActions: los toggles del
  // menú OSC actualizan las marcas al reabrirlo durante esta reproducción.
  const youtubeActionsRef = useRef(null)
  const [playing, setPlaying] = useState(false)
  const playingRef = useRef(playing)
  useEffect(() => { playingRef.current = playing }, [playing])
  const lastStreamRef = useRef(null)
  // Guard: onClose solo una vez — el nativo emite 'closed' al pulsar atrás y
  // el cleanup vuelve a emitirlo al llamar stopPlayback().
  const closedRef = useRef(false)
  const endedRef = useRef(false)
  // El nativo a veces emite un "closed" espurio ~150ms después de abrir
  // (race del Dialog anterior cerrándose) — se ignoran los closed del primer
  // segundo tras abrir un stream.
  const openedAtRef = useRef(0)
  // Reintento único de re-resolución cuando la URL firmada caduca en mitad
  // de la reproducción (CDN devuelve 4xx al refrescar el manifest HLS).
  const reResolveRef = useRef(false)
  // Watchdog WARP: si el enlace salía por el túnel y este cayó a mitad de
  // reproducción, se espera la auto-reconexión y se reintenta una vez —
  // sin él, cualquier parpadeo del túnel mataba el stream con error de red.
  const warpBoundRef = useRef(false)
  const warpRetryRef = useRef(false)
  const [showCastMenu, setShowCastMenu] = useState(false)
  // Selector OpenSubtitles (addon Stremio, sin API key) para mpv de escritorio.
  // En Android el menú nativo de ExoPlayer ya trae la misma búsqueda.
  const [showSubMenu, setShowSubMenu] = useState(false)
  const [subResults, setSubResults] = useState(null) // null | [] | [...]
  const [subMsg, setSubMsg] = useState('')
  const [casting, setCasting] = useState(false)
  const [castDevice, setCastDevice] = useState(null)
  const [remoteDevice, setRemoteDevice] = useState(null) // OctoStream LAN
  const remoteDeviceRef = useRef(null)
  useEffect(() => { remoteDeviceRef.current = remoteDevice }, [remoteDevice])
  const [partyPeers, setPartyPeers] = useState([])
  const partyPeersRef = useRef([])
  const partyLastSentRef = useRef(0)
  const partyRemoteActionUntilRef = useRef(0)
  const downloadReservationRef = useRef(null)
  useEffect(() => { partyPeersRef.current = partyPeers }, [partyPeers])

  useEffect(() => () => {
    for (const peer of partyPeersRef.current) {
      const device = peer.device
      const url = device?.url || (device?.ip ? `http://${device.ip}:8765` : '')
      if (url) sendStop(url, device).catch(() => {})
    }
    // Envío LAN suelto (sin party): remoteDevice no entra en partyPeers —
    // sin este sendStop el dispositivo remoto sigue reproduciendo.
    const rd = remoteDeviceRef.current
    const rdUrl = rd?.url || (rd?.ip ? `http://${rd.ip}:8765` : '')
    if (rdUrl) sendStop(rdUrl, rd).catch(() => {})
  }, [])

  useEffect(() => {
    if (!partyId || typeof window === 'undefined') return undefined
    const onPartyState = (event) => {
      const update = event.detail
      if (update?.partyId !== partyId || update.command !== 'state') return
      const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
      const matchingIds = [meta?.imdbId, meta?.id].filter(Boolean).map(String)
      const idMatches = matchingIds.includes(String(update.mediaKey || ''))
      const titleMatches = normalize(update.title) === normalize(title || meta?.name)
      if (update.mediaKey && !idMatches && !titleMatches) return

      const sentAt = Number(update.sentAt) || Date.now()
      const elapsed = update.playing ? Math.max(0, (Date.now() - sentAt) / 1000) : 0
      const target = Math.max(0, (Number(update.position) || 0) + elapsed)
      partyRemoteActionUntilRef.current = Date.now() + 3000
      if (mode !== 'live' && Number.isFinite(target)
          && Math.abs(currentTimeRef.current - target) > 4) {
        const bounded = durationRef.current > 0 ? Math.min(target, durationRef.current - 1) : target
        seekTo(bounded).catch(() => {})
      }
      if (update.playing && !playing) resumePlayback().catch(() => {})
      else if (!update.playing && playing) pausePlayback().catch(() => {})
    }
    window.addEventListener('octostream:watch-party', onPartyState)
    return () => window.removeEventListener('octostream:watch-party', onPartyState)
  }, [partyId, meta?.imdbId, meta?.id, meta?.name, title, mode, playing])

  useEffect(() => {
    const reservation = reserveDownloadsForPlayback()
    downloadReservationRef.current = reservation
    return () => {
      reservation.release()
      if (downloadReservationRef.current === reservation) downloadReservationRef.current = null
    }
  }, [])
  const [copiedUrl, setCopiedUrl] = useState(false)
  const castSessionRef = useRef(null)
  // Overrides del botón Cast nativo (URL/título que envía el nativo) — en
  // estado porque los consume el render (CastMenu), no en refs.
  const [castStream, setCastStream] = useState(null)
  const [castTitle, setCastTitle] = useState(null)
  // Refs frescos para el listener nativo 'episodeSelected': el callback se
  // registra una vez al llamar a playStream y debe leer la lista actual.
  const episodesRef = useRef(episodes)
  const onPlayEpisodeRef = useRef(onPlayEpisode)
  const onLoadSeasonRef = useRef(onLoadSeason)
  // El handler OSC se captura una vez en el efecto [stream,mode]: sin refs,
  // los menús "Canales"/"Episodios" y next-ep leían props congeladas del
  // render de montaje (el catálogo llega tarde en background).
  const channelsRef = useRef(channels)
  const nextEpisodeRef = useRef(nextEpisode)
  const onPlayNextRef = useRef(onPlayNext)
  const onEndedRef = useRef(onEnded)
  const onCloseRef = useRef(onClose)
  const onYoutubeActionRef = useRef(onYoutubeAction)
  // Reintento automático con otra fuente: el padre decide el siguiente
  // enlace no probado y lo asigna a su estado → la prop stream cambia y el
  // efecto principal re-inicia la reproducción sin salir del player.
  const onRequestAlternativeRef = useRef(onRequestAlternative)
  useEffect(() => { onRequestAlternativeRef.current = onRequestAlternative })
  // Lista que está mostrando el panel nativo AHORA MISMO — cambia cuando el
  // usuario elige otra temporada en los chips (seasonSelected → setEpisodes).
  const panelEpsRef = useRef({ season: meta?.season ?? 0, eps: episodes || [] })
  // Filas del menú de episodios del OSC de mpv: mezcla entradas de temporada
  // (chips) y de episodio — el índice 0-based que devuelve el OSC se resuelve
  // contra esta tabla (un solo action 'eppick' para todo el menú).
  const oscEpRowsRef = useRef([])
  // Generación de cargas de temporada: una respuesta lenta de una temporada
  // ya deseleccionada no debe pisar el panel de la elegida después.
  const seasonLoadSeqRef = useRef(0)
  useEffect(() => {
    episodesRef.current = episodes
    onPlayEpisodeRef.current = onPlayEpisode
    onLoadSeasonRef.current = onLoadSeason
    channelsRef.current = channels
    nextEpisodeRef.current = nextEpisode
    onPlayNextRef.current = onPlayNext
    onEndedRef.current = onEnded
    onCloseRef.current = onClose
    onYoutubeActionRef.current = onYoutubeAction
    // Si la prop episodes sigue correspondiendo a la temporada en pantalla,
    // sincroniza la vista del panel (watched marks, lista reordenada…).
    if (panelEpsRef.current.season === (meta?.season ?? 0)) {
      panelEpsRef.current = { season: meta?.season ?? 0, eps: episodes || [] }
    }
  })
  // Refs de posición — los handlers registrados una vez en init() deben leer
  // el valor actual (progreso al cerrar, tick verde de "visto", seek por
  // teclado). Sin estado: los eventos 'position' no re-renderizan.
  const durationRef = useRef(0)
  const currentTimeRef = useRef(0)
  const playerOpenTimerRef = useRef(null)
  // Los timers de UI (cursor idle, badge "copiado", rearmado de setPlayerOpen)
  // sobrevivían al desmontar y disparaban setState sobre un componente muerto.
  useEffect(() => () => {
    clearTimeout(cursorTimerRef.current)
    clearTimeout(copiedTimerRef.current)
    clearTimeout(playerOpenTimerRef.current)
    clearTimeout(sleepTimerRef.current)
    clearTimeout(oscCloseFallbackTimerRef.current)
  }, [])
  const cleanupRef = useRef(null)
  // Cleanup del path nativo devuelto desde dentro de init() (async): el return
  // de init() se pierde — el cleanup real del useEffect llama a este ref.
  const exoCleanupRef = useRef(null)
  // Intervalo del watchdog de liveness del player nativo (root oculto).
  const watchdogRef = useRef(null)
  const torrentListenerRef = useRef(null)
  const torrentActiveRef = useRef(false)
  // Watchdog de torrents muertos: primer evento con 0 peers sostenidos.
  const noPeersSinceRef = useRef(0)
  // true mientras el player nativo espera datos (carga inicial o stall de
  // buffering) — el watchdog de 0-peers solo actúa con playback necesitado.
  const playerStalledRef = useRef(true)
  // Watchdog de carga inicial: un playlist muerto en DIRECTO se reintenta
  // para siempre por diseño (Media3 no emite error para eventos live — el
  // proveedor "podría volver"). Resultado: spinner eterno ante un proveedor
  // caído (edge dembed 403). Sin 'ready' en STALL_WATCHDOG_MS se trata como
  // error fatal → tryAlternativeOrFail salta a la siguiente fuente.
  const stallWatchdogRef = useRef(null)
  const STALL_WATCHDOG_MS = 30000
  const nativeKindRef = useRef(null)
  // meta bloqueado al stream que suena (onPlayNext cambia meta antes de que
  // termine el episodio — sin esto el progreso/tick se guarda al siguiente).
  const currentMetaRef = useRef(null)
  const lastStreamForMetaRef = useRef(null)
  // Throttle de mousemove → IPC mpv (~50fps máx — el OSC solo necesita
  // posición para hover/auto-hide, no precision de tracking).
  const mouseTsRef = useRef(0)

  // Save final progress (100%) when an episode ends, so the green tick appears.
  // Uses currentMetaRef (not meta) to avoid marking the NEXT episode as watched
  // when onPlayNext changes meta before STATE_ENDED arrives.
  // Uses durationRef.current (not duration state) because this function is
  // captured by event-handler closures registered once during init(); the
  // state variable would be frozen at its initial value (0) in that closure.
  const saveFinalProgress = () => {
    const m = currentMetaRef.current || meta
    // U7D (grabaciones 7 días) es VOD aunque type='live': guarda progreso.
    if (!m || (!m.isU7d && (m.type === 'live' || m.type === 'channel'))) return
    const dur = durationRef.current > 0 ? durationRef.current : 0
    // When the episode actually ended, force progress to 100% so the green
    // tick is set even if the last position update was below 97% or the
    // duration was never resolved (dur=0 → pass 1/1 → progress=1).
    updateProgress(m.id, m.type, dur > 0 ? dur : 1, dur > 0 ? dur : 1, m.season != null ? {
      season: m.season, episode: m.episode, name: m.episodeName || '',
    } : null)
  }

  // Para el motor P2P y borra los archivos del torrent (DELETE_FILES). Se
  // llama al cerrar el player, al terminar el episodio y en el cleanup del
  // componente — no se espera al desmontaje para no seguir descargando.
  const stopTorrentEngine = useCallback(() => {
    if (!torrentActiveRef.current && !torrentListenerRef.current) return
    torrentActiveRef.current = false
    noPeersSinceRef.current = 0
    try { torrentListenerRef.current?.remove?.() } catch { /* noop */ }
    torrentListenerRef.current = null
    setTorrentProgress(null)
    // Si el mini-player PiP sigue reproduciendo la URL loopback del torrent,
    // parar el motor cortaría su stream — solo se para si no hay PiP activo.
    const doStop = () => getTorrentEngine().then(te => te?.stop()).catch(() => {})
    // El wrapper conoce el PiP real de Electron (win:pip-state); el stub web
    // de ExoPlayer devuelve siempre false y desharía la protección en desktop.
    isPipActive().then(active => {
      if (active) return
      doStop()
    }).catch(doStop)
  }, [])

  // Cierre compartido del camino nativo. En Electron stopPlayback() anula el
  // listener antes de cerrar mpv para que el cleanup no reentre; por eso las
  // acciones OSC que cierran necesitan un fallback que ejecute exactamente
  // esta misma finalización si el evento 'closed' no llega.
  const finalizeNativeClose = useCallback(() => {
    clearSleepTimer()
    if (currentTimeRef.current > 0) {
      const m = currentMetaRef.current || meta
      if (m?.isU7d || (m?.type !== 'live' && m?.type !== 'channel')) {
        updateProgress(m.id, m.type, currentTimeRef.current, durationRef.current || 0,
          m.season != null ? { season: m.season, episode: m.episode, name: m.episodeName || '' } : null, true)
      }
    }
    // Registrar el timestamp del cierre del player nativo para que App.jsx
    // ignore el backButton "leaked" que llega justo después.
    markPlayerClosed()
    // Cierre del player → parar el motor P2P y borrar el torrent ya, sin
    // esperar al desmontaje del componente.
    stopTorrentEngine()
    onCloseRef.current?.()
  }, [meta, updateProgress, stopTorrentEngine])

  const closePlaybackFromOsc = useCallback(() => {
    // Restaurar la ventana si el mini-player PiP estaba activo antes de
    // cerrar la sesión (vale tanto para stop/ESC como para el temporizador).
    if (pipRef.current) { mpvPip(false)?.catch?.(() => {}); pipRef.current = false }
    stopPlayback().catch(() => {})
    clearTimeout(oscCloseFallbackTimerRef.current)
    const openToken = openedAtRef.current
    oscCloseFallbackTimerRef.current = setTimeout(() => {
      oscCloseFallbackTimerRef.current = null
      // Si el usuario zapeó/cambió de stream durante estos 350ms, el cierre
      // pertenece a la sesión anterior y no debe tumbar la reproducción nueva.
      if (openedAtRef.current !== openToken || closedRef.current || endedRef.current) return
      closedRef.current = true
      console.log('[Player] closed event no recibido tras acción OSC — cierre por fallback')
      finalizeNativeClose()
    }, 350)
  }, [finalizeNativeClose])

  // Temporizador de apagado del OSC Linux/Electron: el timeout vive en el
  // renderer y se cancela al cerrar o cambiar de stream. Al disparar se usa
  // stopPlayback() para recorrer el cierre normal (progreso, torrent, PiP).
  const clearSleepTimer = useCallback(() => {
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current)
    sleepTimerRef.current = null
    sleepTimerMinutesRef.current = 0
    sleepTimerAtRef.current = 0
  }, [])

  const setSleepTimerMinutes = useCallback((minutes) => {
    clearSleepTimer()
    const mins = Number(minutes) || 0
    const osd = (text) => window.octostream?.player?.showText?.(text)
    if (mins <= 0) {
      osd('Temporizador de apagado desactivado')
      return
    }
    sleepTimerMinutesRef.current = mins
    sleepTimerAtRef.current = Date.now() + mins * 60_000
    sleepTimerRef.current = setTimeout(() => {
      sleepTimerRef.current = null
      sleepTimerMinutesRef.current = 0
      sleepTimerAtRef.current = 0
      osd('Temporizador: cerrando reproducción…')
      closePlaybackFromOsc()
    }, mins * 60_000)
    osd(`La reproducción se cerrará en ${mins} min`)
  }, [clearSleepTimer, closePlaybackFromOsc])

  const openSleepTimerMenu = useCallback(() => {
    const vals = [0, 10, 30, 60, 90, 120]
    const labels = ['Desactivado', '10 minutos', '30 minutos', '60 minutos', '90 minutos', '120 minutos']
    const cur = sleepTimerMinutesRef.current
    let title = 'Temporizador de apagado'
    if (cur > 0 && sleepTimerAtRef.current > 0) {
      const remain = Math.max(1, Math.ceil((sleepTimerAtRef.current - Date.now()) / 60_000))
      title += ` (quedan ${remain} min)`
    }
    mpvOscMenu({
      title,
      action: 'sleep',
      sel: Math.max(1, vals.indexOf(cur) + 1), // Lua 1-based; el renderer recibe 0-based al volver
      items: vals.map((v, i) => `${v === cur ? '• ' : '   '}${labels[i]}`),
    })
  }, [])

  const oscYoutubeState = useCallback((playArgs) => (
    youtubeActionsRef.current || playArgs?.youtubeActions || stream?.youtubeActions || null
  ), [stream])

  const emitOscYoutubeAction = useCallback((event) => {
    // Mismo contrato que youtubeActionRequested de ExoPlayer Android.
    onYoutubeActionRef.current?.(event)
  }, [])

  // Menú "Episodios" del OSC de mpv: lista de la temporada en pantalla con
  // chips de temporada arriba (como el panel nativo de Android). Las filas
  // mixtas se resuelven por oscEpRowsRef porque el menú del OSC tiene un
  // único action por menú (índice 0-based sobre TODAS las filas).
  const buildEpisodesMenu = (playArgs) => {
    const panel = panelEpsRef.current
    const eps = panel?.eps?.length ? panel.eps : (episodesRef.current || [])
    if (!eps.length) return
    const seasons = Array.isArray(playArgs?.seasons) ? playArgs.seasons.filter(n => n > 0) : []
    const curSeason = panel?.season ?? 0
    const rows = []
    const items = []
    if (seasons.length > 1) {
      for (const sn of seasons) {
        rows.push({ type: 'season', season: sn })
        items.push(`${sn === curSeason ? '• ' : '   '}Temporada ${sn}`)
      }
      rows.push({ type: 'noop' })
      items.push('────────────')
    }
    const curEpIdx = eps.findIndex(e => e.season === meta?.season && e.episode === meta?.episode)
    eps.forEach((e, i) => {
      rows.push({ type: 'ep', index: i })
      items.push(`${i === curEpIdx && curSeason === (meta?.season ?? 0) ? '• ' : '   '}${e.watched ? '✓ ' : ''}${e.name || `Episodio ${e.episode}`}`)
    })
    oscEpRowsRef.current = rows
    // JSON array → table Lua indexada por número: marca el separador como
    // cabecera para que el D-pad no pueda quedarse sobre una fila muerta.
    const headers = rows.map(row => row.type === 'noop')
    mpvOscMenu({ title: 'Episodios', action: 'eppick', items, headers })
  }

  // Carga una temporada (chip del menú) y repuebla el menú — mismo contrato
  // que el seasonSelected → setEpisodes del panel nativo de Android.
  const loadSeasonIntoOscMenu = async (season, playArgs) => {
    const loader = onLoadSeasonRef.current
    if (!loader || !season) return
    oscEpRowsRef.current = [{ type: 'noop' }]
    mpvOscMenu({ title: 'Episodios', action: 'eppick', items: ['Cargando temporada…'], headers: [true] })
    const reqSeq = ++seasonLoadSeqRef.current
    try {
      const eps = await loader(season)
      if (closedRef.current || reqSeq !== seasonLoadSeqRef.current) return
      if (!eps?.length) {
        oscEpRowsRef.current = [{ type: 'noop' }]
        mpvOscMenu({ title: 'Episodios', action: 'eppick', items: ['Sin episodios en esta temporada'], headers: [true] })
        return
      }
      panelEpsRef.current = { season, eps }
      const idx = eps.findIndex(e => e.season === meta?.season && e.episode === meta?.episode)
      setEpisodes({
        season,
        episodeIndex: idx,
        episodes: eps.map(e => ({
          name: e.name || `Episodio ${e.episode}`,
          season: e.season ?? season,
          episode: e.episode ?? 0,
          watched: !!e.watched,
        })),
      }).catch(() => {})
      buildEpisodesMenu(playArgs)
    } catch (e) {
      console.warn('[Player] season load failed (OSC):', e?.message)
    }
  }

  // Acciones del OSC embebido de mpv (botones estilo controles Android).
  // Las acciones internas (pause/seek/volume) las ejecuta el propio OSC;
  // aquí llegan solo las que necesitan la app.
  const handleOscAction = async (action, arg, playArgs) => {
    const idx = Number(arg)
    switch (action) {
      case 'close':
      case 'stop':
        // stopPlayback → session.close → evento 'closed' → path normal de
        // cierre. En Electron el wrapper puede suprimir ese evento al anular
        // el listener; closePlaybackFromOsc restaura PiP y añade un fallback
        // idempotente.
        closePlaybackFromOsc()
        break
      case 'pip': {
        // Mini reproductor de escritorio: ventana pequeña siempre-encima con
        // mpv embebido dentro (equivalente al PiP de Android).
        const on = !pipRef.current
        try { pipRef.current = !!(await mpvPip(on)) } catch { /* noop */ }
        break
      }
      case 'subs': {
        if (!playArgs?.imdbId) break
        mpvOscMenu({ title: 'Subtítulos — OpenSubtitles', action: 'subpick', items: ['Buscando…'] })
        try {
          const r = await window.octostream?.player?.searchSubs?.({
            imdbId: playArgs.imdbId,
            season: playArgs.season || 0,
            episode: playArgs.episode || 0,
          })
          const list = r?.subs || []
          oscSubsRef.current = list
          if (!list.length) {
            mpvOscMenu({ title: 'Subtítulos — OpenSubtitles', action: 'subpick', items: ['Sin resultados'] })
            break
          }
          mpvOscMenu({
            title: 'Subtítulos — OpenSubtitles',
            action: 'subpick',
            items: list.map(s => `[${(s.lang || '?').toUpperCase()}] ${s.name}`),
          })
        } catch {
          mpvOscMenu({ title: 'Subtítulos — OpenSubtitles', action: 'subpick', items: ['Error de red'] })
        }
        break
      }
      case 'subpick': {
        const s = oscSubsRef.current?.[idx]
        if (!s) break
        const r = await window.octostream?.player?.addSubtitle?.({ url: s.url, label: s.name, lang: s.lang })
        window.octostream?.player?.showText?.(r?.ok
          ? `Subtítulos: ${(s.lang || '').toUpperCase()} ${s.name}`.slice(0, 80)
          : 'No se pudo aplicar el subtítulo')
        break
      }
      case 'channels': {
        const chs = playArgs?.channels?.length ? playArgs.channels : channelsRef.current
        if (!chs?.length) break
        mpvOscMenu({
          title: 'Canales', action: 'zapto',
          items: chs.map(c => c.name || c.title || ''),
        })
        break
      }
      case 'zapto': {
        const chs = playArgs?.channels?.length ? playArgs.channels : channelsRef.current
        const ch = chs?.[idx]
        if (ch && onZapRef.current) onZapRef.current({ index: idx, name: ch.name || ch.title || '' })
        break
      }
      case 'episodes': {
        buildEpisodesMenu(playArgs)
        break
      }
      case 'eppick': {
        // Filas mixtas: chips de temporada, separador y episodios — el
        // índice se resuelve contra la tabla construida al abrir el menú.
        const row = oscEpRowsRef.current?.[idx]
        if (!row || row.type === 'noop') break
        if (row.type === 'season') {
          loadSeasonIntoOscMenu(row.season, playArgs)
          break
        }
        const panel = panelEpsRef.current
        const ep = panel?.eps?.[row.index] || episodesRef.current?.[row.index]
        if (ep && onPlayEpisodeRef.current) onPlayEpisodeRef.current(ep)
        break
      }
      case 'next-ep':
        // Paridad con el popup nativo: el salto confirmado marca el episodio
        // actual como visto y suelta el torrent antes de resolver el siguiente.
        saveFinalProgress()
        stopTorrentEngine()
        onPlayNextRef.current?.()
        break
      case 'cast':
        // El menú Cast es DOM — mpv cubre la ventana: se cierra la sesión
        // pero se traga el 'closed' para quedarse en la ficha con el menú.
        // Como ese evento no llegará, PiP y temporizador se limpian aquí.
        closedRef.current = true
        clearSleepTimer()
        if (pipRef.current) { mpvPip(false)?.catch?.(() => {}); pipRef.current = false }
        setMpvEmb(false)
        stopPlayback().catch(() => {})
        setShowCastMenu(true)
        break
      case 'bookmark': {
        const posMs = Number.isFinite(idx) && idx >= 0 ? idx : null
        const ok = saveBookmarkAtCurrentPos(posMs)
        const s = Math.max(0, Math.floor(posMs != null ? posMs / 1000 : currentTimeRef.current))
        const mm = Math.floor(s / 60)
        const ss = String(s % 60).padStart(2, '0')
        window.octostream?.player?.showText?.(ok
          ? `Marcador guardado en ${mm}:${ss}`
          : 'No se pudo guardar el marcador')
        // Refrescar las marcas de la seekbar del OSC con la lista actualizada.
        if (ok && isMpvEmbedded()) {
          const bmarks = getBookmarks(mediaKeyFor(meta) || (stream?.url ? `url|${stream.url}` : ''))
            .map(b => Number(b?.t ?? b) || 0)
          mpvOscState({ bookmarks: bmarks })
        }
        break
      }
      case 'sleep-menu':
        openSleepTimerMenu()
        break
      case 'sleep': {
        const vals = [0, 10, 30, 60, 90, 120]
        setSleepTimerMinutes(vals[idx] || 0)
        break
      }
      case 'yt-favorite': {
        const yt = oscYoutubeState(playArgs)
        if (!yt) break
        yt.favorite = !yt.favorite
        emitOscYoutubeAction({ action: 'favorite' })
        break
      }
      case 'yt-watchlist': {
        const yt = oscYoutubeState(playArgs)
        if (!yt) break
        yt.watchlist = !yt.watchlist
        emitOscYoutubeAction({ action: 'watchlist' })
        break
      }
      case 'yt-playlist-menu': {
        const yt = oscYoutubeState(playArgs)
        if (!yt) break
        const playlists = Array.isArray(yt.playlists) ? yt.playlists : []
        mpvOscMenu({
          title: 'Playlist de YouTube',
          action: 'yt-playlist',
          items: [
            ...playlists.map(pl => `${pl?.contains ? '✓ ' : '   '}${pl?.name || 'Playlist'}`),
            '   + Nueva playlist',
          ],
        })
        break
      }
      case 'yt-playlist': {
        const yt = oscYoutubeState(playArgs)
        const playlists = Array.isArray(yt?.playlists) ? yt.playlists : []
        const pl = playlists[idx]
        if (pl) {
          // Marca optimista local: el store real lo alterna la página YouTube.
          pl.contains = !pl.contains
          emitOscYoutubeAction({
            action: 'playlist',
            playlistId: pl.id || '',
            playlistName: pl.name || '',
          })
        } else {
          emitOscYoutubeAction({ action: 'playlist', createPlaylist: true })
        }
        break
      }
      case 'yt-download-menu': {
        const yt = oscYoutubeState(playArgs)
        if (!yt || yt.download === false) break
        mpvOscMenu({
          title: 'Descargar vídeo de YouTube',
          action: 'yt-download',
          items: [
            'Vídeo HD (hasta 1080p)',
            'Vídeo ligero (hasta 480p)',
            'Solo audio (m4a)',
          ],
        })
        break
      }
      case 'yt-download': {
        const kind = idx === 0 ? 'video' : idx === 1 ? 'video480' : 'audio'
        emitOscYoutubeAction({ action: 'download', downloadKind: kind })
        break
      }
      case 'fullscreen': {
        try {
          const on = !(await window.octostream?.isFullscreen?.())
          window.octostream?.setFullscreen?.(on)
        } catch { /* noop */ }
        break
      }
    }
  }

  useEffect(() => {
    if (!stream) return
    console.log('[Player] main effect running, stream=', urlHost(stream?.url || ''), 'streamChanged=', lastStreamRef.current !== stream, 'closedRef=', closedRef.current)
    nlog('PLAYER', 'nuevo stream | host=' + urlHost(stream?.url || '')
      + ' tipo=' + (stream?.streamType || '?')
      + (stream?.server ? ' server=' + stream.server : ''))
    let outcomeRecorded = false
    let attemptStartedAt = Date.now()
    const recordOutcomeOnce = (success) => {
      if (outcomeRecorded) return
      outcomeRecorded = true
      recordStreamOutcome(stream, success, Date.now() - attemptStartedAt)
    }

    // Cancel any pending setPlayerOpen(false) from a previous cleanup so it
    // can't fire after this run marks the player as open again.
    if (playerOpenTimerRef.current) {
      clearTimeout(playerOpenTimerRef.current)
      playerOpenTimerRef.current = null
    }

    // La app queda oculta (root display:none) mientras ExoPlayer está al
    // frente. Cualquier fallo después de ocultarla dejaba el error
    // renderizado en un DOM invisible → pantalla negra permanente. Debe ser
    // visible para TODO el efecto: el stall watchdog se arma antes del play().
    const restoreAppDom = () => {
      try {
        const root = document.getElementById('root')
        if (root) root.style.display = ''
      } catch { /* noop */ }
    }

    // Sustituye al setError de los caminos fatales: primero ofrece al padre
    // cambiar a otra fuente; si devuelve false (no quedan / límite), se
    // muestra el error como antes. Una sola petición por stream.
    let alternativeAsked = false
    const tryAlternativeOrFail = (msg) => {
      const ask = onRequestAlternativeRef.current
      if (!ask || alternativeAsked || closedRef.current || cancelled) {
        setError(msg)
        return
      }
      alternativeAsked = true
      Promise.resolve()
        .then(() => ask(stream, { position: currentTimeRef.current }))
        .then((switched) => {
          if (cancelled || closedRef.current) return
          if (!switched) setError(msg)
          // switched === true → el padre cambia la prop stream y el efecto
          // principal re-inicia con el nuevo enlace automáticamente.
        })
        .catch(() => { if (!cancelled && !closedRef.current) setError(msg) })
    }

    const armStallWatchdog = () => {
      if (stallWatchdogRef.current) clearTimeout(stallWatchdogRef.current)
      // Embeds exentos del watchdog de 30s: el flujo nativo tiene sus propios
      // deadlines (waitUntil de pre-partido FCTV = kickoff+90min) — aquí no
      // llegan estados de playback durante la espera.
      if (['embed', 'iframe', 'torrent'].includes(stream.streamType)) return
      stallWatchdogRef.current = setTimeout(() => {
        stallWatchdogRef.current = null
        if (cancelled || closedRef.current || !playerStalledRef.current) return
        console.warn('[Player] stall watchdog: el enlace no respondió en ' + STALL_WATCHDOG_MS / 1000 + 's')
        restoreAppDom()
        setPlayerOpen(false)
        tryAlternativeOrFail('El enlace no responde — prueba con otro servidor')
        stopPlayback().catch(() => {})
      }, STALL_WATCHDOG_MS)
    }

    const streamChanged = lastStreamRef.current !== stream
    if (streamChanged) {
      lastStreamRef.current = stream
      reResolveRef.current = false
      warpRetryRef.current = false
      clearSleepTimer()
      youtubeActionsRef.current = stream.youtubeActions
        ? {
            ...stream.youtubeActions,
            playlists: Array.isArray(stream.youtubeActions.playlists)
              ? stream.youtubeActions.playlists.map(pl => ({ ...pl }))
              : [],
          }
        : null
      setLoading(true)
      setError(null)
      closedRef.current = false
      endedRef.current = false
      openedAtRef.current = Date.now()
      armStallWatchdog()
      // currentMetaRef solo se actualiza con stream nuevo (no cuando
      // onPlayNext adelanta meta del siguiente episodio).
      lastStreamForMetaRef.current = stream
      currentMetaRef.current = meta
    }
    setPlayerOpen(true)

    const isEmbedStream = stream.streamType === 'embed' || stream.streamType === 'iframe'

    let cancelled = false

    if (isEmbedStream) {
      // Política estricta: el usuario nunca ve el player del proveedor. Un
      // embed solo puede seguir como candidato si el resolver OCULTO lo
      // convierte en medio directo o en relay servido a ExoPlayer; si esa
      // cadena falla, se prueba otra fuente y no existe fallback visible.
      const rejectEmbed = (msg) => {
        queueMicrotask(() => {
          if (cancelled || closedRef.current) return
          setLoading(false)
          setResolvingEmbed(false)
          tryAlternativeOrFail(msg)
        })
      }

      if (!isExoPlayerAvailable()) {
        rejectEmbed('La fuente no se pudo resolver a reproducción directa')
        return () => { cancelled = true }
      }

      queueMicrotask(() => {
        if (cancelled) return
        setLoading(false)
        setResolvingEmbed(true)
        setNativeKind('exo')
      })
      nativeKindRef.current = 'exo'
      let embedCancelled = false
      let relayTried = false
      let relayCtx = null
      let lastPlayAt = 0
      let suppressClosedUntil = 0
      const embedReferer = stream.referer || headerValue(stream.headers, 'Referer') || ''
      // Embeds de deportes con cuenta atrás pre-emisión (FCTV): el resolver
      // oculto puede esperar el vídeo hasta kickoff+90min.
      const embedWaitUntil = embedWaitUntilFor(stream)

      const failEmbed = (msg) => {
        if (embedCancelled || cancelled) return
        setResolvingEmbed(false)
        tryAlternativeOrFail(msg)
      }

      // El embed derivó a un .torrent/magnet: arrancar el engine P2P y servir
      // su loopback. Esto sigue siendo reproducción directa en ExoPlayer.
      const openEmbedTorrent = async (torrentUrl) => {
        setResolvingEmbed(true)
        lastPlayAt = Date.now()
        try {
          const TorrentEngine = await Promise.race([
            getTorrentEngine(),
            new Promise((_, rej) => setTimeout(() => rej(new Error('motor torrent no responde')), 15000)),
          ])
          if (!TorrentEngine) throw new Error('Motor torrent no disponible')
          torrentListenerRef.current = await TorrentEngine.addListener('torrentProgress', ev => {
            if (!embedCancelled) setTorrentProgress(ev)
            setLoadingText(torrentStatusText(ev)).catch(() => {})
          })
          const res = await TorrentEngine.start({
            url: torrentUrl,
            season: meta?.season ?? undefined,
            episode: meta?.episode ?? undefined,
            title: title || '',
          })
          if (embedCancelled || cancelled || !res) {
            try { torrentListenerRef.current?.remove?.() } catch { /* noop */ }
            torrentListenerRef.current = null
            try { TorrentEngine.stop?.() } catch { /* noop */ }
            return
          }
          torrentActiveRef.current = true
          setResolvingEmbed(false)
          setPlayerOpen(true)
          lastPlayAt = Date.now()
          await playStream({
            url: res.url,
            streamType: 'mp4',
            title: title || '',
            direct: true,
            longBuffering: true,
            loadingText: 'Descargando torrent…',
            mode: 'vod',
            season: meta?.season ?? 0,
            episode: meta?.episode ?? 0,
            imdbId: meta?.imdbId || '',
            lang: parseStreamLang(stream) || '',
            episodes: episodes?.length ? episodes.map(e => ({
              name: e.name || `Episodio ${e.episode}`,
              season: e.season ?? 1,
              episode: e.episode ?? 0,
              watched: !!e.watched,
            })) : null,
            episodeIndex: episodes?.length && meta?.season != null
              ? episodes.findIndex(e => e.season === meta.season && e.episode === meta.episode)
              : -1,
            bookmarks: getBookmarks(
              mediaKeyFor(meta) || `url|${stream.url}`).map(b => b.t),
            onZap: (...a) => onZapRef.current?.(...a),
          }, onEmbedState)
        } catch (e) {
          if (embedCancelled || cancelled) return
          console.warn('[Player] embed torrent failed:', e?.message)
          failEmbed(e?.message || 'No se pudo iniciar el torrent')
        }
      }

      // Relay local: la media ya resuelta se sirve a ExoPlayer mediante un
      // contexto oculto del origen. Nunca se muestra la página del proveedor.
      const openRelayPlayback = (ctx) => {
        relayTried = true
        setResolvingEmbed(true)
        lastPlayAt = Date.now()
        setPlaybackStateListener(onEmbedState)
        setZapListener((...a) => onZapRef.current?.(...a))
        return playRelay(ctx.url, ctx.referer || '', title || '', mode === 'live' ? 'live' : 'vod', embedWaitUntil)
          .then(r => {
            if (embedCancelled || cancelled) return
            if (r?.status !== 'playing') failEmbed('La fuente no se pudo reproducir directamente')
          })
          .catch(() => {
            if (!embedCancelled && !cancelled) failEmbed('La fuente no se pudo reproducir directamente')
          })
      }

      // Estados nativos durante el flujo de embed: el play() posterior a la
      // resolución y el openPlayer interno del relay emiten aquí.
      const onEmbedState = (state) => {
        if (embedCancelled || cancelled || !state) return
        if (state.state === 'ready' || state.state === 'playing') {
          setResolvingEmbed(false)
          setPlayerOpen(true)
          return
        }
        if (state.state === 'error') {
          // Si el CDN rechaza la URL extraída fuera de su documento, la única
          // recuperación permitida es el relay oculto. Si tampoco reproduce,
          // la fuente se descarta: no hay WebView visible de respaldo.
          if (!relayTried && relayCtx?.referer) {
            suppressClosedUntil = Date.now() + 5000
            stopPlayback().catch(() => {})
            console.log('[Player] Embed-resolved URL failed (code ' + (state.errorCode ?? '?') + ') — relay to ExoPlayer')
            openRelayPlayback(relayCtx)
          } else {
            failEmbed('El vídeo no se pudo reproducir directamente')
          }
          return
        }
        if (state.state === 'closed') {
          if (Date.now() < suppressClosedUntil) {
            suppressClosedUntil = 0 // closed espurio del stop intencional, consumido
            return
          }
          if (Date.now() - lastPlayAt < 1000) return // closed espurio post-open
          if (!closedRef.current) {
            closedRef.current = true
            markPlayerClosed()
            onClose?.()
          }
        }
      }

      const startResolvedPlayback = (res) => {
        // Los headers originales de la petición del player (UA, Referer,
        // Origin, Cookie) los exige el CDN firmado — se aplican primero.
        const headers = { ...(res.requestHeaders || {}), ...(stream.headers || {}) }
        if (res.referer && !headers.Referer) headers.Referer = res.referer
        if (res.cookies && !headers.Cookie) headers.Cookie = res.cookies
        relayCtx = { url: res.url, referer: res.referer || '' }
        // CDNs ligados al documento (DLive/tiestep): ir directo al relay —
        // la URL extraída suele dar 403 en ExoPlayer sin el contexto origen.
        if (stream._wvPlayback && res.referer) {
          openRelayPlayback(relayCtx)
          return
        }
        // Keep resolvingEmbed until the native player takes over so the
        // branded loader never drops to a black gap.
        lastPlayAt = Date.now()
        playStream({
          url: res.url,
          streamType: res.streamType || 'hls',
          title: title || '',
          headers,
          direct: stream.direct === true,
          bypassVpn: stream.bypassVpn === true,
          warpBound: stream.warpBound,
          mode: mode === 'live' ? 'live' : 'vod',
          onZap: (...a) => onZapRef.current?.(...a),
          bookmarks: getBookmarks(
            mediaKeyFor(meta) || `url|${stream.url}`).map(b => b.t),
        }, onEmbedState).then(() => {
          if (!embedCancelled && !cancelled) setResolvingEmbed(false)
        }).catch(e => {
          if (embedCancelled || cancelled) return
          console.warn('[Player] playStream after headless resolve failed:', e?.message)
          if (!relayTried && relayCtx?.referer) {
            suppressClosedUntil = Date.now() + 5000
            stopPlayback().catch(() => {})
            openRelayPlayback(relayCtx)
          } else {
            failEmbed(e?.message || 'La fuente no se pudo reproducir directamente')
          }
        })
      }

      // El listener debe estar puesto antes de que lleguen los estados del
      // resolver; el resto de la cadena permanece oculta para el usuario.
      setPlaybackStateListener(onEmbedState)
      setZapListener((...a) => onZapRef.current?.(...a))
      resolveEmbed(stream.url, 15000, embedReferer, embedWaitUntil).then(res => {
        if (embedCancelled || cancelled) return
        if (res?.status === 'torrent' && res.url) {
          openEmbedTorrent(res.url)
          return
        }
        if (res?.status === 'resolved' && res.url) {
          console.log('[Player] Headless embed resolved:', urlHost(res.url))
          startResolvedPlayback(res)
        } else {
          failEmbed('No se pudo resolver la fuente a reproducción directa')
        }
      }).catch(() => {
        if (!embedCancelled && !cancelled) failEmbed('No se pudo resolver la fuente a reproducción directa')
      })
      return () => {
        cancelled = true
        embedCancelled = true
        setPlaybackStateListener(null)
        setPlayerOpen(false)
        stopPlayback().catch(() => {})
      }
    }

    const init = async () => {
    await downloadReservationRef.current?.ready
    if (cancelled) return
    attemptStartedAt = Date.now()

    // Re-resolver una URL fresca cuando el token firmado caduca:
    // embed → resolver JS sobre originalUrl; deportes → getStreams del item
    // origen (_fctvItem lleva _noCache, así que devuelve tokens nuevos).
    const resolveFreshStreamUrl = async () => {
      // YouTube: URL firmada de googlevideo caducada (o servida desde la
      // caché de resoluciones) → forzar re-resolución con NewPipe.
      if (stream._refreshUrl) {
        try {
          const r = await stream._refreshUrl()
          // Contrato amplio: el hook puede devolver la URL (legacy) o el
          // stream completo — si el ganador cambia de tipo (HLS+clearKeys
          // ↔ dash), headers/drm/flags viejos sobre la URL nueva rompen la
          // reproducción (drm error o 492 por ruta equivocada).
          if (r && typeof r === 'object' && /^https?:/i.test(r.url || '')) {
            if (r.url === stream.url) return null
            const refreshedType = String(r.streamType || '').toLowerCase()
            // El hook re-resuelve fuentes vivas y puede devolver la primera
            // variante del provider. Una página embed jamás se intercambia
            // como media directa en el player activo.
            if (refreshedType === 'embed' || refreshedType === 'iframe') return null
            return { ...r, url: sanitizeUrl(r.url), _full: true }
          }
          if (r && r !== stream.url && /^https?:/i.test(r)) return sanitizeUrl(r)
        } catch { /* noop */ }
        return null
      }
      if (stream.originalUrl) {
        const u = await Promise.race([
          resolveEmbedJs(stream.originalUrl),
          new Promise((_, r) => setTimeout(() => r(new Error('resolve timeout')), 25000)),
        ])
        if (u && u !== stream.url && u !== stream.originalUrl) return sanitizeUrl(u)
        return null
      }
      const src = stream._fctvItem
      if (src?.type && src?.id) {
        // La URL que acaba de fallar puede venir de la caché — sin invalidar,
        // la re-resolución serviría el mismo token podrido (p.ej. ligado a
        // una IP que ya no es la de salida).
        PluginManager.invalidateStreamCache(src.type, src.id)
        const list = await pluginManager.getStreams(src.type, src.id, src.name)
        const direct = (list || []).filter(s => s.streamType !== 'embed' && s.streamType !== 'iframe' && /^https?:/i.test(s.url || ''))
        const pick = direct.find(s => s.name === stream.name && s.url !== stream.url) || direct.find(s => s.url !== stream.url)
        const freshUrl = pick ? sanitizeUrl(pick.url) : null
        // Contrato completo igual que _refreshUrl: la fuente deportiva
        // re-resuelta puede cambiar headers, flags de ruta (_viaRelay,
        // warpBound/direct) o DRM. Devolver solo la URL heredaba el sobre
        // del stream caducado y convertía la renovación en otro 403/3002.
        if (pick && freshUrl) return { ...pick, url: freshUrl, _fctvItem: pick._fctvItem || src, _full: true }
      }
      return null
    }

    // Arranque del motor P2P compartido: jlibtorrent (plugin Android) o
    // WebTorrent en el main de Electron — misma superficie vía fachada.
    const startTorrentEngine = async () => {
      setTorrentProgress({ state: 'metadata', progress: 0, peers: 0 })
      // Timeout al obtener el motor: el import() dinámico del chunk del
      // plugin puede quedarse pendiente (asset loader del WebView) y sin
      // él el overlay de "Conectando a peers" nunca avanzaba ni fallaba.
      const TorrentEngine = await Promise.race([
        getTorrentEngine(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('motor torrent no responde')), 15000)),
      ])
      if (!TorrentEngine) throw new Error('Motor torrent no disponible')
      torrentListenerRef.current = await TorrentEngine.addListener('torrentProgress', ev => {
        if (!cancelled) setTorrentProgress(ev)
        // El overlay de carga cubre el vídeo — progreso en vivo.
        setLoadingText(torrentStatusText(ev))
        // Watchdog: 0 peers sostenidos con descarga incompleta = torrent
        // muerto — se avisa y se cierra para elegir otro enlace.
        if (cancelled || !ev) return
        if (ev.peers === 0 && (ev.progress || 0) < 1 && playerStalledRef.current) {
          if (!noPeersSinceRef.current) {
            noPeersSinceRef.current = Date.now()
          } else if (Date.now() - noPeersSinceRef.current > 75000) {
            noPeersSinceRef.current = 0
            console.warn('[Player] torrent sin peers durante 75s — abortando')
            setLoadingText('Sin fuentes (0 peers) — cerrando…')
            setTimeout(() => {
              if (cancelled) return
              stopTorrentEngine()
              stopPlayback().catch(() => {})
              setPlayerOpen(false)
            }, 2500)
          }
        } else {
          noPeersSinceRef.current = 0
        }
      })
      const res = await TorrentEngine.start({
        url: stream.url,
        season: meta?.season ?? undefined,
        episode: meta?.episode ?? undefined,
        // Archivo concreto elegido por el usuario en el picker de Details
        // (packs multi-archivo); sin él el motor auto-selecciona.
        fileIndex: stream.torrentFileIndex ?? undefined,
        title: title || '',
      })
      if (cancelled) {
        // El motor ya arrancó durante el await y el cleanup del efecto ya
        // corrió — pararlo aquí o sigue descargando huérfano. El listener
        // asignado arriba tampoco se desregistró (el cleanup corrió antes
        // de que el ref existiera) → quitarlo o escribe en el overlay del
        // stream siguiente.
        try { torrentListenerRef.current?.remove?.() } catch { /* noop */ }
        torrentListenerRef.current = null
        try { TorrentEngine.stop?.() } catch { /* noop */ }
        return null
      }
      torrentActiveRef.current = true
      return res
    }

    // Reproductores nativos únicamente: ExoPlayer en Android, mpv por IPC en
    // Linux/Windows (sin player web interno). DRM Widevine solo lo cubre
    // ExoPlayer — en escritorio no hay CDM.
    const hasDrm = !!stream.drm?.licenseUrl || stream.drm?.type === 'widevine' || stream.drm?.type === 'clearkey'
    const android = isExoPlayerAvailable()
    const desktopNative = !android && isElectron() && !hasDrm &&
      await isDesktopPlayerAvailable()
    if (!android && !desktopNative) {
      setPlayerOpen(false)
      setLoading(false)
      setError(hasDrm
        ? 'Este stream lleva DRM Widevine — solo disponible en la app de Android'
        : isElectron()
          ? 'Reproductor mpv no encontrado'
          : 'La reproducción requiere la app (Android o escritorio)')
      return
    }

    {
      const kind = android ? 'exo' : 'mpv'
      setNativeKind(kind)
      nativeKindRef.current = kind
      // Reducir memoria del WebView en Android: quitar video/canvas/source
      // del DOM antes de abrir ExoPlayer (el player nativo se muestra sobre
      // el WebView). En Electron-mpv la app queda visible — no tocar el DOM.
      if (android) {
        try {
          document.querySelectorAll('video, canvas, source').forEach(el => {
            el.src = ''
            el.srcset = ''
          })
          const root = document.getElementById('root')
          if (root) root.style.display = 'none'
        } catch { /* noop */ }
      }
      if (window.gc) { try { window.gc() } catch { /* noop */ } }

      let streamUrl = sanitizeUrl(stream.url)
      if (!streamUrl) {
        restoreAppDom()
        setPlayerOpen(false)
        setError('URL del stream no válida')
        setLoading(false)
        return
      }

      // Torrent P2P: el motor descarga el archivo y lo sirve por un endpoint
      // HTTP local que el player nativo lee con Range requests.
      const isTorrent = stream.streamType === 'torrent'
      if (isTorrent) {
        // El tráfico P2P va por el SOCKS5 de aether cuando WARP está
        // activo — el swarm no ve la IP real. Aviso único: al ser SOCKS5
        // sin UDP-associate, el DHT y los trackers udp:// quedan limitados
        // (swarm reducido → menos fuentes y metadatos más lentos).
        if (isWarpConnected() && !_p2pWarned) {
          _p2pWarned = true
          setLoadingText('⚠ Torrent P2P por WARP: swarm reducido (sin UDP — DHT/trackers limitados)').catch(() => {})
          setTimeout(() => setLoadingText('').catch(() => {}), 5000)
        }
        try {
          const res = await startTorrentEngine()
          if (!res) return
          streamUrl = res.url
        } catch (e) {
          if (cancelled) return
          recordOutcomeOnce(false)
          console.warn('[Player] torrent engine failed:', e?.message)
          setTorrentProgress(null)
          restoreAppDom()
          setPlayerOpen(false)
          tryAlternativeOrFail(e?.message || 'No se pudo iniciar el motor torrent')
          setLoading(false)
          return
        }
      }

      // Solo host — la URL completa puede llevar tokens firmados de CDN.
      console.log('[Player] Using native player for', stream.streamType, urlHost(streamUrl))
      console.log('[Player] Headers:', Object.keys(stream.headers || {}).join(', ') || 'none')
      console.log('[Player] closedRef at playStream time:', closedRef.current)
      setLoading(false) // el nativo muestra su propio indicador de carga

      const rawLicenseUrl = stream.drm?.type === 'widevine' ? stream.drm.licenseUrl : null
      const licenseUrl = rawLicenseUrl ? sanitizeUrl(rawLicenseUrl) : null
      const drmHeaders = stream.drm?.headers || {}
      const clearKeys = stream.drm?.type === 'clearkey' ? stream.drm.keys : null
      if (licenseUrl) {
        console.log('[Player] ExoPlayer DASH with Widevine')
        console.log('[Player] ExoPlayer DRM headers:', Object.keys(drmHeaders).join(', '))
      }

      // LiveTV a veces no tiene el EPG en meta (por ejemplo Continue Watching),
      // pero sí lo tiene en el catálogo de canales. Usar ambos orígenes evita
      // que el OSD solo muestre "DIRECTO".
      // U7D se reproduce con mode='vod' (es contenido grabado): respetar el modo
      // explícito por encima del type del meta para no mostrar la UI de TV.
      const isLive = mode === 'live' || (mode !== 'vod' && (meta?.type === 'live' || meta?.type === 'channel'))
      // channelIndex puede ser -1 si el canal no se encontró por id (rutas
      // distintas usan ids distintos) — fallback por nombre exacto y luego
      // por nombre normalizado (case-insensitive, sin espacios extra).
      const resolvedChannelIndex = isLive && channels?.length
        ? (channelIndex >= 0 ? channelIndex
            : (() => {
                const exact = channels.findIndex(c => (c.name || c.title) === (meta?.name || title))
                if (exact >= 0) return exact
                const mn = (meta?.name || title || '').toLowerCase().trim()
                if (!mn) return -1
                return channels.findIndex(c => (c.name || c.title || '').toLowerCase().trim() === mn)
              })())
        : -1
      const currentChannel = isLive && resolvedChannelIndex >= 0 ? channels[resolvedChannelIndex] : null
      const currentNow = meta?.epgNow || currentChannel?.nowPlaying || currentChannel?.now || ''
      const currentNext = meta?.epgNext || currentChannel?.nextPlaying || currentChannel?.next || ''
      const currentStart = meta?.epgStart || currentChannel?.nowPlayingStart || currentChannel?.start || 0
      const currentEnd = meta?.epgEnd || currentChannel?.nowPlayingEnd || currentChannel?.end || 0
      if (cancelled) return
      const playArgs = {
        url: streamUrl,
        // El tipo se deduce de la URL FINAL (post-resolver):
        // el streamType del proveedor puede quedar obsoleto — un .mkv
        // desbloqueado llegaba como 'hls' y ExoPlayer daba 3002.
        streamType: isTorrent ? 'mp4' : inferStreamType(streamUrl, stream.streamType || 'hls'),
        // Los torrents van por el servidor local (127.0.0.1) — nunca por WARP —
        // y toleran stalls largos mientras llegan las piezas.
        direct: stream.direct === true || isTorrent,
        // Solo los streams de TV geobloqueados evitan Aether/WARP.
        bypassVpn: stream.bypassVpn === true,
        // Sello del plugin manager: la ruta en el momento de RESOLUCIÓN
        // (el token puede ser IP-bound — mezclar resolve físico con play
        // por túnel es el bug del HTTP 492). Sin él caía al
        // isWarpConnected() de play-time, que puede haber cambiado.
        warpBound: stream.warpBound,
        longBuffering: isTorrent,
        // CDNs rápidos y adaptativos (YouTube/googlevideo): menos buffer
        // inicial → primer frame antes. El ABR de ExoPlayer cubre el resto.
        fastStart: stream.fastStart === true,
        loadingText: isTorrent ? 'Descargando torrent…' : undefined,
        licenseUrl,
        clearKeys,
        headers: stream.headers || {},
        drmHeaders,
        title: title || '',
        startTime: startTime || 0,
        channels: isLive && channels?.length > 1
          ? channels.map(c => ({
            name: c.name || c.title || '',
            now: c.nowPlaying || c.now || '',
            next: c.nextPlaying || c.next || '',
            start: c.nowPlayingStart || c.start || 0,
            end: c.nowPlayingEnd || c.end || 0,
            logo: c.logo || c.poster || '',
          }))
          : null,
        channelIndex: resolvedChannelIndex,
        epgNow: currentNow || null,
        epgNext: currentNext || null,
        epgStart: currentStart || 0,
        epgEnd: currentEnd || 0,
        // Logo del canal actual: fallback para cuando no hay lista de canales
        // (historial, favoritos, reproducción directa en móvil)
        logo: currentChannel?.logo || currentChannel?.poster || meta?.poster || '',
        onZap: (...a) => onZapRef.current?.(...a),
        mode,
        // Acciones de la tarjeta YouTube trasladadas al player nativo en
        // Android TV: Ajustes → YouTube emite eventos que la página ejecuta.
        youtubeActions: stream.youtubeActions || null,
        onYoutubeAction: (...a) => onYoutubeActionRef.current?.(...a),
        // Idioma detectado del stream — el player lo usa para lanzar los
        // subtítulos en español automáticos cuando no es ESP/LAT.
        lang: parseStreamLang(stream) || '',
        // IMDB + temporada/episodio para el botón "Buscar en OpenSubtitles"
        // del menú de subtítulos nativo (addon Stremio, sin API key).
        imdbId: meta?.imdbId || '',
        // Id estable del medio (p.ej. yt:<videoId>) para que los subs IA
        // puedan cachearse aunque la URL firmada de reproducción rote.
        mediaId: meta?.id || '',
        season: meta?.season ?? 0,
        episode: meta?.episode ?? 0,
        // Subtítulos del propio proveedor (YouTube: TTML/VTT side-loaded,
        // salen en el menú de subtítulos del player nativo)
        subtitles: stream.subtitles || null,
        // Series: panel lateral de episodios de la temporada (zap de episodios)
        episodes: episodes?.length
          ? episodes.map(e => ({
            name: e.name || `Episodio ${e.episode}`,
            season: e.season ?? 1,
            episode: e.episode ?? 0,
            watched: !!e.watched,
          }))
          : null,
        episodeIndex: episodes?.length && meta?.season != null
          ? episodes.findIndex(e => e.season === meta.season && e.episode === meta.episode)
          : -1,
        // Catálogo de temporadas para los chips del panel (T1/T2…) — solo
        // números >0; el especial T0 queda fuera igual que en la ficha.
        seasons: meta?.seasonsList?.length
          ? meta.seasonsList.map(s => s.seasonNumber).filter(n => n > 0)
          : null,
        // Marcadores guardados del medio → puntos en la seekbar nativa.
        // Sin meta (enlaces directos) la clave es la propia URL del stream.
        bookmarks: getBookmarks(mediaKeyFor(meta) || (stream?.url ? `url|${stream.url}` : '')).map(b => b.t),
        onEpisodeSelect: (ev) => {
          // El panel puede estar mostrando otra temporada — buscar el ep por
          // índice en la lista QUE EL PANEL tiene, no en la prop episodes.
          const panel = panelEpsRef.current
          const list = panel?.season === ev.season ? panel.eps : null
          const ep = list?.[ev.index]
            || { season: ev.season, episode: ev.episode, name: ev.name || `Episodio ${ev.episode}` }
          if (onPlayEpisodeRef.current) onPlayEpisodeRef.current(ep)
        },
        onSeasonSelect: async (ev) => {
          const loader = onLoadSeasonRef.current
          if (!loader || !ev?.season) return
          const reqSeq = ++seasonLoadSeqRef.current
          try {
            const eps = await loader(ev.season)
            if (!eps?.length || closedRef.current || reqSeq !== seasonLoadSeqRef.current) return
            panelEpsRef.current = { season: ev.season, eps }
            // ¿Contiene el episodio que suena? (volver a la temporada actual)
            const idx = eps.findIndex(e => e.season === meta?.season && e.episode === meta?.episode)
            setEpisodes({
              season: ev.season,
              episodeIndex: idx,
              episodes: eps.map(e => ({
                name: e.name || `Episodio ${e.episode}`,
                season: e.season ?? ev.season,
                episode: e.episode ?? 0,
                watched: !!e.watched,
              })),
            })
          } catch (e) {
            console.warn('[Player] season load failed:', e?.message)
          }
        },
      }
      // Estado mutable del camino relay: una re-resolución completa puede
      // cambiar la variante ganadora (directo ↔ CSL/_viaRelay) y su Referer.
      let relayPlayback = stream._viaRelay === true
      let relayReferer = stream.referer || headerValue(stream.headers, 'Referer') || ''
      let relayWaitUntil = embedWaitUntilFor(stream)
      // ¿Salía este enlace por el túnel? Mismo criterio que el sello que
      // gobierna el play (exoPlayer.js): stream.warpBound resuelto en
      // RESOLUCIÓN, fallback a isWarpPlaneHeld() — isWarpConnected()
      // fresco divergía del sello real (falso +/- en el watchdog).
      warpBoundRef.current = typeof playArgs.warpBound === 'boolean'
        ? playArgs.warpBound
        : (isWarpPlaneHeld() && playArgs.direct !== true && playArgs.bypassVpn !== true)
      const syncPartyState = (state) => {
        const peers = partyPeersRef.current
        if (!peers.length || Date.now() < partyRemoteActionUntilRef.current) return
        if (!['ready', 'playing', 'paused', 'position'].includes(state.state)) return
        const now = Date.now()
        if (state.state === 'position' && now - partyLastSentRef.current < 12000) return
        partyLastSentRef.current = now
        const position = Number.isFinite(state.position)
          ? state.position / 1000
          : currentTimeRef.current
        const isNowPlaying = state.state === 'playing' ? true
          : state.state === 'paused' ? false
            : playingRef.current
        // currentMetaRef: onPlayNext adelanta `meta` al episodio siguiente
        // antes de que termine el actual — el party sync debe reportar lo
        // que suena, no lo que viene.
        const pm = currentMetaRef.current || meta
        const payload = {
          command: 'state',
          mediaKey: pm?.imdbId || pm?.id || title || '',
          title: title || pm?.name || '',
          position,
          playing: isNowPlaying,
          sentAt: now,
        }
        for (const peer of peers) {
          sendWatchPartyState(peer.device, { ...payload, partyId: peer.partyId }).catch(() => {})
        }
      }
      const onPlaybackState = (state) => {
        // El watchdog de 0-peers solo actúa cuando el player espera datos.
        // 'position' llega cada 5s incluso durante un stall — no tocarlo.
        if (state.state === 'buffering' || state.state === 'idle') playerStalledRef.current = true
        else if (state.state === 'ready' || state.state === 'ended' || state.state === 'error' || state.state === 'playing') {
          playerStalledRef.current = false
          if (stallWatchdogRef.current) { clearTimeout(stallWatchdogRef.current); stallWatchdogRef.current = null }
        }
        if (state.state === 'playing') setPlaying(true)
        else if (state.state === 'paused' || state.state === 'ended') setPlaying(false)
        if (state.state === 'ready') recordOutcomeOnce(true)
        syncPartyState(state)
        if (state.state === 'qualityCapped') {
          // Decoder saturado o rebuffer crónico: en HLS el player ya bajó a
          // 720p; en progresivo (mp4/mkv) no hay variantes y la
          // única salida real es otra fuente/calidad — avisar por OSD.
          const msg = state.adaptive
            ? 'Calidad limitada a 720p: el dispositivo no llega a esta fuente'
            : /rebuffer/i.test(state.reason || '')
              ? 'Esta fuente no descarga lo bastante rápido — prueba otro servidor o un archivo más ligero'
              : 'Este dispositivo no llega a decodificar esta fuente — prueba otra calidad u otro servidor'
          osdMessage(msg).catch(() => {})
        }
        if (state.state === 'error') {
          // Sin fallback a reproductor web: el nativo cubre todos los tipos
          // y un segundo player con otra UI confunde.
          const msg = state.message || ''
          const isHttpError = /403|forbidden|source error|bad http|io.*http/i.test(msg)
            || state.errorCode === 2000 // ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
            || state.errorCode === 2001 // ERROR_CODE_IO_BAD_HTTP_STATUS
            || state.errorCode === 2003 // ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE
            || state.errorCode === 2004 // ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE
            || state.errorCode === -1 // buffering timeout agotado
          // Watchdog WARP: el enlace salía por el túnel y este cayó a mitad
          // de reproducción — el error de red es consecuencia de la caída,
          // no del enlace. Esperar la auto-reconexión (waitForWarp la lanza)
          // y reintentar UNA vez en la posición actual. Va antes del
          // re-resolve: re-resolver con el túnel caído generaría una URL
          // ligada a la IP física → nuevo mismatch de IP.
          const isNetErr = isHttpError || /network|connection|timeout|source error|io error|failed to connect/i.test(msg)
          if (!warpRetryRef.current && warpBoundRef.current && !isWarpConnected() && isNetErr) {
            warpRetryRef.current = true
            console.log('[Player] stream ligado a WARP falló con el túnel caído — esperando reconexión')
            setError(null)
            setLoadingText('Reconectando WARP…').catch(() => {})
            waitForWarp(25000).then(up => {
              if (cancelled || closedRef.current) return
              setLoadingText('').catch(() => {})
              if (up) {
                if (currentTimeRef.current > 0) playArgs.startTime = currentTimeRef.current
                launchPlayback().catch(e => {
                  console.warn('[Player] retry tras reconexión WARP falló:', e?.message)
                  if (!cancelled && !closedRef.current) {
                    restoreAppDom()
                    setPlayerOpen(false)
                    tryAlternativeOrFail(`No se pudo reproducir tras reconectar WARP: ${e?.message || 'error desconocido'}`)
                    stopPlayback().catch(() => {})
                  }
                })
              } else {
                restoreAppDom()
                setPlayerOpen(false)
                tryAlternativeOrFail('WARP no pudo reconectar — prueba con otro enlace')
                stopPlayback().catch(() => {})
              }
            })
            return
          }
          if (isHttpError && (stream.originalUrl || stream._fctvItem || stream._refreshUrl) && !reResolveRef.current) {
            // URL firmada caducada (los CDN devuelven 4xx al refrescar el
            // manifest tras minutos de reproducción): re-resolver y
            // reintentar en el nativo una sola vez.
            reResolveRef.current = true
            console.log('[Player] HTTP error — re-resolving fresh URL:', urlHost(stream.originalUrl || stream.url), 'code:', state.errorCode)
            setError(null)
            setResolvingEmbed(true)
            resolveFreshStreamUrl().then(fresh => {
              if (cancelled || closedRef.current) return
              setResolvingEmbed(false)
              if (fresh) {
                const freshObj = typeof fresh === 'object' ? fresh : null
                const freshUrl = freshObj ? freshObj.url : fresh
                console.log('[Player] Re-resolved URL, retrying:', urlHost(freshUrl))
                playArgs.url = freshUrl
                playArgs.streamType = inferStreamType(freshUrl, freshObj?.streamType || playArgs.streamType)
                // Swap completo cuando el hook devuelve el stream nuevo:
                // headers/DRM/flags de la fuente ganadora actual.
                if (freshObj?._full) {
                  // El stream nuevo es autoritativo también cuando OMITE un
                  // campo: conservar headers/Referer del token caducado podía
                  // firmar la URL renovada con credenciales de la variante vieja.
                  playArgs.headers = freshObj.headers || {}
                  playArgs.licenseUrl = freshObj.licenseUrl || freshObj.drm?.licenseUrl || null
                  playArgs.clearKeys = freshObj.clearKeys || freshObj.drm?.clearKeys
                    || (freshObj.drm?.type === 'clearkey' ? freshObj.drm.keys : null) || null
                  playArgs.drmHeaders = freshObj.drmHeaders || freshObj.drm?.headers || null
                  playArgs.direct = freshObj.direct === true
                  playArgs.bypassVpn = freshObj.bypassVpn === true
                  if (typeof freshObj.warpBound === 'boolean') {
                    playArgs.warpBound = freshObj.warpBound
                    warpBoundRef.current = freshObj.warpBound
                  }
                  relayPlayback = freshObj._viaRelay === true
                  relayReferer = freshObj.referer || headerValue(freshObj.headers, 'Referer') || ''
                  relayWaitUntil = embedWaitUntilFor(freshObj)
                }
                // La URL vieja caducó: reanudar en la posición actual, no
                // en el startTime original (que volvería al inicio).
                if (currentTimeRef.current > 0) playArgs.startTime = currentTimeRef.current
                // La URL renovada vuelve a buffering: si nunca arranca debe
                // existir el mismo watchdog que en la reproducción inicial.
                playerStalledRef.current = true
                armStallWatchdog()
                // Respeta el camino relay para streams _viaRelay (FCTV CSL).
                launchPlayback().catch(e => {
                  console.warn('[Player] retry after re-resolve failed:', e?.message)
                  if (!cancelled && !closedRef.current) {
                    recordOutcomeOnce(false)
                    restoreAppDom()
                    setPlayerOpen(false)
                    tryAlternativeOrFail(`No se pudo reproducir el stream: ${e?.message || 'error desconocido'}`)
                    stopPlayback().catch(() => {})
                  }
                })
              } else {
                console.log('[Player] Re-resolve gave no new URL')
                recordOutcomeOnce(false)
                restoreAppDom()
                setPlayerOpen(false)
                tryAlternativeOrFail('No se pudo renovar el enlace — prueba con otro')
                stopPlayback().catch(() => {})
              }
            }).catch(e => {
              console.warn('[Player] Re-resolve failed:', e?.message)
              if (cancelled || closedRef.current) return
              recordOutcomeOnce(false)
              setResolvingEmbed(false)
              restoreAppDom()
              setPlayerOpen(false)
              tryAlternativeOrFail(`No se pudo renovar el enlace: ${e?.message || 'error'}`)
              stopPlayback().catch(() => {})
            })
            return
          }
          recordOutcomeOnce(false)
          console.log('[Player] native player error:', msg, 'code:', state.errorCode)
          // El diálogo nativo puede seguir abierto con el player muerto
          // encima del error — cerrar para que se vea.
          restoreAppDom()
          setPlayerOpen(false)
          tryAlternativeOrFail(`No se pudo reproducir: ${msg || 'error desconocido'}`)
          stopPlayback().catch(() => {})
        } else if (state.state === 'ended') {
          // Episode finished - save final progress as 100% so the tick appears
          saveFinalProgress()
          // Mark as ended so the 'closed' event from openPlayer's closePlayer
          // doesn't unmount the VideoPlayer during episode transition
          endedRef.current = true
          // El episodio terminó — parar y borrar el torrent actual aunque el
          // siguiente sea otro stream (start() re-inicia el motor si toca).
          stopTorrentEngine()
          console.log('[Player] Playback ended, calling onEnded')
          if (onEndedRef.current) onEndedRef.current()
          else if (!closedRef.current) { closedRef.current = true; onCloseRef.current?.() }
        } else if (state.state === 'closed') {
          // Guard against duplicate 'closed' events: the native player sends
          // 'closed' when the user presses Back, and the cleanup also calls
          // stopPlayback() which triggers another 'closed'. Only call onClose
          // once to prevent reopening the channel or double navigation.
          // Also ignore 'closed' if we already received 'ended' — that means
          // the episode finished and the next is being loaded.
          console.log('[Player] closed event received, closedRef=', closedRef.current, 'endedReceived=', endedRef.current)
          clearSleepTimer()
          setMpvEmb(false)
          if (pipRef.current) { mpvPip(false)?.catch?.(() => {}); pipRef.current = false }
          if (!closedRef.current && !endedRef.current) {
            const sinceOpen = Date.now() - openedAtRef.current
            if (sinceOpen < 1000) {
              console.log('[Player] ignoring spurious closed event', sinceOpen, 'ms after open')
              return
            }
            closedRef.current = true
            console.log('[Player] calling onClose from closed event')
            finalizeNativeClose()
          }
        } else if (state.state === 'osc') {
          // Acciones del OSC embebido (estilo controles Android).
          handleOscAction(state.action, state.arg, playArgs)
        } else if (state.state === 'ready') {
          setLoading(false)
          setMpvEmb(isMpvEmbedded())
          // Estado inicial del OSC: título, EPG del canal, botones visibles.
          const ch = playArgs.channels?.[playArgs.channelIndex]
          // file-loaded también salta en re-resolve/fallback: usar la copia
          // optimista actual para no deshacer toggles YouTube ya hechos.
          const ytOsc = oscYoutubeState(playArgs)
          mpvOscState({
            title: playArgs.title || '',
            live: isLive,
            chan: ch?.name || meta?.name || '',
            epgNow: playArgs.epgNow || '',
            epgNext: playArgs.epgNext || '',
            epgStart: playArgs.epgStart || 0,
            epgEnd: playArgs.epgEnd || 0,
            canZap: !!(playArgs.channels?.length > 1),
            hasImdb: !!playArgs.imdbId,
            hasEps: !!(playArgs.episodes?.length > 1),
            hasNext: !!nextEpisodeRef.current && getItemSync('octostream_auto_next_ep') !== 'false',
            // Datos del panel de siguiente episodio — el push del efecto
            // setNextEpisode puede salir antes de que mpv esté activo (no-op)
            // y se perdería; aquí el player ya está listo.
            nextTitle: nextEpisodeRef.current
              ? (nextEpisodeRef.current.name || `Episodio ${nextEpisodeRef.current.episode || ''}`)
              : '',
            nextSeries: title?.split(' - ')[0] || meta?.name || '',
            nextAuto: !!nextEpisodeRef.current
              && getItemSync('octostream_autoplay') !== 'false'
              && getItemSync('octostream_auto_next_ep') !== 'false',
            // Paridad de Ajustes con Android: la sección YouTube solo aparece
            // en mode=youtube y conserva las marcas iniciales del stream.
            mode,
            // Marcadores guardados (segundos) → marcas sobre la seekbar.
            bookmarks: Array.isArray(playArgs.bookmarks)
              ? playArgs.bookmarks.map(b => Number(b?.t ?? b) || 0)
              : [],
            youtubeActions: mode === 'youtube' && !!ytOsc,
            youtubeFavorite: !!ytOsc?.favorite,
            youtubeWatchlist: !!ytOsc?.watchlist,
            youtubeDownload: !!(ytOsc && ytOsc.download !== false),
          })
        } else if (state.state === 'position' && (currentMetaRef.current || meta)) {
          // Position update - save progress. El guard NO puede ser la prop
          // `meta` (congelada del render del efecto): si el meta llega tarde
          // (catálogo/EPG en background) la telemetría entera se perdía —
          // sin currentTimeRef se rompen seeks, resume y watch-party.
          const pos = state.position / 1000 // ms → seconds
          const dur = state.duration / 1000
          // Use currentMetaRef (locked to the playing stream) to avoid saving
          // progress for the NEXT episode when onPlayNext changes meta early.
          const m = currentMetaRef.current || meta
          if (pos > 0 && (m.isU7d || (m.type !== 'live' && m.type !== 'channel'))) {
            updateProgress(m.id, m.type, pos, dur, m.season != null ? {
              season: m.season, episode: m.episode, name: m.episodeName || '',
            } : null)
          }
          currentTimeRef.current = pos
          // Re-plays dentro de la sesión (re-resolve, error retry) deben
          // partir de la posición actual, no del resume original — si no,
          // cada recarga de enlace rebobina la peli.
          if (playArgs) playArgs.startTime = pos
          if (dur > 0) durationRef.current = dur
        }
      }
      const startNative = () => playStream(playArgs, onPlaybackState).catch(e => {
        recordOutcomeOnce(false)
        console.error('[Player] native player error:', playbackHelpForError(e?.message))
        restoreAppDom()
        setPlayerOpen(false)
        tryAlternativeOrFail(`Error al iniciar el reproductor: ${e?.message || 'unknown'}`)
      })
      // CDN Smart Link (FCTV directo): los segmentos del playlist son
      // punteros _ctump/_ctuph — el fetch directo devuelve HTTP 487. El
      // relay local los descifra a hosts espejo firmados como hace la app
      // oficial; si el relay no arranca se intenta el nativo normal.
      const launchPlayback = async () => {
        if (android && relayPlayback) {
          setPlaybackStateListener(onPlaybackState)
          setZapListener((...a) => onZapRef.current?.(...a))
          const rr = await playRelay(
            playArgs.url, relayReferer || headerValue(playArgs.headers, 'Referer') || '',
            title || '', mode === 'live' ? 'live' : 'vod', relayWaitUntil).catch(() => null)
          if (cancelled) return
          if (rr?.status === 'playing') return
        }
        startNative()
      }
      await launchPlayback()
      // Si el cancel llegó durante playRelay/startNative, no armar el
      // watchdog ni exoCleanupRef — el cleanup del efecto ya corrió y el
      // intervalo quedaría sondeando isPlayerActive() para siempre.
      if (cancelled) return

      // Watchdog: si el player nativo muere sin emitir 'closed' (excepción en
      // el hilo de UI, crash del Activity…), el WebView queda oculto para
      // siempre → pantalla negra permanente. Se arma al confirmar que el
      // player está vivo; 2 sondeos seguidos sin UI nativa = cerró sin avisar.
      // Sin armar a los ~90s también cuenta como muerto (nunca llegó a abrir).
      if (android) {
        const wd = { armed: false, misses: 0, startedAt: Date.now() }
        watchdogRef.current = setInterval(async () => {
          if (cancelled || closedRef.current || endedRef.current) return
          const alive = await isPlayerActive()
          if (alive) { wd.armed = true; wd.misses = 0; return }
          if (!wd.armed && Date.now() - wd.startedAt < 90000) return
          if (++wd.misses < 2) return
          clearInterval(watchdogRef.current)
          watchdogRef.current = null
          console.warn('[Player] native player died without events — restoring UI')
          restoreAppDom()
          onPlaybackState({ state: 'closed' })
        }, 5000)
      }

      // Cleanup: parar el nativo y restaurar el DOM del WebView en Android.
      // Delay setPlayerOpen(false) so the Android back button that closed
      // ExoPlayer doesn't also trigger navigate(-1) in App.jsx.
      exoCleanupRef.current = () => {
        console.log('[Player] native cleanup running, closedRef=', closedRef.current)
        playerOpenTimerRef.current = setTimeout(() => {
          playerOpenTimerRef.current = null
          setPlayerOpen(false)
        }, 300)
        try {
          const root = document.getElementById('root')
          if (root) root.style.display = ''
        } catch { /* noop */ }
        stopPlayback().catch(() => {})
      }
    }
    } // end of init()

    init().catch(e => {
      console.error('[Player] init error:', e?.message || e)
      if (!cancelled) {
        recordOutcomeOnce(false)
        tryAlternativeOrFail(`Error al iniciar reproducción: ${e?.message || 'unknown'}`)
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
      console.log('[Player] useEffect cleanup running, closedRef=', closedRef.current, 'hasExoCleanup=', !!exoCleanupRef.current)
      if (watchdogRef.current) { clearInterval(watchdogRef.current); watchdogRef.current = null }
      if (stallWatchdogRef.current) { clearTimeout(stallWatchdogRef.current); stallWatchdogRef.current = null }
      clearSleepTimer()
      clearTimeout(oscCloseFallbackTimerRef.current)
      oscCloseFallbackTimerRef.current = null
      // Stop the P2P engine if a torrent was playing (fire and forget).
      stopTorrentEngine()
      if (typeof exoCleanupRef.current === 'function') {
        try { exoCleanupRef.current() } catch (e) { console.warn('[Player] cleanup error:', e?.message) }
        exoCleanupRef.current = null
        // El cleanup nativo ya restauró root display y programó
        // setPlayerOpen(false) — no ejecutar el setPlayerOpen(false)
        // inmediato de abajo (anularía el retardo anti-Back-leak).
        return
      }
      setPlayerOpen(false)
      try {
        const root = document.getElementById('root')
        if (root) root.style.display = ''
      } catch { /* noop */ }
      // Cancel llegó DURANTE launchPlayback (zap rápido A→B): exoCleanupRef
      // aún no se asignó pero ExoPlayer/mpv ya pudo abrirse — sin este stop
      // el player nativo del stream viejo sigue sonando sobre el nuevo.
      stopPlayback().catch(() => {})
      try {
        if (typeof cleanupRef.current === 'function') cleanupRef.current()
      } catch (e) { console.warn('[Player] cleanup error:', e?.message) }
      cleanupRef.current = null
    }
  }, [stream, mode])

  // Empujar la lista de canales al player nativo cuando llegue tarde (la ruta
  // Details carga el catálogo en background) o cuando el EPG se refresque.
  // Sin reabrir el player — el nativo solo actualiza su lista/OSD.
  useEffect(() => {
    console.log('[Player] setChannels effect running, closedRef=', closedRef.current, 'channels=', channels?.length, 'meta.type=', meta?.type)
    if (closedRef.current) return
    if ((meta?.type !== 'live' && meta?.type !== 'channel') || !channels?.length) return
    const resolvedIdx = channelIndex >= 0 ? channelIndex
      : (() => {
          // findIndex devuelve -1 (truthy): no se puede encadenar con ||.
          const exact = channels.findIndex(c => (c.name || c.title) === (meta?.name || title))
          if (exact >= 0) return exact
          const mn = (meta?.name || title || '').toLowerCase().trim()
          if (!mn) return -1
          return channels.findIndex(c => (c.name || c.title || '').toLowerCase().trim() === mn)
        })()
    setChannels({
      channels: channels.map(c => ({
        name: c.name || c.title || '',
        now: c.nowPlaying || c.now || '',
        next: c.nextPlaying || c.next || '',
        start: c.nowPlayingStart || c.start || 0,
        end: c.nowPlayingEnd || c.end || 0,
        logo: c.logo || c.poster || '',
      })),
      channelIndex: resolvedIdx,
    }).catch(() => {})
    // El zap del OSD emite channelZap al listener global — hay que asignarlo
    // aquí también porque no toda reproducción nativa pasó por playStream con
    // onZap (embed resuelto headless o playRelay): en esas rutas el panel
    // "Canales" aparece pero el zap moría
    // en un listener null.
    if (onZapRef.current) setZapListener((...args) => onZapRef.current?.(...args))
    // Re-empujar estado al OSC embebido cuando la lista llega tarde: el push
    // inicial (en 'ready') sale con canZap=false y EPG vacío. El mensaje es
    // un merge parcial — solo se actualizan los campos enviados.
    if (isMpvEmbedded()) {
      const ch = resolvedIdx >= 0 ? channels[resolvedIdx] : null
      mpvOscState({
        chan: ch?.name || ch?.title || meta?.name || '',
        epgNow: meta?.epgNow || ch?.nowPlaying || ch?.now || '',
        epgNext: meta?.epgNext || ch?.nextPlaying || ch?.next || '',
        epgStart: meta?.epgStart || ch?.nowPlayingStart || ch?.start || 0,
        epgEnd: meta?.epgEnd || ch?.nowPlayingEnd || ch?.end || 0,
        canZap: channels.length > 1,
      })
    }
  }, [channels, channelIndex, meta?.type, meta?.name, meta?.epgNow, meta?.epgNext, meta?.epgStart, meta?.epgEnd, title])

  // Empujar la lista de episodios al player nativo si llega/cambia después de
  // empezar la reproducción (mismo patrón que setChannels). `season` mantiene
  // el chip correcto si el usuario estaba navegando otra temporada del panel.
  useEffect(() => {
    if (closedRef.current || !episodes?.length) return
    setEpisodes({
      season: meta?.season ?? 0,
      episodes: episodes.map(e => ({
        name: e.name || `Episodio ${e.episode}`,
        season: e.season ?? 1,
        episode: e.episode ?? 0,
        watched: !!e.watched,
      })),
      episodeIndex: meta?.season != null
        ? episodes.findIndex(e => e.season === meta.season && e.episode === meta.episode)
        : -1,
    }).catch(() => {})
  }, [episodes, meta?.season, meta?.episode])

  // Push next episode info to native ExoPlayer so it can show the popup
  // natively (la UI web no se renderiza con el nativo activo). En Electron
  // el mismo push alimenta el panel/countdown del OSC de mpv (setNextEpisode
  // enruta a oscState; sin mpv activo es no-op inocuo).
  useEffect(() => {
    if (!isExoPlayerAvailable() && !isElectron()) return
    const autoNextEpEnabled = getItemSync('octostream_auto_next_ep') !== 'false'
    if (nextEpisode && autoNextEpEnabled) {
      const autoplayEnabled = getItemSync('octostream_autoplay') !== 'false'
      setNextEpisode({
        title: nextEpisode.name || `Episodio ${nextEpisode.episode}`,
        seriesName: title?.split(' - ')[0] || meta?.name || '',
        season: nextEpisode.season || 1,
        episode: nextEpisode.episode || 1,
        poster: nextEpisode.poster || '',
        autoPlay: autoplayEnabled,
      })
    } else {
      setNextEpisode({ title: '', seriesName: '', season: 0, episode: 0, poster: '', autoPlay: false })
    }
  }, [nextEpisode, title, meta?.name])

  // Handle native 'nextEpisode' event (from the native popup countdown)
  useEffect(() => {
    if (!isExoPlayerAvailable()) return
    let listener
    let cancelled = false
    ExoPlayer.addListener('playbackState', (state) => {
      if (!cancelled && state.state === 'nextEpisode') {
        // The current episode is ~95% through when the popup fires — mark it
        // watched (currentMetaRef still holds THIS episode's meta).
        saveFinalProgress()
        // Parar y borrar el torrent del episodio actual antes de resolver el siguiente.
        stopTorrentEngine()
        if (onPlayNext) onPlayNext()
      }
    }).then(l => {
      if (cancelled) l.remove()
      else listener = l
    })
    return () => {
      cancelled = true
      if (listener && listener.remove) listener.remove()
    }
  }, [onPlayNext])

  // En escritorio el player va a ventana completa (como el diálogo nativo de
  // Android): al abrir, la ventana Electron va fullscreen; al cerrar, vuelve.
  // Con embeds sin resolver no aplica — nunca llegan a abrir el player.
  useEffect(() => {
    const embed = stream?.streamType === 'embed' || stream?.streamType === 'iframe'
    if (!window.octostream?.setFullscreen || embed) return undefined
    window.octostream.setFullscreen(true).catch?.(() => {})
    return () => { window.octostream.setFullscreen(false).catch?.(() => {}) }
  }, [stream?.streamType])

  // Atajos de teclado para cuando la ventana de la app tiene el foco (mpv es
  // una ventana aparte con sus propios atajos; aquí Esc cierra, PgUp/PgDn
  // zapea y espacio/flechas controlan por IPC).
  const zapByRef = useRef(null)
  useEffect(() => {
    zapByRef.current = (dir) => {
      if (!channels?.length) return
      const n = channels.length
      const next = (((channelIndex < 0 ? 0 : channelIndex) + dir) % n + n) % n
      onZapRef.current?.({ index: next, name: channels[next]?.name })
    }
  }, [channels, channelIndex])

  useEffect(() => {
    const handleKey = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      // Con mpv embebido las teclas de navegación pertenecen al OSC: si la
      // ventana hija no recibe foco, el DOM las reenvía por IPC. El propio
      // OSC decide si hay menú (selección/activación/cierre) o si la tecla
      // actúa sobre reproducción; ESC sin menú vuelve como acción close.
      if (mpvEmb && nativeKindRef.current === 'mpv') {
        const oscKey = {
          Escape: 'ESC', Back: 'ESC', NavigationBack: 'ESC',
          ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
          Enter: 'ENTER', ' ': 'SPACE',
        }[e.key]
        if (oscKey) {
          e.preventDefault()
          mpvKey(oscKey)
          return
        }
      }
      switch (e.key) {
        case 'Escape':
        case 'Back':
        case 'NavigationBack':
          e.preventDefault()
          onCloseCbRef.current?.()
          break
        case 'PageUp':
        case 'PageDown':
          if (mode === 'live' && channels?.length > 1 && onZapRef.current) {
            e.preventDefault()
            zapByRef.current?.(e.key === 'PageUp' ? 1 : -1)
          }
          break
        case ' ':
        case 'k':
        case 'MediaPlayPause':
          if (nativeKindRef.current) {
            e.preventDefault()
            if (playing) pausePlayback().catch(() => {})
            else resumePlayback().catch(() => {})
          }
          break
        case 'ArrowLeft':
        case 'MediaRewind':
          if (nativeKindRef.current && currentTimeRef.current > 0) {
            e.preventDefault()
            seekTo(Math.max(0, currentTimeRef.current - 10)).catch(() => {})
          }
          break
        case 'ArrowRight':
        case 'MediaFastForward':
          if (nativeKindRef.current && currentTimeRef.current > 0) {
            e.preventDefault()
            seekTo(currentTimeRef.current + 10).catch(() => {})
          }
          break
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [playing, mode, channels, mpvEmb])

  const openInExternal = async (player) => {
    if (!stream) return
    // sanitizeHttpUrl (no sanitizeUrl): los players externos solo entienden
    // http(s) — un data:/magnet: llegaba igualmente a window.open abajo.
    const safeStreamUrl = sanitizeHttpUrl(stream.url)
    if (!safeStreamUrl) {
      setError('URL del stream no válida')
      return
    }
    // En escritorio los esquemas vlc:///mpv:// no existen: el proceso
    // principal lanza el binario real.
    if (window.octostream?.isElectron && window.octostream?.openExternalPlayer) {
      if (player === 'system') {
        // sanitizeUrl permite data:/blob: — window.open sobre data:text/html
        // abre HTML arbitrario en una ventana de la app (phishing).
        const httpUrl = sanitizeHttpUrl(stream.url)
        if (!httpUrl) { setError('URL del stream no válida'); return }
        window.open(httpUrl, '_blank', 'noopener,noreferrer')
        return
      }
      try {
        const r = await window.octostream.openExternalPlayer({
          player,
          url: safeStreamUrl,
          headers: stream.headers || {},
          title: title || '',
          // Stream marcado directo/bypassVpn → red física a propósito; el
          // resto va por el proxy WARP local (firma ligada al túnel).
          direct: stream.direct === true || stream.bypassVpn === true,
        })
        if (!r?.ok) setError(r?.error || `No se pudo abrir ${player}`)
      } catch (e) {
        setError(`No se pudo abrir ${player}: ${e?.message || 'error'}`)
      }
      return
    }
    let url = safeStreamUrl
    if (player === 'vlc') {
      url = `vlc://${safeStreamUrl}`
    } else if (player === 'mpv') {
      url = `mpv://${safeStreamUrl}`
    }
    const safeUrl = sanitizeUrl(url)
    if (!safeUrl) {
      setError('URL no válida para reproductor externo')
      return
    }
    window.open(safeUrl, '_blank', 'noopener,noreferrer')
  }

  const initCast = () => {
    return new Promise((resolve) => {
      if (window.chrome && window.chrome.cast && window.chrome.cast.isAvailable) {
        resolve(window.chrome.cast)
        return
      }
      window['__onGCastApiAvailable'] = (isAvailable) => {
        if (isAvailable) resolve(window.chrome.cast)
        else resolve(null)
      }
      if (!document.getElementById('cast-sdk')) {
        const script = document.createElement('script')
        script.id = 'cast-sdk'
        script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'
        document.head.appendChild(script)
      }
      setTimeout(() => resolve(window.chrome?.cast || null), 3000)
    })
  }

  const requestCastSession = async () => {
    const currentStream = castStream || stream
    const currentTitle = castTitle || title

    const cast = await initCast()
    if (!cast) {
      setShowCastMenu(true)
      return
    }
    try {
      const context = cast.framework.CastContext.getInstance()
      context.setOptions({
        receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
      })
      await context.requestSession()
      const session = context.getCurrentSession()
      if (session) {
        castSessionRef.current = session
        // For Chromecast, use LAN-accessible proxy URL so the cast device can reach it
        let castUrl = currentStream.url
        const electron = !!window.octostream?.isElectron
        if (electron && /^https?:\/\//.test(castUrl) && !castUrl.includes('127.0.0.1')) {
          try {
            const lanProxyUrl = await window.octostream.getLanProxyUrl()
            if (lanProxyUrl) {
              castUrl = lanProxyUrl + encodeURIComponent(castUrl)
              console.log('[Cast] Using LAN proxy URL for Chromecast')
            }
          } catch {
            console.warn('[Cast] Could not get LAN proxy URL, using direct URL')
          }
        }
        const mediaInfo = new window.chrome.cast.media.MediaInfo(
          castUrl,
          currentStream.streamType === 'hls' ? 'application/vnd.apple.mpegurl' : 'video/mp4'
        )
        mediaInfo.metadata = new window.chrome.cast.media.GenericMediaMetadata()
        mediaInfo.metadata.title = currentTitle
        const request = new window.chrome.cast.media.LoadRequest(mediaInfo)
        session.loadMedia(request).then(
          () => {
            setCasting(true)
            setCastDevice(session.getCastDevice().friendlyName || 'TV')
            setShowCastMenu(false)
          },
          () => {
            setError('Error al enviar a TV')
          }
        )
      }
    } catch {
      setShowCastMenu(true)
    }
  }

  const stopCasting = () => {
    if (castSessionRef.current) {
      castSessionRef.current.endSession(true)
      castSessionRef.current = null
    }
    if (remoteDevice) {
      // Mismo fallback que el cleanup de unmount: url puede faltar y solo
      // venir ip — sin él sendStop(undefined) no paraba el receptor.
      const rdUrl = remoteDevice.url || (remoteDevice.ip ? `http://${remoteDevice.ip}:8765` : '')
      if (rdUrl) sendStop(rdUrl, remoteDevice).catch(() => {})
      setRemoteDevice(null)
    }
    setCasting(false)
    setCastDevice(null)
  }

  const copyStreamUrl = async () => {
    try {
      await navigator.clipboard.writeText(stream.url)
      setCopiedUrl(true)
      clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopiedUrl(false), 2000)
    } catch {
      // clipboard not available
    }
  }

  const openOnTvBrowser = () => {
    const castUrl = `${window.location.origin}/#/cast?url=${encodeURIComponent(stream.url)}&title=${encodeURIComponent(title)}`
    window.open(castUrl, '_blank')
    setShowCastMenu(false)
  }

  // El botón Cast nativo reutiliza el mismo flujo Cast de la UI.
  useEffect(() => {
    if (!isAndroidNative()) return undefined
    return setCastRequestListener((event) => {
      console.info('[ExoPlayer] castRequested received', event?.title || '')
      if (event?.url) setCastStream({ url: event.url, streamType: 'hls' })
      if (event?.title) setCastTitle(event.title)
      setShowCastMenu(true)
    })
  }, [])

  // Marcadores: botón del menú nativo (Android) + botón/tecla en la UI.
  const saveBookmarkAtCurrentPos = useCallback((posMs = null) => {
    if (mode === 'live') return false
    const m = currentMetaRef.current || meta
    // Enlaces directos/guardados no traen meta — la URL es la clave estable.
    const key = mediaKeyFor(m) || (stream?.url ? `url|${stream.url}` : '')
    if (!key) return false
    const t = posMs != null ? posMs / 1000 : currentTimeRef.current
    return !!addBookmark(key, {
      t,
      d: durationRef.current,
      title: title || m?.name || '',
    })
  }, [mode, meta, title, stream])

  useEffect(() => {
    if (!isAndroidNative()) return undefined
    return setBookmarkRequestListener((event) => {
      saveBookmarkAtCurrentPos(event?.position ?? null)
    })
  }, [saveBookmarkAtCurrentPos])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'b' && e.key !== 'B') return
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || '')) return
      if (saveBookmarkAtCurrentPos()) setCopiedUrl(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveBookmarkAtCurrentPos])

  const isEmbed = stream && (stream.streamType === 'embed' || stream.streamType === 'iframe')

  return (
    <div
      data-player-overlay
      className="fixed inset-0 z-50 bg-black flex items-center justify-center"
    >
      <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between p-4 bg-gradient-to-b from-black/80 to-transparent">
        <h2 className="text-white text-lg font-medium truncate max-w-[60%]">
          {title}
          {stream?.quality && (
            <span className="ml-3 text-xs bg-primary-600 px-2 py-0.5 rounded">
              {stream.quality}
            </span>
          )}
        </h2>
        <div className="flex items-center gap-1">
          {/* Subtítulos OpenSubtitles (addon Stremio, sin API key) — mpv.
              En Android el menú nativo de subtítulos ya lo incluye. */}
          {nativeKind === 'mpv' && meta?.imdbId && (
            <div className="relative">
              <button
                onClick={async () => {
                  if (showSubMenu) { setShowSubMenu(false); return }
                  setShowSubMenu(true)
                  setSubResults(null)
                  setSubMsg('')
                  try {
                    const r = await window.octostream?.player?.searchSubs?.({
                      imdbId: meta.imdbId,
                      season: meta.season || 0,
                      episode: meta.episode || 0,
                    })
                    const list = r?.subs || []
                    setSubResults(list)
                    if (!list.length) setSubMsg('Sin resultados')
                  } catch {
                    setSubResults([])
                    setSubMsg('Error de red')
                  }
                }}
                tabIndex={0}
                className="btn-ghost p-2 focus:bg-primary-600/30 focus:outline-none rounded-lg"
                title="Buscar subtítulos (OpenSubtitles)"
              >
                <Captions size={24} />
              </button>
              {showSubMenu && (
                <div className="absolute top-12 right-0 w-80 max-h-80 overflow-y-auto bg-dark-800 border border-dark-600 rounded-xl shadow-2xl z-30">
                  <div className="px-3 py-2 border-b border-dark-700 flex items-center justify-between">
                    <span className="text-xs text-dark-400">OpenSubtitles</span>
                    <button onClick={() => setShowSubMenu(false)} className="btn-ghost p-1" tabIndex={0}>
                      <X size={14} />
                    </button>
                  </div>
                  {subResults === null && <p className="text-dark-400 text-xs p-3">Buscando…</p>}
                  {subMsg && <p className="text-dark-400 text-xs p-3">{subMsg}</p>}
                  {(subResults || []).map((s, i) => (
                    <button
                      key={s.id || i}
                      tabIndex={0}
                      onClick={async () => {
                        setSubMsg('Aplicando…')
                        const r = await window.octostream?.player?.addSubtitle?.({
                          url: s.url, label: s.name, lang: s.lang,
                        })
                        if (r?.ok) {
                          setShowSubMenu(false)
                          window.octostream?.player?.showText?.(`Subtítulos: ${s.lang?.toUpperCase() || ''} ${s.name}`.slice(0, 80))
                        } else {
                          setSubMsg('No se pudo aplicar')
                        }
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-white hover:bg-dark-700 focus:bg-dark-700 focus:outline-none border-b border-dark-700/50"
                    >
                      <span className="text-primary-300 font-mono mr-2">{(s.lang || '?').toUpperCase()}</span>
                      <span className="break-all">{s.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Marcador: guarda la posición actual del vídeo (tecla B) */}
          {mode !== 'live' && (
            <button
              onClick={() => saveBookmarkAtCurrentPos()}
              tabIndex={0}
              className="btn-ghost p-2 focus:bg-primary-600/30 focus:outline-none rounded-lg"
              title="Guardar marcador aquí (B)"
            >
              <Bookmark size={24} />
            </button>
          )}

          {/* Enviar a TV / Cast */}
          <div className="relative">
            <button
              onClick={() => (casting || remoteDevice) ? stopCasting() : setShowCastMenu(m => !m)}
              tabIndex={0}
              className={`btn-ghost p-2 ${(casting || remoteDevice) ? 'text-primary-400' : ''} focus:bg-primary-600/30 focus:outline-none rounded-lg`}
              title={(casting || remoteDevice) ? `Enviando a ${castDevice || remoteDevice?.name} - Click para detener` : 'Enviar a TV'}
            >
              <CastIcon size={24} className={(casting || remoteDevice) ? 'animate-pulse' : ''} />
            </button>
            {(casting || remoteDevice) && (
              <span className="absolute -top-1 -right-1 w-2 h-2 bg-primary-500 rounded-full animate-pulse" />
            )}
          </div>

          {/* Menú de Cast */}
          {showCastMenu && (
            <CastMenu
              stream={castStream || stream}
              title={castTitle || title}
              mode={mode}
              meta={meta}
              className="absolute top-14 right-20"
              onRequestCast={() => { setShowCastMenu(false); requestCastSession() }}
              onRemoteSent={(device, partySessionId) => {
                setRemoteDevice(device)
                if (partySessionId) {
                  setPartyPeers(prev => [
                    ...prev.filter(peer => peer.device?.deviceId !== device?.deviceId),
                    { device, partyId: partySessionId },
                  ])
                } else {
                  setShowCastMenu(false)
                }
              }}
              onClose={() => setShowCastMenu(false)}
              copiedUrl={copiedUrl}
              onCopyUrl={copyStreamUrl}
              onOpenTvBrowser={openOnTvBrowser}
            />
          )}

          <button onClick={onClose} tabIndex={0} className="btn-ghost p-2 focus:bg-primary-600/30 focus:outline-none rounded-lg" title="Cerrar">
            <X size={24} />
          </button>
        </div>
      </div>

      {(loading || resolvingEmbed) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black gap-4">
          <LogoLoader size={80} />
          <p className="text-white text-sm text-center whitespace-pre-line px-8">
            {resolvingEmbed ? 'Resolviendo vídeo…'
              : torrentProgress
                ? torrentStatusText(torrentProgress)
                : 'Cargando enlace…'}
          </p>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6">
          <p className="text-red-400 text-lg text-center">{sanitizePlaybackError(error)}</p>
          <details className="max-w-xl text-center text-sm text-dark-300">
            <summary tabIndex={0} data-tv-card className="cursor-pointer text-primary-300 hover:text-primary-200">
              Diagnóstico y siguiente paso
            </summary>
            <p role="status" className="mt-2">{playbackHelpForError(error)}</p>
          </details>
          <button onClick={onClose} className="btn-primary">Cerrar</button>
        </div>
      )}

      {/* mpv embebido (--wid): su ventana nativa cubre la app y no recibe
          input — este div captura ratón/rueda y los reenvía por IPC al OSC
          estilo Android. Invisible (mpv pinta encima); en plataformas donde
          mpv sí recibe eventos, no estorba. */}
      {mpvEmb && nativeKind === 'mpv' && !error && (
        <div
          className="absolute inset-0 z-40"
          style={{ cursor: cursorHidden ? 'none' : 'default' }}
          onMouseMove={(e) => {
            const now = performance.now()
            if (now - mouseTsRef.current >= 20) {
              mouseTsRef.current = now
              // El OSC hit-testea en píxeles físicos de la ventana mpv;
              // clientX/Y son CSS px y divergen con escalado HiDPI.
              const dpr = window.devicePixelRatio || 1
              mpvMouse(e.clientX * dpr, e.clientY * dpr)
            }
            setCursorHidden(false)
            clearTimeout(cursorTimerRef.current)
            cursorTimerRef.current = setTimeout(() => setCursorHidden(true), 2500)
          }}
          onMouseDown={(e) => {
            // Click con coordenadas (clickat): mouse+keypress por separado
            // llegaban desincronizados y el OSC hit-testeaba la posición vieja.
            if (e.button === 0) {
              const dpr = window.devicePixelRatio || 1
              mpvClick(e.clientX * dpr, e.clientY * dpr)
            }
            else if (e.button === 2) mpvKey('MOUSE_BTN2')
          }}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => mpvKey(e.deltaY < 0 ? 'WHEEL_UP' : 'WHEEL_DOWN')}
        />
      )}

      {/* Indicador cuando la app tiene el foco con el nativo al frente.
          Con mpv embebido no se ve (mpv pinta encima) — queda para Android. */}
      {nativeKind && !mpvEmb && !loading && !error && !isEmbed && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-dark-500 text-xs">
          Reproduciendo en {nativeKind === 'mpv' ? 'mpv' : 'ExoPlayer'} — Esc para cerrar
        </div>
      )}

    </div>
  )
}

// ─── Wrapper con resolución de embeds en Electron ────────────────────────────
// En Android la cadena embed → resolver oculto → directo/relay vive dentro
// del flujo nativo. En Electron el equivalente corre aquí ANTES de montar el
// player: (1) resolver headless → URL directa + headers; (2) relay de origen
// para CDNs ligados al documento → URL loopback /embed-relay. No existe paso
// visible: si la cadena falla, la fuente se descarta.
export default function VideoPlayer(props) {
  const { stream, title, onClose, mode } = props
  const isElectronEnv = !!window.octostream?.isElectron
  const isEmbedStream = !!stream && (stream.streamType === 'embed' || stream.streamType === 'iframe')
  // YouTube nunca en iframe: siempre por el extractor (NewPipe Android /
  // yt-dlp Electron). Cubre enlaces embed de cualquier procedencia —
  // incluido youtube-nocookie.com (el dominio "privacy" de YT).
  const isYouTubeEmbed = isEmbedStream && /(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(String(stream?.url || ''))
  const needsExtract = isYouTubeEmbed && (isAndroidNative() || isElectronEnv)
  const canResolve = (isElectronEnv && isEmbedStream && !!window.octostream?.embed?.resolve) || needsExtract
  // resolution: {for: stream, stream: resolvedStream|null} — keyed por el
  // stream de entrada así el estado se deriva sin setState síncrono.
  const [resolution, setResolution] = useState(null)
  const resolvedStream = resolution?.for === stream ? resolution.stream : null
  const resolving = canResolve && !(resolution && resolution.for === stream)
  const relayIdRef = useRef(null)
  // onClose llega inline desde los padres → referencia nueva cada render:
  // sin el ref el efecto de resolución se re-lanzaba en cada re-render.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // title cambia cuando selectedEpisode llega (Details) — en deps re-lanzaba
  // la cadena resolver→relay de hasta 15s en plena reproducción. Por ref.
  const titleRef = useRef(title)
  titleRef.current = title

  useEffect(() => {
    if (!canResolve) return undefined
    let cancelled = false
    const url = sanitizeUrl(stream.url)
    const referer = stream.referer || headerValue(stream.headers, 'Referer') || ''
    // Embeds con cuenta atrás pre-emisión (FCTV): esperar hasta kickoff+90min.
    const waitUntil = embedWaitUntilFor(stream)

    ;(async () => {
      // 0) YouTube por extractor — la única vía permitida para youtube.com.
      if (needsExtract) {
        try {
          const r = await resolveYouTubeStream(url)
          if (cancelled) return
          if (r?.url) {
            setResolution({ for: stream, stream: {
              ...stream, url: r.url,
              streamType: r.streamType || inferStreamType(r.url) || 'hls',
              subtitles: r.subtitles, headers: {},
            } })
            return
          }
        } catch { /* fallthrough */ }
        if (!cancelled) onCloseRef.current?.()
        return
      }
      // 1) Resolver headless — el equivalente del resolveEmbed de Android.
      // `_wvOnly` solo descarta la extracción estática; el resolver oculto sí
      // carga el embed real y puede capturar la media por red.
      let res = null
      try { res = await resolveEmbed(url, 15000, referer, waitUntil) } catch { /* fallthrough */ }
      if (cancelled) return
      // .torrent/magnet capturado en headless → stream torrent normal.
      if (res?.status === 'torrent' && res.url) {
        setResolution({ for: stream, stream: { ...stream, url: res.url, streamType: 'torrent' } })
        return
      }
      if (res?.status === 'resolved' && res.url && !stream._wvPlayback) {
        // URL extraída reproducible con headers — los del request real de la
        // página (Referer/Origin/UA/cookies) los exige el CDN firmado.
        const headers = { ...(res.requestHeaders || {}), ...(stream.headers || {}) }
        if (res.referer && !headers.Referer && !headers.referer) headers.Referer = res.referer
        if (res.cookies && !headers.Cookie && !headers.cookie) headers.Cookie = res.cookies
        setResolution({ for: stream, stream: {
          ...stream,
          url: res.url,
          streamType: res.streamType || inferStreamType(res.url) || 'hls',
          headers,
        } })
        return
      }
      // 2) Relay de origen — el m3u8 solo se sirve al documento del embed
      // (TLS/cookies del navegador). Solo con media URL ya resuelta.
      if (res?.status === 'resolved' && res.url) try {
        const r = await playRelay(res.url, res.referer || referer || url, titleRef.current || '', mode === 'live' ? 'live' : 'vod', waitUntil)
        if (cancelled) {
          if (r?.id) window.octostream?.embed?.relayStop?.({ id: r.id })?.catch?.(() => {})
          return
        }
        if (r?.status === 'playing' && r.url) {
          relayIdRef.current = r.id
          // URL loopback servida por el proxy local con la sesión del embed.
          // streamType del medio real, no hardcoded a hls — un mp4/mpd por
          // relay etiquetado hls rompía el player web si mpv no estaba.
          setResolution({ for: stream, stream: { ...stream, url: r.url, streamType: res.streamType || inferStreamType(res.url) || 'hls', headers: {} } })
          return
        }
      } catch { /* fallthrough */ }
      // Nunca abrir una ventana visible del proveedor. Sin URL directa ni
      // relay reproducible, la fuente queda sin resolver y VideoPlayerInner
      // la descarta en favor de otra alternativa.
      if (!cancelled) setResolution({ for: stream, stream: null })
    })()

    return () => {
      cancelled = true
      if (relayIdRef.current) {
        window.octostream?.embed?.relayStop?.({ id: relayIdRef.current })?.catch?.(() => {})
        relayIdRef.current = null
      }
      // El resolver oculto puede estar esperando una cuenta atrás pre-partido
      // durante horas: al salir/cambiar de fuente hay que destruir su ventana.
      window.octostream?.embed?.closeAll?.()?.catch?.(() => {})
    }
  }, [stream, canResolve, needsExtract, mode])

  if (canResolve && resolving && !resolvedStream) {
    return (
      <div className="fixed inset-0 z-[100] bg-black flex flex-col items-center justify-center gap-4">
        <LogoLoader size={80} />
        <p className="text-white text-sm text-center px-8">Resolviendo vídeo…</p>
        <button
          onClick={onClose}
          className="absolute top-4 right-4 btn-ghost p-2 rounded-lg"
          title="Cerrar"
        >
          <X size={24} />
        </button>
      </div>
    )
  }

  const effStream = resolvedStream || stream
  return <VideoPlayerInner {...props} stream={effStream} />
}
