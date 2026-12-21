import { useState, useEffect, useMemo, useRef } from 'react'
import { useStore } from '../store/useStore.js'
import { searchMulti } from '../plugins/builtIn/tmdb.js'
import ContentCard from '../components/ContentCard.jsx'
import { Search as SearchIcon, SearchX, X, Film, Tv, Radio, Layers, Clock, Trash2, HardDrive, Play } from 'lucide-react'
import { getJsonSync, setJsonSync } from '../utils/storage.js'
import MediaGrid from '../components/ui/MediaGrid.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import { SkeletonGrid } from '../components/ui/SkeletonCard.jsx'
import { isAllowedInProfile } from '../utils/profiles.js'
import { isAndroidNative, isElectron } from '../utils/platform.js'
import { getTorrentEngine } from '../utils/torrentEngine.js'
import { playLocalFile } from '../utils/exoPlayer.js'

const FILTERS = [
  { id: 'all', label: 'Todo', icon: Layers },
  { id: 'movie', label: 'Películas', icon: Film },
  { id: 'series', label: 'Series', icon: Tv },
  { id: 'live', label: 'TV en vivo', icon: Radio },
  { id: 'channel', label: 'Canales', icon: Radio },
]

const RECENT_SEARCHES_KEY = 'octostream_recent_searches'
const MAX_RECENT = 5

function loadRecentSearches() {
  return getJsonSync(RECENT_SEARCHES_KEY, [])
}

function saveRecentSearch(query) {
  const q = query.trim()
  if (!q) return
  let recent = loadRecentSearches()
  recent = recent.filter(s => s.toLowerCase() !== q.toLowerCase())
  recent.unshift(q)
  recent = recent.slice(0, MAX_RECENT)
  setJsonSync(RECENT_SEARCHES_KEY, recent)
}

function clearRecentSearches() {
  setJsonSync(RECENT_SEARCHES_KEY, [])
}

