// ExoPlayer wrapper for Android - uses the @octostream/exo-player Capacitor plugin.
// Handles HLS, DASH, and Widevine DRM natively without CORS issues.

import { ExoPlayer } from '@octostream/exo-player'
import { isAndroidNative, isElectron } from './platform.js'
import { sanitizeHttpUrl } from './sanitizeUrl.js'
import { initAiSubs, disposeAiSubs, maybeAutoSubs, setAiSubsPlaybackContext } from './aiSubs.js'
import { pushSubStyle } from './subStyle.js'
import { isWarpPlaneHeld } from './warpStatus.js'
import { getItemSync, setItemSync, removeItemSync } from './storage.js'

let stateListener = null
let zapListener = null
let episodeSelectListener = null
let seasonSelectListener = null

// ─── Reproductor nativo de escritorio (mpv por IPC, electron/mpv.cjs) ───────
// Misma superficie que el plugin ExoPlayer: playStream/switchChannel/pause/
// seek/stop + eventos 'position'/'ended'/'closed'/'zap' sobre los mismos
// listeners — VideoPlayer no distingue Android de Electron-mpv.
let mpvActive = false
let mpvEmbedded = false // mpv incrustado con --wid dentro de la ventana
let mpvEventSub = null
function ensureMpvEvents() {
  if (mpvEventSub || !isElectron() || !window.octostream?.player?.onEvent) return
  mpvEventSub = window.octostream.player.onEvent((ev) => {
    if (ev?.state === 'zap') { zapListener?.(ev); return }
    if (ev?.state === 'closed') { mpvActive = false; mpvEmbedded = false }
    if (stateListener) stateListener(ev)
  })
}
const mpvApi = () => (isElectron() && mpvActive ? window.octostream?.player : null)

/** mpv embebido en la ventana de la app (controles OSC + input reenviado). */
export function isMpvEmbedded() { return mpvActive && mpvEmbedded }

/** Empuja estado/menú al OSC de mpv embebido. */
export function mpvOscState(obj) { mpvApi()?.oscState?.(obj) }
export function mpvOscMenu(obj) { mpvApi()?.oscMenu?.(obj) }
export function mpvPip(on) { return window.octostream?.pipWindow?.(on) }
export function mpvMouse(x, y) { mpvApi()?.mouse?.(x, y) }
export function mpvClick(x, y) { mpvApi()?.click?.(x, y) }
export function mpvKey(name) { mpvApi()?.key?.(name) }

// The native Cast button delegates to the existing web Cast implementation.
let castRequestListener = null
// El menú nativo "Guardar marcador" delega en el almacén JS (perfilado).
let bookmarkRequestListener = null
// Acciones de YouTube mostradas dentro del player nativo (Ajustes → YouTube).
let youtubeActionListener = null

// Listen for playback state events from native ExoPlayer
if (isAndroidNative()) {
  initAiSubs()
  ExoPlayer.addListener('playbackState', (event) => {
    // 'position' llega cada 5s durante toda la reproducción — no loguearlo:
    // en Android cada console.log cruza el bridge a logcat (spam constante).
    if (event.state !== 'position') {
      // Los mensajes nativos pueden incluir URLs de media firmadas; no
      // volcarlos a logcat, conservar solo el estado.
      console.log('[ExoPlayer] State:', event.state)
    }
    // Al cerrar el player muere también el tap de audio IA y su sesión.
    if (event.state === 'closed') disposeAiSubs()
    if (stateListener) stateListener(event)
  })
  ExoPlayer.addListener('channelZap', (event) => {
    if (zapListener) zapListener(event)
  })
  ExoPlayer.addListener('episodeSelected', (event) => {
    if (episodeSelectListener) episodeSelectListener(event)
  })
  ExoPlayer.addListener('seasonSelected', (event) => {
    if (seasonSelectListener) seasonSelectListener(event)
  })
  ExoPlayer.addListener('castRequested', (event) => {
    console.info('[ExoPlayer] castRequested received', event?.title || '')
    if (castRequestListener) castRequestListener(event)
  })
  ExoPlayer.addListener('bookmarkRequested', (event) => {
    if (bookmarkRequestListener) bookmarkRequestListener(event)
  })
  ExoPlayer.addListener('youtubeActionRequested', (event) => {
    if (youtubeActionListener) youtubeActionListener(event)
  })
}

