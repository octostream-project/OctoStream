import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { useLocation } from 'react-router-dom'
import { Search, Youtube, Clock, Eye, X, History, Filter, ArrowUpDown, Heart, ListMusic, Play, Trash2, Plus, Check, Bookmark, Download, Music, Film } from 'lucide-react'
import VideoPlayer from '../components/VideoPlayer.jsx'
import Modal from '../components/ui/Modal.jsx'
import LazyImage from '../components/LazyImage.jsx'
import { searchYouTubeFull, resolveYouTubeStream, resolveYouTubeDownload, prefetchYouTubeStream, suggestYouTube, dedupeYouTubeItems, getChannelInfo, youtubeVideoId } from '../utils/youtube.js'
import { enqueueDownload } from '../utils/downloadQueue.js'
import { getTorrentEngine } from '../utils/torrentEngine.js'
import { toast } from '../components/ui/Toast.jsx'
import { isAndroidNative, isAndroidTv, isElectron } from '../utils/platform.js'
import { useStore } from '../store/useStore.js'
import OctoLoader from '../components/OctoLoader.jsx'
import LogoLoader from '../components/LogoLoader.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import { ExoPlayer } from '@octostream/exo-player'

function formatDuration(seconds) {
  if (!seconds || seconds < 0) return 'LIVE'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatViews(views) {
  if (!views || views < 0) return ''
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M vistas`
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K vistas`
  return `${views} vistas`
}

// Duration filters (YouTube-style)// Duration filters (YouTube-style)
const DURATION_FILTERS = [
  { id: 'all', label: 'Todos', test: () => true },
  { id: 'short', label: '< 4 min', test: (d) => d > 0 && d < 240 },
  { id: 'long', label: '> 20 min', test: (d) => d > 0 && d >= 1200 },
]

// Sort options
const SORT_OPTIONS = [
  { id: 'relevance', label: 'Relevancia', sort: (a, b) => 0 },
  { id: 'views', label: 'Más vistos', sort: (a, b) => (b.views || 0) - (a.views || 0) },
  { id: 'views_asc', label: 'Menos vistos', sort: (a, b) => (a.views || 0) - (b.views || 0) },
  { id: 'duration', label: 'Más largos', sort: (a, b) => (b.duration || 0) - (a.duration || 0) },
  { id: 'duration_asc', label: 'Más cortos', sort: (a, b) => (a.duration || 0) - (b.duration || 0) },
]

export default function YouTube() {
  const location = useLocation()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [nextPage, setNextPage] = useState(null)
  const [page, setPage] = useState(1)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [playing, setPlaying] = useState(null)
  const [resolving, setResolving] = useState(null)
  const [channel, setChannel] = useState(null) // vista de canal: {name, url, avatarUrl, bannerUrl}
  const [suggestions, setSuggestions] = useState([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const suggestionsRef = useRef(null)
  const [durationFilter, setDurationFilter] = useState('all')
  const [sortBy, setSortBy] = useState('relevance')
  const [showFilters, setShowFilters] = useState(false)
  const suppressSuggestionsRef = useRef(false)
  const abortRef = useRef(null)
  // La query que GENERÓ el nextPage actual: "Cargar más" debe usarla aunque
  // el usuario haya editado el cuadro después (sin submit).
  const searchedQueryRef = useRef('')
  const suggestTimerRef = useRef(null)
  const suggestSeqRef = useRef(0)
  const playBusyRef = useRef(false)
  // Pulsación larga sobre "+" → abrir el selector de playlist sin añadir.
  // lpSuppressRef se consume en tapPlaylist para tragar el click que el
  // navegador dispara al soltar tras la pulsación larga.
  const plPressTimerRef = useRef(null)
  const plSuppressRef = useRef(false)
  const openPlPicker = (item) => {
    plSuppressRef.current = true
    setPlModal({ mode: 'add', item })
  }
  const startPlLongPress = (item) => {
    plSuppressRef.current = false
    if (plPressTimerRef.current) clearTimeout(plPressTimerRef.current)
    plPressTimerRef.current = setTimeout(() => { plPressTimerRef.current = null; openPlPicker(item) }, 550)
  }
  const cancelPlLongPress = () => {
    if (plPressTimerRef.current) { clearTimeout(plPressTimerRef.current); plPressTimerRef.current = null }
  }
  // Playlists: vista abierta (id), modal añadir/gestionar y cola de
  // reproducción continua (auto-siguiente vía onEnded del player).
  const [playlistViewId, setPlaylistViewId] = useState(null)
  const [plModal, setPlModal] = useState(null) // {mode:'add', item} | {mode:'manage'}
  const [dlModal, setDlModal] = useState(null) // {item} — elegir vídeo o solo audio
  const [dlBusy, setDlBusy] = useState(false)  // resolviendo streams para descarga
  const dlBusyRef = useRef(false)              // guarda síncrona ante doble OK del mando
  // Playlist destino del "+" de un toque: la última usada (o la primera).
  const [plTarget, setPlTarget] = useState(null)
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [queue, setQueue] = useState(null) // {items, index, name} — la ref marca el índice real en curso
  const queueRef = useRef(null)

  const addToHistory = useStore(s => s.addToHistory)
  const watchHistory = useStore(s => s.watchHistory)
  const favorites = useStore(s => s.favorites)
  const toggleFavorite = useStore(s => s.toggleFavorite)
  const watchlist = useStore(s => s.watchlist)
  const toggleWatchlist = useStore(s => s.toggleWatchlist)
  const youtubeSearchHistory = useStore(s => s.youtubeSearchHistory)
  const addYoutubeSearch = useStore(s => s.addYoutubeSearch)
  const removeYoutubeSearch = useStore(s => s.removeYoutubeSearch)
  const clearYoutubeSearchHistory = useStore(s => s.clearYoutubeSearchHistory)
  const youtubePlaylists = useStore(s => s.youtubePlaylists)
  const createYoutubePlaylist = useStore(s => s.createYoutubePlaylist)
  const deleteYoutubePlaylist = useStore(s => s.deleteYoutubePlaylist)
  const addToYoutubePlaylist = useStore(s => s.addToYoutubePlaylist)
  const removeFromYoutubePlaylist = useStore(s => s.removeFromYoutubePlaylist)

  // Hidratación diferida de las historias de búsqueda (se cargan lazy, no en arranque)
  useEffect(() => {
    useStore.getState().ensureYoutubeHistory()
  }, [])

  // Index watch history by id so lookups inside render maps are O(1)
  const ytHistoryMap = useMemo(() => {
    const m = new Map()
    for (const h of watchHistory) {
      if (h.type === 'youtube') m.set(h.id, h)
    }
    return m
  }, [watchHistory])

  // Lookup O(1) de favoritos por "type:id" (vídeo yt:id, canal ytchannel:url)
  const favIds = useMemo(() => {
    const s = new Set()
    for (const f of favorites) s.add(`${f.type}:${f.id}`)
    return s
  }, [favorites])

  // Ídem para la watchlist ("Mi lista") — los vídeos YT son contenido
  // finito y sí entran en Pendientes/Finalizadas.
  const listIds = useMemo(() => {
    const s = new Set()
    for (const w of watchlist) s.add(`${w.type}:${w.id}`)
    return s
  }, [watchlist])

  // Debounced suggestions
  useEffect(() => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current)
    // Invalida cualquier fetch de sugerencias en vuelo al teclear.
    const seq = ++suggestSeqRef.current
    const q = query.trim()
    if (q.length < 2 || suppressSuggestionsRef.current) {
      setSuggestions([])
      setShowSuggestions(false)
      suppressSuggestionsRef.current = false
      return
    }
    suggestTimerRef.current = setTimeout(async () => {
      const sugg = await suggestYouTube(q)
      // Respuesta tardía de una query vieja: no pisar la lista actual.
      if (seq !== suggestSeqRef.current) return
      if (sugg && sugg.length > 0) {
        setSuggestions(sugg)
        setShowSuggestions(true)
      } else {
        setSuggestions([])
        setShowSuggestions(false)
      }
    }, 300)
    return () => { if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current) }
  }, [query])

  // Normaliza cualquier referencia de canal a una URL que getChannel acepte.
  const channelUrl = (ref) => {
    if (!ref || typeof ref !== 'string') return null
    if (ref.startsWith('http')) return ref
    if (ref.startsWith('@')) return `https://www.youtube.com/${ref}`
    if (ref.startsWith('UC')) return `https://www.youtube.com/channel/${ref}`
    return null
  }

  // Carga la vista de un canal (cabecera + vídeos de su pestaña principal).
  const loadChannel = useCallback(async (fav) => {
    const url = channelUrl(fav?.url)
    if (!url) {
      setQuery(fav?.name || '')
      return
    }
    if (abortRef.current) abortRef.current.aborted = true
    const abort = { aborted: false }
    abortRef.current = abort
    setLoading(true)
    setError(null)
    setResults([])
    setNextPage(null)
    setPage(1)
    setChannel(null)
    try {
      const info = await getChannelInfo(url)
      if (abort.aborted) return
      if (info) {
        setChannel({ name: info.name || fav?.name || '', url, avatarUrl: info.avatarUrl || '' })
        setResults(dedupeYouTubeItems(info.items || []))
        if (!info.items?.length) setError('El canal no tiene vídeos')
      } else {
        setError('No se pudo cargar el canal')
      }
    } finally {
      if (!abort.aborted) setLoading(false)
    }
  }, [])

  // Canal favorito abierto desde Favoritos (o desde una tarjeta de resultado).
  // Diferido un tick como el efecto de "Continuar viendo" — loadChannel hace
  // setState y no debe correr síncrono dentro del efecto.
  useEffect(() => {
    const favChannel = location.state?.channel
    if (!favChannel || favChannel.type !== 'youtube_channel') return
    const timer = setTimeout(() => {
      loadChannel(favChannel.url ? favChannel : { ...favChannel, url: favChannel.id?.startsWith('ytchannel:') ? favChannel.id.slice(10) : null })
      window.history.replaceState({}, document.title)
    }, 0)
    return () => clearTimeout(timer)
  }, [location.state, loadChannel])

  // Prefetch de la resolución al mantener el foco en una tarjeta (~400ms):
  // para cuando el usuario pulsa OK el stream ya está en caché y el vídeo
  // arranca sin esperar el resolve de NewPipe.
  const prefetchTimerRef = useRef(null)
  const handleCardFocus = useCallback((url) => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current)
    prefetchTimerRef.current = setTimeout(() => prefetchYouTubeStream(url), 400)
  }, [])
  // El timer de prefetch sobrevivía al desmontar y disparaba una resolución
  // NewPipe ya innecesaria. Ídem los fetches en vuelo: abortarlos.
  useEffect(() => () => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current)
    if (abortRef.current) abortRef.current.aborted = true
  }, [])

  // Ref to handlePlayVideo (defined later) for the "Continuar viendo" effect
  const handlePlayVideoRef = useRef(null)

  // Play video from "Continuar viendo" (location.state.video)
  useEffect(() => {
    const video = location.state?.video
    if (!video?.url) return

    // La navegación puede ocurrir antes de que la referencia al handler se
    // haya asignado durante el primer render. Diferirlo un tick evita que el
    // elemento de Continuar viendo se pierda silenciosamente.
    const timer = setTimeout(() => {
      const play = handlePlayVideoRef.current
      if (play) {
        play({
          ...video,
          url: String(video.url).trim(),
          name: video.name || 'YouTube',
        })
        window.history.replaceState({}, document.title)
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [location.state])

  const handleSearch = useCallback(async (e, searchQuery) => {
    e?.preventDefault()
    const q = (searchQuery || query).trim()
    if (!q) return
    setShowSuggestions(false)
    setSuggestions([])
    suppressSuggestionsRef.current = true
    setQuery(q)
    addYoutubeSearch(q)

    if (abortRef.current) abortRef.current.aborted = true
    const abort = { aborted: false }
    abortRef.current = abort

    setLoading(true)
    setError(null)
    setResults([])
    setNextPage(null)
    setPage(1)
    setChannel(null)
    searchedQueryRef.current = q

    try {
      const res = await searchYouTubeFull(q)
      if (abort.aborted) return
      if (res === null) {
        setError('YouTube search is only available on Android')
      } else if (res.error) {
        setError(`Error en la búsqueda: ${res.error}`)
      } else if (res.items.length === 0) {
        setError('No se encontraron resultados')
      } else {
        setResults(dedupeYouTubeItems(res.items))
        setNextPage(res.nextPage)
      }
    } catch (e) {
      if (!abort.aborted) setError(`Error: ${e?.message || 'desconocido'}`)
    } finally {
      if (!abort.aborted) setLoading(false)
    }
  }, [query, addYoutubeSearch])

  // Load the next page of results (appends to the current list)
  const loadMoreRef = useRef(false)
  const handleLoadMore = useCallback(async () => {
    // loadingMore (state) llega tarde un tick: el ref corta el doble-disparo.
    if (!nextPage || loadingMore || loading || loadMoreRef.current) return
    const q = searchedQueryRef.current
    if (!q) return

    loadMoreRef.current = true
    // Token del fetch en curso: si una búsqueda/canal nuevo arranca mientras
    // el bucle de continuaciones sigue en vuelo, este load-more es stale —
    // debe soltar sin tocar state (antes appendaba resultados de la query
    // vieja a la lista de la nueva).
    const abort = abortRef.current
    setLoadingMore(true)
    try {
      // YouTube a veces devuelve continuaciones vacías o solo con items
      // no-vídeo (shelves, canales) que el extractor filtra → items=0.
      // Se consumen hasta 4 continuaciones seguidas antes de rendirse;
      // sin el bucle un solo salto vacío dejaba el botón sin efecto.
      let np = nextPage
      for (let hop = 0; hop < 4 && np; hop++) {
        const res = await searchYouTubeFull(q, np)
        if (abort?.aborted) return
        if (res === null || res.error) {
          // Fallo del plugin/extractor: conservar nextPage para poder reintentar.
          setError(`No se pudo cargar la página ${page + 1}${res?.error ? `: ${res.error}` : ''}`)
          return
        }
        if (res.items.length > 0) {
          setError(null)
          setResults(prev => dedupeYouTubeItems([...prev, ...res.items]))
          setNextPage(res.nextPage)
          setPage(p => p + 1)
          return
        }
        np = res.nextPage
      }
      // Continuaciones agotadas o todas vacías
      setNextPage(np)
      if (!np) setError(null)
    } finally {
      loadMoreRef.current = false
      setLoadingMore(false)
    }
  }, [nextPage, loadingMore, loading, page])

  const handlePlayVideo = async (item) => {
    // Doble click/OK sobre la misma tarjeta disparaba dos resoluciones y el
    // último setPlaying ganaba — guard de una resolución en vuelo.
    if (playBusyRef.current) return
    playBusyRef.current = true
    setResolving(item.url)
    try {
      const stream = await resolveYouTubeStream(item.url)
      if (stream) {
        const videoId = `yt:${youtubeVideoId(item.url) || item.url}`
        const historyItem = ytHistoryMap.get(videoId)
        const savedTime = Number(item.currentTime || historyItem?.currentTime || 0)
        const startTime = savedTime > 5 ? savedTime : 0
        console.log('[YouTube] Resume check:', videoId, 'currentTime:', historyItem?.currentTime, 'startTime:', startTime)

        addToHistory({
          id: videoId,
          type: 'youtube',
          name: item.name,
          poster: item.thumbnailUrl,
        })

        setPlaying({
          url: stream.url,
          streamType: stream.streamType || 'mp4',
          title: item.name,
          startTime,
          subtitles: stream.subtitles || [],
          direct: stream.direct === true,
          fastStart: true,
          // Si la URL firmada caduca (p.ej. servida desde la caché de
          // resoluciones), el player re-resuelve el watch URL una vez.
          _refreshUrl: async () => {
            const fresh = await resolveYouTubeStream(item.url, { force: true })
            return fresh?.url || null
          },
          meta: { id: videoId, type: 'youtube', name: item.name },
          // Datos mínimos para ejecutar desde el player nativo las acciones
          // que antes eran iconos superpuestos en la tarjeta.
          _youtubeItem: { ...item },
          youtubeActions: {
            favorite: favIds.has(`youtube:${videoId}`),
            watchlist: listIds.has(`youtube:${videoId}`),
            download: true,
            playlists: youtubePlaylists.map(pl => ({
              id: pl.id,
              name: pl.name,
              contains: pl.items.some(i => i.url === item.url),
            })),
          },
        })
      } else {
        setError('No se pudo resolver el vídeo de YouTube')
      }
    } catch (e) {
      setError(`Error al resolver: ${e?.message || 'desconocido'}`)
    } finally {
      playBusyRef.current = false
      setResolving(null)
    }
  }
  useEffect(() => {
    handlePlayVideoRef.current = handlePlayVideo
  })

  // Playlist abierta: se deriva del store para que añadir/quitar vídeos se
  // refleje en caliente (la copia persistida es la fuente de verdad).
  const playlistView = playlistViewId ? youtubePlaylists.find(p => p.id === playlistViewId) : null

  // Cola de playlist: al terminar un vídeo, resolve+play del siguiente con
  // el mismo camino que un click de tarjeta (historial, resume, refresh).
  const playQueueItem = useCallback(async (items, index, name) => {
    queueRef.current = { items, index }
    setQueue({ items, index, name })
    await handlePlayVideoRef.current?.(items[index])
  }, [])

  const advanceQueue = useCallback(() => {
    const q = queueRef.current
    if (!q || q.index + 1 >= q.items.length) {
      queueRef.current = null
      setQueue(null)
      setPlaying(null)
      return
    }
    playQueueItem(q.items, q.index + 1, queue?.name)
  }, [queue, playQueueItem])

  const clearQueue = useCallback(() => { queueRef.current = null; setQueue(null) }, [])

  // Con ExoPlayer al frente el WebView (y sus toasts) queda oculto. Las
  // acciones lanzadas desde el player confirman con un Toast nativo sobre el
  // diálogo; fuera de reproducción se mantiene el toast habitual de la app.
  const notifyUser = useCallback((type, message) => {
    if (isAndroidNative() && playing) {
      ExoPlayer.osdMessage({ text: message }).catch(() => {})
      return
    }
    if (type === 'error') toast.error(message)
    else toast.success(message)
  }, [playing])

  // Descarga (vídeo mp4 progresivo o solo audio m4a): se resuelve al pulsar
  // para fallar rápido con toast; el job re-resuelve en cada start/retry —
  // las URLs de googlevideo caducan ~6h y el descriptor persistido guarda
  // solo la watch URL + flag audioOnly (nunca la firmada).
  const queueYoutubeDownload = async (item, audioOnly, maxHeight = 1080) => {
    if (dlBusyRef.current) return false
    dlBusyRef.current = true
    setDlBusy(true)
    try {
      const engine = await getTorrentEngine()
      if (!engine?.downloadHttp) {
        notifyUser('error', 'Descargas no disponibles en esta plataforma')
        return false
      }
      const resolved = await resolveYouTubeDownload(item.url, { audioOnly, maxHeight })
      if (!resolved?.url) {
        notifyUser('error', 'No se pudieron obtener los streams del vídeo')
        return false
      }
      let fresh = resolved
      const startFn = async downloadEngine => {
        if (!fresh) fresh = await resolveYouTubeDownload(item.url, { audioOnly, maxHeight })
        if (!fresh?.url) throw new Error('No se pudieron obtener los streams del vídeo')
        const r = fresh
        fresh = null
        return downloadEngine.downloadHttp({ url: r.url, audioUrl: r.audioUrl, name: r.name, direct: r.direct })
      }
      enqueueDownload({
        name: resolved.name,
        kind: 'http',
        persist: { kind: 'youtube', url: item.url, audioOnly, maxHeight: audioOnly ? undefined : maxHeight },
        start: startFn,
      })
      setDlModal(null)
      notifyUser('success', audioOnly ? 'Audio añadido a la cola de descargas' : 'Vídeo añadido a la cola de descargas')
      return true
    } catch (e) {
      notifyUser('error', `Error al descargar: ${e?.message || 'fallo desconocido'}`)
      return false
    } finally {
      dlBusyRef.current = false
      setDlBusy(false)
    }
  }

  // Acciones YouTube emitidas por la UI nativa de ExoPlayer. La parte nativa
  // solo presenta el menú; favoritos/listas/descargas siguen viviendo en el
  // store y en la cola JS para compartir sincronización y backup de perfiles.
  const handleYoutubePlayerAction = (event) => {
    const item = playing?._youtubeItem
    if (!item?.url || !event?.action) return
    const osd = message => ExoPlayer.osdMessage({ text: message }).catch(() => {})
    const videoId = `yt:${youtubeVideoId(item.url) || item.url}`
    const entry = { id: videoId, type: 'youtube', name: item.name, poster: item.thumbnailUrl }

    if (event.action === 'favorite') {
      const exists = useStore.getState().favorites.some(f => f.id === videoId && f.type === 'youtube')
      toggleFavorite(entry)
      osd(exists ? 'Quitado de favoritos' : 'Añadido a favoritos')
      return
    }
    if (event.action === 'watchlist') {
      const exists = useStore.getState().watchlist.some(w => w.id === videoId && w.type === 'youtube')
      toggleWatchlist(entry)
      osd(exists ? 'Quitado de Mi lista' : 'Añadido a Mi lista')
      return
    }
    if (event.action === 'playlist') {
      const state = useStore.getState()
      const lists = state.youtubePlaylists || []
      let target = event.createPlaylist
        ? null
        : lists.find(p => p.id === event.playlistId)
          || lists.find(p => p.name === event.playlistName)
      if (!target) {
        const name = lists.some(p => p.name === 'Mi playlist') ? `Playlist ${lists.length + 1}` : 'Mi playlist'
        target = createYoutubePlaylist(name)
      }
      if (!target?.id) {
        osd('No se pudo crear la playlist')
        return
      }
      // La copia devuelta por createYoutubePlaylist queda vacía; releer el
      // store para conocer si el vídeo ya estaba en una playlist existente.
      const fresh = useStore.getState().youtubePlaylists.find(p => p.id === target.id) || target
      const contains = fresh.items?.some(i => i.url === item.url)
      if (contains) removeFromYoutubePlaylist(fresh.id, item.url)
      else {
        addToYoutubePlaylist(fresh.id, item)
        setPlTarget(fresh.id)
      }
      osd(contains ? `Quitado de ${fresh.name}` : `Añadido a ${fresh.name}`)
      return
    }
    if (event.action === 'download') {
      if (dlBusyRef.current) {
        osd('Ya se está preparando otra descarga')
        return
      }
      const kind = event.downloadKind || 'video'
      osd('Preparando descarga…')
      queueYoutubeDownload(item, kind === 'audio', kind === 'video480' ? 480 : 1080)
    }
  }

  // Apply filters and sort to search results
  const filteredResults = useMemo(() => {
    if (!results.length) return []
    const filter = DURATION_FILTERS.find(f => f.id === durationFilter) || DURATION_FILTERS[0]
    const sortFn = SORT_OPTIONS.find(s => s.id === sortBy)?.sort || (() => 0)
    return results
      .filter(item => filter.test(item.duration))
      .sort(sortFn)
  }, [results, durationFilter, sortBy])

  // Tarjeta de vídeo compartida por la grid de resultados y la vista de
  // playlist. inPlaylist: el click entra en la cola de reproducción y la
  // tarjeta muestra el botón de quitar de la lista.
  const videoCard = (item, i, inPlaylist = false) => {
    const videoId = `yt:${youtubeVideoId(item.url) || item.url}`
    const historyItem = ytHistoryMap.get(videoId)
    const hasProgress = historyItem && historyItem.progress > 0.05 && historyItem.progress < 0.95
    const isResolving = resolving === item.url
    const play = () => inPlaylist && playlistView
      ? playQueueItem(playlistView.items, i, playlistView.name)
      : handlePlayVideo(item)
    return (
      <div
        key={i}
        data-tv-card
        tabIndex={0}
        role="button"
        className="bg-dark-800 rounded-lg overflow-hidden border border-dark-700 hover:border-primary-500 transition-colors cursor-pointer"
        onClick={play}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), play())}
        onFocus={() => handleCardFocus(item.url)}
        onMouseEnter={() => handleCardFocus(item.url)}
      >
        <div className="relative aspect-video bg-dark-900">
          {item.thumbnailUrl ? (
            <LazyImage src={item.thumbnailUrl} alt={item.name} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Youtube size={32} className="text-dark-600" />
            </div>
          )}
          {!isAndroidTv() && (() => {
            const fav = favIds.has(`youtube:${videoId}`)
            const toggle = (e) => {
              e.stopPropagation()
              toggleFavorite({ id: videoId, type: 'youtube', name: item.name, poster: item.thumbnailUrl })
            }
            return (
              <button
                type="button"
                data-tv-item
                tabIndex={0}
                title={fav ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                onClick={toggle}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e) } }}
                className="absolute top-1 right-1 z-10 p-1.5 rounded-full bg-black/70 backdrop-blur transition-colors hover:bg-black/90"
              >
                <Heart size={14} className={fav ? 'fill-red-500 text-red-500' : 'text-white'} />
              </button>
            )
          })()}
          {!isAndroidTv() && (() => {
            // Un solo golpe como el corazón: si el vídeo no está en ninguna
            // playlist, un toque lo añade al destino (última usada / primera /
            // "Mi playlist" autocreada). Si ya está en alguna, el toque abre
            // el selector para quitarla o moverla a otra.
            const inPl = youtubePlaylists.find(pl => pl.items.some(i => i.url === item.url))
            const tapPlaylist = (e) => {
              e.stopPropagation()
              if (plSuppressRef.current) { plSuppressRef.current = false; return }
              if (inPl || plModal) { setPlModal({ mode: 'add', item }); return }
              let target = plTarget && youtubePlaylists.some(p => p.id === plTarget)
                ? plTarget : youtubePlaylists[0]?.id
              if (!target) target = createYoutubePlaylist('Mi playlist')?.id
              if (!target) { setPlModal({ mode: 'add', item }); return }
              addToYoutubePlaylist(target, item)
              setPlTarget(target)
            }
            const targetName = inPl?.name
              || youtubePlaylists.find(p => p.id === plTarget)?.name
              || youtubePlaylists[0]?.name || 'Mi playlist'
            return (
              <button
                type="button"
                data-tv-item
                tabIndex={0}
                title={inPl ? `En playlist: ${inPl.name}` : `Añadir a ${targetName} — mantén pulsado para elegir lista`}
                onClick={tapPlaylist}
                onPointerDown={() => startPlLongPress(item)}
                onPointerUp={cancelPlLongPress}
                onPointerLeave={cancelPlLongPress}
                onPointerCancel={cancelPlLongPress}
                onContextMenu={e => { e.preventDefault(); e.stopPropagation(); openPlPicker(item) }}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); tapPlaylist(e) } }}
                className="absolute top-1 right-9 z-10 p-1.5 rounded-full bg-black/70 backdrop-blur transition-colors hover:bg-black/90"
              >
                {inPl
                  ? <Check size={14} className="text-primary-400" />
                  : <Plus size={14} className="text-white" />}
              </button>
            )
          })()}
          {!isAndroidTv() && (() => {
            const listed = listIds.has(`youtube:${videoId}`)
            const toggleList = (e) => {
              e.stopPropagation()
              toggleWatchlist({ id: videoId, type: 'youtube', name: item.name, poster: item.thumbnailUrl })
            }
            return (
              <button
                type="button"
                data-tv-item
                tabIndex={0}
                title={listed ? 'Quitar de Mi lista' : 'Añadir a Mi lista'}
                onClick={toggleList}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleList(e) } }}
                className="absolute top-1 right-[4.25rem] z-10 p-1.5 rounded-full bg-black/70 backdrop-blur transition-colors hover:bg-black/90"
              >
                <Bookmark size={14} className={listed ? 'fill-primary-400 text-primary-400' : 'text-white'} />
              </button>
            )
          })()}
          {!isAndroidTv() && (
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              title="Descargar (vídeo o solo audio)"
              onClick={e => { e.stopPropagation(); setDlModal({ item }) }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setDlModal({ item }) } }}
              className="absolute top-1 right-[6.5rem] z-10 p-1.5 rounded-full bg-black/70 backdrop-blur transition-colors hover:bg-black/90"
            >
              <Download size={14} className="text-white" />
            </button>
          )}
          {inPlaylist && !isAndroidTv() && (
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              title="Quitar de la playlist"
              onClick={e => { e.stopPropagation(); removeFromYoutubePlaylist(playlistViewId, item.url) }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); removeFromYoutubePlaylist(playlistViewId, item.url) } }}
              className="absolute bottom-1 left-1 z-10 p-1.5 rounded-full bg-black/70 backdrop-blur transition-colors hover:bg-red-900/80"
            >
              <X size={14} className="text-white" />
            </button>
          )}
          {item.duration > 0 && (
            <span className="absolute bottom-1 right-1 bg-black/80 text-white text-xs px-1.5 py-0.5 rounded">
              {formatDuration(item.duration)}
            </span>
          )}
          {item.isLive && (
            <span className="absolute top-1 left-1 bg-red-600 text-white text-xs px-1.5 py-0.5 rounded font-bold">
              EN VIVO
            </span>
          )}
          {hasProgress && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-dark-700">
              <div className="h-full bg-primary-500" style={{ width: `${(historyItem.progress * 100).toFixed(1)}%` }} />
            </div>
          )}
          {isResolving && (
            <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
              <OctoLoader size={24} className="text-primary-400" />
            </div>
          )}
        </div>
        <div className="p-2">
          <h3 className="text-xs font-medium text-white line-clamp-2 mb-0.5">{item.name}</h3>
          {item.uploaderUrl ? (
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              title={`Abrir canal de ${item.uploader}`}
              onClick={e => { e.stopPropagation(); loadChannel({ name: item.uploader, url: item.uploaderUrl }) }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); loadChannel({ name: item.uploader, url: item.uploaderUrl }) } }}
              className="text-xs text-dark-400 truncate hover:text-primary-400 transition-colors text-left max-w-full"
            >
              {item.uploader}
            </button>
          ) : (
            <p className="text-xs text-dark-400 truncate">{item.uploader}</p>
          )}
          <div className="flex items-center gap-2 mt-0.5 text-xs text-dark-500">
            {item.views > 0 && (
              <span className="flex items-center gap-1">
                <Eye size={10} />
                {formatViews(item.views)}
              </span>
            )}
            {hasProgress && (
              <span className="flex items-center gap-1 text-primary-400">
                <Clock size={10} />
                Continuar
              </span>
            )}
          </div>
        </div>
      </div>
    )
  }

  // En desktop la superficie la da yt-dlp por IPC (electron/youtube.cjs) —
  // misma API que el plugin Android. Solo la web pura no tiene extractor.
  if (!isAndroidNative() && !isElectron()) {
    return (
      <EmptyState icon={Youtube} minH="min-h-[60vh]">
        <p className="text-xl font-bold text-white">YouTube</p>
        <p className="text-dark-400 text-sm max-w-md mt-1">
          La búsqueda y reproducción de YouTube está disponible en la app (Android y escritorio).
        </p>
      </EmptyState>
    )
  }

  return (
    <div className="p-4 pb-8">
      <div className="flex items-center gap-3 mb-6">
        <Youtube size={28} className="text-red-500" />
        <h1 className="text-2xl font-bold text-white">YouTube</h1>
      </div>

      <>
          {/* Search bar */}
          <form onSubmit={handleSearch} className="relative flex gap-2 mb-4">
            <div className="relative flex-1">
              <input
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onBlur={() => setTimeout(() => {
                  // No cerrar si el foco se movió a una sugerencia (D-pad down
                  // tras cerrar el teclado); si se cierra, el elemento focuseado
                  // desaparece y el foco se pierde.
                  if (!suggestionsRef.current?.contains(document.activeElement)) {
                    setShowSuggestions(false)
                  }
                }, 250)}
                onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
                placeholder="Buscar vídeos en YouTube..."
                className="w-full bg-dark-800 border border-dark-700 rounded-lg px-4 py-3 text-white placeholder-dark-500 focus:outline-none focus:border-primary-500"
                autoFocus
              />
              {showSuggestions && suggestions.length > 0 && (
                <div ref={suggestionsRef} data-tv-list className="absolute top-full left-0 right-0 mt-1 bg-dark-800 border border-dark-700 rounded-lg shadow-xl z-50 max-h-60 overflow-y-auto">
                  {suggestions.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      tabIndex={0}
                      data-tv-focus
                      data-tv-item
                      className="w-full text-left px-4 py-2.5 text-sm text-dark-200 hover:bg-dark-700 hover:text-white focus:bg-primary-900/30 focus:text-white transition-colors border-b border-dark-700/50 last:border-0 outline-none"
                      onClick={() => { setQuery(s); setShowSuggestions(false); handleSearch({ preventDefault: () => {} }, s) }}
                      onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setQuery(s), setShowSuggestions(false), handleSearch({ preventDefault: () => {} }, s))}
                    >
                      <Search size={14} className="inline mr-2 text-dark-500" />
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button type="submit" disabled={loading || !query.trim()} className="btn-primary px-6 py-3 flex items-center gap-2">
              {loading ? <OctoLoader size={20} /> : <Search size={20} />}
              <span>Buscar</span>
            </button>
            {results.length > 0 && (
              <button
                type="button"
                data-tv-item
                tabIndex={0}
                onClick={() => setShowFilters(s => !s)}
                className={`px-4 py-3 rounded-lg flex items-center gap-2 transition-colors ${showFilters ? 'bg-primary-600 text-white' : 'bg-dark-800 text-dark-300 hover:bg-dark-700'}`}
                title="Filtros"
              >
                <Filter size={20} />
              </button>
            )}
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              onClick={() => setPlModal({ mode: 'manage' })}
              className="px-4 py-3 rounded-lg flex items-center gap-2 transition-colors bg-dark-800 text-dark-300 hover:bg-dark-700"
              title="Mis playlists"
            >
              <ListMusic size={20} />
            </button>
          </form>

          {/* Playlists: chips de acceso rápido bajo el buscador */}
          {youtubePlaylists.length > 0 && !playlistView && (
            <div data-tv-list className="flex items-center gap-2 flex-wrap mb-4">
              {youtubePlaylists.map(pl => (
                <button
                  key={pl.id}
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  onClick={() => setPlaylistViewId(pl.id)}
                  className="flex items-center gap-1.5 bg-dark-800 border border-dark-700 rounded-full px-3.5 py-1.5 text-sm text-dark-200 hover:bg-dark-700 hover:text-white transition-colors"
                >
                  <ListMusic size={14} className="text-primary-400" />
                  <span className="truncate max-w-[160px]">{pl.name}</span>
                  <span className="text-xs text-dark-500">{pl.items.length}</span>
                </button>
              ))}
            </div>
          )}

          {/* Vista de playlist abierta */}
          {playlistView && (
            <div>
              <div className="flex items-center gap-3 mb-4 bg-dark-800 border border-dark-700 rounded-lg p-3">
                <ListMusic size={22} className="text-primary-400 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-white font-medium truncate">{playlistView.name}</p>
                  <p className="text-xs text-dark-500">{playlistView.items.length} vídeos</p>
                </div>
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  disabled={!playlistView.items.length}
                  onClick={() => playQueueItem(playlistView.items, 0, playlistView.name)}
                  className="btn-primary px-4 py-2 flex items-center gap-2 text-sm disabled:opacity-50"
                >
                  <Play size={16} />
                  <span>Reproducir</span>
                </button>
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  title="Borrar playlist"
                  onClick={() => { deleteYoutubePlaylist(playlistViewId); setPlaylistViewId(null) }}
                  className="p-2 rounded-full bg-dark-700 hover:bg-red-900/60 transition-colors"
                >
                  <Trash2 size={18} className="text-dark-300" />
                </button>
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  title="Cerrar playlist"
                  onClick={() => setPlaylistViewId(null)}
                  className="p-2 rounded-full bg-dark-700 hover:bg-dark-600 transition-colors"
                >
                  <X size={18} className="text-dark-300" />
                </button>
              </div>
              {playlistView.items.length > 0 ? (
                <div data-tv-grid className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                  {playlistView.items.map((item, i) => videoCard(item, i, true))}
                </div>
              ) : (
                <EmptyState icon={ListMusic} minH="min-h-[30vh]">Playlist vacía — añade vídeos con el botón + de cualquier tarjeta</EmptyState>
              )}
            </div>
          )}

          {/* Filters bar */}
          {showFilters && results.length > 0 && (
            <div className="bg-dark-800 border border-dark-700 rounded-lg p-3 mb-4 space-y-3">
              {/* Duration filter */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-dark-400 font-medium flex items-center gap-1">
                  <Clock size={14} /> Duración:
                </span>
                {DURATION_FILTERS.map(f => (
                  <button
                    key={f.id}
                    data-tv-item
                    tabIndex={0}
                    onClick={() => setDurationFilter(f.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${durationFilter === f.id ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300 hover:bg-dark-600'}`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {/* Sort */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-dark-400 font-medium flex items-center gap-1">
                  <ArrowUpDown size={14} /> Ordenar:
                </span>
                {SORT_OPTIONS.map(s => (
                  <button
                    key={s.id}
                    data-tv-item
                    tabIndex={0}
                    onClick={() => setSortBy(s.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${sortBy === s.id ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300 hover:bg-dark-600'}`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              {/* Result count */}
              <div className="text-xs text-dark-500">
                {filteredResults.length} de {results.length} resultados
              </div>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="bg-red-900/20 border border-red-800 rounded-lg p-4 mb-6 text-red-300 text-sm">
              {error}
            </div>
          )}

          {/* Channel header (vista de canal abierta desde uploader o favoritos) */}
          {channel && (
            <div className="flex items-center gap-3 mb-4 bg-dark-800 border border-dark-700 rounded-lg p-3">
              {channel.avatarUrl ? (
                <LazyImage src={channel.avatarUrl} alt={channel.name} className="w-12 h-12 rounded-full object-cover" />
              ) : (
                <div className="w-12 h-12 rounded-full bg-dark-700 flex items-center justify-center">
                  <Youtube size={22} className="text-dark-500" />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-white font-medium truncate">{channel.name}</p>
                <p className="text-xs text-dark-500">Canal de YouTube</p>
              </div>
              {(() => {
                const favId = `ytchannel:${channel.url}`
                const fav = favIds.has(`youtube_channel:${favId}`)
                return (
                  <button
                    type="button"
                    data-tv-item
                    tabIndex={0}
                    title={fav ? 'Quitar canal de favoritos' : 'Añadir canal a favoritos'}
                    onClick={() => toggleFavorite({ id: favId, type: 'youtube_channel', name: channel.name, poster: channel.avatarUrl })}
                    className="p-2 rounded-full bg-dark-700 hover:bg-dark-600 transition-colors"
                  >
                    <Heart size={18} className={fav ? 'fill-red-500 text-red-500' : 'text-white'} />
                  </button>
                )
              })()}
              <button
                type="button"
                data-tv-item
                tabIndex={0}
                title="Cerrar canal"
                onClick={() => { setChannel(null); setResults([]); setError(null) }}
                className="p-2 rounded-full bg-dark-700 hover:bg-dark-600 transition-colors"
              >
                <X size={18} className="text-dark-300" />
              </button>
            </div>
          )}

          {/* Loading */}
          {loading && !error && (
            <div className="flex items-center justify-center gap-3 py-12 text-primary-400">
              <LogoLoader size={64} />
              <span>Buscando en YouTube...</span>
            </div>
          )}

          {/* Results grid */}
          {!loading && !playlistView && filteredResults.length > 0 && (
            <>
            <div data-tv-grid className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
              {filteredResults.map((item, i) => videoCard(item, i))}
            </div>

            {/* Load more (next page) */}
            {(nextPage || loadingMore) && (
              <div className="mt-4 flex items-center justify-center gap-3">
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="px-6 py-2.5 rounded-lg bg-dark-800 text-dark-200 hover:bg-dark-700 hover:text-white text-sm font-medium transition-colors flex items-center gap-2 disabled:opacity-60"
                >
                  {loadingMore ? <OctoLoader size={16} /> : <Search size={16} />}
                  {loadingMore ? 'Cargando...' : `Cargar más (página ${page + 1})`}
                </button>
                <span className="text-xs text-dark-500">{filteredResults.length} resultados</span>
              </div>
            )}
            </>
          )}

          {/* Empty state with search history */}
          {!loading && !error && !playlistView && results.length === 0 && (
            <div className="py-8">
              {youtubeSearchHistory.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="flex items-center gap-2 text-lg font-bold text-white">
                      <History size={20} className="text-primary-500" />
                      Búsquedas recientes
                    </h2>
                    <button onClick={() => clearYoutubeSearchHistory()} className="text-xs text-dark-400 hover:text-red-400 transition-colors">
                      Borrar todo
                    </button>
                  </div>
                  <div data-tv-list className="flex flex-wrap gap-2">
                    {youtubeSearchHistory.map((q, i) => (
                      <div
                        key={i}
                        data-tv-item
                        tabIndex={0}
                        role="button"
                        className="group flex items-center gap-2 bg-dark-800 hover:bg-dark-700 border border-dark-700 rounded-full px-4 py-2 cursor-pointer transition-colors"
                        onClick={() => { setQuery(q); handleSearch({ preventDefault: () => {} }, q) }}
                        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setQuery(q), handleSearch({ preventDefault: () => {} }, q))}
                      >
                        <Clock size={14} className="text-dark-500" />
                        <span className="text-sm text-dark-200">{q}</span>
                        <button onClick={(e) => { e.stopPropagation(); removeYoutubeSearch(q) }} className="text-dark-500 hover:text-red-400 transition-colors">
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <EmptyState icon={Youtube} minH="min-h-[30vh]">Busca vídeos en YouTube</EmptyState>
              )}
            </div>
          )}
        </>

      {/* Modal playlists: añadir el vídeo de una tarjeta, o gestionar */}
      {plModal && (
        <Modal onClose={() => { setPlModal(null); setNewPlaylistName('') }} labelledBy="ytpl-title">
          <h3 id="ytpl-title" className="text-lg font-bold text-white mb-3 flex items-center gap-2">
            <ListMusic size={20} className="text-primary-400" />
            {plModal.mode === 'add' ? 'Añadir a playlist' : 'Mis playlists'}
          </h3>
          <div data-tv-list className="max-h-60 overflow-y-auto space-y-1 mb-3">
            {youtubePlaylists.map(pl => {
              const inThis = plModal.mode === 'add' && plModal.item
                && pl.items.some(i => i.url === plModal.item.url)
              return (
              <div key={pl.id} className="flex items-center gap-1">
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  className="flex-1 text-left px-3 py-2.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-sm text-dark-200 flex items-center justify-between transition-colors"
                  onClick={() => {
                    if (plModal.mode === 'add' && plModal.item) {
                      // Toggle: si el vídeo ya está en esta playlist se quita,
                      // si no está se añade — elegir OTRA lo mueve de sitio.
                      if (inThis) removeFromYoutubePlaylist(pl.id, plModal.item.url)
                      else { addToYoutubePlaylist(pl.id, plModal.item); setPlTarget(pl.id) }
                    } else {
                      setPlaylistViewId(pl.id)
                    }
                    setPlModal(null)
                    setNewPlaylistName('')
                  }}
                >
                  <span className="truncate flex items-center gap-1.5">
                    {inThis && <Check size={14} className="text-primary-400 flex-shrink-0" />}
                    {pl.name}
                  </span>
                  <span className="text-xs text-dark-400 ml-2 flex-shrink-0">{pl.items.length} vídeos</span>
                </button>
                <button
                  type="button"
                  data-tv-item
                  tabIndex={0}
                  title="Borrar playlist"
                  onClick={() => deleteYoutubePlaylist(pl.id)}
                  className="p-2 text-dark-500 hover:text-red-400 transition-colors"
                >
                  <Trash2 size={15} />
                </button>
              </div>
              )
            })}
            {!youtubePlaylists.length && (
              <p className="text-sm text-dark-500 py-2">No hay playlists todavía.</p>
            )}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              data-tv-item
              tabIndex={0}
              value={newPlaylistName}
              onChange={e => setNewPlaylistName(e.target.value)}
              placeholder="Nombre de playlist nueva"
              className="flex-1 bg-dark-700 border border-dark-600 rounded-lg px-3 py-2 text-sm text-white placeholder-dark-500 focus:outline-none focus:border-primary-500"
              onKeyDown={e => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                const pl = createYoutubePlaylist(newPlaylistName)
                setNewPlaylistName('')
                if (pl && plModal.mode === 'add' && plModal.item) {
                  addToYoutubePlaylist(pl.id, plModal.item)
                  setPlTarget(pl.id)
                  setPlModal(null)
                }
              }}
            />
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              className="btn-primary px-4 py-2 text-sm"
              onClick={() => {
                const pl = createYoutubePlaylist(newPlaylistName)
                setNewPlaylistName('')
                if (pl && plModal.mode === 'add' && plModal.item) {
                  addToYoutubePlaylist(pl.id, plModal.item)
                  setPlTarget(pl.id)
                  setPlModal(null)
                }
              }}
            >
              Crear
            </button>
          </div>
        </Modal>
      )}

      {/* Modal descarga: vídeo progresivo o solo audio */}
      {dlModal && (
        <Modal onClose={() => !dlBusy && setDlModal(null)} labelledBy="ytdl-title">
          <h3 id="ytdl-title" className="text-lg font-bold text-white mb-1 flex items-center gap-2">
            <Download size={20} className="text-primary-400" />
            Descargar
          </h3>
          <p className="text-xs text-dark-400 mb-3 truncate">{dlModal.item?.name}</p>
          <div className="space-y-1">
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              disabled={dlBusy}
              className="w-full text-left px-3 py-2.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-sm text-dark-200 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              onClick={() => queueYoutubeDownload(dlModal.item, false, 1080)}
            >
              <Film size={16} className="text-primary-400 flex-shrink-0" />
              <span>Vídeo HD (hasta 1080p)</span>
            </button>
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              disabled={dlBusy}
              className="w-full text-left px-3 py-2.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-sm text-dark-200 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              onClick={() => queueYoutubeDownload(dlModal.item, false, 480)}
            >
              <Film size={16} className="text-primary-400 flex-shrink-0" />
              <span>Vídeo ligero (hasta 480p, más rápido)</span>
            </button>
            <button
              type="button"
              data-tv-item
              tabIndex={0}
              disabled={dlBusy}
              className="w-full text-left px-3 py-2.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-sm text-dark-200 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              onClick={() => queueYoutubeDownload(dlModal.item, true)}
            >
              <Music size={16} className="text-primary-400 flex-shrink-0" />
              <span>Solo audio (m4a)</span>
            </button>
          </div>
          {dlBusy && (
            <p className="text-xs text-dark-400 mt-3 flex items-center gap-2">
              <OctoLoader size={14} className="text-primary-400" /> Resolviendo streams…
            </p>
          )}
        </Modal>
      )}

      {/* Player */}
      {playing && (
        <VideoPlayer
          mode="youtube"
          stream={playing}
          title={queue ? `[${queue.index + 1}/${queue.items.length}] ${playing.title}` : playing.title}
          meta={playing.meta}
          startTime={playing.startTime}
          onEnded={queue ? advanceQueue : undefined}
          onClose={() => { setPlaying(null); clearQueue() }}
          onYoutubeAction={handleYoutubePlayerAction}
        />
      )}
    </div>
  )
}
