import { useEffect, useState, useRef } from 'react'
import { pluginManager } from '../plugins/manager.js'
import ContentRow from '../components/ContentRow.jsx'
import ContentCard from '../components/ContentCard.jsx'
import ContinueWatching from '../components/ContinueWatching.jsx'
import NewEpisodesNotice from '../components/NewEpisodesNotice.jsx'
import { Clapperboard, Film, Tv, PlayCircle, Globe, SlidersHorizontal, ChevronUp, ChevronDown, Eye, EyeOff } from 'lucide-react'
import Chip from '../components/ui/Chip.jsx'
import MediaGrid from '../components/ui/MediaGrid.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import { SkeletonGrid, SkeletonRow } from '../components/ui/SkeletonCard.jsx'
import { waitForWarp } from '../utils/warpStatus.js'
import { useStore } from '../store/useStore.js'
import { isAllowedInProfile } from '../utils/profiles.js'
import {
  filterStreamingCatalogByGenre,
  getStreamingPlatformCatalogs,
  getStreamingPlatformCatalogContent,
  STREAMING_GENRES,
} from '../plugins/bundled/streamingCatalogs.js'
import { getItemSync, setItemSync } from '../utils/storage.js'
import { getHomeTheme, subscribeAppearance } from '../utils/appearance.js'
import HomeHero from '../components/HomeHero.jsx'

// Only TMDB catalogs are shown on the Home page.
// Plurtasko channels are accessible from the Search and Details pages.
const MOVIE_CATS = [
  { id: 'movie-popular', name: 'Populares' },
  { id: 'movie-top-rated', name: 'Mejor Valoradas' },
  { id: 'movie-action', name: 'Acción' },
  { id: 'movie-comedy', name: 'Comedia' },
  { id: 'movie-horror', name: 'Terror' },
  { id: 'movie-scifi', name: 'Ciencia Ficción' },
  { id: 'movie-drama', name: 'Drama' },
  { id: 'movie-animation', name: 'Animación' },
  { id: 'movie-thriller', name: 'Suspense' },
  { id: 'movie-romance', name: 'Romance' },
  { id: 'movie-crime', name: 'Crimen' },
  { id: 'movie-fantasy', name: 'Fantasía' },
  { id: 'movie-2025', name: 'Estrenos 2025' },
  { id: 'movie-2024', name: 'Estrenos 2024' },
]

const SERIES_CATS = [
  { id: 'tv-popular', name: 'Populares' },
  { id: 'tv-top-rated', name: 'Mejores Series' },
  { id: 'tv-on-air', name: 'En Emisión' },
  { id: 'tv-airing-today', name: 'Emisión Hoy' },
  { id: 'tv-action', name: 'Acción' },
  { id: 'tv-comedy', name: 'Comedia' },
  { id: 'tv-drama', name: 'Drama' },
  { id: 'tv-animation', name: 'Anime/Animación' },
  { id: 'tv-crime', name: 'Crimen' },
  { id: 'tv-documentary', name: 'Documentales' },
  { id: 'tv-reality', name: 'Reality Shows' },
  { id: 'tv-scifi', name: 'Ciencia Ficción' },
  { id: 'tv-family', name: 'Familia' },
  { id: 'tv-mystery', name: 'Misterio' },
  { id: 'tv-2025', name: 'Series 2025' },
  { id: 'tv-2024', name: 'Series 2024' },
]

const ANIME_CATS = [
  { id: 'anime-popular', name: 'Anime Popular' },
  { id: 'anime-trending', name: 'Tendencias' },
  { id: 'anime-top-rated', name: 'Mejor Valorado' },
  { id: 'anime-seasonal', name: 'Esta Temporada' },
  { id: 'anime-favorites', name: 'Favoritos' },
  { id: 'anime-newest', name: 'Más Recientes' },
  { id: 'anime-action', name: 'Acción' },
  { id: 'anime-comedy', name: 'Comedia' },
  { id: 'anime-drama', name: 'Drama' },
  { id: 'anime-fantasy', name: 'Fantasía' },
  { id: 'anime-romance', name: 'Romance' },
  { id: 'anime-scifi', name: 'Ciencia Ficción' },
  { id: 'anime-horror', name: 'Terror' },
  { id: 'anime-slice-of-life', name: 'Recuentos de la vida' },
  { id: 'anime-mystery', name: 'Misterio' },
  { id: 'anime-thriller', name: 'Suspense' },
  { id: 'anime-supernatural', name: 'Sobrenatural' },
  { id: 'anime-psychological', name: 'Psicológico' },
  { id: 'anime-movie', name: 'Películas Anime' },
  { id: 'anime-tv', name: 'Series Anime' },
  { id: 'anime-ona', name: 'ONA (Net/Web)' },
]