/**
 * Play a stream using native ExoPlayer on Android.
 * @param {Object} options - Stream options
 * @param {string} options.url - Stream URL
 * @param {string} options.streamType - 'hls', 'dash', or 'mp4'
 * @param {string} options.licenseUrl - Widevine license URL (for DASH DRM)
 * @param {Object} options.headers - HTTP headers to send with requests
 * @param {Object} options.drmHeaders - HTTP headers for the license request
 * @param {string} options.title - Title to display
 * @param {Function} onStateChange - Callback for state changes
 * @returns {Promise<Object>} - Resolves when playback starts
 */
export function setCastRequestListener(listener) {
  castRequestListener = listener
  return () => {
    if (castRequestListener === listener) castRequestListener = null
  }
}

export function setBookmarkRequestListener(listener) {
  bookmarkRequestListener = listener
  return () => {
    if (bookmarkRequestListener === listener) bookmarkRequestListener = null
  }
}

export async function playStream(options, onStateChange) {
  if (!isAndroidNative()) {
    // Electron → mpv nativo (ventana propia controlada por IPC). Si la sesión
    // sigue viva (zap por re-render de LiveTV) se hace switch en vez de abrir.
    const p = isElectron() ? window.octostream?.player : null
    if (!p) throw new Error('ExoPlayer only available on Android native')
    const safeUrl = sanitizeHttpUrl(options.url)
    if (!safeUrl) throw new Error('URL de stream no válida')
    stateListener = onStateChange
    if ('onZap' in options) zapListener = options.onZap || null
    // Panel de episodios inicial de la sesión (series) — setEpisodes lo
    // actualiza después al cambiar de temporada sin reabrir el player.
    mpvEpisodesState = options.episodes?.length
      ? { season: options.season || 0, episodes: options.episodes, episodeIndex: options.episodeIndex ?? -1 }
      : null
    ensureMpvEvents()
    const arg = {
      url: safeUrl,
      direct: options.direct === true,
      bypassVpn: options.bypassVpn === true,
      headers: options.headers || {},
      title: options.title || '',
      startSec: options.startTime || 0,
      subtitles: sanitizeSubtitles(options.subtitles),
      channels: options.channels || null,
      channelIndex: options.channelIndex ?? -1,
    }
    let r = mpvActive ? await p.switch(arg) : null
    if (r?.status !== 'playing') r = await p.open(arg)
    if (r?.status !== 'playing') {
      mpvActive = false
      mpvEmbedded = false
      throw new Error(r?.error || 'reproductor nativo no disponible')
    }
    mpvActive = true
    // `embedded` ausente en el resultado ≠ false: marcar embebido sin --wid
    // pintaba la UI sobre una ventana mpv suelta (OSD/controles muertos).
    mpvEmbedded = r.embedded === true
    pushSubStyle()
    return r
  }
  const url = sanitizeHttpUrl(options.url)
  if (!url) throw new Error('URL de stream no válida')
  stateListener = onStateChange
  // Solo pisar el zapListener cuando el caller trae la clave: los playStream
  // de "embed resuelto headless" no pasan onZap y no deben matar el que
  // asignó el efecto de setChannels.
  if ('onZap' in options) zapListener = options.onZap || null
  episodeSelectListener = options.onEpisodeSelect || null
  seasonSelectListener = options.onSeasonSelect || null
  youtubeActionListener = options.onYoutubeAction || null
  return ExoPlayer.play({
    url,
    streamType: options.streamType || 'hls',
    direct: options.direct === true,
    // El enlace se resolvió saliendo por una ruta concreta — si era WARP,
    // la URL quedó ligada a la IP del túnel ("expected ip …"): reproducirla
    // en directo la rompe con IP-mismatch, y al revés igual. La marca
    // correcta es la ruta del momento de RESOLUCIÓN (stream.warpBound lo
    // sella el plugin manager), no el estado fresco del túnel — si WARP
    // conectó entre resolver y play, un token de IP física salía por el
    // túnel (mismo bug que el HTTP 492 de atresmedia). Sin sello (streams
    // antiguos/en vivo), fallback al estado actual. Jamás con direct/
    // bypassVpn: esos streams van por la red física a propósito.
    warpBound: typeof options.warpBound === 'boolean'
      ? options.warpBound
      : (isWarpPlaneHeld() && options.direct !== true && options.bypassVpn !== true),
    bypassVpn: options.bypassVpn === true,
    // licenseUrl/logo/subtitles también viajaban sin sanear: un stream
    // malicioso podía empujar javascript:/file: a la capa nativa.
    licenseUrl: sanitizeHttpUrl(options.licenseUrl) || null,
    headers: options.headers || {},
    drmHeaders: options.drmHeaders || {},
    // ClearKey embebido (Widevine con claves conocidas — p.ej. teleonline
    // tvup): mapa KID→key en hex. El nativo construye la licencia local
    // (LocalMediaDrmCallback, sin servidor).
    clearKeys: sanitizeClearKeys(options.clearKeys),
    title: options.title || '',
    mode: options.mode || 'vod',
    startTime: options.startTime || 0,
    channels: options.channels || null,
    channelIndex: options.channelIndex ?? -1,
    epgNow: options.epgNow || null,
    epgNext: options.epgNext || null,
    epgStart: options.epgStart || 0,
    epgEnd: options.epgEnd || 0,
    logo: sanitizeHttpUrl(options.logo) || '',
    imdbId: options.imdbId || '',
    season: options.season || 0,
    episode: options.episode || 0,
    subtitles: sanitizeSubtitles(options.subtitles),
    episodes: options.episodes || null,
    episodeIndex: options.episodeIndex ?? -1,
    seasons: options.seasons || null,
    bookmarks: options.bookmarks || null,
    longBuffering: options.longBuffering === true,
    fastStart: options.fastStart === true,
    loadingText: options.loadingText || null,
    youtubeActions: options.youtubeActions || null,
  }).then(r => {
    pushSubStyle()
    // Registrar las pistas del proveedor para la petición manual "Subs IA".
    // El evento nativo no puede transportar el array; sin este contexto un
    // vídeo de YouTube con CC/autogenerados se transcribía por audio en vez
    // de traducir sus subtítulos reales.
    setAiSubsPlaybackContext(options)
    // Audio no-español → subtítulos en español automáticos (OpenSubtitles
    // → traducción → transcripción IA). El propio maybeAutoSubs decide.
    maybeAutoSubs(options)
    return r
  })
}

