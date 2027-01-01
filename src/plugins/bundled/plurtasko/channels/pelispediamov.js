// PelisPedia (.mov) channel — clon del engine entrepeliculasyseries en el
// dominio pelispedia.mov (tema "pelispedia"). Distinto de pelispedia.is
// (otro sitio, otro engine — canal pelispedia.js).
// Estructura verificada en vivo (dic/2026):
//   catálogo  : /peliculas, /series, /animes (24/pág, ?page=N) — cards
//               div.movie-card > a[href] > img[alt="Ver {t} ({y}) online…"]
//   búsqueda  : /search?s={q} — mismas cards (sin CF desde datacenter)
//   episodios : ficha de serie enlaza {url}#s{S}-e{E}; el player carga
//               GET /api/episodio/serie/{slug}/{S}/{E} → {html} con
//               <button data-url="/vidurl/…"> + iframe vidurl
//   películas : iframe src="/vidurl/ttNNNN/" directo en la ficha
//   vidurl    : página del player Embed69 — la resuelve resolveEmbed69All.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://pelispedia.mov/'

function parseCards(html, typeFilter) {
  if (!html) return []
  const items = []
  const seen = new Set()
  // Cards: <div class="movie-card group"><a href="{url}"><img src alt title>…
  const cards = findMultipleMatches(html, /<a href="(https?:\/\/pelispedia\.mov\/(pelicula|serie|anime)\/[^"#?]+)"[^>]*>[\s\S]{0,1200}?<img[^>]*src="([^"]+)"[^>]*alt="([^"]+)"/)
  for (const m of cards) {
    const url = m[1]
    if (seen.has(url)) continue
    seen.add(url)
    const kind = m[2]
    const poster = m[3]
    const alt = decodeEntities(m[4]).replace(/^image\s*\d+\s*:\s*/i, '').trim()
    const title = (alt.match(/^Ver\s+(.+?)\s*\(\d{4}\)/i)?.[1]
      || alt.match(/^Ver\s+(.+?)\s+online/i)?.[1]
      || alt).trim()
    const year = alt.match(/\((\d{4})\)/)?.[1]
    const isSeries = kind === 'serie' || kind === 'anime'
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) continue
    if (typeFilter !== CONTENT_TYPES.MOVIE && typeFilter && !isSeries) continue
    items.push({
      id: `pelispediamov:${url}`,
      type: kind === 'anime' ? CONTENT_TYPES.ANIME : (isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE),
      name: title,
      title,
      year: year ? parseInt(year, 10) : undefined,
      poster,
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

export const pelispediamov = {
  id: 'pelispediamov',
  name: 'PelisPedia (mov)',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'pelispediamov-movies', name: 'PelisPedia(mov): Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelispediamov-series', name: 'PelisPedia(mov): Series', type: CONTENT_TYPES.SERIES },
    { id: 'pelispediamov-animes', name: 'PelisPedia(mov): Animes', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'pelispediamov-series' ? 'series'
      : id === 'pelispediamov-animes' ? 'animes' : 'peliculas'
    const page = Math.floor(skip / 24) + 1
    const html = await fetchHtml(`${HOST}${path}${page > 1 ? `?page=${page}` : ''}`, signal)
    const typeFilter = id === 'pelispediamov-movies' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES
    return parseCards(html, typeFilter).slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}search?s=${encodeURIComponent(query.trim()).replace(/%20/g, '+')}`, signal)
    return parseCards(html, type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const url = String(id).replace(/^pelispediamov:/, '').split('#')[0]
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"') || ''
    ).replace(/\s*[-–|].*pelispedia.*$/i, '').trim() || url
    const poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"') ||
      findSingleMatch(html, '<img[^>]*src="(https://image\\.tmdb\\.org/[^"]+)"')
    const isAnime = /\/anime\//.test(url)
    const isSeries = /\/serie\//.test(url) || isAnime
    const meta = {
      id,
      type: isAnime ? CONTENT_TYPES.ANIME : (isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE),
      name: title, title, url,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      pluginId: 'plurtasko',
    }
    if (isSeries) {
      const episodes = []
      const seen = new Set()
      for (const m of findMultipleMatches(html, 'href="([^"#]*#s(\\d+)-e(\\d+))"')) {
        const s = parseInt(m[2], 10)
        const e = parseInt(m[3], 10)
        const key = `${s}x${e}`
        if (!s || !e || seen.has(key)) continue
        // En el tema pelispedia los anchors son hashes relativos ("#s1-e2"):
        // absolutizar contra la URL de la ficha, no contra la raíz.
        const epUrl = m[1].startsWith('#') ? url.replace(/\/+$/, '') + '/' + m[1] : absoluteUrl(m[1], HOST)
        if (epUrl.split('#')[0].replace(/\/+$/, '') !== url.replace(/\/+$/, '')) continue
        seen.add(key)
        episodes.push({
          id: `pelispediamov:${epUrl}`,
          name: `Episodio ${e}`,
          season: s,
          episode: e,
          url: epUrl,
        })
      }
      episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
      meta.episodes = episodes
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id).replace(/^pelispediamov:/, '')
    const hash = raw.match(/#s(\d+)-e(\d+)/)
    const vidurls = []
    if (hash) {
      const pageUrl = raw.split('#')[0]
      const slug = pageUrl.replace(/^https?:\/\/[^/]+\/(?:serie|anime)\//i, '').replace(/\/+$/, '')
      const type = /\/anime\//i.test(pageUrl) ? 'anime' : 'serie'
      try {
        const res = await fetchHtml(`${HOST}api/episodio/${type}/${slug}/${hash[1]}/${hash[2]}`, signal)
        const data = JSON.parse(res)
        const epHtml = data?.html || ''
        for (const m of findMultipleMatches(epHtml, '(?:data-url|src)="([^"\\s]*\\/vidurl\\/[^"\\s]+)"'))
          vidurls.push(absoluteUrl(m[1], HOST))
      } catch { /* api caída */ }
    } else {
      // Ficha de serie sin #s-e: no hay episodio claro → el caller vuelve con
      // el id del episodio concreto.
      if (/\/(serie|anime)\//i.test(raw)) return []
      const html = cleanHtml(await fetchHtml(raw, signal))
      if (!html) return []
      for (const m of findMultipleMatches(html, '(?:data-url|data-src|src)="([^"\\s]*\\/vidurl\\/[^"\\s]+)"'))
        vidurls.push(absoluteUrl(m[1], HOST))
    }
    return [...new Set(vidurls)].slice(0, 4).map(u => ({
      name: 'Embed69 [PelisPedia(mov)]',
      url: u,
      streamType: 'embed',
      quality: '',
      server: 'embed69',
      pluginName: 'PelisPedia (mov)',
      pluginId: 'plurtasko',
    }))
  },
}
