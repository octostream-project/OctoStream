// Cinezo (cinezo.st) — agregador de embeds por TMDB id (peliculas, tv,
// seccion /kdrama). Anti-bot de cookie+reload trivial: basta enviar la
// cookie czh que la propia pagina de challenge fija. Next.js SPA para
// search (client-side, no scrapeable) pero home/movies/kdrama server-
// rendered con tarjetas completas. Integracion:
//
//   catalogo  /movies y /kdrama — <a aria-label="Titulo" href="/movie|tv/{tmdbId}">
//             con rating/year en el markup
//   meta tv   pagina /tv/{id} — el payload RSC trae "episode_count":N por
//             season junto al nombre "Season N"
//   streams   /watch/movie/{id} o /watch/tv/{id} llevan iframe
//             player.cinezo.live/embed/movie/{id} | /embed/tv/{id}/{s}/{e}
//             — se emite como embed WebView (el player es JS-ofuscado,
//             devuelve 403 sin referer de cinezo.st)
//
//   busqueda GET /api/search?q={q} → array JSON TMDB multi-search
//             ({id, media_type:"movie"|"tv"|"person", title|name,
//             poster_path, release_date|first_air_date}) — la pagina
//             /search?q= es SPA pero el endpoint si es server-side.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { findSingleMatch, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://cinezo.st'
const PLAYER = 'https://player.cinezo.live'

// la cookie anti-bot la fija el propio challenge; si rota basta con
// re-leerla — el formato es estable (czh=hex)
const CZ_HEADERS = { Cookie: 'czh=1a2655a2ca' }

async function czFetch(url, signal) {
  const html = await fetchHtml(url, signal, CZ_HEADERS)
  // si el challenge cambio la cookie, extraerla del propio challenge y reintentar
  if (html && html.length < 3000 && html.includes('document.cookie')) {
    const k = html.match(/var k = "(czh=[a-f0-9]+)"/)?.[1]
    if (k) return fetchHtml(url, signal, { Cookie: k })
  }
  return html
}

function parseCards(html) {
  const items = []
  const seen = new Set()
  // Ventana tras el <a> para el poster (src/data-src de la img de la card).
  // GREEDY acotado: el lazy `?` sin nada detrás capturaba 0 chars → tail=''
  // y los posters nunca salían.
  const re = /<a aria-label="([^"]+)" class="[^"]*" href="\/(movie|tv)\/(\d+)">([\s\S]{0,500})/gi
  let m
  while ((m = re.exec(html))) {
    const [, title, kind, tmdbId, tail] = m
    if (seen.has(tmdbId)) continue
    seen.add(tmdbId)
    const isMovie = kind === 'movie'
    const poster = tail.match(/(?:data-src|src)="(https?:\/\/[^"]+\.(?:jpg|webp|png)[^"]*)"/i)?.[1] || null
    items.push({
      id: `cinezo:${isMovie ? 'movie' : 'tv'}:${tmdbId}`,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES,
      name: title,
      title,
      url: `${HOST}/${kind}/${tmdbId}`,
      poster,
      pluginId: 'plurtasko',
    })
  }
  return items
}

