// LaCartoons channel — caricaturas y series retro dobladas al español latino.
// App Rails: tarjetas <a href="/serie/{id}"><div class="serie">…nombre-serie,
// fichas con episodios /serie/capitulo/{epId}?t={temporada} agrupados en
// acordeones data-temporada-id, y player iframe único por episodio
// (cubeembed.rpmvid.com — a veces ok.ru). Búsqueda GET /?Titulo=, catálogo
// paginado /?page=N (~16/página) y filtrado por red /?Categoria_id=N.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { httpGetText } from '../../../../utils/httpClient.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www.lacartoons.com'
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}
const PER_PAGE = 16
// Trackers/ads que aparecen como iframe en las páginas de episodio.
const SKIP_STREAM = /profitablecpmrate|cpmratenetwork|doubleclick|googlesyndication|adservice|adskeeper|bit\.ly|paypal|google-analytics|facebook|twitter|youtube\.com\/embed|trailer/i

// Sección "Catálogo" -> Categoria_id del sitio (null = portada completa).
const CATEGORIES = [
  ['lacartoons-todas', 'LaCartoons: Todas las series', null],
  ['lacartoons-nickelodeon', 'LaCartoons: Nickelodeon', 1],
  ['lacartoons-cartoon', 'LaCartoons: Cartoon Network', 2],
  ['lacartoons-foxkids', 'LaCartoons: Fox Kids', 3],
  ['lacartoons-hanna', 'LaCartoons: Hanna Barbera', 4],
  ['lacartoons-disney', 'LaCartoons: Disney', 5],
  ['lacartoons-warner', 'LaCartoons: Warner Channel', 6],
  ['lacartoons-marvel', 'LaCartoons: Marvel', 7],
  ['lacartoons-otros', 'LaCartoons: Otros', 8],
]

