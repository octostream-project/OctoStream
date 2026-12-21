// SubTorrents channel — torrent site (Spanish). Ported from Balandro's
// subtorrents.py. Episode/movie download anchors carry data-src="BASE64"
// (single-layer base64 of the .torrent URL, sometimes on an old domain —
// rewritten to the current host) next to an obfuscated s.php href.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, absoluteUrl, decodeEntities, makeHostRotator, makeHtmlFetcher } from '../http.js'
import { findSingleMatch, findMultipleMatches, baseTitle, makeTorrentStream, isSerieUrl, matchesQueryLoose } from '../scraper.js'
import { extractQualityFromText } from '../meta.js'

const HOSTS = [
  'https://www1.subtorrents.zip/',
  'https://www.subtorrents.nl/',
  'https://www.subtorrents.in/',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_subtorrents')

const fetchHost = makeHtmlFetcher(rotator, fetchHtml)

// data-src="BASE64" → .torrent URL. Decoded links may point at a retired
// domain — rewrite them to the host that actually answered.
function decodeDataSrc(b64) {
  try {
    // padding + alphabet base64url — atob rechaza cadenas sin '=' o con -_
    const norm = String(b64).replace(/-/g, '+').replace(/_/g, '/')
    const url = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4))
    if (!/^https?:/i.test(url)) return null
    const path = url.replace(/^https?:\/\/[^/]+/i, '')
    return rotator.working.replace(/\/$/, '') + path
  } catch { return null }
}

