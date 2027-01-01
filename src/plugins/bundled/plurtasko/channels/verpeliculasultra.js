// VerPeliculasUltra (verpeliculasultra.com) — DLE (DataLife Engine), ES
// latino/castellano/subtitulada. SOLO películas: el nav son géneros y
// /series/ da 404. Verificado live dic/2026 (respuesta directa, sin solver):
//   catalogo  home / (y /lastnews/), paginación DLE /page/N/ (24/pág).
//             Cards <div class="shortf">: a href="/{genero}/{id}-{slug}.html"
//             (absoluta), img /uploads/posts/, año+lang flags en
//             .shortf-quality, título en h3.shortf-link.
//   busqueda  POST /index.php?do=search body
//             do=search&subaction=search&story={q} (GET solo devuelve el
//             formulario). Resultados = mismas cards .shortf.
//   ficha     .film-poster img, ul.f-info con filas Título/Título original/
//             Año/Calidad (texto dentro de <span> masha_index vacíos),
//             description en meta[name=description] con preámbulo SEO.
//   streams   .tabs-sidebar-block#tsN con .play-btn-cont[data-src] → embeds
//             directos (hglink.to/e/…, vpge.link/e/…). El iframe se monta
//             al click — data-src ya es la URL final. Idioma por pestaña:
//             a[href="#tsN"] en .tabs-sidebar-ul (Español/Esp→ESP,
//             Latino/Lat→LAT, Subtitulada/Sub→VOSE); los ids tsN no son
//             correlativos — el mapa por href es lo fiable.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'
import { detectLangFromText } from '../meta.js'

const HOST = 'https://verpeliculasultra.com'
const NAME = 'VerPeliculasUltra'
const PAGE_SIZE = 24
const ITEM_URL_RE = /\/[a-z0-9-]+\/\d+-[a-z0-9-]+\.html/

