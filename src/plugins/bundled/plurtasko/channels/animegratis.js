// AnimeGratis (animegratis.net) — anime en castellano, latino y sub español.
// Estructura muy scrapeable:
// - Búsqueda: GET /api/animes/search?q=...&limit=N → JSON {animes:[{title,slug,image,isMovie}]}
// - Ficha: /anime/{slug}-anime con JSON-LD (numberOfEpisodes, inLanguage)
// - Episodio: /anime/{slug}/episodio-{N} con <script id="player-ui-data"> JSON
//   que agrupa los players por idioma: ja (sub), cast (castellano), lat (latino)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://animegratis.net/'

const LANG_BY_GROUP = { ja: 'VOSE', cast: 'Esp', lat: 'Lat' }
// Prioridad de idioma en el listado: castellano primero (es lo escaso y lo
// diferencial de esta web), luego latino, luego sub.
const GROUP_ORDER = { cast: 0, lat: 1, ja: 2 }

export const animegratis = {
  id: 'animegratis',
  name: 'AnimeGratis',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'animegratis-series', name: 'AnimeGratis: Catálogo', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / 24) + 1
    const url = `${HOST}directorio?page=${page}`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    // Tarjetas: <div class="anime-card ..."> <a href="/anime/{slug}-anime" ...> <img src="..." alt="Portada de {Title}"
    // El srcset responsive entre src y alt supera los 600 chars — ventana
    // amplia y póster derivado del slug (patrón fijo del CDN).
    // Acotar la ventana a '</a>': una tarjeta sin el alt "Portada de"
    // capturaba el alt de la tarjeta SIGUIENTE (títulos cruzados).
    const cards = findMultipleMatches(html, '<a href="(/anime/([a-z0-9-]+)-anime)"((?!</a>)[\\s\\S])*?alt="Portada de ([^"]+)"')
    for (const m of cards) {
      const fullUrl = absoluteUrl(m[1], HOST)
      const title = decodeEntities((m[4] || '').trim())
      if (!title) continue
      items.push({
        id: `animegratis:${fullUrl}`,
        type: /pelicula|movie/i.test(fullUrl) ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
        name: title,
        title,
        poster: `https://cdn.animegratis.net/anime/${m[2]}/images/cover.webp`,
        url: fullUrl,
        pluginId: 'plurtasko',
      })
      if (items.length >= skip % 24 + top) break
    }
    return items.slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    const url = `${HOST}api/animes/search?q=${encodeURIComponent(query)}&limit=15`
    const text = await fetchHtml(url, signal)
    if (!text) return []
    let data = null
    // Si el HTML vino del scrape WebView, la respuesta JSON llega envuelta
    // en <html><body><pre>…</pre> — extraer del primer { al último }.
    const jsonStart = text.indexOf('{')
    const jsonEnd = text.lastIndexOf('}')
    const jsonText = jsonStart >= 0 && jsonEnd > jsonStart ? text.slice(jsonStart, jsonEnd + 1) : text
    try { data = JSON.parse(jsonText) } catch { return [] }
    const list = Array.isArray(data?.animes) ? data.animes : []
    const items = []
    for (const it of list) {
      if (!it.slug || !it.title) continue
      if (!matchesQueryLoose(query, it.title)) continue
      const fullUrl = `${HOST}anime/${it.slug}-anime`
      const isMovie = !!it.isMovie
      const itType = isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME
      if (type && itType !== type) continue
      items.push({
        id: `animegratis:${fullUrl}`,
        type: itType,
        name: it.title,
        title: it.title,
        poster: it.image || null,
        url: fullUrl,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^animegratis:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    // JSON-LD TVSeries/Movie: metadatos ricos incluido numberOfEpisodes
    let ld = null
    for (const m of findMultipleMatches(html, '<script[^>]*type="application/ld\\+json"[^>]*>([\\s\\S]*?)</script>')) {
      try {
        const parsed = JSON.parse(m[1])
        if (parsed && (parsed['@type'] === 'TVSeries' || parsed['@type'] === 'Movie')) { ld = parsed; break }
      } catch { /* ignorado */ }
    }

    const title = ld?.name
      || findSingleMatch(html, '<meta[^>]*property="og:title"[^>]*content="([^"]+)"')
      || findSingleMatch(html, '<h1[^>]*>(.*?)</h1>')
      || ''
    const poster = ld?.image
      || findSingleMatch(html, '<meta[^>]*property="og:image"[^>]*content="([^"]+)"')
      || null
    const description = ld?.description
      || findSingleMatch(html, '<meta[^>]*name="description"[^>]*content="([^"]+)"')
      || ''

    const isMovie = ld?.['@type'] === 'Movie'
    const cleanName = decodeEntities(String(title)).replace(/\s*[|–-]\s*AnimeGratis.*$/i, '').trim()

    const meta = {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
      name: cleanName,
      title: cleanName,
      poster: poster ? absoluteUrl(String(poster).split('?')[0], HOST) : null,
      description: decodeEntities(description),
      genres: Array.isArray(ld?.genre) ? ld.genre : [],
      url,
      pluginId: 'plurtasko',
    }

    if (!isMovie) {
      meta.episodes = this._buildEpisodes(url, html, ld)
    }
    return meta
  },

  // Episodios secuenciales /anime/{slug}/episodio-{N}: numberOfEpisodes del
  // JSON-LD si existe; si no, el mayor episodio enlazado en la ficha (que
  // lista los últimos emitidos). Mismo criterio que jkanime.
  _buildEpisodes(url, html, ld) {
    const slug = url.replace(/\/+$/, '').split('/').pop().replace(/-anime$/, '')
    if (!slug) return []
    let maxEp = parseInt(ld?.numberOfEpisodes, 10) || 0
    if (!maxEp) {
      for (const m of findMultipleMatches(html, `/anime/${slug}/episodio-(\\d+)`)) {
        const n = parseInt(m[1], 10)
        if (n > maxEp) maxEp = n
      }
    }
    if (!maxEp) return []
    // Sanidad: numberOfEpisodes de schema.org a veces cuenta lo emitido en
    // Japón, no lo subido — recortar al máximo episodio realmente enlazado
    // cuando hay evidencia de que el sitio va por detrás.
    let maxLinked = 0
    for (const m of findMultipleMatches(html, `/anime/${slug}/episodio-(\\d+)`)) {
      const n = parseInt(m[1], 10)
      if (n > maxLinked) maxLinked = n
    }
    if (maxLinked && maxLinked < maxEp) {
      // La ficha solo lista los últimos ~24: si el mayor enlazado cae muy por
      // debajo del total, el sitio simplemente no muestra todo — conservar el
      // mayor de los dos salvo evidencia clara de retraso (>50 capítulos).
      if (maxEp - maxLinked > 50) maxEp = maxLinked
    }
    const eps = []
    for (let n = 1; n <= maxEp; n++) {
      const epUrl = `${HOST}anime/${slug}/episodio-${n}`
      eps.push({ id: `animegratis:${epUrl}`, name: `Episodio ${n}`, season: 1, episode: n, url: epUrl })
    }
    return eps
  },

  async getStreams({ id, episode, signal }) {
    let url = id.replace(/^animegratis:/, '')
    let html = await fetchHtml(url, signal)
    if (!html) return []

    // Si la id es la ficha del anime, construir la URL del episodio pedido
    // directamente por convención (/anime/<slug>/episodio-N) — si no, el
    // episodio 1. Las películas también cuelgan de episodio-1.
    if (!/episodio-\d+/.test(url)) {
      const slug = (url.match(/\/anime\/([a-z0-9-_.]+?)(?:-anime)?\/?$/) || [])[1]
      if (!slug) return []
      const n = Number(episode) > 0 ? Number(episode) : 1
      url = `${HOST}anime/${slug}/episodio-${n}`
      html = await fetchHtml(url, signal)
      if (!html || !html.includes('player-ui-data')) {
        // Fallback: enlazar desde la ficha por si el slug difiere
        const base = await fetchHtml(id.replace(/^animegratis:/, ''), signal)
        const epHref = base && findSingleMatch(base, `href="(/anime/[a-z0-9-]+/episodio-${n})"`)
        if (!epHref) return []
        url = absoluteUrl(epHref, HOST)
        html = await fetchHtml(url, signal)
        if (!html) return []
      }
    }

    const m = html.match(/<script id="player-ui-data" type="application\/json">([\s\S]*?)<\/script>/)
    if (!m) {
      console.warn(`[AnimeGratis diag] sin player-ui-data en ${url} html=${html.length}`)
      return []
    }
    let data = null
    try { data = JSON.parse(m[1]) } catch { return [] }
    if (!data?.groups) return []

    const streams = []
    const pushStream = (playerUrl, server, lang, label) => {
      if (!playerUrl || !playerUrl.startsWith('http')) return
      if (streams.some(st => st.url === playerUrl)) return
      const srvName = label ? `${server} ${label}` : server
      streams.push({
        name: `${srvName}${lang ? ` (${lang})` : ''}`,
        url: playerUrl,
        streamType: normalizeServer(server),
        quality: '',
        server,
        lang,
        pluginName: 'AnimeGratis',
        pluginId: 'plurtasko',
      })
    }

    // Ordenar grupos: castellano → latino → sub
    const langKeys = Object.keys(data.groups).sort((a, b) =>
      (GROUP_ORDER[a] ?? 9) - (GROUP_ORDER[b] ?? 9))
    console.warn(`[AnimeGratis diag] ${url} grupos=${langKeys.join(',')}`)

    for (const langKey of langKeys) {
      const lang = LANG_BY_GROUP[langKey] || ''
      for (const group of data.groups[langKey]) {
        for (const player of group.players || []) {
          const server = detectServerFromUrl(player.url)
            || (group.name || '').toLowerCase()
            || 'embed'
          pushStream(player.url, server, lang, player.label || null)
        }
      }
    }

    console.warn(`[AnimeGratis diag] streams finales=${streams.length} url=${url}`)
    return streams
  },
}
