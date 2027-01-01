// CineLibreOnline (cinelibreonline.com) — portado de Alfa. Películas clásicas
// y de dominio público en español (los enlaces van a YouTube/Archive, el
// embed WebView los reproduce). Blogspot server-rendered — OJO: el UA
// Android de fetchHtml recibe la plantilla MÓVIL, no la desktop:
//
//   catálogo   / → <a href='{post}.html?m=1'><h3 class='mobile-index-title
//              entry-title'>Título (año)</h3>…<img src='thumb'>…</a>
//              (desktop: h3.post-title entry-title + post-body con "Año:")
//   búsqueda   /search?q={q} (misma plantilla)
//   streams    ficha: "Ver película online:" → <a href> a YouTube/Archive

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www.cinelibreonline.com/'

function itemOf(url, title, thumb) {
  if (!url || !title) return null
  const clean = decodeEntities(title).trim()
  const yearM = clean.match(/\((\d{4})\)/)
  return {
    id: `cinelibreonline:${url.replace(/\?m=1$/, '')}`,
    url: url.replace(/\?m=1$/, ''),
    type: CONTENT_TYPES.MOVIE,
    name: clean,
    title: clean,
    year: yearM ? parseInt(yearM[1], 10) : undefined,
    poster: thumb || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html) {
  const items = []
  // plantilla móvil (la que sirve al UA Android de fetchHtml)
  for (const m of findMultipleMatches(html,
    "<a href='([^']+/\\d{4}/[^']+\\.html)(?:\\?m=1)?'>[\\s\\S]*?<h3 class='mobile-index-title[^']*'[^>]*>\\s*([^<]+)\\s*<\\/h3>[\\s\\S]*?<img src='([^']+)'")) {
    const it = itemOf(m[1], m[2], m[3])
    if (it) items.push(it)
  }
  if (items.length) return items
  // plantilla desktop por si el UA cambia
  for (const m of findMultipleMatches(html,
    "post-title entry[^>]*>[\\s\\S]*?href='([^']+)'[^>]*>([^<]+)<\\/a>[\\s\\S]*?(?:tulo original</i>: <b>([^<]*)[\\s\\S]*?)?Año</i>: ([^<]+)[\\s\\S]*?<img[^>]+src=\"([^\"]+)\"")) {
    const it = itemOf(m[1], m[2], m[5])
    if (it) items.push(it)
  }
  return items
}

export const cinelibreonline = {
  id: 'cinelibreonline',
  name: 'CineLibreOnline',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'cinelibreonline-movies', name: 'CineLibreOnline: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    // paginación blogspot estándar: ?start=N&max-results=20
    const url = skip > 0
      ? `${HOST}search?max-results=20&start=${skip}&by-date=false`
      : HOST
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return listFromPage(html).slice(0, top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const html = await fetchHtml(`${HOST}search?q=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    return listFromPage(html)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const url = String(id).replace(/^cinelibreonline:/, '')
    if (!url.startsWith('http')) return null
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const title = decodeEntities(
      findSingleMatch(compact, "post-title entry[^>]*>([^<]+)") ||
      findSingleMatch(compact, '<title>(.*?)(?:\|| - |—)'))
    return {
      id,
      type: CONTENT_TYPES.MOVIE,
      name: title || undefined,
      title: title || undefined,
      poster: findSingleMatch(compact, '<img[^>]+src="([^"]+)"') || null,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = String(id).replace(/^cinelibreonline:/, '')
    if (!url.startsWith('http')) return []
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const streams = []
    const seen = new Set()
    // "Ver película online: <b><a href="…" (YouTube, Archive.org…)
    const pats = [
      'ver[^<]{0,30}online[^<]{0,10}:?\\s*<b><a href="([^"]+)"[^>]*>([^<]*)',
      '>ver [\\wáéíóúñ]+ online:.*?href="([^"]+)".*?/span>.*?\\(([^\\)]+)',
    ]
    for (const p of pats) {
      for (const m of findMultipleMatches(html, p)) {
        const src = m[1]
        if (!src?.includes('http') || seen.has(src)) continue
        seen.add(src)
        const server = (src.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
        streams.push({
          name: `${server} (Esp)`,
          url: src,
          streamType: normalizeServer(server),
          server,
          lang: 'ESP',
          pluginName: 'CineLibreOnline',
          pluginId: 'plurtasko',
        })
      }
      if (streams.length) break
    }
    return streams
  },
}