const DORAMA_CATS = [
  { id: 'tv-dorama-kr', name: 'Doramas Coreanos' },
  { id: 'tv-dorama-jp', name: 'Doramas Japoneses' },
  { id: 'tv-dorama-cn', name: 'Doramas Chinos' },
]

// Map tab → TMDB type used in getCatalogContent
const TAB_TYPE = {
  movie: 'movie',
  series: 'series',
  anime: 'anime',
  dorama: 'series',
}

// Map tab → plugin id (AniList for anime, TMDB for the rest)
const TAB_PLUGIN = {
  movie: 'tmdb',
  series: 'tmdb',
  anime: 'anilist',
  dorama: 'tmdb',
}

// Map tab → category list
const TAB_CATS = {
  movie: MOVIE_CATS,
  series: SERIES_CATS,
  anime: ANIME_CATS,
  dorama: DORAMA_CATS,
}

const HOME_PREFS_KEY = 'octostream_home_layout'
const readHomePrefs = () => {
  try { return JSON.parse(getItemSync(HOME_PREFS_KEY) || '{}') || {} } catch { return {} }
}
const orderedCategories = (categories, prefs, tab) => {
  const saved = prefs.order?.[tab] || []
  const byId = new Map(categories.map(c => [c.id, c]))
  return [...saved.filter(id => byId.has(id)).map(id => byId.get(id)),
    ...categories.filter(c => !saved.includes(c.id))]
}