function desktopFilePicker(name) {
  if (typeof window === 'undefined') return null
  const fn = window.octostream?.[name]
  return typeof fn === 'function' ? fn : null
}

function normalizePickedFile(file) {
  if (!file) return null
  if (Array.isArray(file.files)) {
    return { ...file, files: file.files.map(normalizePickedFile).filter(f => f?.uri) }
  }
  const uri = file.uri || file.path || ''
  const fallbackName = String(file.path || uri || '').split(/[\\/]/).pop()
  return {
    ...file,
    uri,
    name: file.name || fallbackName || 'archivo',
    size: Number.isFinite(file.size) ? file.size : 0,
  }
}

/** Picker de vídeo local disponible (SAF en Android, diálogo nativo en Electron). */
export function canPickLocalVideo() {
  return isAndroidNative() || !!desktopFilePicker('pickVideoFile')
}

/** Picker de subtítulo local disponible. */
export function canPickLocalSubtitle() {
  return isAndroidNative() || !!desktopFilePicker('pickSubtitleFile')
}

/**
 * Abre el picker de documentos del sistema filtrado a vídeo.
 * Android: SAF (USB/OTG, SD y providers cloud), content:// persistible.
 * Electron: window.octostream.pickVideoFile() → {uri,path,name,size}|null.
 */
export async function pickLocalVideo() {
  if (isAndroidNative()) return ExoPlayer.pickVideo()
  const pick = desktopFilePicker('pickVideoFile')
  if (pick) return normalizePickedFile(await pick())
  throw new Error('Solo disponible en Android o la app de escritorio')
}

