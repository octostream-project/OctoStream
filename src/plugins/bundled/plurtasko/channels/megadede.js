// MegaDede (megadede.mobi) — portado de Balandro (megadedeoficial). El gran
// clon de Megadede: películas, series y animes en latino/castellano/VOSE con
// estrenos. WP server-rendered:
//
//   catálogo  /peliculas/ /series/ /animes/ (/page/N) → <article> con
//             alt/h2.title, href, img src, span.inf año; /pelicula/ en la
//             url = película, si no tvshow
//   búsqueda  /search?s={q}
//   episodios ficha → div.season-container[data-season=N] → <a> capítulos
//   streams   ficha: primer <iframe src|data-src> → página embed69/vidurl
//             cifrada — resolveEmbed69All ya hace toda la cadena (PoW o
//             LINK_CHALLENGE + AES-CBC + dataLink.sortedEmbeds) y devuelve
//             {server,url,lang}; episodios: data-url → misma página embed69.
//             Fallback: onclick="go_to_player('url')"

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'
import { resolveEmbed69All } from '../resolver.js'

const HOST = 'https://megadede.mobi'

function cleanTitle(t) {
  let s = decodeEntities(t || '')
    .replace(/&#39;s|&#039;s|&#8217;s/g, "'s")
    .replace(/&#8211;|&#8230;/g, '')
    .replace(/&amp;/g, '&')
    .replace(/Ver /g, '')
    .replace(/online en HD|- Película completa|- Serie completa|- Anime completa/gi, '')
    .trim()
  return s
}

function articleToItem(html, forceType) {
  const url = findSingleMatch(html, 'href="([^"]+)"')
  if (!url) return null
  const isMovie = url.includes('/pelicula/')
  const isAnime = url.includes('/anime/')
  const type = isMovie ? CONTENT_TYPES.MOVIE : isAnime ? CONTENT_TYPES.ANIME : CONTENT_TYPES.SERIES
  if (forceType === CONTENT_TYPES.MOVIE && !isMovie) return null
  if (forceType === CONTENT_TYPES.SERIES && (isMovie || isAnime)) return null
  if (forceType === CONTENT_TYPES.ANIME && !isAnime) return null
  let title = cleanTitle(
    findSingleMatch(html, 'alt="([^"]+)"') ||
    findSingleMatch(html, '<h2 class="title">([^<]+)</h2>')
  )
  if (!title) return null
  const yearM = title.match(/\((\d{4})\)/) || [null, findSingleMatch(html, '<span class="inf">(\\d{4})</span>')]
  title = title.replace(/\s*\(\d{4}\)\s*/g, '').trim()
  const absUrl = url.startsWith('http') ? url : `${HOST}${url}`
  return {
    id: `megadede:${isMovie ? 'movie' : isAnime ? 'anime' : 'serie'}:${absUrl}`,
    url: absUrl,
    type,
    name: title,
    title,
    year: yearM[1] ? parseInt(yearM[1], 10) : undefined,
    poster: absoluteUrl(findSingleMatch(html, 'src="([^"]+)"'), HOST) || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html, forceType) {
  // Colapsar a un espacio (no ''): "Naruto  Shippuden" quedaba "NarutoShippuden".
  const compact = String(html || '').replace(/[\n\r\t]|\s{2}|&nbsp;/g, ' ')
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(compact, '<article(.*?)</article>')) {
    const it = articleToItem(m[1], forceType)
    if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it) }
  }
  return items
}