export const subtorrents = {
  id: 'subtorrents',
  name: 'SubTorrents',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOSTS[0],

  catalogs: [
    { id: 'subtorrents-movies', name: 'SubTorrents: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'subtorrents-series', name: 'SubTorrents: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'subtorrents-series' ? 'series/'
      : id === 'subtorrents-movies' ? 'peliculas/' : null
    if (!path) return []
    const { html, host } = await fetchHost(path, signal)
    if (!html) return []
    return parseSearchRows(html, host).slice(skip, skip + top)
  },

  async getMeta({ id, signal }) {
    // La URL guardada puede llevar un host retirado — reescribir al host
    // vivo del rotator (getMeta antes fetcheaba el dominio muerto → null).
    const url = id.replace(/^subtorrents:/, '')
      .replace(/^https?:\/\/[^/]+/, rotator.working.replace(/\/$/, ''))
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const isSeries = isSerieUrl(url)

    const title = findSingleMatch(html, /<h1[^>]*>([^<]{3,140})<\/h1>/)
      || findSingleMatch(html, /og:title[^>]*content="([^"]+?)"/)
      || ''
    const poster = findSingleMatch(html, /og:image[^>]*content="([^"]+)"/)

    const meta = {
      id,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: decodeEntities(title).trim(),
      title: decodeEntities(title).trim(),
      poster: poster || null,
      url,
      pluginId: 'plurtasko',
    }

    if (isSeries) meta.episodes = parseEpisodeRows(html, url)
    return meta
  },

  async getStreams({ id, season, episode, signal }) {
    const pageUrl = id.replace(/^subtorrents:/, '')

    // Episode ids embed the decoded torrent: "subtorrents:{.torrent url}"
    if (/\.torrent(?:[?#]|$)/i.test(pageUrl)) {
      return [makeStream(pageUrl, 'HDTV')]
    }

    const liveUrl = pageUrl.replace(/^https?:\/\/[^/]+/, rotator.working.replace(/\/$/, ''))
    const html = await fetchHtml(liveUrl, signal)
    if (!html) return []
    const isSeries = isSerieUrl(liveUrl)

    if (isSeries) {
      const rows = parseEpisodeRows(html, liveUrl)
      // El caller puede pasar season/episode como string ("1"): === con
      // el parseInt de la fila fallaba silenciosamente → 0 streams.
      const matches = (season != null && episode != null)
        ? rows.filter(r => r.season === Number(season) && r.episode === Number(episode))
        : rows.slice(0, 1)
      if (!matches.length) return []
      return matches.map(r => makeStream(r.torrent, 'HDTV', r.name))
    }

    // Movie page: prefer direct .torrent hrefs, else data-src b64.
    const streams = []
    const seen = new Set()
    // decodeURIComponent lanza con '%' suelto en URLs hostiles — calidad
    // por texto es best-effort, el stream no debe perderse por ello.
    const safeDec = (s) => { try { return decodeURIComponent(s) } catch { return s } }
    const direct = findMultipleMatches(html, /href="([^"]+\.torrent[^"]*)"/i)
    for (const d of direct) {
      const u = d[1]
      if (seen.has(u)) continue
      seen.add(u)
      streams.push(makeStream(u, extractQualityFromText(safeDec(u)) || 'HD'))
    }
    if (streams.length === 0) {
      const encoded = findMultipleMatches(html, /data-src="([A-Za-z0-9+/=_-]{40,})"/)
      for (const d of encoded) {
        const u = decodeDataSrc(d[1])
        if (!u || !/\.torrent/i.test(u) || seen.has(u)) continue
        seen.add(u)
        streams.push(makeStream(u, extractQualityFromText(safeDec(u)) || 'HD'))
      }
    }
    return streams
  },

  async search({ query, type, signal }) {
    const wantsSeries = type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.DORAMA || type === CONTENT_TYPES.ANIME
    const { html, host } = await fetchHost(`?s=${encodeURIComponent(query).replace(/%20/g, '+')}`, signal)
    if (!html) return []

    const items = []
    for (const card of parseSearchRows(html, host)) {
      if (!matchesQueryLoose(query, card.name)) continue
      const isSeries = isSerieUrl(card.url)
      if (type === CONTENT_TYPES.MOVIE && isSeries) continue
      if (wantsSeries && !isSeries) continue
      const { base, season } = baseTitle(card.name)
      items.push({
        id: `subtorrents:${card.url}`,
        type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: card.name + (card.quality ? ` [${card.quality}]` : ''),
        title: base,
        season,
        poster: card.poster,
        url: card.url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },
}

// Search/catalog rows: <td class="vertThseccion">…<a href="URL" title="T">…
// <td>DATE</td><td> </td><td>QUALITY</td></tr>
function parseSearchRows(html, host) {
  const items = []
  const seen = new Set()
  const rows = findMultipleMatches(html, /<td class="vertThseccion">([\s\S]*?)<\/tr>/)
  for (const r of rows) {
    const block = r[1]
    const link = findMultipleMatches(block, /<a href="([^"]+)"[^>]*title="([^"]+)"/)[0]
    if (!link) continue
    const url = absoluteUrl(link[1], host)
    if (seen.has(url)) continue
    seen.add(url)
    const cells = findMultipleMatches(block, /<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/)
    const quality = cells.length ? decodeEntities(cells[cells.length - 1][1].replace(/<[^>]+>/g, '').trim()) : ''
    items.push({
      id: `subtorrents:${url}`,
      type: isSerieUrl(url) ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      url,
      name: decodeEntities(link[2]).trim(),
      title: decodeEntities(link[2]).trim(),
      poster: null,
      quality,
      pluginId: 'plurtasko',
    })
  }
  // /series/ migró a <table class="tablaseries2">: tarjetas
  // <td><a href="…" title="X"><img class="imgficha" src=…> — las filas
  // vertThseccion ya no existen ahí.
  for (const c of findMultipleMatches(html, /<a href="([^"]+)"[^>]*title="([^"]+)"[^>]*>[\s\S]{0,800}?<img[^>]*class="[^"]*imgficha[^"]*"[^>]*src="([^"]+)"/)) {
    const url = absoluteUrl(c[1], host)
    if (!url || seen.has(url)) continue
    seen.add(url)
    items.push({
      id: `subtorrents:${url}`,
      type: isSerieUrl(url) ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      url,
      name: decodeEntities(c[2]).trim(),
      title: decodeEntities(c[2]).trim(),
      poster: absoluteUrl(c[3], host) || null,
      quality: '',
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Serie page episode rows: anchor with data-src="b64" and title="Name SxEE".
function parseEpisodeRows(html, pageUrl) {
  const episodes = []
  // title= puede preceder a data-src (orden de atributos variable) — atrapar
  // el anchor entero y extraer attrs por nombre.
  const rows = findMultipleMatches(html, /<a[^>]+data-src="([A-Za-z0-9+/=_-]{40,})"[^>]*>/)
  const seen = new Set()
  for (const m of rows) {
    const titleM = m[0].match(/title="([^"]*?(\d+)x(\d+)[^"]*)"/)
    if (!titleM) continue
    const torrent = decodeDataSrc(m[1])
    if (!torrent) continue
    const season = parseInt(titleM[2], 10)
    const episode = parseInt(titleM[3], 10)
    // Dedupe por URL de torrent, NO por SxE: el sitio publica el mismo
    // episodio en varias calidades (HDTV + 720p + 1080p) y dedupar por
    // SxE descartaba silenciosamente los demás streams.
    if (seen.has(torrent)) continue
    seen.add(torrent)
    episodes.push({
      id: `subtorrents:${torrent}`,
      name: `${decodeEntities(titleM[1]).trim()}`,
      season,
      episode,
      torrent,
    })
  }
  return episodes
}

const makeStream = (torrentUrl, quality, title) => makeTorrentStream('SubTorrents', torrentUrl, quality, title)