/** Picker para subtítulos externos (.srt/.vtt), SAF en Android e IPC en Electron. */
export async function pickLocalSubtitle() {
  if (isAndroidNative()) return ExoPlayer.pickSubtitle()
  const pick = desktopFilePicker('pickSubtitleFile')
  if (pick) return normalizePickedFile(await pick())
  throw new Error('Solo disponible en Android o la app de escritorio')
}

/**
 * Picker SAF de carpeta (árbol). Devuelve {uri} — el motor de descargas la
 * persiste con TorrentEngine.setDownloadDir (su activity-result propio no
 * devuelve resultado en algunos dispositivos; este sí está probado).
 */
export async function pickDownloadFolder() {
  if (!isAndroidNative()) throw new Error('Solo disponible en Android')
  return ExoPlayer.pickFolder()
}

/**
 * Reproduce un archivo local (content:// o file://) en el ExoPlayer nativo.
 * Salta la sanitización http(s): la URI solo procede del SAF picker.
 * Reanudación automática: guarda la posición por URI (evento 'position',
 * cada ~5s) y reanuda al volver a abrir el mismo archivo si startTime no
 * viene dado. Posición >95% de la duración = ya visto → empieza de cero.
 */
const localPosKey = (uri) => 'octostream_localpos_' + uri

export async function playLocalFile({ uri, path: filePath, title, startTime, subtitles }, onStateChange) {
  // En Electron el path de disco es lo que mpv consume mejor; la URI del
  // picker queda como identidad portable/fallback. En Android solo hay SAF uri.
  const playbackUri = filePath || uri
  const key = localPosKey(playbackUri)
  let resumeAt = startTime || 0
  if (!resumeAt) {
    try {
      const saved = JSON.parse(getItemSync(key) || 'null')
      if (saved?.position > 5 && (saved.duration <= 0 || saved.position < saved.duration * 0.95)) {
        resumeAt = saved.position
      }
    } catch { /* noop */ }
  }

  const wrappedListener = typeof onStateChange === 'function'
    ? (ev) => {
        if (ev?.state === 'position' && ev.position > 0) {
          try {
            setItemSync(key, JSON.stringify({
              position: ev.position / 1000, // ms → s (los eventos llegan en ms)
              duration: ev.duration / 1000,
              at: Date.now(),
            }))
          } catch { /* noop */ }
        } else if (ev?.state === 'ended') {
          // Terminó: borrar la posición para que la próxima vez empiece de cero.
          try { removeItemSync(key) } catch { /* noop */ }
        }
        onStateChange(ev)
      }
    : onStateChange

  if (!isAndroidNative()) {
    // Electron: las descargas offline se reproducen con mpv por ruta local —
    // misma reanudación de posición por URI/ruta que en Android.
    const p = isElectron() ? window.octostream?.player : null
    if (!p) throw new Error('Solo disponible en Android o la app de escritorio')
    stateListener = wrappedListener
    zapListener = null
    ensureMpvEvents()
    const desktopSubtitles = Array.isArray(subtitles)
      ? subtitles.map(s => (s?.path ? { ...s, url: s.path } : s))
      : subtitles
    const arg = {
      url: playbackUri,
      headers: {},
      title: title || '',
      startSec: resumeAt,
      subtitles: desktopSubtitles || null,
    }
    let r = mpvActive ? await p.switch(arg) : null
    if (r?.status !== 'playing') r = await p.open(arg)
    if (r?.status !== 'playing') {
      mpvActive = false
      mpvEmbedded = false
      throw new Error(r?.error || 'reproductor nativo no disponible')
    }
    mpvActive = true
    mpvEmbedded = r.embedded === true
    return r
  }

  stateListener = wrappedListener
  zapListener = null
  episodeSelectListener = null
  seasonSelectListener = null
  return ExoPlayer.play({
    url: uri,
    streamType: 'mp4',
    direct: true,
    localFile: true,
    title: title || '',
    mode: 'vod',
    startTime: resumeAt,
    subtitles: subtitles || null,
  })
}

/**
 * Switch the native player to a new live channel without closing the dialog.
 * Called after a 'channelZap' event once JS has resolved the new stream.
 */