async function embedsToStreams(pageUrl, signal) {
  // página embed69/vidurl cifrada → resolveEmbed69All saca {server,url,lang}
  const links = await resolveEmbed69All(pageUrl, signal).catch(() => [])
  const streams = []
  const seen = new Set()
  for (const l of links) {
    if (!l?.url || !l.url.includes('http') || seen.has(l.url)) continue
    seen.add(l.url)
    const server = (l.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || l.server || 'embed'
    const lang = /SUB|VOSE/i.test(l.lang || '') ? 'VOSE'
      : /LAT/i.test(l.lang || '') ? 'LAT'
      : /ESP|CAS/i.test(l.lang || '') ? 'ESP'
      : /JAP/i.test(l.lang || '') ? 'JAP' : ''
    streams.push({
      name: `${l.server || server} (${lang || 'embed'})`,
      url: l.url,
      streamType: normalizeServer(server),
      server,
      lang,
      pluginName: 'MegaDede',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

async function streamsFromFicha(url, signal) {
  const html = await fetchHtml(url, signal)
  if (!html) return []
  const compact = html.replace(/[\n\r\t]|\s{2}|&nbsp;/g, '')
  // TODOS los iframes/data-src, no el primero: la ficha lleva varios
  // players y quedarse con [0] podía servir un trailer o un host caído.
  const embeds = [
    ...findMultipleMatches(compact, '<iframe[^>]*(?:src|data-src)="([^"]+)"').map(m => m[1]),
    ...findMultipleMatches(compact, 'data-src="([^"]+)"').map(m => m[1]),
  ]
  const streams = []
  for (let embed of embeds) {
    if (!embed) continue
    if (embed.startsWith('//')) embed = 'https:' + embed
    else if (embed.startsWith('/')) embed = HOST + embed
    if (!embed.includes('http')) continue
    try {
      const decoded = await embedsToStreams(embed.replace(/&amp;#038;|&#038;|&amp;/g, '&'), signal)
      for (const s of decoded) if (!streams.some(x => x.url === s.url)) streams.push(s)
    } catch { /* iframe hostil/caído → siguiente */ }
    if (streams.length >= 10) break
  }
  // fallback go_to_player
  if (!streams.length) {
    const langs = []
    if (compact.includes('data-lang="1"')) langs.push('ESP')
    if (compact.includes('data-lang="0"')) langs.push('LAT')
    if (compact.includes('data-lang="2"')) langs.push('VOSE')
    const lang = langs.join(',')
    const seen = new Set()
    for (const m of findMultipleMatches(compact, 'onclick="go_to_player[^\'"]*\'([^\']+)\'')) {
      const u = m[1]
      if (!u || u === '#' || !u.includes('http') || seen.has(u)) continue
      if (/\/(?:1fichier|short|plustream|player-cdn|embedsito|disable|xupalace|uploadfox)\./i.test(u)) continue
      seen.add(u)
      const server = (u.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
      streams.push({
        name: `${server} (${lang || 'embed'})`,
        url: u,
        streamType: normalizeServer(server),
        server,
        lang,
        pluginName: 'MegaDede',
        pluginId: 'plurtasko',
      })
    }
  }
  return streams
}

export const megadede = {
  id: 'megadede',
  name: 'MegaDede',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,
  catalogs: [
    { id: 'megadede-movies', name: 'MegaDede: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'megadede-movies-pop', name: 'MegaDede: Populares', type: CONTENT_TYPES.MOVIE },
    { id: 'megadede-series', name: 'MegaDede: Series', type: CONTENT_TYPES.SERIES },
    { id: 'megadede-animes', name: 'MegaDede: Anime', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const base = id === 'megadede-movies-pop' ? '/peliculas/populares/'
      : id === 'megadede-series' ? '/series/'
      : id === 'megadede-animes' ? '/animes/'
      : '/peliculas/'
    const url = page > 1 ? `${HOST}${base}page/${page}/` : `${HOST}${base}`
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const type = id === 'megadede-animes' ? CONTENT_TYPES.ANIME
      : id === 'megadede-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return listFromPage(html, type).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}/search?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    return listFromPage(html, type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^megadede:(movie|serie|anime):(.+)$/)
    if (!m) return null
    const [, kind, url] = m
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const title = cleanTitle(
      findSingleMatch(compact, '<h1[^>]*>([^<]+)</h1>') ||
      findSingleMatch(compact, '<title>(.*?)(?:\|| - |—)'))
    const meta = {
      id,
      type: kind === 'movie' ? CONTENT_TYPES.MOVIE : kind === 'anime' ? CONTENT_TYPES.ANIME : CONTENT_TYPES.SERIES,
      name: title || undefined,
      title: title || undefined,
      poster: absoluteUrl(findSingleMatch(compact, '<img[^>]+src="([^"]+)"'), HOST) || null,
      pluginId: 'plurtasko',
    }
    if (kind === 'movie') { meta.episodes = []; return meta }
    // episodios: <a href="/serie/slug#s1-e2" data-episode-link data-season="1" data-episode="2">
    const slug = (url.match(/\/(?:serie|anime)s?\/([^/?#]+)/) || [])[1]
    const episodes = []
    for (const am of findMultipleMatches(compact, '<a[^>]*data-episode-link[^>]*>')) {
      // Atributos por nombre — el orden data-season/data-episode no está
      // garantizado y la regex posicional dejaba meta sin episodios.
      const tag = am[0]
      // El href del anchor lleva la slug de SU ficha — los del sidebar son
      // de otra serie y el id saldría con la slug propia (streams ajenos).
      const hSlug = (/href="([^"]*)"/.exec(tag)?.[1] || '').match(/\/(?:serie|anime)s?\/([^/?#]+)/)?.[1]
      if (hSlug && slug && hSlug !== slug) continue
      const season = parseInt(/data-season="(\d+)"/.exec(tag)?.[1] || '1', 10) || 1
      const ep = parseInt(/data-episode="(\d+)"/.exec(tag)?.[1] || '1', 10) || 1
      episodes.push({
        id: `megadede:ep:${kind}:${slug}:${season}:${ep}`,
        name: `${season}x${ep}`,
        season,
        episode: ep,
      })
    }
    episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    const epM = raw.match(/^megadede:ep:(serie|anime):([^:]+):(\d+):(\d+)$/)
    if (epM) {
      // API JSON: /api/episodio/{serie|anime}/{slug}/{S}/{E} → html con iframe /vidurl/
      const apiUrl = `${HOST}/api/episodio/${epM[1]}/${epM[2]}/${epM[3]}/${epM[4]}`
      const txt = await fetchHtml(apiUrl, signal)
      if (!txt) return []
      let data
      try { data = JSON.parse(txt) } catch { return [] }
      if (typeof data === 'string') { try { data = JSON.parse(data) } catch { return [] } }
      const epHtml = data?.html || ''
      const vid = findSingleMatch(epHtml, '<iframe[^>]+src="([^"]+)"')
        || findSingleMatch(epHtml, 'data-url="([^"]+)"')
      if (!vid) return []
      // Orden: '//' protocol-relative antes que '/': '//vidurl.net/…' con el
      // check '/' solo producía 'https://host//vidurl.net/…' (muerto).
      const pageUrl = vid.startsWith('//') ? 'https:' + vid
        : vid.startsWith('/') ? HOST + vid : vid
      return embedsToStreams(pageUrl, signal)
    }
    const m = raw.match(/^megadede:(?:movie|serie|anime):(.+)$/)
    if (!m) return []
    return streamsFromFicha(m[1], signal)
  },
}
