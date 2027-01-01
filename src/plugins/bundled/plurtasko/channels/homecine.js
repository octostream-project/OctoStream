// HomeCine (www3.homecine.to) — portado de Alfa. Películas nuevas/estrenos y
// series en castellano/latino. Tema WP "PsyPlay" server-rendered:
//
//   catálogo  /peliculas-nuevas(/page/N)  /series/(/page/N)  →
//             div.ml-item[data-movie-id] → a.ml-mask href + img.mli-thumb
//             + h2 título + span.mli-quality; búsqueda /?s={q} mismo markup
//   película  ficha → div#tabN .movieplay > <IFRAME SRC="hoster"> LITERAL
//             (sin admin-ajax — los embeds ya van en la página)
//   serie     ficha → div#seasons .tvseason → .les-title "Season N" +
//             .les-content <a href="/episode/{slug}-temporada-{s}-capitulo-{e}">
//   episodio  misma estructura #tabN de iframes que la película

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www3.homecine.to'

function mlItemToItem(html, forceType) {
  const url = absoluteUrl(findSingleMatch(html, 'href="([^"]+)"'), HOST)
  if (!url) return null
  const isSerie = url.includes('/series/') || url.includes('/episode/')
  if (forceType === CONTENT_TYPES.MOVIE && isSerie) return null
  if (forceType === CONTENT_TYPES.SERIES && !isSerie) return null
  const title = decodeEntities(
    findSingleMatch(html, '<h2[^>]*>([\\s\\S]*?)</h2>') ||
    findSingleMatch(html, 'oldtitle="([^"]+)"') ||
    findSingleMatch(html, 'alt="([^"]+)"')
  ).trim()
  if (!title) return null
  const year = findSingleMatch(html, 'release-year/(\\d{4})')
  return {
    id: `homecine:${isSerie ? 'serie' : 'movie'}:${url}`,
    url,
    type: isSerie ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title,
    title,
    year: year ? parseInt(year, 10) : undefined,
    poster: absoluteUrl(findSingleMatch(html, '<img[^>]+src="([^"]+)"'), HOST) || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html, forceType) {
  const items = []
  for (const m of findMultipleMatches(html, '<div data-movie-id="\\d+"[^>]*class="ml-item[^"]*"([\\s\\S]*?)(?=<div data-movie-id|</div></div><div class="pagination|$)')) {
    const it = mlItemToItem(m[1], forceType)
    if (it) items.push(it)
  }
  return items
}

function streamsFromTabs(html) {
  const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
  const streams = []
  const seen = new Set()
  for (const m of findMultipleMatches(compact, 'id="tab\\d+"[^>]*>[\\s\\S]*?SRC="([^"]+)"')) {
    // Protocol-relative '//host/embed' y rutas '/path' se saltaban por el
    // filtro 'http'.
    const src = m[1].startsWith('//') ? 'https:' + m[1]
      : m[1].startsWith('/') ? HOST + m[1] : m[1]
    if (!/^https?:/i.test(src) || seen.has(src)) continue
    seen.add(src)
    const server = (src.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
    streams.push({
      name: `${server}`,
      url: src,
      streamType: normalizeServer(server),
      server,
      pluginName: 'HomeCine',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

export const homecine = {
  id: 'homecine',
  name: 'HomeCine',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'homecine-movies', name: 'HomeCine: Películas nuevas', type: CONTENT_TYPES.MOVIE },
    { id: 'homecine-series', name: 'HomeCine: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const perPage = 40
    const page = Math.floor(skip / perPage) + 1
    const base = id === 'homecine-series' ? '/series/' : '/peliculas-nuevas'
    const url = page > 1 ? `${HOST}${base}/page/${page}`.replace('//page', '/page') : `${HOST}${base}`
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return listFromPage(html, id === 'homecine-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE)
      .slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES) return []
    const html = await fetchHtml(`${HOST}/?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    return listFromPage(html, type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^homecine:(movie|serie):(.+)$/)
    if (!m) return null
    const [, kind, url] = m
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const title = decodeEntities(
      findSingleMatch(compact, '<h1[^>]*>([^<]+)</h1>') ||
      findSingleMatch(compact, 'itemprop="image"[^>]*title="([^"]+)"') ||
      findSingleMatch(compact, 'class="mvi-title"[^>]*>([^<]+)') ||
      findSingleMatch(compact, '<title>(.*?)(?:\|| - |—)'))
    const meta = {
      id,
      type: kind === 'serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title || undefined,
      title: title || undefined,
      poster: absoluteUrl(findSingleMatch(compact, "mvic-thumb[^>]*url\\('([^']+)'") || findSingleMatch(compact, '<img[^>]+src="([^"]+)"'), HOST) || null,
      pluginId: 'plurtasko',
    }
    if (kind !== 'serie') { meta.episodes = []; return meta }
    // temporadas: .les-title "Season N" + .les-content con <a href=/episode/…>
    const episodes = []
    for (const sm of findMultipleMatches(compact, '<div class="les-title">[\\s\\S]*?(?:Season|Temporada)\\s*(\\d+)[\\s\\S]*?</div><div class="les-content"[^>]*>([\\s\\S]*?)</div></div>')) {
      const season = parseInt(sm[1], 10) || 1
      for (const am of findMultipleMatches(sm[2], 'href="([^"]*episode[^"]*)"[^>]*>[\\s\\S]*?(?:Episode|Capitulo|Episodio)\\s*(\\d+)')) {
        let epUrl = am[1]
        if (!epUrl.startsWith('http')) epUrl = HOST + (epUrl.startsWith('/') ? '' : '/') + epUrl
        episodes.push({
          id: `homecine:ep:${epUrl}`,
          name: `${season}x${am[2]}`,
          season,
          episode: parseInt(am[2], 10),
        })
      }
    }
    episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    const m = raw.match(/^homecine:(?:movie|serie|ep):(.+)$/)
    if (!m) return []
    const html = await fetchHtml(m[1], signal)
    if (!html) return []
    return streamsFromTabs(html)
  },
}