export async function switchChannel(options) {
  if (!isAndroidNative()) {
    const p = mpvApi()
    if (!p) return
    const url = sanitizeHttpUrl(options.url)
    if (!url) return
    return p.switch({
      url,
      direct: options.direct === true,
      bypassVpn: options.bypassVpn === true,
      headers: options.headers || {},
      title: options.title || '',
      channelIndex: options.channelIndex ?? -1,
    })
  }
  const url = sanitizeHttpUrl(options.url)
  if (!url) return
  return ExoPlayer.switchChannel({
    url,
    streamType: options.streamType || 'hls',
    direct: options.direct === true,
    bypassVpn: options.bypassVpn === true,
    // Misma semántica que play(): el zap a una URL ligada al túnel debe
    // conservar la marca — sin ella el nativo no reforzaba la ruta.
    warpBound: typeof options.warpBound === 'boolean'
      ? options.warpBound
      : (isWarpPlaneHeld() && options.direct !== true && options.bypassVpn !== true),
    headers: options.headers || {},
    // DRM del stream zapeado — sin esto un canal dash+clearkey/widevine
    // fallaba siempre al zapear (el nativo construía el source sin licencia).
    licenseUrl: options.licenseUrl || null,
    clearKeys: options.clearKeys || null,
    drmHeaders: options.drmHeaders || null,
    title: options.title || '',
    channelIndex: options.channelIndex ?? -1,
    epgNow: options.epgNow || null,
    epgNext: options.epgNext || null,
    epgStart: options.epgStart || 0,
    epgEnd: options.epgEnd || 0,
  })
}

/**
 * Update the live channel list / EPG in the native player without reopening it.
 * Needed because channels may load asynchronously after playback starts
 * (e.g. Details → live route) and when the EPG catalog refreshes.
 */
export async function setChannels(options) {
  if (!isAndroidNative()) {
    mpvApi()?.setChannels({
      channels: options.channels || null,
      channelIndex: options.channelIndex ?? -1,
    })
    return
  }
  return ExoPlayer.setChannels({
    channels: options.channels || null,
    channelIndex: options.channelIndex ?? -1,
  })
}

// Panel de episodios en Electron/mpv: la lista la renderiza el menú del OSC
// vía VideoPlayer, pero el estado se conserva aquí (misma semántica que el
// panel nativo de Android) y se empuja al OSC para los indicadores.
let mpvEpisodesState = null
export function getMpvEpisodesState() { return mpvEpisodesState }

/**
 * Update the season episode list in the native player without reopening it.
 * Powers the "episodes" side panel (episode zapping for series) and answers
 * 'seasonSelected' — `season` tells the panel which chip the list belongs to.
 */
export async function setEpisodes(options) {
  if (!isAndroidNative()) {
    mpvEpisodesState = {
      season: options.season || 0,
      episodes: options.episodes || null,
      episodeIndex: options.episodeIndex ?? -1,
    }
    // Merge parcial de estado al OSC embebido: el menú de episodios lo
    // construye el renderer, pero el OSC necesita saber que hay episodios,
    // a qué temporada pertenece la lista y cuál suena.
    mpvApi()?.oscState?.({
      hasEps: !!(options.episodes?.length > 1),
      epSeason: options.season || 0,
      epIndex: options.episodeIndex ?? -1,
      epCount: options.episodes?.length || 0,
    })
    return
  }
  return ExoPlayer.setEpisodes({
    episodes: options.episodes || null,
    episodeIndex: options.episodeIndex ?? -1,
    season: options.season || 0,
  })
}

/**
 * Update the native loading overlay text (e.g. live torrent progress pushed
 * from the TorrentEngine progress events).
 */
export async function setLoadingText(text) {
  if (!isAndroidNative()) {
    // mpv: texto en pantalla (OSD) — el progreso del torrent se ve igual.
    if (text) mpvApi()?.showText(text)
    return
  }
  try { await ExoPlayer.setLoadingText({ text: text || '' }) } catch { /* noop */ }
}