export default function Home() {
  const profile = useStore(s => s.profiles.find(p => p.id === s.activeProfileId))
  const [rows, setRows] = useState([])
  const [gridItems, setGridItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('movie') // 'movie' | 'series' | 'anime' | 'dorama'
  const [selectedCat, setSelectedCat] = useState(null) // null = all categories (rows), else grid
  const [homePrefs, setHomePrefs] = useState(readHomePrefs)
  const [customizing, setCustomizing] = useState(false)
  const [platformCatalogs, setPlatformCatalogs] = useState([])
  const [platformCatalogsLoading, setPlatformCatalogsLoading] = useState(true)
  const [platformCatalogError, setPlatformCatalogError] = useState('')
  const [platformCatalogReload, setPlatformCatalogReload] = useState(0)
  const [homeTheme, setHomeThemeState] = useState(() => getHomeTheme())
  useEffect(() => subscribeAppearance(() => {
    setHomeThemeState(getHomeTheme())
    setHomePrefs(readHomePrefs())
  }), [])

  // Candidatos del hero: hasta 2 titulos por fila (cada fila es otra
  // categoria/tipo), solo con backdrop, maximo 10 para que rote variado.
  const heroItems = []
  for (const row of rows) {
    let taken = 0
    for (const cand of row.items) {
      if (!cand.backdrop || taken >= 2) break
      const key = `${cand.type}-${cand.id}`
      if (!heroItems.some(h => `${h.type}-${h.id}` === key)) {
        heroItems.push(cand)
        taken++
      }
      if (heroItems.length >= 10) break
    }
    if (heroItems.length >= 10) break
  }
  if (heroItems.length === 0 && rows[0]?.items?.length) heroItems.push(rows[0].items[0])
  // Hero tambien dentro de una categoria concreta (vista rejilla).
  const catHeroItems = gridItems.filter(it => it.backdrop).slice(0, 6)
  const reqIdRef = useRef(0)

  useEffect(() => {
    let active = true
    const loadPlatformCatalogs = async () => {
      try {
        await waitForWarp()
        const catalogs = await getStreamingPlatformCatalogs()
        if (active) {
          setPlatformCatalogs(catalogs)
          setPlatformCatalogError('')
        }
      } catch (err) {
        if (active) setPlatformCatalogError('No se pudieron cargar los catálogos de plataformas.')
        console.warn('[Home] Streaming catalogs unavailable:', err?.message || err)
      } finally {
        if (active) setPlatformCatalogsLoading(false)
      }
    }
    loadPlatformCatalogs()
    return () => { active = false }
  }, [platformCatalogReload])

  useEffect(() => {
    const myReqId = ++reqIdRef.current
    const loadContent = async () => {
      setLoading(true)
      setRows([])
      setGridItems([])

      // Wait for WARP to be ready before loading any catalog.
      // This prevents IP leaks: if WARP auto-connect is on, requests
      // would go direct (real IP) during the ~2s Aether startup window.
      // If WARP is off/disabled, waitForWarp resolves immediately.
      await waitForWarp()

      const allCats = orderedCategories(TAB_CATS[tab] || MOVIE_CATS, homePrefs, tab)
      const hidden = new Set(homePrefs.hidden?.[tab] || [])
      const cats = allCats.filter(c => !hidden.has(c.id))
      const type = TAB_TYPE[tab] || 'movie'
      const pluginId = TAB_PLUGIN[tab] || 'tmdb'

      // If a specific category is selected, load it as a full-screen grid
      if (selectedCat) {
        try {
          const items = await pluginManager.getCatalogContent(pluginId, selectedCat, type, 0, 60)
          // Ignore if a newer request was started
          if (myReqId !== reqIdRef.current) return
          setGridItems((items || []).filter(item => isAllowedInProfile(item, profile)))
        } catch (e) { /* skip */ }
        if (myReqId === reqIdRef.current) setLoading(false)
        return
      }

      // "Todas": load only the first four rows; the category selector loads
      // any other catalog explicitly, avoiding off-screen background traffic.
      const INITIAL_COUNT = 4
      const initial = cats.slice(0, INITIAL_COUNT)

      // Orden de las filas = orden configurado por el usuario, no orden de
      // llegada de la red — las respuestas resuelven en paralelo. `ord`
      // viaja en la fila: el sort del efecto de plataformas lo respeta y
      // las filas streaming- no saltan por encima de las TMDB.
      const rowOrder = new Map(cats.map((c, i) => [c.id, i]))
      const loadOne = async (cat) => {
        try {
          const items = await pluginManager.getCatalogContent(pluginId, cat.id, type, 0, 20)
          if (myReqId !== reqIdRef.current) return
          const safeItems = (items || []).filter(item => isAllowedInProfile(item, profile))
          if (safeItems.length > 0) {
            setRows(prev => [...prev, { title: cat.name, items: safeItems, key: cat.id, ord: rowOrder.get(cat.id) ?? 1e9 }]
              .sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9)))
          }
        } catch (e) { /* skip */ }
      }

      // Load first 4 in parallel and show immediately
      await Promise.allSettled(initial.map(loadOne))
      if (myReqId === reqIdRef.current) setLoading(false)

      // Anime tab: latest published episodes scraped from provider sites
      // (JKAnime, AnimeAV1, LatAnime). Loaded separately so a down site
      // never delays the standard rows.
      if (tab === 'anime' && myReqId === reqIdRef.current) {
        try {
          const items = await pluginManager.getCatalogContent('plurtasko', 'plurtasko-latest-anime', 'anime', 0, 20)
          if (myReqId !== reqIdRef.current) return
          const safeItems = (items || []).filter(item => isAllowedInProfile(item, profile))
          if (safeItems.length > 0) {
            setRows(prev => [{ title: 'Últimos episodios', items: safeItems, key: 'anime-latest-eps', ord: -1 }, ...prev])
          }
        } catch (e) { /* skip */ }
      }

      // Series tab: latest published episodes (PoseidonHD2 /episodios).
      if (tab === 'series' && myReqId === reqIdRef.current) {
        try {
          const items = await pluginManager.getCatalogContent('plurtasko', 'plurtasko-latest-series', 'series', 0, 20)
          if (myReqId !== reqIdRef.current) return
          const safeItems = (items || []).filter(item => isAllowedInProfile(item, profile))
          if (safeItems.length > 0) {
            setRows(prev => [{ title: 'Últimos episodios', items: safeItems, key: 'series-latest-eps', ord: -1 }, ...prev])
          }
        } catch (e) { /* skip */ }
      }

    }
    loadContent()
    // Deps acotadas: `homePrefs` entero recargaba la home al tocar
    // cualquier toggle de Personalizar; `platformCatalogs` tiene su
    // propio efecto abajo (antes re-disparaba TODA la carga al resolverse).
  }, [tab, selectedCat, profile, homePrefs?.order?.[tab], homePrefs?.hidden?.[tab]])

  // Filas de plataformas streaming: efecto propio — cargarlas dentro de
  // loadContent obligaba a re-fetchear los catálogos TMDB cada vez que
  // cambiaba platformCatalogs o un toggle de plataforma.
  const platReqRef = useRef(0)
  useEffect(() => {
    const myPlat = ++platReqRef.current
    const type = TAB_TYPE[tab] || 'movie'
    const selectedPlatforms = new Set(homePrefs.platforms?.[tab] || [])
    const selectedGenres = new Set(homePrefs.platformGenres?.[tab] || [])
    // Quitar filas de plataformas deseleccionadas o del tab anterior.
    setRows(prev => prev.filter(r => !String(r.key).startsWith('streaming-')))
    const enabledCatalogs = platformCatalogs.filter(c =>
      c.type === type && selectedPlatforms.has(c.key))
    if (!enabledCatalogs.length) return
    const platOrder = new Map(enabledCatalogs.map((c, i) => [`streaming-${c.key}`, i]))
    Promise.allSettled(enabledCatalogs.map(async catalog => {
      const items = await getStreamingPlatformCatalogContent(catalog, {
        limit: selectedGenres.size ? 96 : 20,
      })
      if (myPlat !== platReqRef.current) return
      const safeItems = items.filter(item => isAllowedInProfile(item, profile))
      const prefix = `streaming-${catalog.key}`
      const catalogRows = safeItems.length
        ? [{ title: catalog.name, items: safeItems.slice(0, 20), key: prefix, ord: 1000 + (platOrder.get(prefix) ?? 0) }]
        : []
      for (const genre of STREAMING_GENRES) {
        if (!selectedGenres.has(genre.id)) continue
        const matches = filterStreamingCatalogByGenre(safeItems, genre.id)
        if (matches.length) {
          catalogRows.push({
            title: `${catalog.name} · ${genre.name}`,
            items: matches.slice(0, 20),
            key: `${prefix}:genre:${genre.id}`,
            ord: 1000 + (platOrder.get(prefix) ?? 0),
          })
        }
      }
      setRows(prev => [
        ...prev.filter(row => row.key !== prefix && !row.key.startsWith(`${prefix}:genre:`)),
        ...catalogRows,
      ].sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9)))
    }))
  }, [tab, profile, platformCatalogs, homePrefs?.platforms?.[tab], homePrefs?.platformGenres?.[tab]])

  const allCats = orderedCategories(TAB_CATS[tab] || MOVIE_CATS, homePrefs, tab)
  const hiddenCats = new Set(homePrefs.hidden?.[tab] || [])
  const cats = allCats.filter(c => !hiddenCats.has(c.id))
  const saveHomePrefs = (next) => {
    setHomePrefs(next)
    try { setItemSync(HOME_PREFS_KEY, JSON.stringify(next)) } catch { /* storage lleno */ }
  }
  const moveCategory = (index, direction) => {
    const order = allCats.map(c => c.id)
    const target = index + direction
    if (target < 0 || target >= order.length) return
    ;[order[index], order[target]] = [order[target], order[index]]
    saveHomePrefs({ ...homePrefs, order: { ...homePrefs.order, [tab]: order } })
  }
  const toggleCategory = (id) => {
    const hidden = new Set(homePrefs.hidden?.[tab] || [])
    hidden.has(id) ? hidden.delete(id) : hidden.add(id)
    saveHomePrefs({ ...homePrefs, hidden: { ...homePrefs.hidden, [tab]: [...hidden] } })
  }
  const toggleStreamingCatalog = (key) => {
    const selected = new Set(homePrefs.platforms?.[tab] || [])
    selected.has(key) ? selected.delete(key) : selected.add(key)
    saveHomePrefs({ ...homePrefs, platforms: { ...homePrefs.platforms, [tab]: [...selected] } })
  }
  const toggleStreamingGenre = (genreId) => {
    const selected = new Set(homePrefs.platformGenres?.[tab] || [])
    selected.has(genreId) ? selected.delete(genreId) : selected.add(genreId)
    saveHomePrefs({ ...homePrefs, platformGenres: { ...homePrefs.platformGenres, [tab]: [...selected] } })
  }
  const visiblePlatformCatalogs = platformCatalogs.filter(c => c.type === TAB_TYPE[tab])
  const enabledPlatformCatalogs = new Set(homePrefs.platforms?.[tab] || [])
  const enabledPlatformGenres = new Set(homePrefs.platformGenres?.[tab] || [])
  const cardSize = homePrefs.cardSize || 'normal'

  return (
    <div className="p-4 lg:p-6">
      <header className="flex items-end justify-between gap-3 mb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary-400">Descubre algo nuevo</p>
          <h1 className="text-3xl font-bold tracking-tight text-white">Inicio</h1>
        </div>
        <button
          type="button"
          data-tv-card
          aria-expanded={customizing}
          onClick={() => setCustomizing(v => !v)}
          className="inline-flex items-center gap-2 rounded-xl border border-dark-700 bg-dark-800 px-3 py-2 text-sm text-dark-200 hover:border-primary-500/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
        >
          <SlidersHorizontal size={16} /> Personalizar
        </button>
      </header>

      <ContinueWatching />
      <NewEpisodesNotice />

      {customizing && (
        <section className="mb-5 rounded-2xl border border-dark-700 bg-dark-800/70 p-4" aria-label="Personalizar portada">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-white">Tu portada</h2>
              <p className="text-xs text-dark-400">Ordena u oculta filas. Se guarda por sección.</p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-dark-900 p-1" aria-label="Tamaño de tarjetas">
              {['compact', 'normal', 'large'].map((size, i) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={cardSize === size}
                  onClick={() => saveHomePrefs({ ...homePrefs, cardSize: size })}
                  className={`rounded-md px-2.5 py-1 text-xs ${cardSize === size ? 'bg-primary-600 text-white' : 'text-dark-300 hover:text-white'}`}
                >{['Compactas', 'Medianas', 'Grandes'][i]}</button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            {allCats.map((cat, i) => (
              <div key={cat.id} className="flex items-center gap-2 rounded-lg bg-dark-900/70 px-3 py-2">
                <span className={`flex-1 truncate text-sm ${hiddenCats.has(cat.id) ? 'text-dark-500 line-through' : 'text-dark-200'}`}>{cat.name}</span>
                <button type="button" onClick={() => moveCategory(i, -1)} disabled={i === 0} aria-label={`Subir ${cat.name}`} className="rounded p-1 text-dark-400 hover:text-white disabled:opacity-30"><ChevronUp size={16} /></button>
                <button type="button" onClick={() => moveCategory(i, 1)} disabled={i === allCats.length - 1} aria-label={`Bajar ${cat.name}`} className="rounded p-1 text-dark-400 hover:text-white disabled:opacity-30"><ChevronDown size={16} /></button>
                <button type="button" onClick={() => toggleCategory(cat.id)} aria-label={`${hiddenCats.has(cat.id) ? 'Mostrar' : 'Ocultar'} ${cat.name}`} className="rounded p-1 text-dark-400 hover:text-primary-300">
                  {hiddenCats.has(cat.id) ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            ))}
          </div>
          <div className="mt-4 border-t border-dark-700 pt-4">
            <h3 className="mb-1 text-sm font-semibold text-white">Catálogos de plataformas</h3>
            <p className="mb-3 text-xs text-dark-400">Activa filas de Netflix, HBO Max, Prime Video y otras. Solo se consultan al activarlas; la reproducción sigue buscando fuentes en OctoStream.</p>
            {platformCatalogsLoading ? (
              <p className="text-xs text-dark-500">Cargando plataformas disponibles…</p>
            ) : platformCatalogError ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-amber-300">{platformCatalogError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setPlatformCatalogError('')
                    setPlatformCatalogsLoading(true)
                    setPlatformCatalogReload(v => v + 1)
                  }}
                  className="rounded-lg bg-dark-700 px-2.5 py-1.5 text-dark-200 hover:text-white"
                >Reintentar</button>
              </div>
            ) : visiblePlatformCatalogs.length ? (
              <div className="flex flex-wrap gap-2">
                {visiblePlatformCatalogs.map(catalog => {
                  const active = enabledPlatformCatalogs.has(catalog.key)
                  return (
                    <button
                      key={catalog.key}
                      type="button"
                      data-tv-card
                      aria-pressed={active}
                      onClick={() => toggleStreamingCatalog(catalog.key)}
                      className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${active ? 'border-primary-500 bg-primary-600/25 text-white' : 'border-dark-700 bg-dark-900 text-dark-300 hover:border-dark-500 hover:text-white'}`}
                    >{active ? '✓ ' : '+ '}{catalog.name}</button>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-dark-500">No hay catálogos de plataformas disponibles.</p>
            )}
            {!platformCatalogsLoading && !platformCatalogError && visiblePlatformCatalogs.length > 0 && (
              <div className="mt-4 border-t border-dark-700/70 pt-4">
                <h4 className="mb-1 text-sm font-semibold text-white">Géneros de plataformas</h4>
                <p className="mb-3 text-xs text-dark-400">
                  Activa géneros para crear filas como «Netflix · Comedia» o «HBO Max · Terror» en las plataformas seleccionadas.
                </p>
                <div className="flex flex-wrap gap-2">
                  {STREAMING_GENRES.map(genre => {
                    const active = enabledPlatformGenres.has(genre.id)
                    return (
                      <button
                        key={genre.id}
                        type="button"
                        data-tv-card
                        aria-pressed={active}
                        onClick={() => toggleStreamingGenre(genre.id)}
                        className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${active ? 'border-emerald-500 bg-emerald-600/20 text-white' : 'border-dark-700 bg-dark-900 text-dark-300 hover:border-dark-500 hover:text-white'}`}
                      >{active ? '✓ ' : '+ '}{genre.name}</button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Tab selector: Películas / Series / Anime / Dorama */}
      <div className="flex gap-2 mb-4 mt-6 flex-wrap" data-tv-row>
        <Chip active={tab === 'movie'} icon={Film} onClick={() => { setTab('movie'); setSelectedCat(null) }}>Películas</Chip>
        <Chip active={tab === 'series'} icon={Tv} onClick={() => { setTab('series'); setSelectedCat(null) }}>Series</Chip>
        <Chip active={tab === 'anime'} icon={PlayCircle} onClick={() => { setTab('anime'); setSelectedCat(null) }}>Anime</Chip>
        <Chip active={tab === 'dorama'} icon={Globe} onClick={() => { setTab('dorama'); setSelectedCat(null) }}>Dorama</Chip>
      </div>

      {/* Category selector */}
      <div className="flex flex-wrap gap-2 mb-6" data-tv-row>
        <Chip size="sm" active={selectedCat === null} onClick={() => setSelectedCat(null)}>Todas</Chip>
        {cats.map(cat => (
          <Chip key={cat.id} size="sm" active={selectedCat === cat.id} onClick={() => setSelectedCat(cat.id)}>
            {cat.name}
          </Chip>
        ))}
      </div>

      {loading ? (
        selectedCat
          ? <SkeletonGrid />
          : <div className="space-y-8"><SkeletonRow /><SkeletonRow /><SkeletonRow /></div>
      ) : selectedCat ? (
        // Single category: hero (tema destacado) + full-screen grid
        gridItems.length === 0 ? (
          <EmptyState icon={Clapperboard}>No hay contenido disponible</EmptyState>
        ) : (
          <>
            {homeTheme === 'destacado' && catHeroItems.length > 0 && (
              <HomeHero items={catHeroItems} />
            )}
            <MediaGrid size={cardSize}>
              {gridItems.map(item => (
                <ContentCard key={`${item.type}-${item.id}`} item={item} />
              ))}
            </MediaGrid>
          </>
        )
      ) : (
        // "Todas": horizontal rows (clasico), hero+rows (destacado) o
        // parrilla densa (rejilla) según el tema de Apariencia.
        rows.length === 0 ? (
          <EmptyState icon={Clapperboard}>No hay contenido disponible</EmptyState>
        ) : homeTheme === 'rejilla' ? (
          rows.map((row) => (
            <section key={row.key} className="mb-8">
              <h2 className="text-xl font-bold text-white mb-3 px-1">{row.title}</h2>
              <MediaGrid size="dense">
                {row.items.map(item => (
                  <ContentCard key={`${item.type}-${item.id}`} item={item} />
                ))}
              </MediaGrid>
            </section>
          ))
        ) : (
          <>
            {homeTheme === 'destacado' && heroItems.length > 0 && (
              <HomeHero items={heroItems} />
            )}
            {rows.map((row) => (
              <ContentRow key={row.key} title={row.title} items={row.items} cardSize={cardSize} />
            ))}
          </>
        )
      )}
    </div>
  )
}