const stripTags = (s) => decodeEntities(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

export const lacartoons = {
  id: 'lacartoons',
  name: 'LaCartoons',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: CATEGORIES.map(([id, name]) => ({ id, name, type: CONTENT_TYPES.SERIES })),

  // Tarjetas <a href="/serie/{id}"> con img + nombre-serie + marcadores
  // (red, año, valoración). Vale para la portada, categorías y búsqueda.
  _parseCards(html) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<a href="(/serie/\\d+)"[^>]*>([\\s\\S]*?)</a>')) {
      const serieId = m[1].match(/\/serie\/(\d+)/)[1]
      if (seen.has(serieId)) continue
      const block = m[2]
      const name = stripTags(findSingleMatch(block, 'nombre-serie[^>]*>([\\s\\S]*?)</p>'))
      if (!name) continue
      seen.add(serieId)
      const img = findSingleMatch(block, '<img[^>]*src="([^"]+)"')
      const year = parseInt(findSingleMatch(block, 'marcador-a(?:&#241;|&ntilde;|ñ|n)o[^>]*>\\s*(\\d{4})'), 10) || null
      const network = stripTags(findSingleMatch(block, 'marcadorSeries[^>]*>([\\s\\S]*?)</span>'))
      const rating = parseFloat(findSingleMatch(block, 'valoracion[^>]*>\\s*([\\d.]+)')) || null
      items.push({
        id: `lacartoons:${serieId}`,
        type: CONTENT_TYPES.SERIES,
        name,
        title: name,
        year,
        network: network || null,
        rating,
        poster: img ? absoluteUrl(img, HOST) : null,
        url: `${HOST}/serie/${serieId}`,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const cat = CATEGORIES.find(([id]) => id === catId)
    if (!cat) return []
    const page = Math.floor(skip / PER_PAGE) + 1
    const qs = cat[2] != null ? `Categoria_id=${cat[2]}&page=${page}` : `page=${page}`
    const html = cleanHtml(await fetchHtml(`${HOST}/?${qs}`, signal, DESKTOP_HEADERS))
    const items = this._parseCards(html)
    return items.slice(skip % PER_PAGE, skip % PER_PAGE + top)
  },

  async search({ query, signal }) {
    const html = cleanHtml(await fetchHtml(
      `${HOST}/?Titulo=${encodeURIComponent(query)}`, signal, DESKTOP_HEADERS))
    const items = this._parseCards(html)
    // La búsqueda del sitio ya filtra por título y el filtro laxo es higiene
    // anti-relacionados. Si vacía, la respuesta honesta es [] — devolver la
    // portada completa convertía cualquier búsqueda sin resultados en ruido.
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const serieId = id.replace(/^lacartoons:/, '')
    const url = `${HOST}/serie/${serieId}`
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null
    // <h2 class="text-center subtitulo-serie-seccion">NOMBRE
    //   <span class="marcador marcador-cartoon">RED</span></h2>
    const h2 = findSingleMatch(html, '<h2[^>]*class="[^"]*subtitulo-serie-seccion[^"]*"[^>]*>([\\s\\S]*?)</h2>') ||
      findSingleMatch(html, '<h2[^>]*class="[^"]*subtitulo-linea[^"]*"[^>]*>([\\s\\S]*?)</h2>') ||
      findSingleMatch(html, '<h2[^>]*>([\\s\\S]*?)</h2>')
    const network = stripTags(findSingleMatch(h2, '<span[^>]*class="[^"]*marcador[^"]*"[^>]*>([\\s\\S]*?)</span>'))
    const title = stripTags(h2.replace(/<span[\s\S]*?<\/span>/g, '')) || `Serie ${serieId}`
    const backdrop = findSingleMatch(html, 'fondo-serie-seccion[^>]*src="([^"]+)"')
    const info = findSingleMatch(html, 'informacion-serie-seccion[^>]*>([\\s\\S]*?)</div>')
    const year = parseInt(findSingleMatch(info, 'marcador-a(?:&#241;|&ntilde;|ñ|n)o[^>]*>\\s*(\\d{4})'), 10) || null
    const rating = parseFloat(findSingleMatch(info, 'valoracion[^>]*>\\s*([\\d.]+)')) || null
    const description = stripTags(findSingleMatch(info, 'Reseña:?(?:<br\\s*/?>)?<span[^>]*>([\\s\\S]*?)</span>'))
    // Episodios: acordeones data-temporada-id, enlaces
    // /serie/capitulo/{epId}?t={temporada} con "Capitulo N- TÍTULO".
    const episodes = []
    const seen = new Set()
    const perSeason = {}
    for (const m of findMultipleMatches(html, 'href="\\/serie\\/capitulo\\/(\\d+)\\?t=(\\d+)"[^>]*>([\\s\\S]*?)</a>')) {
      const epId = m[1]
      if (seen.has(epId)) continue
      seen.add(epId)
      const season = parseInt(m[2], 10) || 1
      perSeason[season] = (perSeason[season] || 0) + 1
      const episode = parseInt(findSingleMatch(m[3], 'Capitulo\\s*(\\d+)\\s*-'), 10) || perSeason[season]
      const epTitle = stripTags(m[3].replace(/<span[\s\S]*?<\/span>/g, ''))
      episodes.push({
        id: `lacartoons:${epId}`,
        name: epTitle ? `Episodio ${episode}: ${epTitle}` : `Episodio ${episode}`,
        season,
        episode,
        url: `${HOST}/serie/capitulo/${epId}?t=${season}`,
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    return {
      id,
      type: CONTENT_TYPES.SERIES,
      name: title,
      title,
      poster: backdrop ? absoluteUrl(backdrop, HOST) : null,
      backdrop: backdrop ? absoluteUrl(backdrop, HOST) : null,
      description,
      year,
      rating,
      network: network || null,
      lang: 'LAT',
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, season, signal }) {
    const epId = id.replace(/^lacartoons:/, '')
    const url = `${HOST}/serie/capitulo/${epId}?t=${season || 1}`
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return []
    const streams = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<iframe[^>]*src=["\']([^"\']+)["\']')) {
      const link = absoluteUrl(decodeEntities(m[1]).replace(/&amp;/g, '&').trim(), HOST)
      if (!/^https?:/i.test(link) || SKIP_STREAM.test(link) || seen.has(link)) continue
      seen.add(link)
      const server = /cubeembed|rpmvid/i.test(link) ? 'cubeembed' : detectServerFromUrl(link)
      streams.push({
        name: `${server} (LAT)`,
        url: link,
        streamType: normalizeServer(server),
        quality: '',
        server,
        lang: 'LAT',
        pluginName: 'LaCartoons',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
