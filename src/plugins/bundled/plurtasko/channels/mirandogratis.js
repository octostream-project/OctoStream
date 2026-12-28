// MirandoGratis (mirandogratis.com) — portado de Balandro. Películas en
// castellano/latino (etiqueta "Audio" en la ficha). WP con server-rendered
// HTML, sin challenge — regex puro:
//
//   catálogo/búsqueda  /  y  /?s={q}  →  <article> con <a href>, title="",
//                      <img src>; paginación mt-pagnav + page-numbers current
//   streams            ficha: <div id="op…">…</div> por servidor, cada uno
//                      con <iframe src="hoster"> directo; el idioma global
//                      va en <strong>Audio</strong>: Español Latino |
//                      Castellano | Subtitulado

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://mirandogratis.com/'

function articleToItem(html) {
  const url = findSingleMatch(html, '<a href="([^"]+)"')
  let title = findSingleMatch(html, 'title="([^"]+)"')
  if (!url || !title) return null
  title = decodeEntities(title)
    .replace(/ver pelicula/i, '').replace(/ online/i, '').trim()
  if (!title) return null
  return {
    id: `mirandogratis:${url}`,
    url,
    type: CONTENT_TYPES.MOVIE,
    name: title,
    title,
    poster: absoluteUrl(findSingleMatch(html, '<img src="([^"]+)"'), HOST) || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html) {
  const compact = String(html || '').replace(/[\n\r\t]|\s{2}|&nbsp;/g, ' ')
  const articles = findMultipleMatches(compact, '<article(.*?)</article>')
  return articles.map(m => articleToItem(m[1])).filter(Boolean)
}

export const mirandogratis = {
  id: 'mirandogratis',
  name: 'MirandoGratis',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'mirandogratis-movies', name: 'MirandoGratis: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    const perPage = 20
    const page = Math.floor(skip / perPage) + 1
    const url = page > 1 ? `${HOST}page/${page}/` : HOST
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return listFromPage(html).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    // El ?s= de WP devuelve entradas sin relación (30-50% ruido) — filtrar.
    return listFromPage(html)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const url = String(id).replace(/^mirandogratis:/, '')
    if (!url.startsWith('http')) return null
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const rawTitle = findSingleMatch(compact, '<h1[^>]*>(.*?)</h1>') ||
      findSingleMatch(compact, '<title>(.*?)</title>')
    const title = decodeEntities((rawTitle || '').split(/\||—| - ver| online/i)[0])
    return {
      id,
      type: CONTENT_TYPES.MOVIE,
      name: title?.replace(/^ver\s+/i, '').trim() || undefined,
      title: title?.replace(/^ver\s+/i, '').trim() || undefined,
      description: decodeEntities(findSingleMatch(compact, '<p>(.{20,500}?)</p>') || ''),
      poster: absoluteUrl(findSingleMatch(compact, '<img[^>]+src="([^"]+)"'), HOST) || null,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = String(id).replace(/^mirandogratis:/, '')
    if (!url.startsWith('http')) return []
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const compact = html.replace(/[\n\r\t]|\s{2}|&nbsp;/g, ' ')
    const lang = /<strong>Audio<\/strong>[\s:<>\w/]{0,40}Español Latino/i.test(html) ? 'LAT'
      : /<strong>Audio<\/strong>[\s:<>\w/]{0,40}Castellano/i.test(html) ? 'ESP'
      : /<strong>Audio<\/strong>[\s:<>\w/]{0,40}Subtitulado/i.test(html) ? 'VOSE' : ''
    const streams = []
    const seen = new Set()
    // id="op\d+" exacto — el prefijo op casaba id="options"/"open-*" y
    // tragaba iframes ajenos (trailer de YouTube, ads) como streams.
    for (const blockM of findMultipleMatches(compact, 'id="op\\d+"([\\s\\S]*?)(?=id="op\\d+"|$)')) {
      for (const srcM of findMultipleMatches(blockM[1], '<iframe[^>]*src="([^"]+)"')) {
        // Normalizar '//' protocol-relative y '/path' antes del check http.
        const raw = srcM[1]
        // HOST acaba en '/' — `HOST + '/embed/x'` producía '//embed/x'.
        const src = raw.startsWith('//') ? 'https:' + raw
          : raw.startsWith('/') ? HOST.replace(/\/$/, '') + raw : raw
        if (!/^https?:/i.test(src) || seen.has(src)) continue
        seen.add(src)
        const server = (src.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
        streams.push({
          name: `${server} (${lang || 'embed'})`,
          url: src,
          streamType: normalizeServer(server),
          server,
          lang,
          pluginName: 'MirandoGratis',
          pluginId: 'plurtasko',
        })
      }
    }
    return streams
  },
}
