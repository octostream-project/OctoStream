// DoramasMp4 channel — ported from Balandro's doramasmp4cyou.py.
// Tema WP "bs" (familia AnimeFLV): tarjetas <article>, series en /series/,
// episodios en /cap/{slug}-capitulo-N/ con player <iframe> + <select> de
// servidores cuyas <option> llevan el iframe en base64.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://doramasmp4.cyou/'
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}

// Dominios de "ver más tarde"/playlists que no son stream reproducible.
const SKIP_STREAM = /abyssplayer|\/short\.|trailer|youtube\.com\/embed/i

function b64Decode(s) {
  try { return atob(String(s).trim()) } catch { return '' }
}

// Servidor etiquetado por el <select> o detectado por la URL.
function makeStream(embed, pluginName) {
  const url = absoluteUrl(decodeEntities(embed).replace(/&amp;/g, '&'), HOST)
  if (!/^https?:/i.test(url) || SKIP_STREAM.test(url)) return null
  const server = detectServerFromUrl(url)
  return {
    name: server,
    url,
    streamType: normalizeServer(server),
    quality: '',
    server,
    lang: 'VOSE',
    pluginName,
    pluginId: 'plurtasko',
  }
}

export const doramasmp4 = {
  id: 'doramasmp4',
  name: 'DoramasMp4',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE, CONTENT_TYPES.DORAMA, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'doramasmp4-doramas', name: 'DoramasMp4: Doramas', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasmp4-emision', name: 'DoramasMp4: En emisión', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasmp4-anime', name: 'DoramasMp4: Animes', type: CONTENT_TYPES.ANIME },
    { id: 'doramasmp4-movies', name: 'DoramasMp4: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  _catalogUrl(catId, page) {
    const base = {
      'doramasmp4-doramas': 'series/?type=drama&order=update',
      'doramasmp4-emision': 'series/?status=ongoing&order=update',
      'doramasmp4-anime': 'series/?type=anime&order=update',
      'doramasmp4-movies': 'series/?type=movie&order=update',
    }[catId]
    return base ? `${HOST}${base}&page=${page}` : null
  },

  // Tarjetas <article> del listado. El tipo va en <div class="typez X">:
  // Drama/Dorama/TV Show/Anime → serie; Pelicula/Movie → película.
  _parseCards(html, typeFilter) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article(.*?)</article>')) {
      const block = m[1]
      const url = absoluteUrl(findSingleMatch(block, 'href="(.*?)"'), HOST)
      const title = decodeEntities(findSingleMatch(block, 'title="(.*?)"')).trim()
      if (!url || !title || !/\/series\//.test(url) || seen.has(url)) continue
      seen.add(url)
      const poster = findSingleMatch(block, '<img[^>]*src="(.*?)"')
      const typez = decodeEntities(findSingleMatch(block, 'class="typez[^"]*">([^<]*)')).trim()
      const isMovie = /movie|pelicula/i.test(typez)
      const isAnime = /anime/i.test(typez)
      const type = isMovie ? CONTENT_TYPES.MOVIE : isAnime ? CONTENT_TYPES.ANIME : CONTENT_TYPES.DORAMA
      if (typeFilter === CONTENT_TYPES.MOVIE && !isMovie) continue
      if (typeFilter === CONTENT_TYPES.SERIES && isMovie) continue
      if (typeFilter === CONTENT_TYPES.ANIME && (isMovie || !isAnime)) continue
      if (typeFilter === CONTENT_TYPES.DORAMA && (isMovie || isAnime)) continue
      items.push({
        id: `doramasmp4:${url}`,
        type,
        name: title,
        title,
        poster: poster || null,
        url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / 24) + 1
    const url = this._catalogUrl(catId, page)
    if (!url) return []
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    // El bloque útil va entre "Modo Texto" (o "Resultados" en búsquedas) y
    // la sidebar "Más populares"; sin el bloque, toda la página.
    const bloque = findSingleMatch(html, '>(?:Modo Texto|Resultados)[^<]*<([\\s\\S]*?)>M[aá]s populares<') || html
    const items = this._parseCards(bloque, null)
    return items.slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    const html = cleanHtml(await fetchHtml(`${HOST}series/?s=${encodeURIComponent(query)}`, signal, DESKTOP_HEADERS))
    const items = this._parseCards(html, type)
    return items.filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^doramasmp4:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/\s*[|–-]\s*[^|–-]*$/, '').replace(/^Ver\s+/i, '').trim()
    const poster = findSingleMatch(html, '<img[^>]*class="[^"]*poster[^"]*"[^>]*src="([^"]*)"') ||
      findSingleMatch(html, '<div[^>]*class="(?:poster|thumbook|thumb)"[^>]*>[\\s\\S]*?<img[^>]*src="([^"]*)"') ||
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"')
    const description = decodeEntities(
      findSingleMatch(html, '<div[^>]*class="(?:wp-content|description|resumen|sinopsis|entry-content)[^"]*"[^>]*>([\\s\\S]*?)</div>') ||
      findSingleMatch(html, '<p[^>]*>([\\s\\S]*?)</p>')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    const episodes = []
    const seen = new Set()
    // li.ep-item: <a href=/cap/… title="…Temporada N Capitulo M…"><span epl-num>
    for (const m of findMultipleMatches(html, 'class="ep-item"[\\s\\S]*?href="(.*?)"[\\s\\S]*?title="(.*?)"[\\s\\S]*?<span class="epl-num">(.*?)</span>')) {
      const epUrl = absoluteUrl(m[1], HOST)
      if (seen.has(epUrl)) continue
      seen.add(epUrl)
      const epTitle = decodeEntities(m[2]).replace(/^Ver\s+/i, '').trim()
      const season = parseInt(findSingleMatch(epTitle, '[Tt]emporada\\s*(\\d+)') || '1', 10)
      const episode = parseInt(m[3], 10) || (episodes.length + 1)
      episodes.push({
        id: `doramasmp4:${epUrl}`,
        name: epTitle || `Episodio ${episode}`,
        season,
        episode,
        url: epUrl,
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)

    const typez = decodeEntities(findSingleMatch(html, 'class="typez[^"]*">([^<]*)')).trim()
    const isMovie = /movie|pelicula/i.test(typez) || (!episodes.length && /pelicula|movie/i.test(url))
    return {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : /anime/i.test(typez) ? CONTENT_TYPES.ANIME : CONTENT_TYPES.DORAMA,
      name: title,
      title,
      poster: poster || null,
      backdrop: poster || null,
      description,
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^doramasmp4:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return []
    const streams = []
    const seen = new Set()
    const push = (embed) => {
      const s = makeStream(embed, 'DoramasMp4')
      if (s && !seen.has(s.url)) { seen.add(s.url); streams.push(s) }
    }

    // iframes directos del player por defecto
    for (const m of findMultipleMatches(html, '<iframe[^>]*(?:src|data-src)=["\']([^"\']+)["\']')) push(m[1])

    // <select> "Seleccionar Servidor de Video": cada <option> es un iframe en base64
    const sel = findSingleMatch(html, '>Seleccionar Servidor de Video<([\\s\\S]*?)</select>')
    for (const m of findMultipleMatches(sel || '', '<option[^>]*value="(.*?)"')) {
      const decoded = b64Decode(m[1])
      const src = findSingleMatch(decoded, '<iframe[^>]*src=["\']([^"\']+)["\']') || decoded.trim()
      if (!src) continue
      // /pkaa. es un sub-listado de players
      if (/\/pkaa\./.test(src)) {
        const sub = await fetchHtml(absoluteUrl(src, HOST), signal, DESKTOP_HEADERS)
        for (const lm of findMultipleMatches(sub || '', '<li onclick="go_to_player[^\'"]*[\'"]([^\'"]+)[\'"]')) push(lm[1])
        continue
      }
      push(src)
    }
    return streams
  },

  // Portada: bloque "Últimos Estrenos" — tarjetas con <span class="epx">CAP N</span>.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(HOST, signal, DESKTOP_HEADERS))
    if (!html) return []
    const bloque = findSingleMatch(html, '>[Úu]ltimos Estrenos<([\\s\\S]*?)>M[aá]s populares<') || html
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(bloque, '<article(.*?)</article>')) {
      const block = m[1]
      // href crudo → absoluteUrl: el tema "bs" emite rutas relativas y el
      // rail llegaba con urls relativas que fetchHtml no puede pedir.
      const epUrl = absoluteUrl(findSingleMatch(block, 'href="(.*?)"'), HOST)
      const title = decodeEntities(findSingleMatch(block, 'title="(.*?)"')).trim()
      if (!epUrl || !title || seen.has(epUrl)) continue
      seen.add(epUrl)
      const episode = parseInt(findSingleMatch(block, '<span class="epx">CAP\\s*(.*?)</span>'), 10) || 1
      const poster = findSingleMatch(block, '<img[^>]*src="(.*?)"')
      items.push({
        id: `doramasmp4:${epUrl}`,
        type: CONTENT_TYPES.DORAMA,
        name: `${title} E${episode}`,
        title,
        episode,
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url: epUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