export async function setNextEpisode(options) {
  if (!isAndroidNative()) {
    // Electron/mpv: el popup de siguiente episodio lo dibuja el OSC con
    // estos datos (panel persistente al final del episodio + confirmación
    // del botón nextep). Título vacío = ocultar, igual que en Android.
    mpvApi()?.oscState?.({
      hasNext: !!options.title,
      nextTitle: options.title || '',
      nextSeries: options.seriesName || '',
      nextSeason: options.season || 0,
      nextEpisode: options.episode || 0,
      nextAuto: options.autoPlay === true,
    })
    return
  }
  return ExoPlayer.setNextEpisode({
    title: options.title || '',
    seriesName: options.seriesName || '',
    season: options.season || 0,
    episode: options.episode || 0,
    poster: options.poster || '',
    autoPlay: options.autoPlay !== false,
  })
}

export async function pausePlayback() {
  if (!isAndroidNative()) { mpvApi()?.pause(); return }
  return ExoPlayer.pause()
}

export async function resumePlayback() {
  if (!isAndroidNative()) { mpvApi()?.resume(); return }
  return ExoPlayer.resume()
}

export async function stopPlayback() {
  if (!isAndroidNative()) {
    // En Electron cierra las ventanas/relays de embed que quedaran abiertos
    // y la sesión mpv nativa si estaba activa.
    if (isElectron()) {
      stateListener = null
      zapListener = null
      episodeSelectListener = null
      seasonSelectListener = null
      mpvEpisodesState = null
      window.octostream?.embed?.closeAll?.().catch?.(() => {})
      // player:stop traga el evento closed hacia el renderer (el listener ya
      // se anuló para evitar reentrada). La ventana PiP/always-on-top es
      // estado de la reproducción y debe restaurarse aquí o queda huérfana.
      try {
        const pip = await window.octostream?.isPipActive?.()
        if (pip?.active) await window.octostream?.pipWindow?.(false)
      } catch { /* restauración best-effort */ }
      if (mpvActive) {
        mpvActive = false
        window.octostream?.player?.stop?.().catch?.(() => {})
      }
    }
    return
  }
  stateListener = null
  zapListener = null
  episodeSelectListener = null
  seasonSelectListener = null
  return ExoPlayer.stop()
}

/** Indica si hay un mini-player PiP reproduciendo. */
export async function isPipActive() {
  if (!isAndroidNative()) {
    // Electron expone el PiP del reproductor de escritorio por IPC cuando el
    // preload lo soporta; sin bridge la respuesta honesta es "no activo".
    const query = typeof window !== 'undefined'
      ? window.octostream?.isPipActive
      : null
    if (typeof query !== 'function') return false
    try {
      const r = await query()
      return r?.active === true
    } catch {
      return false
    }
  }
  try {
    const r = await ExoPlayer.isPipActive()
    return r?.active === true
  } catch {
    return false
  }
}

/**
 * ¿Hay UI nativa viva (player, PiP, embed, resolver/carga)? El watchdog de
 * VideoPlayer la sondea mientras el WebView está oculto: si el player nativo
 * muere sin emitir 'closed' (p.ej. excepción en el hilo de UI), la app queda
 * en pantalla negra permanente — con esto se detecta y se restaura.
 * Fuera de Android siempre true (mpv va por otros canales de eventos).
 */
export async function isPlayerActive() {
  if (!isAndroidNative()) return true
  try {
    const r = await ExoPlayer.isActive()
    return r?.active === true
  } catch {
    return false
  }
}

// ClearKeys: solo mapa KID→key hex de 32 chars (16 bytes) — nada de
// estructuras arbitrarias hacia la capa nativa.
function sanitizeClearKeys(keys) {
  if (!keys || typeof keys !== 'object') return null
  const out = {}
  for (const [kid, k] of Object.entries(keys)) {
    if (/^[0-9a-fA-F]{32}$/.test(kid) && /^[0-9a-fA-F]{32}$/.test(k)) out[kid.toLowerCase()] = k.toLowerCase()
  }
  return Object.keys(out).length ? out : null
}

// Subtítulos externos: solo entradas con URL http(s) — el nativo hace
// fetch de lo que le llegue sin validación de esquema.
function sanitizeSubtitles(subs) {
  if (!Array.isArray(subs)) return subs || null
  const out = subs.filter(s => s && sanitizeHttpUrl(s.url || s.uri || ''))
  return out.length ? out : null
}

