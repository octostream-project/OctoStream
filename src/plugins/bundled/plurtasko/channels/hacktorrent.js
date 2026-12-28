// HackTorrent (hacktorrent.cc) — películas, series y anime en español por
// torrent (magnets). SPA React sobre WordPress (tema wpreact) con API REST
// propia abierta — sin anti-bot. Integración:
//
//   catálogo   GET /wp-json/wpreact/v1/{movies|series|animes}?page=N
//              → {movies|series|animes:[…], total, pages} (10 por página;
//              posts_per_page lo sube). Tarjetas con título, overview,
//              poster TMDB (featured) y año.
//   búsqueda   GET /wp-json/wpreact/v1/search?query={q} → {results:[…]}
//              con type 'pelicula'|'serie'|'anime' (param `query`, no `s`).
//   streams    GET /wp-json/wpreact/v1/{movie|serie|anime}/{slug}
//              → downloads[] {quality,size,season?,episode?,language,
//              download_link:"magnet:?xt=…"}. Películas: magnets directos;
//              anime/series: magnets por episodio (season+episode). La
//              API de series suele devolver la ficha sin downloads.
//              Streams emitidos como streamType 'torrent' (motor P2P local).

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { extractQualityFromText, detectLangFromText } from '../meta.js'
import { matchesQueryLoose } from '../scraper.js'

const HOST = 'https://hacktorrent.cc'
const API = `${HOST}/wp-json/wpreact/v1`
const PAGE_SIZE = 50 // posts_per_page máximo útil (el default del sitio es 10)

// endpoint lista → endpoint ficha → campo del array en la respuesta
const SECTIONS = {
  movie: { list: 'movies', detail: 'movie', items: 'movies', type: CONTENT_TYPES.MOVIE },
  serie: { list: 'series', detail: 'serie', items: 'series', type: CONTENT_TYPES.SERIES },
  anime: { list: 'animes', detail: 'anime', items: 'animes', type: CONTENT_TYPES.ANIME },
}
// `type` tal y como lo devuelve la búsqueda
const SEARCH_TYPE_MAP = { pelicula: 'movie', movie: 'movie', serie: 'serie', series: 'serie', anime: 'anime' }

async function fetchJson(url, signal) {
  const raw = await fetchHtml(url, signal)
  if (!raw) return null
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
}

function toItem(section, p) {
  const name = decodeEntities(String(p?.title || '')).trim()
  if (!name || !p?.slug) return null
  return {
    id: `hacktorrent:${section}:${p.slug}`,
    type: SECTIONS[section].type,
    name,
    title: name,
    poster: p.featured || null,
    backdrop: p.background_image || null,
    description: p.overview || null,
    year: parseInt(p.year || p.years, 10) || null,
    url: `${HOST}/${section === 'movie' ? 'pelicula' : section}/${p.slug}/`,
    pluginId: 'plurtasko',
  }
}

function detailOf(id) {
  const m = String(id).match(/^hacktorrent:(movie|serie|anime):(.+)$/)
  return m ? { section: m[1], slug: m[2] } : null
}

// Etiqueta de idioma a partir del campo `language` + el nombre del release.
function langOf(d) {
  return detectLangFromText(`${d.language || ''} ${d.download_link || ''}`) || 'Lat'
}

function downloadToStream(section, d, fallbackQuality) {
  const magnet = d?.download_link
  if (typeof magnet !== 'string' || !magnet.startsWith('magnet:?')) return null
  // El dn= del magnet trae el nombre del release (calidad/audio reales).
  const dn = decodeURIComponent((magnet.match(/[?&]dn=([^&]+)/) || [])[1] || '').replace(/\+/g, ' ')
  const quality = extractQualityFromText(`${d.quality || ''} ${dn}`) || fallbackQuality || 'HD'
  const lang = langOf(d)
  const label = dn || `${section === 'movie' ? 'Película' : 'Episodio'} ${d.quality || ''}`.trim()
  return {
    name: `HackTorrent (${lang}) ${quality}${d.size ? ` ${d.size}` : ''}`,
    url: magnet,
    streamType: 'torrent',
    quality,
    server: 'HackTorrent',
    lang,
    title: label,
    pluginName: 'HackTorrent',
    pluginId: 'plurtasko',
  }
}