// Autocompletado desde TMDB — va por tmdbFetch (caché LRU + dedup inflight):
// si la búsqueda principal lanza la misma query, comparten una sola petición.
async function fetchSuggestions(query, signal) {
  try {
    const results = await searchMulti(query, signal)
    return results.slice(0, 8).map(item => ({
      name: item.name,
      type: item.type === 'movie' ? 'movie' : 'series',
      year: (item.year || item.releaseDate || '').toString().slice(0, 4),
      // Miniatura de 32×48: w92 basta (el w342 por defecto es ~4× más pesado)
      poster: (item.poster || '').replace(/\/t\/p\/w\d+\//, '/t/p/w92/'),
      id: item.id,
      adult: item.adult === true,
    }))
  } catch {
    return []
  }
}

export default function SearchPage() {
  // Selector por campo: useStore() entero suscribe la store completa y
// cualquier set() (historial, favoritos, player) re-renderizaba la búsqueda.
const searchQuery = useStore(s => s.searchQuery)
const searchResults = useStore(s => s.searchResults)
const loading = useStore(s => s.loading)
const search = useStore(s => s.search)
const clearSearch = useStore(s => s.clearSearch)
  const favorites = useStore(s => s.favorites)
  const watchlist = useStore(s => s.watchlist)
  const watchHistory = useStore(s => s.watchHistory)
  const profile = useStore(s => s.profiles.find(p => p.id === s.activeProfileId))
  const [input, setInput] = useState(searchQuery)
  const [activeFilter, setActiveFilter] = useState('all')
  const [suggestions, setSuggestions] = useState([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [recentSearches, setRecentSearches] = useState(loadRecentSearches())
  const [downloadFiles, setDownloadFiles] = useState([])
  const [selectedSuggestion, setSelectedSuggestion] = useState(-1)
  const abortRef = useRef(null)
  const suggestAbortRef = useRef(null)
  // Query que ya se buscó directamente (Enter/click) — evita la doble
  // búsqueda cuando setInput re-dispara el debounce.
  const lastSearchedRef = useRef('')

  useEffect(() => {
    if (!isAndroidNative() && !isElectron()) return undefined
    let active = true
    getTorrentEngine()
      .then(engine => engine?.listDownloads?.())
      .then(result => { if (active) setDownloadFiles(result?.files || []) })
      .catch(() => { if (active) setDownloadFiles([]) })
    return () => { active = false }
  }, [])

  // Búsqueda principal (debounce 400ms)
  useEffect(() => {
    const timer = setTimeout(() => {
      const q = input.trim()
      // El click en sugerencia/reciente hace setInput(query) tras buscar
      // directamente — sin este guard el debounce la buscaba OTRA vez.
      if (q.length >= 3 && q !== lastSearchedRef.current) {
        lastSearchedRef.current = q
        if (abortRef.current) abortRef.current.abort()
        const controller = new AbortController()
        abortRef.current = controller
        search(q, controller.signal).catch(() => {})
        // Cerrar el autocompletado cuando se ejecuta la búsqueda principal.
        // Los resultados ya aparecen debajo; no necesita el dropdown abierto.
        setShowSuggestions(false)
        // Los recientes solo se guardan en acciones deliberadas (Enter,
        // click en sugerencia) — guardar aquí llenaba el historial de
        // pausas de tecleo ("breaking b", "breaking ba", …).
      }
    }, 400)
    if (input.trim().length < 3) {
      lastSearchedRef.current = ''
      clearSearch()
    }
    return () => clearTimeout(timer)
  }, [input, clearSearch])

  // Autocompletado (debounce 200ms, solo si hay 3+ caracteres)
  useEffect(() => {
    const q = input.trim()
    if (q.length < 3) {
      setSuggestions([])
      return
    }
    const timer = setTimeout(() => {
      if (suggestAbortRef.current) suggestAbortRef.current.abort()
      const controller = new AbortController()
      suggestAbortRef.current = controller
      fetchSuggestions(q, controller.signal)
        .then(setSuggestions)
        .catch(() => { /* abort o fallo de red: ignorar sugerencias */ })
    }, 200)
    return () => clearTimeout(timer)
  }, [input])

  // Abort in-flight search/suggestion requests on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      suggestAbortRef.current?.abort()
    }
  }, [])

  const safeSearchResults = useMemo(
    () => searchResults.filter(item => isAllowedInProfile(item, profile)),
    [searchResults, profile],
  )
  const visibleSuggestions = useMemo(
    () => suggestions.filter(item => isAllowedInProfile(item, profile)),
    [suggestions, profile],
  )

  // Group results by type for categorized display
  const grouped = useMemo(() => {
    const groups = {}
    for (const item of safeSearchResults) {
      const type = item.type || 'other'
      if (!groups[type]) groups[type] = []
      groups[type].push(item)
    }
    return groups
  }, [safeSearchResults])

  // Búsqueda global local: aparece mientras TMDB busca, e incluye Favoritos,
  // Pendientes e Historial sin pedir datos a la red.
  const libraryResults = useMemo(() => {
    const q = input.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (q.length < 2) return []
    const unique = new Map()
    for (const item of [...favorites, ...watchlist, ...watchHistory]) {
      const searchable = [item.name, item.title, item.originalName].join(' ')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      if (!searchable.includes(q) || !isAllowedInProfile(item, profile)) continue
      const key = `${item.type}:${item.id}`
      if (!unique.has(key)) unique.set(key, item)
    }
    return [...unique.values()].slice(0, 60)
  }, [input, favorites, watchlist, watchHistory, profile])
  const matchingDownloads = useMemo(() => {
    const q = input.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (q.length < 2) return []
    return downloadFiles.filter(file => String(file.name || '').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(q))
  }, [input, downloadFiles])
  const playDownload = (file) => {
    const uri = String(file.path || '').startsWith('content://')
      ? file.path
      : isAndroidNative() ? `file://${file.path}` : file.path
    if (uri) playLocalFile({ uri, title: file.name }).catch(() => {})
  }

  const filteredResults = useMemo(() => {
    if (activeFilter === 'all') return safeSearchResults
    return safeSearchResults.filter(item => item.type === activeFilter)
  }, [safeSearchResults, activeFilter])

  // Count per filter
  const filterCounts = useMemo(() => {
    const counts = { all: safeSearchResults.length }
    for (const item of safeSearchResults) {
      const type = item.type || 'other'
      counts[type] = (counts[type] || 0) + 1
    }
    return counts
  }, [safeSearchResults])

  const availableFilters = FILTERS.filter(f => f.id === 'all' || (filterCounts[f.id] || 0) > 0)

  // Order for categorized view
  const typeOrder = ['movie', 'series', 'channel', 'live', 'other']
  const typeLabels = {
    movie: 'Películas',
    series: 'Series',
    channel: 'Canales',
    live: 'TV en vivo',
    other: 'Otros',
  }
  const typeIcons = {
    movie: Film,
    series: Tv,
    channel: Radio,
    live: Radio,
    other: Layers,
  }

  const handleSuggestionClick = (suggestion) => {
    const query = suggestion.name
    lastSearchedRef.current = query
    setInput(query)
    setShowSuggestions(false)
    saveRecentSearch(query)
    setRecentSearches(loadRecentSearches())
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller
    search(query, controller.signal).catch(() => {})
  }

  const handleRecentClick = (query) => {
    lastSearchedRef.current = query
    setInput(query)
    saveRecentSearch(query)
    setRecentSearches(loadRecentSearches())
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller
    search(query, controller.signal).catch(() => {})
  }

  const handleClearRecent = () => {
    clearRecentSearches()
    setRecentSearches([])
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      // La flecha selecciona una sugerencia — Enter debe usarla, no ignorarla.
      const picked = selectedSuggestion >= 0 ? visibleSuggestions[selectedSuggestion] : null
      setShowSuggestions(false)
      setSelectedSuggestion(-1)
      if (picked) { handleSuggestionClick(picked); return }
      const q = input.trim()
      if (q.length >= 3) {
        lastSearchedRef.current = q
        if (abortRef.current) abortRef.current.abort()
        const controller = new AbortController()
        abortRef.current = controller
        search(q, controller.signal).catch(() => {})
        saveRecentSearch(q)
        setRecentSearches(loadRecentSearches())
      }
      return
    }
    // El índice navega sobre visibleSuggestions (lo renderizado), no sobre
    // suggestions — con perfil infantil un item filtrado desalineaba ambos.
    if (!showSuggestions || !visibleSuggestions.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedSuggestion(prev => Math.min(prev + 1, visibleSuggestions.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedSuggestion(prev => Math.max(prev - 1, -1))
    } else if (e.key === 'Escape') {
      setShowSuggestions(false)
      setSelectedSuggestion(-1)
    }
  }

  const showSuggestList = showSuggestions && visibleSuggestions.length > 0 && input.trim().length >= 3 && !loading && safeSearchResults.length === 0

  return (
    <div className="p-4 lg:p-6">
      <h1 className="text-2xl font-bold text-white mb-6">Buscar</h1>

      <div className="relative mb-4">
        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-500" size={20} />
        <input
          type="text"
          value={input}
          onChange={e => {
            setInput(e.target.value)
            setShowSuggestions(true)
            setSelectedSuggestion(-1)
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => setShowSuggestions(true)}
          onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
          placeholder="Buscar películas, series, canales o categorías (terror, anime)..."
          className="input w-full pl-10 pr-10 text-lg"
          autoFocus
        />
        {input && (
          <button
            onClick={() => { setInput(''); setSuggestions([]) }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-dark-500 hover:text-white"
          >
            <X size={20} />
          </button>
        )}

        {/* Dropdown de autocompletado */}
        {showSuggestList && (
          <div className="absolute z-50 left-0 right-0 mt-1 bg-dark-800 border border-dark-700 rounded-lg shadow-xl overflow-hidden max-h-80 overflow-y-auto">
            {visibleSuggestions.map((s, i) => (
              <button
                key={`${s.type}-${s.id}`}
                data-focusable
                onClick={() => handleSuggestionClick(s)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSuggestionClick(s) } }}
                onMouseEnter={() => setSelectedSuggestion(i)}
                className={`flex items-center gap-3 w-full px-3 py-2 text-left transition-colors ${
                  i === selectedSuggestion ? 'bg-primary-600 text-white' : 'text-dark-200 hover:bg-dark-700'
                }`}
              >
                {s.poster ? (
                  <img src={s.poster} alt="" className="w-8 h-12 object-cover rounded flex-shrink-0" />
                ) : (
                  <div className="w-8 h-12 bg-dark-700 rounded flex-shrink-0 flex items-center justify-center">
                    {s.type === 'movie' ? <Film size={14} /> : <Tv size={14} />}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{s.name}</p>
                  <p className="text-xs text-dark-400">
                    {s.type === 'movie' ? 'Película' : 'Serie'}{s.year ? ` · ${s.year}` : ''}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Búsquedas recientes (cuando no hay input ni resultados) */}
      {!input && recentSearches.length > 0 && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-dark-300 flex items-center gap-2">
              <Clock size={16} /> Búsquedas recientes
            </h2>
            <button
              onClick={handleClearRecent}
              className="text-dark-500 hover:text-red-400 text-xs flex items-center gap-1"
            >
              <Trash2 size={14} /> Limpiar
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recentSearches.map((q, i) => (
              <button
                key={i}
                onClick={() => handleRecentClick(q)}
                className="px-3 py-1.5 rounded-lg bg-dark-800 text-dark-200 hover:bg-dark-700 hover:text-white text-sm transition-colors"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}

      {input.trim().length >= 2 && libraryResults.length > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2">
            <Clock className="text-primary-400" size={18} />
            <h2 className="text-lg font-bold text-white">En tu biblioteca</h2>
            <span className="rounded-full bg-dark-800 px-2 py-0.5 text-xs text-dark-400">{libraryResults.length}</span>
          </div>
          <MediaGrid>
            {libraryResults.map(item => (
              <ContentCard key={`local-${item.type}-${item.id}`} item={item} />
            ))}
          </MediaGrid>
        </section>
      )}

      {input.trim().length >= 2 && matchingDownloads.length > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2">
            <HardDrive className="text-sky-300" size={18} />
            <h2 className="text-lg font-bold text-white">Descargas</h2>
            <span className="rounded-full bg-dark-800 px-2 py-0.5 text-xs text-dark-400">{matchingDownloads.length}</span>
          </div>
          <div className="space-y-2">
            {matchingDownloads.map((file, i) => (
              <button key={file.path || `${file.name}-${i}`} type="button" data-tv-item onClick={() => playDownload(file)} className="flex w-full items-center gap-3 rounded-xl border border-dark-800 bg-dark-900/70 p-3 text-left hover:border-primary-500/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                <Play size={17} className="flex-shrink-0 text-primary-300" />
                <span className="min-w-0 flex-1 truncate text-sm text-white">{file.name}</span>
                <span className="text-xs text-dark-500">En este dispositivo</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Filter tabs */}
      {safeSearchResults.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-6">
          {availableFilters.map(f => {
            const Icon = f.icon
            const count = filterCounts[f.id] || 0
            const isActive = activeFilter === f.id
            return (
              <button
                key={f.id}
                onClick={() => setActiveFilter(f.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-primary-600 text-white'
                    : 'bg-dark-800 text-dark-300 hover:bg-dark-700 hover:text-white'
                }`}
              >
                <Icon size={16} />
                {f.label}
                <span className={`text-xs px-1.5 py-0.5 rounded-full ${isActive ? 'bg-primary-700' : 'bg-dark-700'}`}>
                  {count}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {loading && safeSearchResults.length === 0 && (
        <SkeletonGrid />
      )}

      {!loading && input && safeSearchResults.length === 0 && (
        <EmptyState icon={SearchX}>No se encontraron resultados para "{input}"</EmptyState>
      )}

      {safeSearchResults.length > 0 && activeFilter === 'all' && (
        <div className="space-y-8">
          {typeOrder.map(type => {
            const items = grouped[type]
            if (!items || items.length === 0) return null
            const Icon = typeIcons[type] || Layers
            return (
              <div key={type}>
                <div className="flex items-center gap-2 mb-4">
                  <Icon className="text-primary-400" size={20} />
                  <h2 className="text-lg font-bold text-white">{typeLabels[type] || type}</h2>
                  <span className="text-xs text-dark-500 bg-dark-800 px-2 py-0.5 rounded-full">{items.length}</span>
                </div>
                <MediaGrid>
                  {items.map(item => (
                    <ContentCard key={`${item.type}-${item.id}`} item={item} />
                  ))}
                </MediaGrid>
              </div>
            )
          })}
        </div>
      )}

      {safeSearchResults.length > 0 && activeFilter !== 'all' && (
        <>
          <p className="text-dark-400 text-sm mb-4">
            {filteredResults.length} resultado{filteredResults.length !== 1 ? 's' : ''}
          </p>
          <MediaGrid>
            {filteredResults.map(item => (
              <ContentCard key={`${item.type}-${item.id}`} item={item} />
            ))}
          </MediaGrid>
        </>
      )}

      {!loading && !input && !recentSearches.length && (
        <EmptyState icon={SearchIcon}>Escribe para buscar contenido</EmptyState>
      )}
    </div>
  )
}