/**
 * Mensaje OSD efímero sobre el player nativo. En Android usa el OSD de
 * ExoPlayer; en Electron/mpv el plugin web de ExoPlayer es un stub (no-op),
 * así que el texto va por IPC a mpv (show-text). Fuera de ambos, no-op.
 */
export async function osdMessage(text) {
  const msg = String(text || '')
  if (!msg) return
  if (!isAndroidNative()) {
    if (isElectron() && mpvActive) window.octostream?.player?.showText?.(msg)
    return
  }
  try { await ExoPlayer.osdMessage({ text: msg }) } catch { /* noop */ }
}

export async function seekTo(positionSec) {
  if (!isAndroidNative()) {
    if (Number.isFinite(positionSec)) mpvApi()?.seek(positionSec)
    return
  }
  // NaN/undefined llegaba crudo al nativo (seek a posición indefinida).
  if (!Number.isFinite(positionSec)) return
  return ExoPlayer.seekTo({ position: positionSec })
}

export async function setPlaybackRate(rate) {
  if (!isAndroidNative()) { mpvApi()?.setRate(rate); return }
  return ExoPlayer.setPlaybackRate({ rate })
}

export function isExoPlayerAvailable() {
  return isAndroidNative()
}

/**
 * ¿Hay reproductor nativo (mpv) usable en escritorio? Async porque la
 * detección del binario vive en el proceso principal. VideoPlayer la usa
 * para elegir entre mpv y el player web — con DRM Widevine siempre web.
 */
export async function isDesktopPlayerAvailable() {
  const p = isElectron() ? window.octostream?.player : null
  if (!p) return false
  try { return (await p.status())?.available === true } catch { return false }
}

/**
 * Compatibilidad del API antigua de embeds visibles. La reproducción visible
 * del proveedor está deshabilitada: esta función falla siempre y las fuentes
 * deben usar resolveEmbed/playRelay ocultos o descartarse.
 * @returns {Promise<{status: string, message?: string}>}
 */
export async function playEmbed() {
  // Política estricta: nunca se abre el player visible del proveedor. Las
  // fuentes embed pasan por resolveEmbed/playRelay ocultos o se descartan.
  return { status: 'failed', message: 'visible embed playback disabled' }
}

// Asigna el callback global de playbackState sin abrir el player — lo usa el
// flujo de embeds, donde ExoPlayer lo abre el propio nativo tras resolver.
export function setPlaybackStateListener(cb) {
  stateListener = cb || null
}

// Ídem para el zap de canales: la lista llega por setChannels y el OSD nativo
// emite channelZap aunque la reproducción la hubiera abierto el nativo por
// dentro (playRelay o playStream tras resolver embed —
// rutas que nunca reciben options.onZap).
export function setZapListener(cb) {
  zapListener = cb || null
}

/**
 * Resolve an embed invisibly on Android (lightweight FlareSolverr-style).
 * A hidden WebView runs the provider's JS challenge (Cloudflare/captcha),
 * auto-plays the video and intercepts the direct media URL from network
 * requests. Falls back to 'failed' if the challenge needs user interaction.
 * @param {string} url - Embed URL to resolve
 * @param {number} [timeout] - Timeout in ms (min 5000, default 20000)
 * @returns {Promise<{status: 'resolved'|'failed'|'busy'|'captcha'|'cancelled', url?: string, streamType?: string, referer?: string, cookies?: string}>}
 */
export async function resolveEmbed(url, timeout = 20000, referer = '', waitUntil = 0) {
  if (!isAndroidNative()) {
    // Electron: resolver headless con BrowserWindow oculta (electron/embed.cjs)
    // — ejecuta el challenge JS, auto-reproduce y captura la media URL por red.
    if (isElectron() && window.octostream?.embed?.resolve) {
      const safeUrl = sanitizeHttpUrl(url)
      if (!safeUrl) return { status: 'failed' }
      const safeRef = referer ? sanitizeHttpUrl(referer) : null
      try {
        // waitUntil: cuenta atrás pre-partido — sin él el deadline quedaba
        // en 15s y los embeds FCTV se descartaban antes de la cuenta atrás.
        return await window.octostream.embed.resolve({ url: safeUrl, timeout, referer: safeRef || undefined, waitUntil: waitUntil || undefined })
      } catch {
        return { status: 'failed' }
      }
    }
    return { status: 'failed' }
  }
  const safeUrl = sanitizeHttpUrl(url)
  if (!safeUrl) return { status: 'failed' }
  const safeRef = referer ? sanitizeHttpUrl(referer) : null
  try {
    return await ExoPlayer.resolveEmbed({ url: safeUrl, timeout, referer: safeRef || undefined, waitUntil: waitUntil || undefined })
  } catch {
    return { status: 'failed' }
  }
}

