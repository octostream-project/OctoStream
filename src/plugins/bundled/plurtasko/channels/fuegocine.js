// FuegoCine (fuegocine.com) — tema propio server-rendered. Verificado
// live dic/2026 por solver (CF gestionado en GETs de página):
//   cards   : <div class="single-video"><a href="/movies|shows/details/
//             {slug}/{id}" title>…<span class="video-item-content">T</span>
//             <img src=tmdb></a></div>  (18/pág en /movies?page=N, /shows)
//   búsqueda: GET /search_elastic?s=q → fragmento HTML con las mismas
//             cards (secciones Películas/Series)
//   película: ficha /movies/details/… → player en /movies/watch/…
//   serie   : ficha /shows/details/… → temporadas
//             /shows/{slug}/seasons/temporada-N/{id} → episodios
//             /shows/{slug}/{NNxNN-titulo}/{id} (la página de episodio
//             YA lleva los iframes — no hay hop extra)
//   player  : divs container-serverN con <iframe src=…> de hosters
//             directos (videro, abyssplayer, unlimplay, embedorigin,
//             fcplayer2 blogspot cifrado) — duplicados por responsive.
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://fuegocine.com/'
const CARD_RE = /<div class="single-video">([\s\S]*?)<\/a>/g
const EP_RE = /href="(https:\/\/fuegocine\.com\/shows\/[a-z0-9-]+\/\d{2}x\d{2}-[a-z0-9-]+\/\d+)"/gi
const SEASON_RE = /href="(https:\/\/fuegocine\.com\/shows\/[a-z0-9-]+\/seasons\/[^"]+)"/gi
// Og:image llega buggeado: https://fuegocine.com/https://image.tmdb.org/…
const fixPoster = u => (u || '').replace(/^https?:\/\/fuegocine\.com\/(https?:\/\/)/, '$1')

function parseCard(block) {
  const itemUrl = findSingleMatch(block, 'href="([^"]+)"')
  if (!/\/(movies|shows)\/details\//.test(itemUrl || '')) return null
  const isSeries = itemUrl.includes('/shows/')
  const title = decodeEntities(
    findSingleMatch(block, 'title="([^"]*)"') ||
    findSingleMatch(block, 'video-item-content">([\\s\\S]*?)</span>')
  ).replace(/<[^>]*>/g, '').trim()
  const poster = findSingleMatch(block, '<img[^>]*(?:data-src|src)="([^"]*)"')
  return {
    id: `fuegocine:${itemUrl}`,
    type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title,
    title,
    poster: poster ? absoluteUrl(fixPoster(poster), HOST) : null,
    url: itemUrl,
    pluginId: 'plurtasko',
  }
}

function parseCards(html, typeFilter) {
  const items = []
  const seen = new Set()
  for (const m of html.matchAll(CARD_RE)) {
    const it = parseCard(m[0])
    if (!it || seen.has(it.url)) continue
    if (typeFilter === CONTENT_TYPES.MOVIE && it.type !== CONTENT_TYPES.MOVIE) continue
    if (typeFilter === CONTENT_TYPES.SERIES && it.type !== CONTENT_TYPES.SERIES) continue
    seen.add(it.url)
    items.push(it)
  }
  return items
}

// iframes dentro de container-serverN (la página los duplica por
// breakpoint — dedup por src). fcplayer2 (blogspot, AES) se emite
// también: se descifra solo dentro del WebView.
function extractEmbeds(html) {
  const urls = []
  const seen = new Set()
  for (const m of html.matchAll(/container-server\d"[\s\S]*?<iframe[^>]+src="([^"]+)"/gi)) {
    const u = decodeEntities(m[1])
    if (!/^https?:/.test(u) || seen.has(u)) continue
    seen.add(u)
    urls.push(u)
  }
  return urls
}

export const fuegocine = {
  id: 'fuegocine',
  name: 'FuegoCine',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'fuegocine-movies', name: 'FuegoCine: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'fuegocine-series', name: 'FuegoCine: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const path = catId === 'fuegocine-movies' ? 'movies' : catId === 'fuegocine-series' ? 'shows' : null
    if (!path) return []
    const page = Math.floor(skip / 18) + 1
    const html = await fetchHtml(`${HOST}${path}?page=${page}`, signal)
    return parseCards(html, catId === 'fuegocine-movies' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES)
      .slice(skip % 18, skip % 18 + top)
  },

  async getMeta({ id: metaId, signal }) {
    const url = metaId.replace('fuegocine:', '')
    const html = cleanHtml(await fetchHtml(url, signal))
    const isSeries = url.includes('/shows/')
    const title = decodeEntities(
      findSingleMatch(html, 'og:title"\\s+content="([^"]*)"') ||
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/<[^>]*>/g, '')
      .replace(/\s*[|–-]\s*Fuego ?Cine.*$/i, '')
      .trim()
    const poster = fixPoster(findSingleMatch(html, 'og:image"\\s+content="([^"]*)"')) || null
    // description lleva doble entity-encoding (&lt;p&gt; + &amp;ntilde;)
    const description = decodeEntities(decodeEntities(
      findSingleMatch(html, 'name="description"\\s+content="([^"]*)"')
    )).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    const year = (description.match(/(\d{4})/) || title.match(/\((\d{4})\)/) || [])[1] || ''

    const meta = {
      id: metaId,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster,
      backdrop: poster,
      description,
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }

    if (isSeries) {
      const seasonUrls = [...new Set([...html.matchAll(SEASON_RE)].map(m => m[1]))]
      const episodes = []
      for (const su of seasonUrls) {
        const sh = await fetchHtml(su, signal)
        for (const m of sh.matchAll(EP_RE)) {
          const em = m[1].match(/\/shows\/[a-z0-9-]+\/(\d{2})x(\d{2})-([a-z0-9-]+)\/\d+/)
          if (!em) continue
          episodes.push({
            id: `fuegocine:${m[1]}`,
            name: decodeEntities(em[3].replace(/-/g, ' ')),
            season: parseInt(em[1], 10),
            episode: parseInt(em[2], 10),
            url: m[1],
          })
        }
      }
      // dedup + orden
      const seen = new Set()
      meta.episodes = episodes
        .filter(e => (seen.has(e.url) ? false : seen.add(e.url)))
        .sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return meta
  },

  async getStreams({ id: streamId, signal }) {
    let url = streamId.replace('fuegocine:', '')
    // película: los iframes están en /watch/, no en /details/
    if (url.includes('/movies/details/')) url = url.replace('/details/', '/watch/')
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return extractEmbeds(html).map(videoUrl => {
      const server = detectServerFromUrl(videoUrl) || 'embed'
      return {
        name: server,
        lang: '',
        url: videoUrl,
        streamType: normalizeServer(server),
        quality: '',
        server,
        pluginName: 'FuegoCine',
        pluginId: 'plurtasko',
      }
    })
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}search_elastic?s=${encodeURIComponent(query)}`, signal)
    return parseCards(html, type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
