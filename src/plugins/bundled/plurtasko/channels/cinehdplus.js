// CineHDPlus (cinehdplus.org) — WordPress tema revomovies (Tailwind, ES-MX).
// OJO: NO confundir con repelishd (cinehdplus.surf/.stream — app Next.js
// distinta). Verificado live dic/2026 por solver (CF gestionado en GETs):
//   cards     : <a class="group…" href="https://cinehdplus.org/
//               pelicula-{id}/{slug}/">…<p class="text-xs font-medium
//               truncate">TÍTULO</p><p …>YYYY · Película</p></a>
//               (las cards del slider hero no llevan esa cola → se filtran)
//   catálogo  : /peliculas/page/N/ (401 págs), /series/page/N/ (98)
//   urls      : /pelicula-{id}/{slug}/ · /series-tv-{id}/{slug}/ ·
//               /episodio-{id}/{slug}-SxE/
//   player    : <button class="player-tab" data-url="//api.cinehdplus.org/
//               ir/player.php?h={b64(Salted__…AES)}" data-domain="voe"
//               data-lang="Español Latino" data-type="server|trailer">
//               — el token es AES OpenSSL; se emite la URL player.php
//               completa como embed y el WebView la resuelve sola.
//   descarga  : "Enlaces de Descarga" con protector ad-l.php — IGNORADOS.
//   búsqueda  : form con name="s" (/?s=) + live_search por REST
//               /wp-json/api_v1/buscar/ con api_nonce (respuestas ~140b
//               — endpoint capado; se usa ?s= y cae a Google si no rinde).
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl, googleSiteSearch } from '../http.js'
import { findSingleMatch, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://cinehdplus.org/'
const PAGE = 24 // grid ~22-28/página (peliculas) — dedup por URL

const CARD_RE = /<a[^>]*href="(https:\/\/cinehdplus\.org\/((?:pelicula|series-tv))-\d+\/[a-z0-9-]+\/)"[^>]*>([\s\S]*?)<\/a>/g
const EP_RE = /href="(https:\/\/cinehdplus\.org\/episodio-\d+\/([a-z0-9-]+?)-(\d{1,2})x(\d{1,3})\/?)"[^>]*>([\s\S]*?)<\/a>/g
const TAB_RE = /<button[^>]+class="[^"]*player-tab[^"]*"[^>]*>/gi

function parseCards(html, typeFilter) {
  const items = []
  const seen = new Set()
  for (const m of html.matchAll(CARD_RE)) {
    const itemUrl = m[1]
    const isSeries = m[2] === 'series-tv'
    const inner = m[3]
    // Cards de verdad llevan la cola "mt-2 px-0.5" con título+año; los
    // botones "Más detalles" del slider hero apuntan a la misma URL pero
    // no traen título → se cuelan con name vacío si no se exige el title.
    const title = decodeEntities(
      findSingleMatch(inner, '<p class="text-xs font-medium truncate[^"]*">([\\s\\S]*?)</p>') ||
      (findSingleMatch(inner, 'alt="([^"]+)"') || '').replace(/\s*-\s*(Película|Serie( de TV)?)\s*$/i, '')
    ).replace(/<[^>]*>/g, '').trim()
    if (!title || seen.has(itemUrl)) continue
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) continue
    if (typeFilter === CONTENT_TYPES.SERIES && !isSeries) continue
    seen.add(itemUrl)
    const poster = findSingleMatch(inner, '<img[^>]*src="([^"]+)"')
    const year = findSingleMatch(inner, '>(\\d{4})\\s*·\\s*(?:Película|Serie)') ||
      findSingleMatch(inner, '<span>(\\d{4})</span>')
    items.push({
      id: `cinehdplus:${itemUrl}`,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      year: year ? parseInt(year, 10) : null,
      poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
      url: itemUrl,
      pluginId: 'plurtasko',
    })
  }
  return items
}

function parseLang(dataLang) {
  const t = (dataLang || '').toLowerCase()
  if (/latino|\blat\b/.test(t)) return 'LAT'
  if (/castellano|español/.test(t)) return 'ESP'
  if (/subtitulad|vose|sub/.test(t)) return 'VOSE'
  if (/ingl[eé]s|english|\beng\b/.test(t)) return 'ENG'
  return ''
}

