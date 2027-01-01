// cuevana3.eu — el portal grande de peliculas/series en español y latino.
// Verificado live dic/2026: Next.js server-rendered SIN Cloudflare challenge.
// Todo el contenido viaja en el payload __NEXT_DATA__ de cada página — no
// hace falta ejecutar JS:
//
//   busqueda   /search?q={q} → pageProps.movies[] + series[] con TMDbId,
//              titles.name, releaseDate, slug.name
//   catalogo   /peliculas?page=N (24/página, ~800 páginas) /series?page=N
//              /peliculas/estrenos /series/estrenos /peliculas/tendencias/semana
//   pelicula   /ver-pelicula/{slug} → pageProps.thisMovie: videos.{latino,
//              spanish,english,japanese}[] {cyberlocker,result,quality}
//   serie      /ver-serie/{slug} → pageProps.thisSerie: seasons[] con
//              episodes[] completos (number + slug)
//   episodio   /episodio/{name}-temporada-{T}-episodio-{E} → pageProps.episode
//              con el mismo esquema videos por idioma
//   streams    result es https://player.cuevana3.eu/player.php?h={token} —
//              página intermedia (10KB) que contiene la URL real del hoster
//              (voe.sx/e/, doodstream, streamwish…) extraíble por regex, sin
//              JS. Los hosters los resuelve el motor habitual de OctoStream.
//   ids        los items llevan #tmdb-{id} en la url (fragmento — no se envía
//              al servidor) y extractId lo recupera para que validateById
//              confirme el match por TMDB id.

import { matchesQueryLoose } from '../scraper.js'
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, makeHostRotator, makeHtmlFetcher } from '../http.js'

// cuevana3.eu ya no sirve el portal — el vivo es wv3.cuevana3.eu (dic/2026).
const HOSTS = [
  'https://wv3.cuevana3.eu',
  'https://cuevana3.eu',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_cuevana')
const fetchHost = makeHtmlFetcher(rotator, fetchHtml)
const HOST = HOSTS[0]
const PLAYER = 'https://player.cuevana3.eu'

const LANG_MAP = { latino: 'Lat', spanish: 'Esp', english: 'ENG', japanese: 'Jap' }

function nextDataOf(html) {
  const m = html?.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)
  if (!m) return null
  try { return JSON.parse(m[1]).props?.pageProps || null } catch { return null }
}

function yearOf(dateStr) {
  const y = parseInt(String(dateStr || '').slice(0, 4), 10)
  return Number.isInteger(y) ? y : null
}

// El slug publico es el ultimo segmento de url.slug ("movies/603/matrix" → "matrix")
function slugOf(entry) {
  const path = entry?.url?.slug || ''
  return path.split('/').pop() || null
}

function isSerieEntry(entry) {
  return (entry?.url?.slug || '').startsWith('series/')
}

function movieToItem(m) {
  const slug = slugOf(m)
  if (!slug || !m?.titles?.name) return null
  return {
    id: `cuevana:movie:${slug}`,
    url: `${HOST}/ver-pelicula/${slug}#tmdb-${m.TMDbId || ''}`,
    type: CONTENT_TYPES.MOVIE,
    name: m.titles.name,
    title: m.titles.name,
    year: yearOf(m.releaseDate),
    poster: m.images?.poster || null,
    pluginId: 'plurtasko',
  }
}

function serieToItem(s) {
  const slug = slugOf(s)
  if (!slug || !s?.titles?.name) return null
  return {
    id: `cuevana:serie:${slug}`,
    url: `${HOST}/ver-serie/${slug}#tmdb-${s.TMDbId || ''}`,
    type: CONTENT_TYPES.SERIES,
    name: s.titles.name,
    title: s.titles.name,
    year: yearOf(s.releaseDate),
    poster: s.images?.poster || null,
    pluginId: 'plurtasko',
  }
}

