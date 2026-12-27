// EliteTorrent channel — sitio de torrents en castellano/VOSE.
// Estructura verificada en vivo (dic/2026):
//   catálogo  : /peliculas-16-1/, /series-20-1/ (60/pág, /page/N/) — cards
//               ul.miniboxs > li > a[href][title] > img[data-src]
//   búsqueda  : /?s={q} — mismas cards
//   fichas    : /peliculas/{slug}/ y /series/{slug}-{n}/ (cada episodio es
//               una ficha propia — "peaky blinders 65" = 6x5)
//   descargas : SOLO visibles con ?PageSpeed=noscript — a.enlace_torrent
//               → acortame-esto.com/s.php?i={b64} — la payload es
//               base64×3 + ROT13 → .torrent o magnet:.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl, makeHostRotator, makeHtmlFetcher } from '../http.js'
import { findSingleMatch, findMultipleMatches, baseTitle, makeTorrentStream, matchesQueryLoose } from '../scraper.js'
import { extractQualityFromText } from '../meta.js'

// Rotación (dic/2026): .io volvió a caer y .com recuperó el catálogo
// completo (WordPress "EliteTorrent", "Estrenos 2026"). .net no responde;
// .org está aparcado en Linode (no es el sitio).
const HOSTS = [
  'https://www.elitetorrent.com/',
  'https://www.elitetorrent.io/',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_elitetorrent')
const fetchHost = makeHtmlFetcher(rotator, fetchHtml)
const toLiveHost = (url) => String(url || '').replace(
  /^https?:\/\/[^/]+/, rotator.working.replace(/\/+$/, ''))

const rot13 = (s) => s.replace(/[a-zA-Z]/g, c =>
  String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)))

// acortame-esto.com/s.php?i={b64}: la payload va envuelta en N capas de
// base64 (alfabeto url-safe) y el resultado final puede venir en claro
// (https?://…, magnet:…) o con ROT13 (uggcf:// → https://, zntarg: →
// magnet:). atob, no Buffer — Buffer no existe en WebView/renderer.
function decodeAcortame(url) {
  const i = url.match(/[?&]i=([A-Za-z0-9+/=_-]+)/)?.[1]
  if (!i) return null
  let s = i
  for (let n = 0; n < 8; n++) {
    if (/^(magnet:|https?:)/i.test(s)) return s
    if (/^(zntarg:|uggcf?:)/i.test(s)) {
      const out = rot13(s)
      return /^(magnet:|https?:)/i.test(out) ? out : null
    }
    if (!/^[A-Za-z0-9+/=_-]+$/.test(s) || s.length < 8) return null
    try {
      const norm = s.replace(/-/g, '+').replace(/_/g, '/')
      s = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4))
    } catch { return null }
  }
  return null
}

// Cards: <li>…<a href="{ficha}" title="{title}"><img data-src="{poster}">
// + <a class=nombre href="{ficha}">{title}</a>
function parseCards(html, typeFilter) {
  if (!html) return []
  const items = []
  const seen = new Set()
  const cards = findMultipleMatches(html,
    /<a href="(https?:\/\/(?:www\d*\.)?elitetorrent\.[a-z]+\/(peliculas|series)\/[a-z0-9-]+\/)"[^>]*title="([^"]+)"[^>]*>[\s\S]{0,500}?<img[^>]*data-src="([^"]+)"/)
  for (const m of cards) {
    const url = toLiveHost(m[1])
    if (seen.has(url)) continue
    seen.add(url)
    const isSeries = m[2] === 'series'
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) continue
    if (typeFilter !== CONTENT_TYPES.MOVIE && typeFilter && !isSeries) continue
    const full = decodeEntities(m[3]).trim()
    const quality = extractQualityFromText(full)
    const { base } = baseTitle(full.replace(/\s*\([^)]*\)\s*$/, ''))
    items.push({
      id: `elitetorrent:${url}`,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: full,
      title: base || full,
      poster: absoluteUrl(m[4], rotator.working),
      url,
      quality,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Enlaces .torrent/magnet de la ficha (requiere ?PageSpeed=noscript).
async function fichStreams(url, signal) {
  const html = cleanHtml(await fetchHtml(`${url}?PageSpeed=noscript`, signal))
  if (!html) return []
  const streams = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, /href="(https?:\/\/acortame-esto\.com\/s\.php\?[^"]+)"/)) {
    const u = decodeAcortame(decodeEntities(m[1]))
    if (!u || seen.has(u)) continue
    seen.add(u)
    // Preferir magnet sobre .torrent si ambos existen: dedupe por btih
    const q = u.startsWith('magnet:') ? (extractQualityFromText(url) || 'HD') : (extractQualityFromText(u) || 'HD')
    streams.push(makeTorrentStream('EliteTorrent', u, q, titleOf(url)))
  }
  return streams
}

const titleOf = (url) => {
  const slug = (url.match(/\/(peliculas|series)\/([a-z0-9-]+)\//)?.[2] || '')
  return decodeEntities(slug.replace(/-/g, ' ').trim())
}

export const elitetorrent = {
  id: 'elitetorrent',
  name: 'EliteTorrent',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOSTS[0],

  catalogs: [
    { id: 'elitetorrent-movies', name: 'EliteTorrent: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'elitetorrent-series', name: 'EliteTorrent: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const base = id === 'elitetorrent-series' ? 'series-20-1' : 'peliculas-16-1'
    const page = Math.floor(skip / 60) + 1
    const { html } = await fetchHost(`${base}/${page > 1 ? `page/${page}/` : ''}`, signal)
    const typeFilter = id === 'elitetorrent-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, typeFilter).slice(skip % 60, skip % 60 + top)
  },

  async search({ query, type, signal }) {
    const { html } = await fetchHost(`?s=${encodeURIComponent(query.trim()).replace(/%20/g, '+')}`, signal)
    return parseCards(html, type).filter(it => matchesQueryLoose(query, it.name))
  },

  async getMeta({ id, signal }) {
    const url = toLiveHost(String(id).replace(/^elitetorrent:/, ''))
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const isSeries = /\/series\//.test(url)
    const rawTitle = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"') || ''
    ).replace(/<[^>]+>/g, '').replace(/^Descargar\s+/i, '').replace(/\s+por torrent.*$/i, '').trim()
    const { base } = baseTitle(rawTitle)
    const poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')
    const meta = {
      id,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: base || rawTitle || titleOf(url),
      title: base || rawTitle || titleOf(url),
      poster: poster || null,
      url,
      pluginId: 'plurtasko',
    }
    if (isSeries) {
      // La ficha de /series/ cubre UN episodio ("peaky blinders 65" = 6x5).
      const se = rawTitle.match(/(\d+)\s*[x×]\s*(\d+)/i)
        || url.match(/\/series\/[a-z0-9-]+?-(\d)(\d{1,2})\//)
      const season = se ? parseInt(se[1], 10) : 1
      const episode = se ? parseInt(se[2], 10) : 1
      meta.episodes = [{
        id,
        name: `Episodio ${season}x${episode}`,
        season,
        episode,
        url,
      }]
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const url = toLiveHost(String(id).replace(/^elitetorrent:/, '').split('#')[0])
    return fichStreams(url, signal)
  },
}
