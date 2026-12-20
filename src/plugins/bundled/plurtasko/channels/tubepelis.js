// TubePelis (tubepelis.com) — peliculas en espanol latino/castellano/VOSE.
// Motor propio server-rendered, sin WordPress. Integracion muy limpia:
//
//   catalogo  GET /estrenos.html  (o /categoria/{genero}/)
//             tarjetas <a href="/pelicula/{id}/{slug}.html" title="...">
//             posters /files/uploads/{id}.webp
//   busqueda  GET /buscar/?q=query  (el .html?q= es decorativo, ignora query)
//   streams   ficha /pelicula/{id}/{slug}.html
//             iframes data-src=".../reproductor.php?v={base64}" donde el
//             base64 decodifica DIRECTO al embed del hoster real
//             (doodstream.com/e/..., byse*.com/e/...) — no hace falta
//             cargar reproductor.php. Idioma global de la version en chips
//             de cabecera ("Espanol Latino" / "Castellano" / VOSE).

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { normalizeServer } from '../scraper.js'

const HOST = 'https://www.tubepelis.com'

function parseCards(html) {
  const items = []
  const seen = new Set()
  const re = /<a[^>]+href="(?:https?:\/\/www\.tubepelis\.com)?(\/pelicula\/(\d+)\/[a-z0-9-]+\.html)"[^>]*title="([^"]+)"[^>]*>([\s\S]{0,800}?)<\/a>/gi
  let m
  while ((m = re.exec(html))) {
    const [, path, numId, title, inner] = m
    if (seen.has(numId)) continue
    seen.add(numId)
    const img = inner.match(/src="([^"]*files\/uploads\/[^"]+)"/i)?.[1]
    items.push({
      id: `tubepelis:${numId}`,
      type: CONTENT_TYPES.MOVIE,
      name: title.trim(),
      title: title.trim(),
      poster: img ? (img.startsWith('http') ? img : HOST + img) : `${HOST}/files/uploads/${numId}.webp`,
      pluginId: 'plurtasko',
      _tpPath: path,
    })
  }
  return items
}

const parseLang = (t) => {
  t = String(t || '').toLowerCase()
  if (/castellano/.test(t)) return 'ESP'
  if (/latino/.test(t)) return 'LAT'
  if (/sub|vose/.test(t)) return 'VOSE'
  return ''
}

export const tubepelis = {
  id: 'tubepelis',
  name: 'TubePelis',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'tubepelis-estrenos', name: 'TubePelis: Estrenos', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    const html = await fetchHtml(`${HOST}/estrenos.html`, signal)
    if (!html) return []
    return parseCards(html).slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const html = await fetchHtml(`${HOST}/buscar/?q=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    return parseCards(html)
  },

  async getMeta({ id, signal }) {
    const numId = String(id).replace(/^tubepelis:/, '')
    if (!/^\d+$/.test(numId)) return null
    // La ficha renderiza desde getMeta: el stub vacío mostraba una página
    // sin título ni poster. Mismo probe que getStreams (cualquier slug con
    // el id correcto redirige a la canónica) + og:*.
    const html = await fetchHtml(`${HOST}/pelicula/${numId}/x.html`, signal)
    if (!html) return { id, type: CONTENT_TYPES.MOVIE, pluginId: 'plurtasko' }
    const title = (html.match(/property="og:title"\s+content="([^"]+)"/)
      || html.match(/<h1[^>]*>([^<]+)<\/h1>/) || [])[1] || ''
    const poster = (html.match(/property="og:image"\s+content="([^"]+)"/) || [])[1] || null
    const canonical = (html.match(/rel="canonical"\s+href="([^"]+)"/) || [])[1] || ''
    return {
      id, type: CONTENT_TYPES.MOVIE,
      name: title, title,
      poster, backdrop: poster,
      url: canonical || `${HOST}/pelicula/${numId}/x.html`,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const numId = String(id).replace(/^tubepelis:/, '')
    if (!/^\d+$/.test(numId)) return []
    // el slug no se conoce — buscar por id en la home de la pelicula:
    // el sitio redirige cualquier slug a la ficha canonica si el id casa
    const probe = await fetchHtml(`${HOST}/pelicula/${numId}/x.html`, signal)
    let html = probe
    if (!html || !html.includes('reproductor.php')) {
      // fallback: buscar por titulo no es posible sin slug — probar la
      // ficha canonica desde el propio redirect que nos dio el probe
      html = probe
    }
    if (!html) return []
    const langGlobal = parseLang((html.match(/<span>(Espa[^<]{2,30}|Castellano|VOSE|Subtitulad[^<]{0,20})<\/span>/i) || [])[1] || '')
    const streams = []
    const seen = new Set()
    const re = /data-src="https?:\/\/www\.tubepelis\.com\/reproductor\.php\?v=([A-Za-z0-9%+/=_-]+)"/gi
    let m
    while ((m = re.exec(html))) {
      let embedUrl = null
      try {
        // base64url + padding: sin normalizar, un v con -/_ o sin = no
        // decodifica y el stream se descarta en silencio.
        let b64 = decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        embedUrl = atob(b64).trim()
      } catch { continue }
      if (!/^https?:\/\//.test(embedUrl) || seen.has(embedUrl)) continue
      seen.add(embedUrl)
      const server = (embedUrl.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
      streams.push({
        name: `${server} (${langGlobal || 'embed'})`,
        url: embedUrl,
        streamType: normalizeServer(server),
        server,
        lang: langGlobal,
        pluginName: 'TubePelis',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