async function fetchDetail(section, slug, signal) {
  const d = await fetchJson(`${API}/${SECTIONS[section].detail}/${encodeURIComponent(slug)}`, signal)
  return d && d.slug ? d : null
}

export const hacktorrent = {
  id: 'hacktorrent',
  name: 'HackTorrent',
  defaultLang: 'Esp',
  // SERIES eliminado del tipo declarado (sonda dic/2026): la API de ficha
  // de series devuelve SIEMPRE downloads:[] — 0 episodios y 0 streams en
  // todo el catálogo. Las fichas de película y anime sí traen magnets.
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'hacktorrent-movies', name: 'HackTorrent: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'hacktorrent-animes', name: 'HackTorrent: Anime', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 40, signal }) {
    const section = { 'hacktorrent-movies': 'movie', 'hacktorrent-series': 'serie', 'hacktorrent-animes': 'anime' }[id]
    if (!section) return []
    const page = Math.floor(skip / PAGE_SIZE) + 1
    const data = await fetchJson(`${API}/${SECTIONS[section].list}?posts_per_page=${PAGE_SIZE}&page=${page}`, signal)
    const items = data?.[SECTIONS[section].items]
    if (!Array.isArray(items)) return []
    return items.map(p => toItem(section, p)).filter(Boolean)
      .slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async search({ query, type, signal }) {
    const data = await fetchJson(`${API}/search?query=${encodeURIComponent(query)}`, signal)
    if (!Array.isArray(data?.results)) return []
    return data.results.map(r => {
      const section = SEARCH_TYPE_MAP[String(r.type || '').toLowerCase()]
      if (!section) return null
      // Fichas de serie sin downloads nunca — no emitirlas en búsqueda.
      if (section === 'serie') return null
      if (type && SECTIONS[section].type !== type) return null
      return toItem(section, r)
    }).filter(Boolean)
      // La búsqueda WP casa por palabra suelta — podar el ruido.
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const ref = detailOf(id)
    if (!ref) return null
    const d = await fetchDetail(ref.section, ref.slug, signal)
    if (!d) return null
    const item = toItem(ref.section, d)
    if (!item) return null
    // Episodios derivados de los downloads (season+episode por magnet).
    // Solo series/anime los traen; dedupe de la pareja S-E.
    const episodes = []
    const seen = new Set()
    for (const dl of d.downloads || []) {
      const s = parseInt(dl.season, 10) || 1
      const e = parseInt(dl.episode, 10) || 0
      if (!e || seen.has(`${s}x${e}`)) continue
      seen.add(`${s}x${e}`)
      episodes.push({
        id: `${id}#${s}x${e}`,
        name: `T${s} E${e}`,
        season: s,
        episode: e,
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    return {
      ...item,
      genres: typeof d.genres === 'string' && d.genres ? d.genres.split(',').map(g => g.trim()) : undefined,
      rating: parseFloat(d.imdb) || null,
      tmdbId: parseInt(d.tmdb_id, 10) || null,
      episodes,
    }
  },

  async getStreams({ id, season, episode, signal }) {
    const ref = detailOf(id)
    if (!ref) return []
    const d = await fetchDetail(ref.section, ref.slug, signal)
    const downloads = Array.isArray(d?.downloads) ? d.downloads : []
    if (ref.section === 'movie') {
      return downloads.map(dl => downloadToStream('movie', dl)).filter(Boolean)
    }
    // Serie/anime: solo los magnets del episodio pedido. Sin S-E pedido no
    // asumir el primero (reproduciría el capítulo equivocado).
    if (!season || !episode) return []
    return downloads
      .filter(dl => (parseInt(dl.season, 10) || 1) === season && parseInt(dl.episode, 10) === episode)
      .map(dl => downloadToStream(ref.section, dl))
      .filter(Boolean)
  },
}