/** Cancela el resolver oculto en curso sin detener la reproducción activa. */
export async function cancelEmbedResolve() {
  if (!isAndroidNative()) return
  try { await ExoPlayer.cancelResolveEmbed() } catch { /* no resolver activo */ }
}

/**
 * Reproduce en ExoPlayer una media URL resuelta de un embed cuyo CDN solo la
 * sirve al propio documento del proveedor (p.ej. tiestep/DLive). El nativo
 * levanta un relay local: un WebView oculto cargado en el origen del embed
 * hace los fetch() reales y los sirve a ExoPlayer vía http://127.0.0.1.
 * @param {string} url - Media URL resuelta (m3u8)
 * @param {string} referer - URL/origen del documento del embed
 * @param {string} title - Título para el player
 * @param {string} mode - 'live' | 'vod'
 * @returns {Promise<{status: 'playing'|'failed'}>}
 */
export async function playRelay(url, referer = '', title = '', mode = 'live', waitUntil = 0) {
  if (!isAndroidNative()) {
    // Electron: relay de origen (electron/embed.cjs) — devuelve la URL
    // loopback /embed-relay que el player web reproduce directamente
    // (en Android la reproduce el propio ExoPlayer nativo).
    if (isElectron() && window.octostream?.embed?.relay) {
      const safeUrl = sanitizeHttpUrl(url)
      if (!safeUrl) return { status: 'failed' }
      const safeRef = referer ? sanitizeHttpUrl(referer) : null
      try {
        // waitUntil estira el TTL del relay hasta kickoff+5min — antes era
        // código muerto en embed.cjs porque nadie lo enviaba.
        return await window.octostream.embed.relay({ url: safeUrl, referer: safeRef || undefined, mode, waitUntil: waitUntil || undefined })
      } catch {
        return { status: 'failed' }
      }
    }
    return { status: 'failed' }
  }
  const safeUrl = sanitizeHttpUrl(url)
  if (!safeUrl) return { status: 'failed' }
  const safeRef = referer ? sanitizeHttpUrl(referer) : null
  try {
    return await ExoPlayer.playRelay({ url: safeUrl, referer: safeRef || undefined, title, mode })
  } catch {
    return { status: 'failed' }
  }
}

/**
 * Abre la pantalla de "Proyección inalámbrica" de Android (Miracast).
 * No se puede conectar Miracast programáticamente — el sistema tiene una
 * pantalla propia donde el usuario elige el receptor.
 */
export async function openMiracast() {
  if (!isAndroidNative()) return null
  try {
    return await ExoPlayer.openMiracast()
  } catch {
    return null
  }
}

/**
 * Busca una TV DLNA en la red local y le envía la URL del stream.
 * Devuelve { sent, device } — sent=false si no se encontró ninguna TV.
 */
export async function openDlna(url, title) {
  // La URL va por SOAP/AVTransport a una TV de la LAN — solo http(s), un
  // data:/file: podía llegar a la tele o a un dispositivo ajeno.
  const safe = sanitizeHttpUrl(url)
  if (!safe) return { sent: false }
  url = safe
  // Electron: SSDP + AVTransport en electron/dlna.cjs — misma superficie.
  if (isElectron()) {
    try {
      return await window.octostream?.cast?.dlna?.({ url, title: title || 'OctoStream' }) || { sent: false }
    } catch {
      return { sent: false }
    }
  }
  if (!isAndroidNative()) return { sent: false }
  try {
    return await ExoPlayer.openDlna({ url, title: title || 'OctoStream' })
  } catch {
    return { sent: false }
  }
}