const stripTags = (s) => decodeEntities((s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()

// Cards <div class="shortf">: el bloque útil termina en el </h3> del
// título (lo que sigue es un modal comentado con el mismo enlace).
function parseCards(html) {
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '<div class="shortf">([\\s\\S]*?)<h3 class="shortf-link">([\\s\\S]*?)</h3>')) {
    const body = m[1] + m[2]
    const url = findSingleMatch(body, 'href="([^"]+)"')
    if (!ITEM_URL_RE.test(url) || seen.has(url)) continue
    seen.add(url)
    const title = stripTags(findSingleMatch(m[2], '<b>([\\s\\S]*?)</b>')
      || findSingleMatch(body, 'title="([^"]*)"')
      || findSingleMatch(body, 'alt="([^"]*)"'))
    const poster = absoluteUrl(findSingleMatch(body, '<img[^>]*(?:data-src|src)="([^"]+)"'), HOST) || null
    const qualityBlock = findSingleMatch(body, 'shortf-quality">([\\s\\S]*?)</span>')
    const year = parseInt((qualityBlock.match(/\b(19|20)\d{2}\b/) || [])[0], 10) || null
    const quality = (qualityBlock.match(/HD\s*\d{3,4}P|CAM|TS|4K|1080P|720P/i) || [])[0] || ''
    const path = url.replace(/^https?:\/\/[^/]+\//, '')
    items.push({
      id: `verpeliculasultra:${path}`,
      type: CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster,
      year,
      quality,
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Idioma de cada pestaña: <a href="#tsN"><span>…Etiqueta</span></a>.
function parseTabLangs(html) {
  const map = new Map()
  for (const m of findMultipleMatches(html, '<a href="#(ts\\d+)"[^>]*>([\\s\\S]*?)</a>')) {
    map.set(m[1], detectLangFromText(stripTags(m[2])) || '')
  }
  return map
}

export const verpeliculasultra = {
  id: 'verpeliculasultra',
  name: NAME,
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE],
  host: `${HOST}/`,

  catalogs: [
    { id: 'verpeliculasultra-movies', name: 'VPU: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    if (id !== 'verpeliculasultra-movies') return []
    const page = Math.floor(skip / PAGE_SIZE) + 1
    const url = page > 1 ? `${HOST}/page/${page}/` : `${HOST}/`
    const html = await fetchHtml(url, signal).catch(() => '')
    return parseCards(html).slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^verpeliculasultra:(.+)$/)
    if (!m) return null
    const url = `${HOST}/${m[1]}`
    const html = await fetchHtml(url, signal).catch(() => '')
    const meta = { id, type: CONTENT_TYPES.MOVIE, url, pluginId: 'plurtasko' }
    if (!html) return meta

    meta.name = meta.title =
      stripTags(findSingleMatch(html, '>Título:</span>[\\s\\S]*?</li>')).replace(/^.*?Título:\s*/i, '') ||
      stripTags(findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')) ||
      stripTags(findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>'))
        .replace(/^Ver\s+/i, '').replace(/\s*\(\d{4}\)\s*Online.*$/i, '') ||
      m[1].replace(/\.html$/, '').replace(/^\d+-/, '').replace(/-/g, ' ')
    meta.poster = absoluteUrl(findSingleMatch(html, 'film-poster[^>]*>[\\s\\S]*?<img[^>]*src="([^"]+)"')
      || findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"'), HOST) || null
    meta.description = stripTags(findSingleMatch(html, 'name="description"[^>]*content="([^"]+)"'))
      .replace(/^VerPeliculasUltra\s*•?\s*Ver película\s*/i, '')
    meta.year = parseInt(findSingleMatch(html, '>Año:</span>[\\s\\S]*?(\\d{4})\\s*</span>')
      || (html.match(/<h1[^>]*>[\s\S]*?\((\d{4})\)/) || [])[1], 10) || null
    return meta
  },

  async getStreams({ id, signal }) {
    const m = String(id).match(/^verpeliculasultra:(.+)$/)
    if (!m) return []
    const url = `${HOST}/${m[1]}`
    const html = await fetchHtml(url, signal).catch(() => '')
    if (!html) return []
    const langs = parseTabLangs(html)
    const streams = []
    const seen = new Set()
    for (const mm of findMultipleMatches(html, 'tabs-sidebar-block"\\s+id="(ts\\d+)"[\\s\\S]{0,1200}?play-btn-cont[^>]*data-src="([^"]+)"')) {
      const embedUrl = decodeEntities(mm[2])
      if (!/^https?:/i.test(embedUrl) || seen.has(embedUrl)) continue
      seen.add(embedUrl)
      const server = detectServerFromUrl(embedUrl)
      const lang = langs.get(mm[1]) || ''
      streams.push({
        name: `${server}${lang ? ` (${lang})` : ''}`,
        url: embedUrl,
        streamType: normalizeServer(server),
        server,
        lang,
        pluginName: NAME,
        pluginId: 'plurtasko',
      })
    }
    // Fallback: data-src sueltos fuera de bloques tsN.
    if (!streams.length) {
      for (const mm of findMultipleMatches(html, 'play-btn-cont[^>]*data-src="([^"]+)"')) {
        const embedUrl = decodeEntities(mm[1])
        if (!/^https?:/i.test(embedUrl) || seen.has(embedUrl)) continue
        seen.add(embedUrl)
        const server = detectServerFromUrl(embedUrl)
        streams.push({
          name: server,
          url: embedUrl,
          streamType: normalizeServer(server),
          server,
          lang: '',
          pluginName: NAME,
          pluginId: 'plurtasko',
        })
      }
    }
    return streams
  },

  async search({ query, type, signal }) {
    const body = `do=search&subaction=search&story=${encodeURIComponent(query)}`
    const html = await postHtml(`${HOST}/index.php?do=search`, body, signal, { Referer: `${HOST}/` }).catch(() => '')
    const items = parseCards(html)
    // DLE puede devolver matches por descripción — filtro por título. Sin
    // fallback al listado completo: un vacío permite probar aliases en vez
    // de mostrar contenido no relacionado.
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
