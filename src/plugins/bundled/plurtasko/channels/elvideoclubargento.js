// El Videoclub Argento (www.elvideoclubargento.com.ar) — SPA estática de una
// sola página con TODO el catálogo de cine argentino embebido en la home
// (~4MB HTML raw, sin CF — fetch directo). Verificado live dic/2026:
//   const MOVIES = [{t,d,y,m,l,titulo_original,pais,guion,fotografia,
//                    sinopsis,duracion,tmdb_id,poster,elenco,productora,
//                    musica,genero:[],imdb_id}] — 3.265 entradas.
//     `l` = enlace "ver" principal: 3.234 ok.ru/video/{id} (reproducible
//           como https://ok.ru/videoembed/{id}), 29 drive.google.com
//           /file/d/{id}/view (embed), 2 yts.mx (página — se emite embed).
//     `m` = "también en" otras plataformas (casi todas de pago: netflix,
//           amazon, cine.ar…) — solo se emiten las gratuitas (youtube/vimeo).
//   const SECCIONES = [{nombre,descripcion,links:[l…],fijo}] — 14 listas
//     curadas por link; "Últimas subidas" lleva fijo:true.
//   SIN fichas ni paginación server-side: catálogo = ventana del array;
//   el grid visible lo monta el JS de la página (el HTML raw tiene
//   <div id="grid"></div> vacío — hay que parsear MOVIES, no las cards).
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www.elvideoclubargento.com.ar/'
// Plataformas de `m` gratuitas que sí reproducen embebidas — el resto son
// suscripciones (netflix, disney, play.cine.ar…) que solo añaden ruido.
const FREE_M_RE = /^https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|vimeo\.com)\//i

// Extrae `const NAME = [ … ];` del <script> embebido: array JSON literal de
// una línea. Walk de llaves respetando strings/escapes (non-greedy regex se
// cortaría en el primer `]` de "m":[]).
function extractConstArray(html, name) {
  const at = html.indexOf(`const ${name} =`)
  if (at < 0) return []
  const start = html.indexOf('[', at)
  if (start < 0) return []
  let depth = 0, inStr = false, esc = false
  for (let j = start; j < html.length; j++) {
    const c = html[j]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) {
      try { return JSON.parse(html.slice(start, j + 1)) } catch { return [] }
    }
  }
  return []
}

// Home parseada (MOVIES + SECCIONES) con caché corta: fetchHtml ya cachea
// 60s el HTML, pero reparsing 3.5MB por getCatalog+getStreams es gratis.
let siteCache = { ts: 0, movies: [], byLink: new Map(), secciones: [] }
async function loadSite(signal) {
  if (Date.now() - siteCache.ts < 60000 && siteCache.movies.length) return siteCache
  const html = await fetchHtml(HOST, signal)
  if (!html) return siteCache.movies.length ? siteCache : { ts: 0, movies: [], byLink: new Map(), secciones: [] }
  const movies = extractConstArray(html, 'MOVIES')
  const secciones = extractConstArray(html, 'SECCIONES')
  const byLink = new Map()
  for (const m of movies) if (m?.l) byLink.set(m.l, m)
  siteCache = { ts: Date.now(), movies, byLink, secciones }
  return siteCache
}

function toItem(m) {
  const title = String(m.t || '').trim()
  if (!title || !m.l) return null
  return {
    id: `elvideoclubargento:${m.l}`,
    type: CONTENT_TYPES.MOVIE,
    name: title,
    title,
    poster: m.poster || null,
    year: m.y || null,
    description: m.sinopsis || '',
    genres: Array.isArray(m.genero) ? m.genero : [],
    imdbId: m.imdb_id || undefined,
    tmdbId: m.tmdb_id || undefined,
    director: m.d || '',
    url: m.l,
    pluginId: 'plurtasko',
  }
}

function okEmbed(link) {
  const vid = link.match(/ok\.ru\/video(?:embed)?\/(\d+)/i)?.[1]
  return vid ? `https://ok.ru/videoembed/${vid}` : null
}

function toStream(url, extraName = '') {
  const isDrive = /drive\.google\.com|docs\.google\.com/i.test(url)
  const server = isDrive ? 'gdrive' : (detectServerFromUrl(url) || 'embed')
  return {
    name: `Videoclub Argento ${server}${extraName}`,
    lang: 'Arg',
    url,
    streamType: isDrive ? 'embed' : normalizeServer(server),
    quality: '',
    server,
    pluginName: 'Videoclub Argento',
    pluginId: 'plurtasko',
  }
}

export const elvideoclubargento = {
  id: 'elvideoclubargento',
  name: 'El Videoclub Argento',
  defaultLang: 'Arg',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'elvideoclubargento-ultimas', name: 'Videoclub Argento: Últimas subidas', type: CONTENT_TYPES.MOVIE },
    { id: 'elvideoclubargento-catalogo', name: 'Videoclub Argento: Catálogo', type: CONTENT_TYPES.MOVIE },
    { id: 'elvideoclubargento-mujeres', name: 'Videoclub Argento: Dirigidas por mujeres', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const { movies, byLink, secciones } = await loadSite(signal)
    let entries = movies
    if (catId === 'elvideoclubargento-ultimas') {
      const sec = secciones.find(s => s?.fijo) || secciones[0]
      entries = (sec?.links || []).map(l => byLink.get(l)).filter(Boolean)
    } else if (catId === 'elvideoclubargento-mujeres') {
      const sec = secciones.find(s => /mujeres/i.test(s?.nombre || ''))
      entries = (sec?.links || []).map(l => byLink.get(l)).filter(Boolean)
    } else if (catId !== 'elvideoclubargento-catalogo') {
      return []
    }
    return entries.slice(skip, skip + top).map(toItem).filter(Boolean)
  },

  async getMeta({ id: metaId, signal }) {
    const link = metaId.replace('elvideoclubargento:', '')
    const { byLink } = await loadSite(signal)
    const m = byLink.get(link)
    if (!m) return null
    const item = toItem(m)
    if (!item) return null
    return {
      ...item,
      backdrop: item.poster,
      runtime: m.duracion ? `${m.duracion} min` : '',
      country: m.pais || '',
      cast: Array.isArray(m.elenco) ? m.elenco : [],
    }
  },

  async getStreams({ id: streamId, signal }) {
    const link = streamId.replace('elvideoclubargento:', '')
    const { byLink } = await loadSite(signal)
    const m = byLink.get(link)
    if (!m) return []
    const streams = []
    const seen = new Set()
    const push = (url, tag = '') => {
      if (!/^https?:/i.test(url) || seen.has(url)) return
      seen.add(url)
      streams.push(toStream(url, tag))
    }
    // `l` principal: ok.ru/video/{id} → embed reproducible videoembed/{id}.
    push(okEmbed(m.l) || m.l)
    // `m` solo gratis (youtube/vimeo) — el resto son plataformas de pago.
    for (const alt of m.m || []) {
      if (FREE_M_RE.test(alt)) push(alt, ' alt')
    }
    return streams
  },

  async search({ query, signal }) {
    const { movies } = await loadSite(signal)
    return movies
      .filter(m => matchesQueryLoose(query, m.t) || matchesQueryLoose(query, m.titulo_original))
      .slice(0, 100)
      .map(toItem)
      .filter(Boolean)
  },
}