export const cinezo = {
  id: 'cinezo',
  name: 'Cinezo',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'cinezo-movies', name: 'Cinezo: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'cinezo-kdrama', name: 'Cinezo: KDrama', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const url = id === 'cinezo-kdrama' ? `${HOST}/kdrama` : `${HOST}/movies`
    const html = await czFetch(url, signal)
    if (!html) return []
    return parseCards(html).slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    // /search?q= es SPA client-side pero la propia app consume
    // /api/search?q= — JSON TMDB multi-search server-rendered.
    const raw = await czFetch(`${HOST}/api/search?q=${encodeURIComponent(query)}`, signal)
    if (!raw) return []
    let results
    try { results = JSON.parse(raw) } catch { return [] }
    if (!Array.isArray(results)) return []
    const items = []
    for (const r of results) {
      const isMovie = r.media_type === 'movie'
      if (r.media_type !== 'movie' && r.media_type !== 'tv') continue // person
      if (type === CONTENT_TYPES.MOVIE && !isMovie) continue
      if (type === CONTENT_TYPES.SERIES && isMovie) continue
      const title = (isMovie ? r.title : r.name) || r.original_title || r.original_name || ''
      if (!r.id || !title) continue
      const date = isMovie ? r.release_date : r.first_air_date
      items.push({
        id: `cinezo:${isMovie ? 'movie' : 'tv'}:${r.id}`,
        type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES,
        name: title,
        title,
        year: parseInt(String(date || '').slice(0, 4), 10) || null,
        url: `${HOST}/${isMovie ? 'movie' : 'tv'}/${r.id}`,
        poster: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : null,
        pluginId: 'plurtasko',
      })
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^cinezo:(movie|tv):(\d+)$/)
    if (!m) return null
    const [, kind, tmdbId] = m
    if (kind === 'movie') {
      const html = await czFetch(`${HOST}/movie/${tmdbId}`, signal)
      const meta = { id, type: CONTENT_TYPES.MOVIE, pluginId: 'plurtasko' }
      if (!html) return meta
      meta.name = meta.title = decodeEntities(findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || '').replace(/\s*[-–|].*cinezo.*$/i, '').trim()
      meta.poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<img[^>]*(?:data-src|src)="(https://image\\.tmdb\\.org/[^"]+)"') || null
      return meta
    }
    const html = await czFetch(`${HOST}/tv/${tmdbId}`, signal)
    const meta = { id, type: CONTENT_TYPES.SERIES, pluginId: 'plurtasko', episodes: [] }
    if (html) {
      meta.name = meta.title = decodeEntities(findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || '').replace(/\s*[-–|].*cinezo.*$/i, '').trim()
      meta.poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<img[^>]*(?:data-src|src)="(https://image\\.tmdb\\.org/[^"]+)"') || null
    }
    if (!html) return meta
    // RSC payload: episode_count\":N ... name\":\"Season M — pares por orden
    const seasons = []
    const re = /episode_count\\":(\d+)[\s\S]{0,200}?name\\":\\"Season (\d+)\\"/g
    let sM
    while ((sM = re.exec(html))) {
      seasons.push({ count: parseInt(sM[1], 10), num: parseInt(sM[2], 10) })
    }
    // fallback orden inverso (name antes que count)
    if (!seasons.length) {
      const re2 = /Season (\d+)\\"[\s\S]{0,300}?episode_count\\":(\d+)/g
      while ((sM = re2.exec(html))) {
        seasons.push({ num: parseInt(sM[1], 10), count: parseInt(sM[2], 10) })
      }
    }
    const episodes = []
    for (const s of seasons) {
      if (!s.num || !s.count || s.count > 200) continue
      for (let e = 1; e <= s.count; e++) {
        episodes.push({
          id: `cinezo:tv:${tmdbId}:${s.num}x${e}`,
          name: `T${s.num} E${e}`,
          season: s.num,
          episode: e,
        })
      }
    }
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    let embedUrl = null
    let m = raw.match(/^cinezo:movie:(\d+)$/)
    if (m) embedUrl = `${PLAYER}/embed/movie/${m[1]}`
    else {
      m = raw.match(/^cinezo:tv:(\d+):(\d+)x(\d+)$/)
      if (m) embedUrl = `${PLAYER}/embed/tv/${m[1]}/${m[2]}/${m[3]}`
    }
    if (!embedUrl) return []
    return [{
      name: 'Cinezo (embed)',
      url: embedUrl,
      streamType: 'embed',
      server: 'cinezo',
      referer: HOST, // player.cinezo.live 403 sin referer de cinezo.st
      pluginName: 'Cinezo',
      pluginId: 'plurtasko',
    }]
  },
}
