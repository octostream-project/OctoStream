// Pelis182 (pelis182.net) — películas y series en latino.
// Port del plugin Nuvio "Pelis182" (repo CL-Latino). WordPress con tema propio
// "pelis182-cinema-neon".
//
//   catálogo  GET /catalogo/           (películas)  paginación /catalogo/page/N/
//             GET /category/series/    (series)     paginación /page/N/
//   búsqueda  GET /?s=query            → <article class="p182-card">
//             <a href aria-label="Título">, series con "-temporada-N" en el slug
//   ficha     película: iframe paulinito directo. Serie: botones T1Xn con
//             data-iframe HTML-encoded, uno por episodio (los "Próximamente"
//             lleva data-pending=true y no son reproducibles).
//   player    paulinito embebe jwplayer con sources:[{"file":"…video.m3u8"}]
//             y pistas .srt — el m3u8 sale directo por fetch (sin WebView).

import { matchesQueryLoose } from '../scraper.js'
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { inferStreamType } from '../../../../utils/streamType.js'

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
    const title = decodeEntities(rawTitle)
      .replace(/\s*[-–—]?\s*Temporada\s+\d+/gi, '')
      .replace(/Todas las Temporadas/gi, '')
      .trim()
    const seasonM = url.match(/-temporada-(\d+)/i)
    items.push({
      // El canal solo se puede enrutar por ids con prefijo — una URL desnuda
      // hacía que channelForId buscara un canal llamado "https".
      id: `pelis182:${url}`,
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

const stripPrefix = (id) => String(id || '').replace(/^pelis182:/, '')

function pageAndEpisode(id) {
  const raw = stripPrefix(id)
  const hash = raw.match(/#e(\d+)$/i)
  return { pageUrl: raw.replace(/#e\d+$/i, ''), episode: hash ? parseInt(hash[1], 10) : null }
}

// Botones T1Xn de una ficha de temporada. data-iframe viene HTML-encoded
// completo; solo los no-pending llevan un iframe con src reproducible.
function parseEpisodeButtons(html, pageUrl) {
  const episodes = []
  const seen = new Set()
  for (const m of html.matchAll(/<button\b[^>]*data-episode-label="T(\d+)X(\d+)"[^>]*>/gi)) {
    const tag = m[0]
    const season = parseInt(m[1], 10)
    const episode = parseInt(m[2], 10)
    if (!season || !episode || seen.has(`${season}x${episode}`)) continue
    seen.add(`${season}x${episode}`)
    const pending = /data-pending="true"/i.test(tag) || /is-pending/.test(tag)
    const encoded = tag.match(/data-iframe="([\s\S]*?)"(?:\s|>)/i)?.[1] || ''
    const iframeHtml = decodeEntities(decodeEntities(encoded))
    const src = iframeHtml.match(/src="([^"]+)"/i)?.[1] || ''
    episodes.push({
      id: `pelis182:${pageUrl}#e${episode}`,
      name: `Episodio ${episode}`,
      season,
      episode,
      url: pageUrl,
      embedUrl: !pending && /^https?:\/\//i.test(src) ? src : '',
    })
  }
  return episodes.sort((a, b) => a.episode - b.episode)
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

function metaFromHtml(id, pageUrl, html) {
  const isSeason = /-temporada-\d+/i.test(pageUrl)
  const rawTitle = decodeEntities(
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '')
    || html.match(/property="og:title"[^>]*content="([^"]+)"/i)?.[1]
    || ''
  ).replace(/\s*[-–—]?\s*Temporada\s+\d+/gi, '')
    .replace(/\s*(?:\||[-–—])\s*Pelis182.*$/i, '')
    .trim()
  const poster = html.match(/property="og:image"[^>]*content="([^"]+)"/i)?.[1]
    || html.match(/<img[^>]*(?:src|data-src)="([^"]+)"[^>]*(?:poster|cover|thumb)/i)?.[1]
    || null
  const description = decodeEntities(
    html.match(/<div[^>]*class="[^"]*(?:sinopsis|description|summary)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
    || html.match(/name="description"[^>]*content="([^"]+)"/i)?.[1]
    || ''
  ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const season = parseInt(pageUrl.match(/-temporada-(\d+)/i)?.[1] || '', 10) || undefined
  const episodes = isSeason ? parseEpisodeButtons(html, pageUrl)
    .filter(ep => ep.embedUrl)
    .map(({ embedUrl: _embedUrl, ...ep }) => ep) : []
  return {
    id,
    type: isSeason ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: rawTitle,
    title: rawTitle,
    poster,
    backdrop: poster,
    description,
    season,
    episodes,
    url: pageUrl,
    pluginId: 'plurtasko',
  }
}

async function streamsFromEmbeds(embeds, pageUrl, signal) {
  const streams = []
  const seen = new Set()
  for (const src of embeds.filter(Boolean).slice(0, 6)) {
    if (/paulinito\.com/i.test(src)) {
      const direct = await resolvePaulinito(src, signal).catch(() => null)
      if (direct?.url) {
        if (seen.has(direct.url)) continue
        seen.add(direct.url)
        const streamType = inferStreamType(direct.url, 'hls')
        if (!['hls', 'mp4', 'dash'].includes(streamType)) continue
        streams.push({
          name: 'Pelis182',
          title: 'Latino · Paulinito',
          url: direct.url,
          streamType,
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
    const filtered = items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
    if (!type) return filtered
    return filtered.filter((it) => it.type === type ||
      (type === CONTENT_TYPES.SERIES && it.type === CONTENT_TYPES.SERIES))
  },

  async getMeta({ id, signal }) {
    const { pageUrl } = pageAndEpisode(id)
    if (!/^https?:\/\//.test(pageUrl)) return null
    const html = await fetchHtml(pageUrl, signal)
    if (!html) return null
    return metaFromHtml(id, pageUrl, html)
  },

  async getStreams({ id, signal }) {
    const { pageUrl, episode } = pageAndEpisode(id)
    if (!/^https?:\/\//.test(pageUrl)) return []
    const html = await fetchHtml(pageUrl, signal)
    if (!html) return []

    const embeds = []
    const pushEmbed = (src) => {
      if (!src) return
      let u = src
      if (u.startsWith('//')) u = 'https:' + u
      if (/youtube\.com|facebook|twitter|instagram/.test(u)) return
      if (!embeds.includes(u)) embeds.push(u)
    }

    if (episode != null) {
      const ep = parseEpisodeButtons(html, pageUrl).find(e => e.episode === episode)
      pushEmbed(ep?.embedUrl)
    } else {
      for (const m of html.matchAll(/<iframe[^>]*src="([^"]+)"/gi)) pushEmbed(m[1])
      // Serie sin episodio pedido (ruta defensiva): primer episodio disponible.
      for (const ep of parseEpisodeButtons(html, pageUrl)) {
        if (ep.embedUrl) { pushEmbed(ep.embedUrl); break }
      }
    }
    return streamsFromEmbeds(embeds, pageUrl, signal)
  },
}
