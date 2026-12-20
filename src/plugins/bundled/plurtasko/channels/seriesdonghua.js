// SeriesDonghua channel — ported from Balandro's seriesdonghua.py (tema
// actualizado: ahora las tarjetas son .donghua-card y el player un POST
// JSON a api/player/get-server con token CSRF). Donghua (anime chino)
// subtitulado en español.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, postJson, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://seriesdonghua.com/'
const HEADERS = { 'Referer': HOST }

const cleanTitle = (t) => decodeEntities(t || '')
  .replace(/Donghua\s*/i, '').replace(/\s*Sub\s*Espa[ñn]ol\s*/i, '')
  .replace(/\s+/g, ' ').trim()

function parseCards(html) {
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '<article class="donghua-card[\\s\\S]*?<a href="([^"]+)"[\\s\\S]*?<img src="([^"]+)"[\\s\\S]*?alt="([^"]*)"')) {
    const url = absoluteUrl(m[1], HOST)
    if (seen.has(url)) continue
    seen.add(url)
    const title = cleanTitle(m[3])
    if (!title) continue
    items.push({
      id: `seriesdonghua:${url}`,
      type: CONTENT_TYPES.SERIES,
      name: title,
      title,
      poster: absoluteUrl(m[2], HOST),
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

export const seriesdonghua = {
  id: 'seriesdonghua',
  name: 'SeriesDonghua',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'seriesdonghua-all', name: 'SeriesDonghua: Donghuas', type: CONTENT_TYPES.SERIES },
    { id: 'seriesdonghua-emision', name: 'SeriesDonghua: En emisión', type: CONTENT_TYPES.SERIES },
    { id: 'seriesdonghua-finalizados', name: 'SeriesDonghua: Finalizados', type: CONTENT_TYPES.SERIES },
  ],

  _catalogUrl(catId, page) {
    const base = {
      'seriesdonghua-all': 'todos-los-donghuas',
      'seriesdonghua-emision': 'donghuas-en-emision',
      'seriesdonghua-finalizados': 'donghuas-finalizados',
    }[catId]
    return base ? `${HOST}${base}${page > 1 ? `?page=${page}` : ''}` : null
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / 24) + 1
    const url = this._catalogUrl(catId, page)
    if (!url) return []
    const html = cleanHtml(await fetchHtml(url, signal, HEADERS))
    return parseCards(html).slice(skip % 24, skip % 24 + top)
  },

  async search({ query, signal }) {
    const html = cleanHtml(await fetchHtml(`${HOST}buscar.php?s=${encodeURIComponent(query)}`, signal, HEADERS))
    return parseCards(html).filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^seriesdonghua:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, HEADERS))
    if (!html) return null
    const title = cleanTitle(findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || findSingleMatch(html, '<title>([\\s\\S]*?)</title>'))
    const poster = absoluteUrl(
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"') ||
      findSingleMatch(html, 'class="[^"]*poster[^"]*"[\\s\\S]*?<img[^>]*src="([^"]*)"'),
      HOST)
    const description = decodeEntities(
      findSingleMatch(html, 'meta name="description"\\s*content="([^"]*)"') ||
      findSingleMatch(html, 'class="[^"]*(?:sinopsis|description|overview)[^"]*"[^>]*>([\\s\\S]*?)</')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    const episodes = []
    const seen = new Set()
    const epBlock = findSingleMatch(html, 'episodes-list-mode" id="episodes-grid"([\\s\\S]*?)</section>') || html
    // Fallback a todo el documento: los <article data-ep> de relacionados
    // también casaban — acotar por la slug de la ficha en ese caso.
    const ownSlug = (url.match(/\/(serie|anime|donghua)s?\/([^/?#]+)/) || [])[2] || ''
    for (const m of findMultipleMatches(epBlock, '<article[^>]*data-ep="(\\d+)"[\\s\\S]*?<a href="([^"]+)"')) {
      const epUrl = absoluteUrl(m[2], HOST)
      if (epBlock === html && ownSlug && !epUrl.includes(ownSlug)) continue
      if (seen.has(epUrl)) continue
      seen.add(epUrl)
      const epNum = parseInt(m[1], 10) || episodes.length + 1
      episodes.push({ id: `seriesdonghua:${epUrl}`, name: `1x${epNum} ${title}`, season: 1, episode: epNum, url: epUrl })
    }
    episodes.sort((a, b) => a.episode - b.episode)
    return {
      id, type: CONTENT_TYPES.SERIES, name: title, title,
      poster: poster || null, backdrop: poster || null, description, episodes, url, pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^seriesdonghua:/, '')
    const html = await fetchHtml(url, signal, HEADERS)
    if (!html) return []
    const token = findSingleMatch(html, 'name="_token" value="([^"]+)"')
    if (!token) return []
    const buttons = []
    for (const m of findMultipleMatches(html, '<button type="button" class="server-tab-btn[^"]*"\\s*data-video-id="([^"]+)"\\s*data-server-index="(\\d+)"([\\s\\S]*?)</button>')) {
      const srv = decodeEntities(findSingleMatch(m[3], '<i[^>]*></i>\\s*<span>([^<]+)') || '').trim()
      const lang = findSingleMatch(m[3], 'badge-sub">([^<]+)') || 'VOSE'
      const quality = findSingleMatch(m[3], 'badge-quality[^"]*">([^<]+)') || ''
      buttons.push({ vid: m[1], idx: m[2], srv, lang: lang.trim(), quality: quality.trim() })
    }
    const results = await Promise.all(buttons.map(async (b) => {
      const data = await postJson(`${HOST}api/player/get-server`,
        { video_id: b.vid, server_index: Number(b.idx), unescape: 'False' },
        signal,
        { 'Referer': url, 'X-CSRF-TOKEN': token, 'X-Requested-With': 'XMLHttpRequest' })
      const raw = (typeof data === 'string' ? findSingleMatch(data, '"embed_url":"([^"]+)"') : data?.embed_url) || ''
      return { ...b, embed: raw.replace(/\\\//g, '/') }
    }))
    const streams = []
    const seen = new Set()
    for (const b of results) {
      const embed = b.embed
      if (!/^https?:/i.test(embed) || /streamsb|playersb|fembed|fcom|lvturbo|^https:\/\/sb/i.test(embed) || seen.has(embed)) continue
      seen.add(embed)
      const server = detectServerFromUrl(embed) !== 'embed' ? detectServerFromUrl(embed) : (b.srv || 'embed').toLowerCase()
      streams.push({
        name: `${server} (${b.lang})`,
        // 'castell' antes que 'lat': "Castellano" casaba con 'cast' → LAT.
        lang: /castell/i.test(b.lang) ? 'ESP' : /lat/i.test(b.lang) ? 'LAT' : /\b(?:es|sub|vose|español)\b/i.test(b.lang) ? 'VOSE' : b.lang,
        url: embed,
        streamType: normalizeServer(server),
        quality: b.quality,
        server,
        pluginName: 'SeriesDonghua',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },

  // /episodios: últimos caps publicados (mismas .donghua-card, badge-ep).
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(`${HOST}episodios`, signal, HEADERS))
    if (!html) return []
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article class="donghua-card[\\s\\S]*?<a href="([^"]+)"[^>]*title="([^"]*)"[\\s\\S]*?badge-ep">EP\\s*(\\d+)')) {
      const epUrl = absoluteUrl(m[1], HOST)
      if (seen.has(epUrl)) continue
      seen.add(epUrl)
      const title = cleanTitle(m[2])
      if (!title) continue
      items.push({
        id: `seriesdonghua:${epUrl}`,
        type: CONTENT_TYPES.SERIES,
        name: title,
        title: title.replace(/\s*Episodio\s*\d+\s*/i, '').trim() || title,
        episode: parseInt(m[3], 10) || 1,
        season: 1,
        poster: absoluteUrl(findSingleMatch(m[0], '<img src="([^"]+)"'), HOST) || null,
        url: epUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