// Botones player-tab con data-type="server" → URL player.php?h={token}.
// Los data-type="trailer" (youtube) se descartan. El token AES no se
// descifra: el WebView renderiza el player y llega al vídeo solo.
function extractStreams(html) {
  const streams = []
  const seen = new Set()
  for (const m of html.matchAll(TAB_RE)) {
    const tag = m[0]
    if ((tag.match(/data-type="([^"]*)"/) || [])[1] !== 'server') continue
    let url = decodeEntities((tag.match(/data-url="([^"]+)"/) || [])[1] || '')
    if (url.startsWith('//')) url = `https:${url}`
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    const domain = decodeEntities((tag.match(/data-domain="([^"]*)"/) || [])[1] || '').trim()
    const lang = parseLang((tag.match(/data-lang="([^"]*)"/) || [])[1])
    const server = (domain || detectServerFromUrl(url) || 'embed').toLowerCase()
    streams.push({
      name: `${server}${lang ? ` (${lang})` : ''}`,
      lang,
      url,
      streamType: normalizeServer(server),
      quality: 'HD',
      server,
      pluginName: 'CineHDPlus.org',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

export const cinehdplus = {
  id: 'cinehdplus',
  name: 'CineHDPlus.org',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'cinehdplus-movies', name: 'CineHDPlus.org: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'cinehdplus-series', name: 'CineHDPlus.org: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const path = catId === 'cinehdplus-movies' ? 'peliculas' : catId === 'cinehdplus-series' ? 'series' : null
    if (!path) return []
    const page = Math.floor(skip / PAGE) + 1
    const html = await fetchHtml(`${HOST}${path}/${page > 1 ? `page/${page}/` : ''}`, signal)
    return parseCards(html, catId === 'cinehdplus-movies' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES)
      .slice(skip % PAGE, skip % PAGE + top)
  },

  async getMeta({ id: metaId, signal }) {
    const url = metaId.replace(/^cinehdplus:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    const isSeries = url.includes('/series-tv-')
    const title = decodeEntities(
      findSingleMatch(html, '<meta[^>]*property="og:title"[^>]*content="([^"]*)"') ||
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/^Ver\s+/i, '').replace(/\s*\(\d{4}\)\s*(Online.*)?$/i, '')
      .replace(/\s*[-–]\s*CineHDPlus.*$/i, '').replace(/<[^>]*>/g, '').trim()
    const poster = findSingleMatch(html, '<meta[^>]*property="og:image"[^>]*content="([^"]*)"')
    const description = decodeEntities(
      findSingleMatch(html, '<meta[^>]*name="description"[^>]*content="([^"]*)"')
    ).replace(/^Ver\s+\S+\s*(\(\d{4}\))?\s*online[^:]*:?\s*/i, '').trim()
    const year = findSingleMatch(html, '<title>[^<(]*\\((\\d{4})\\)')

    const meta = {
      id: metaId,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? decodeEntities(poster) : null,
      backdrop: poster ? decodeEntities(poster) : null,
      description,
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }

    if (isSeries) {
      const episodes = []
      const seen = new Set()
      for (const m of html.matchAll(EP_RE)) {
        const epUrl = m[1].endsWith('/') ? m[1] : `${m[1]}/`
        if (seen.has(epUrl)) continue
        seen.add(epUrl)
        const name = decodeEntities(m[5]).replace(/<[^>]*>/g, '').trim()
        episodes.push({
          id: `cinehdplus:${epUrl}`,
          name: name || `Episodio ${m[4]}`,
          season: parseInt(m[3], 10),
          episode: parseInt(m[4], 10),
          url: epUrl,
        })
      }
      meta.episodes = episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return meta
  },

  async getStreams({ id: streamId, signal }) {
    const url = streamId.replace(/^cinehdplus:/, '').split('?')[0]
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return extractStreams(html)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal)
    const items = parseCards(html, type || null)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
    if (items.length) return items
    // Fallback: el ?s= del tema puede ir capado — Google site: por URLs.
    const urls = await googleSiteSearch('cinehdplus.org', query, signal)
    const out = []
    for (const u of urls) {
      const isSeries = u.includes('/series-tv-')
      const isMovie = u.includes('/pelicula-')
      if (!isSeries && !isMovie) continue
      if (type === CONTENT_TYPES.MOVIE && !isMovie) continue
      if (type === CONTENT_TYPES.SERIES && !isSeries) continue
      const slug = (u.split('/').filter(Boolean).pop() || '').replace(/-/g, ' ')
      out.push({
        id: `cinehdplus:${u}`,
        type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: slug,
        title: slug,
        poster: null,
        url: u,
        pluginId: 'plurtasko',
      })
    }
    return out.filter(it => matchesQueryLoose(query, it.name))
  },
}
