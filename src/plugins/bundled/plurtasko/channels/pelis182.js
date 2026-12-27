// Pelis182 (pelis182.net) — películas y series en latino.
// Port del plugin Nuvio "Pelis182" (repo CL-Latino). WordPress con tema propio
// "pelis182-cinema-neon".
//
//   catálogo  GET /catalogo/           (películas)  paginación /catalogo/page/N/
//             GET /category/series/    (series)     paginación /page/N/
//   búsqueda  GET /?s=query            → <article class="p182-card">
//             <a href aria-label="Título">, series con "-temporada-N" en el slug
//   ficha     <iframe src="https://paulinito.com/player/{hash}/">
//   player    paulinito embebe jwplayer con sources:[{"file":"…video.m3u8"}]
//             y pistas .srt — el m3u8 sale directo por fetch (sin WebView).
//             Series: una ficha por temporada, un player por ficha.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'

const HOST = 'https://pelis182.net'

function parseCards(html) {
  const items = []
  const seen = new Set()
  const re = /<article[^>]*class="p182-card[^"]*"[\s\S]*?<a\s+href="([^"]+)"[^>]*aria-label="([^"]+)"[\s\S]*?<\/article>/gi
  let m
  while ((m = re.exec(html))) {
    const [, url, rawTitle] = m
    if (seen.has(url)) continue
    seen.add(url)
    const isSeason = /-temporada-\d+/i.test(url)
    const title = rawTitle
      .replace(/\s*[-–—]?\s*Temporada\s+\d+/gi, '')
      .replace(/Todas las Temporadas/gi, '')
      .trim()
    const seasonM = url.match(/-temporada-(\d+)/i)
    items.push({
      id: url,
      type: isSeason ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      url,
      pluginId: 'plurtasko',
      ...(seasonM ? { season: Number(seasonM[1]) } : {}),
    })
  }
  return items
}

// Extrae el m3u8 del player paulinito (jwplayer inline).
async function resolvePaulinito(embedUrl, signal) {
  const html = await fetchHtml(embedUrl, signal, { Referer: `${HOST}/` })
  if (!html) return null
  const file = html.match(/sources\s*:\s*\[\s*\{[^}]*"file"\s*:\s*"([^"]+)"/)?.[1]
    || html.match(/file\s*:\s*"([^"]+\.m3u8[^"]*)"/)?.[1]
  if (!file) return null
  const subs = [...html.matchAll(/\{\s*"file"\s*:\s*"([^"]+\.srt[^"]*)"\s*,\s*"label"\s*:\s*"([^"]+)"\s*,\s*"kind"\s*:\s*"captions"/g)]
    .map((m) => ({ url: m[1], name: m[2], language: 'es' }))
  return { url: file, subtitles: subs.length ? subs : undefined }
}

export const pelis182 = {
  id: 'pelis182',
  name: 'Pelis182',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'pelis182-peliculas', name: 'Pelis182: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelis182-series', name: 'Pelis182: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id: catalogId, skip = 0, top = 40, signal }) {
    const base = catalogId === 'pelis182-series' ? `${HOST}/category/series/` : `${HOST}/catalogo/`
    const page = Math.floor(skip / top) + 1
    const url = page > 1 ? `${base}page/${page}/` : base
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return parseCards(html).slice(0, top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}/?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    const items = parseCards(html)
    if (!type) return items
    return items.filter((it) => it.type === type ||
      // Las páginas -temporada-N sirven para cualquier serie; la ficha
      // principal del show (sin marker) también se ofrece como SERIES.
      (type === CONTENT_TYPES.SERIES && it.type === CONTENT_TYPES.SERIES))
  },

  async getStreams({ id, signal }) {
    const pageUrl = String(id || '')
    if (!/^https?:\/\//.test(pageUrl)) return []
    const html = await fetchHtml(pageUrl, signal)
    if (!html) return []

    const iframes = []
    for (const m of html.matchAll(/<iframe[^>]*src="([^"]+)"/gi)) {
      let src = m[1]
      if (src.startsWith('//')) src = 'https:' + src
      if (/youtube\.com|facebook|twitter|instagram/.test(src)) continue
      if (!iframes.includes(src)) iframes.push(src)
    }
    if (!iframes.length) return []

    const streams = []
    const seen = new Set()
    for (const src of iframes.slice(0, 6)) {
      if (/paulinito\.com/i.test(src)) {
        const direct = await resolvePaulinito(src, signal).catch(() => null)
        if (direct?.url) {
          if (seen.has(direct.url)) continue
          seen.add(direct.url)
          streams.push({
            name: 'Pelis182',
            title: 'Latino · Paulinito',
            url: direct.url,
            streamType: 'hls',
            lang: 'LAT',
            quality: 'HD',
            headers: { Referer: 'https://paulinito.com/' },
            subtitles: direct.subtitles,
            pluginName: 'Pelis182',
            pluginId: 'plurtasko',
          })
          continue
        }
      }
      // Otros iframes (o paulinito sin m3u8): al pipeline embed/WebView
      if (seen.has(src)) continue
      seen.add(src)
      const server = (src.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
      streams.push({
        name: `Pelis182 ${server}`,
        url: src,
        streamType: 'embed',
        server,
        lang: 'LAT',
        referer: pageUrl,
        quality: 'HD',
        pluginName: 'Pelis182',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