// Extrae la URL real del hoster de la página intermedia player.php
async function resolvePlayerToken(playerUrl, signal) {
  const html = await fetchHtml(playerUrl, signal, { referer: `${rotator.working}/` })
  if (!html) return null
  // hosters habituales de la red cuevana — voe, doodstream, streamwish,
  // filemoon, mixdrop, vidhide, upstream… patrón genérico de embed externo
  const m = html.match(/https?:\/\/(?:[a-z0-9-]+\.)*(?:voe\.sx|voesx|doodstream|dood\.|dsvplay|streamwish|swish|filemoon|mixdrop|vidhide|upstream|luluvdo|hexupload|vidmoly|userload|embedrise|ultrastream)[^"'\s\\<>]*/i)
    || html.match(/https?:\/\/(?!player\.cuevana3|cuevana3|www\.google|fonts|cloudflare|ajax|api\.|ads|analytics|disqus|facebook|twitter|gstatic|jquery)[a-z0-9.-]+\.[a-z]{2,}\/(?:e|embed|v|d|f)\/[a-z0-9]+[^"'\s\\<>]*/i)
  return m ? m[0] : null
}

async function videosToStreams(videos, signal) {
  if (!videos || typeof videos !== 'object') return []
  const jobs = []
  for (const [langKey, entries] of Object.entries(videos)) {
    if (!Array.isArray(entries) || !entries.length) continue
    const lang = LANG_MAP[langKey] || langKey
    for (const entry of entries.slice(0, 4)) {
      if (!entry?.result) continue
      jobs.push({ lang, entry })
    }
  }
  const resolved = await Promise.all(jobs.map(async ({ lang, entry }) => {
    const hosterUrl = await resolvePlayerToken(entry.result, signal)
    if (!hosterUrl) return null
    return {
      name: `${entry.cyberlocker || 'server'} (${lang})`,
      url: hosterUrl,
      streamType: 'embed',
      server: entry.cyberlocker || 'cuevana',
      lang,
      quality: entry.quality || null,
      pluginName: 'Cuevana3',
      pluginId: 'plurtasko',
    }
  }))
  return resolved.filter(Boolean)
}

export const cuevana = {
  id: 'cuevana',
  name: 'Cuevana3',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'cuevana-movies', name: 'Cuevana3: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'cuevana-series', name: 'Cuevana3: Series', type: CONTENT_TYPES.SERIES },
    { id: 'cuevana-trending', name: 'Cuevana3: Tendencias', type: CONTENT_TYPES.MOVIE },
  ],

  // validateById: el fragmento #tmdb-{id} del url lleva el TMDB id real
  extractId(url) {
    const m = String(url || '').match(/#tmdb-(\d+)/)
    return m ? parseInt(m[1], 10) : null
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const base = catId === 'cuevana-series' ? '/series'
      : catId === 'cuevana-trending' ? '/peliculas/tendencias/semana'
      : '/peliculas'
    const sep = base.includes('?') ? '&' : '?'
    const { html } = await fetchHost(`${base}${sep}page=${page}`, signal)
    const pp = nextDataOf(html)
    if (!pp) return []
    const arr = pp.movies || pp.series || pp.results
      || Object.values(pp).find(v => Array.isArray(v) && v.length > 3 && v[0]?.slug?.name)
      || []
    const isSerie = catId === 'cuevana-series'
    const items = arr.map(isSerie ? serieToItem : movieToItem).filter(Boolean)
    return items.slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES) return []
    const { html } = await fetchHost(`/search?q=${encodeURIComponent(query)}`, signal)
    const pp = nextDataOf(html)
    if (!pp) return []
    // la busqueda mezcla todo en movies[] (y a veces series[]) — se
    // distingue por url.slug
    const items = []
    for (const entry of [...(pp.movies || []), ...(pp.series || [])]) {
      const serie = isSerieEntry(entry)
      if (type === CONTENT_TYPES.MOVIE && serie) continue
      if (type === CONTENT_TYPES.SERIES && !serie) continue
      const it = serie ? serieToItem(entry) : movieToItem(entry)
      if (it) items.push(it)
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const raw = String(id)
    const serieM = raw.match(/^cuevana:serie:([a-z0-9-]+)$/)
    const movieM = raw.match(/^cuevana:movie:([a-z0-9-]+)$/)
    if (serieM) {
      const html = await fetchHtml(`${rotator.working}/ver-serie/${serieM[1]}`, signal)
      const pp = nextDataOf(html)
      const s = pp?.thisSerie
      if (!s) return null
      const episodes = []
      for (const season of s.seasons || []) {
        if (!season.number || season.number < 1) continue
        for (const ep of season.episodes || []) {
          if (!ep?.number) continue
          episodes.push({
            id: `cuevana:ep:${serieM[1]}:${season.number}:${ep.number}`,
            name: ep.title || `Episodio ${ep.number}`,
            season: season.number,
            episode: ep.number,
          })
        }
      }
      return {
        id,
        type: CONTENT_TYPES.SERIES,
        name: s.titles?.name || serieM[1],
        title: s.titles?.name || serieM[1],
        poster: s.images?.poster || null,
        backdrop: s.images?.backdrop || s.images?.poster || null,
        description: s.overview || '',
        year: yearOf(s.releaseDate),
        episodes,
        pluginId: 'plurtasko',
      }
    }
    if (movieM) {
      const html = await fetchHtml(`${rotator.working}/ver-pelicula/${movieM[1]}`, signal)
      const pp = nextDataOf(html)
      const m = pp?.thisMovie
      if (!m) return null
      return {
        id,
        type: CONTENT_TYPES.MOVIE,
        name: m.titles?.name || movieM[1],
        title: m.titles?.name || movieM[1],
        poster: m.images?.poster || null,
        backdrop: m.images?.backdrop || m.images?.poster || null,
        description: m.overview || '',
        year: yearOf(m.releaseDate),
        episodes: [],
        pluginId: 'plurtasko',
      }
    }
    return null
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    // episodio de serie
    const epM = raw.match(/^cuevana:ep:([a-z0-9-]+):(\d+):(\d+)$/)
    if (epM) {
      const [, name, season, epNum] = epM
      const html = await fetchHtml(`${rotator.working}/episodio/${name}-temporada-${season}-episodio-${epNum}`, signal)
      const pp = nextDataOf(html)
      // El payload del episodio ha cambiado de nombre entre despliegues —
      // aceptar cualquier campo que traiga .videos.
      const ep = pp?.episode || pp?.thisEpisode
        // videos es un OBJETO por idioma ({latino:[], spanish:[]}) — el
        // Array.isArray nunca era true y el fallback estaba muerto.
        || Object.values(pp || {}).find(v => v?.videos && typeof v.videos === 'object' && !Array.isArray(v.videos))
      if (!ep?.videos) return []
      return videosToStreams(ep.videos, signal)
    }
    // película
    const movieM = raw.match(/^cuevana:movie:([a-z0-9-]+)$/)
    if (movieM) {
      const html = await fetchHtml(`${rotator.working}/ver-pelicula/${movieM[1]}`, signal)
      const pp = nextDataOf(html)
      const movie = pp?.thisMovie || Object.values(pp || {}).find(v => v?.videos && typeof v.videos === 'object' && !Array.isArray(v.videos))
      if (!movie?.videos) return []
      return videosToStreams(movie.videos, signal)
    }
    return []
  },
}
