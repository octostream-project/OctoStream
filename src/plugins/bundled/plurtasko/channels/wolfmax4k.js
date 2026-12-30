// Wolfmax4k / WolfTorrent channel — torrents en castellano.
// Estructura verificada en vivo (dic/2026):
//   catálogo  : /peliculas, /series, /documentales, /animaciones,
//               /telenovelas, /ultimos — 24 cards/pág, paginación via
//               POST /api/catalogo {url, checkpoint} → {html, cursor,
//               has_more} (checkpoint sale de data-catalog-checkpoint del
//               HTML; el POST exige cabecera Referer del listing).
//   búsqueda  : /buscar?q={q} — cards wolf-card agrupadas por sección.
//   fichas    : /pelicula/{code}, /serie/{code} (cada ficha de serie es
//               UNA temporada+calidad), /documental|animacion|telenovela/{code}.
//               Card: article.wolf-card → a.wolf-card-poster / a.wolf-card-main,
//               img[data-original] (poster relativo), .wolf-card-meta (año+
//               géneros), .wolf-card-files li → .wolf-card-format calidad +
//               .wolf-card-size + button[data-content-code][data-tabla].
//   episodios : .wolf-episode → a[href="/{sec}/episodio/{code}"] texto "6x01"
//               + .wolf-episode-format + .wolf-episode-size.
//   streams   : el sitio NO sirve .torrent directo — la descarga pasa por
//               el gateway /descarga/{mapped}/{code} (mapped: peliculas→
//               pelicula, series→serie, documentales→documental, animaciones→
//               animacion, telenovelas→telenovela) que auto-arranca el flujo:
//               click → POST /api/descargas → Turnstile → location.replace
//               a /torrents/{sec}/{slug}.torrent (Wolf+) o enlacito.com/s.php
//               (gratis). Se emite el gateway como streamType 'embed': el
//               usuario resuelve el captcha en el WebView y el nativo
//               intercepta la navegación al .torrent/magnet → engine.
//   seeds     : el sitio no publica stats del swarm en HTML ni API.
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl, postJson, makeHostRotator } from '../http.js'
import { findSingleMatch, findMultipleMatches, baseTitle, matchesQueryLoose } from '../scraper.js'
import { extractQualityFromText } from '../meta.js'

// wolfmax4k.com fue sustituido por wolftorrent.com (mismo backend/API,
// dic/2026) — rotador para sobrevivir la transición del dominio.
const HOSTS = [
  'https://wolftorrent.com',
  'https://wolfmax4k.com',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_wolfmax4k')
const host = () => rotator.working
const toLiveHost = (url) => String(url || '').replace(
  /^https?:\/\/[^/]+/, rotator.working)
const PAGE_SIZE = 24

// sección URL → tabla interna (data-tabla) → segmento del gateway /descarga/
const SECTIONS = {
  peliculas: { tabla: 'peliculas', gate: 'pelicula', type: CONTENT_TYPES.MOVIE },
  series: { tabla: 'series', gate: 'serie', type: CONTENT_TYPES.SERIES },
  documentales: { tabla: 'documentales', gate: 'documental', type: CONTENT_TYPES.SERIES },
  animaciones: { tabla: 'animaciones', gate: 'animacion', type: CONTENT_TYPES.SERIES },
  telenovelas: { tabla: 'telenovelas', gate: 'telenovela', type: CONTENT_TYPES.SERIES },
}
// path de ficha → sección (fichas single-file vs episódicas)
const FICHA_SECTION = { pelicula: 'peliculas', serie: 'series', documental: 'documentales', animacion: 'animaciones', telenovela: 'telenovelas' }

const gatewayUrl = (path, code) =>
  `${host()}/descarga/${SECTIONS[FICHA_SECTION[path]]?.gate || path}/${code}`

// Cards del catálogo/búsqueda: <article class="wolf-card"> con enlace a la
// ficha, poster en img[data-original], meta (año+géneros) y filas de archivo.
function parseCards(html, typeFilter) {
  if (!html) return []
  const items = []
  const seen = new Set()
  // Cada card: enlace de poster o título a /{sec}/{code} + img + meta.
  const cards = findMultipleMatches(html,
    /<a class="wolf-card-main" href="(\/(pelicula|serie|documental|animacion|telenovela)\/[a-z0-9]+)"[^>]*aria-label="[^"]*"[^>]*>([^<]+)<\/a>/)
  for (const m of cards) {
    const path = m[1]
    if (seen.has(path)) continue
    seen.add(path)
    const isMovie = m[2] === 'pelicula'
    const type = isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES
    if (typeFilter === CONTENT_TYPES.MOVIE && !isMovie) continue
    if (typeFilter === CONTENT_TYPES.SERIES && isMovie) continue
    const full = decodeEntities(m[3]).trim()
    const { base } = baseTitle(full)
    // Buscar el bloque del article para poster/meta/calidad.
    const pos = html.indexOf(`href="${path}"`)
    const chunk = pos >= 0 ? html.slice(Math.max(0, pos - 1500), pos + 4000) : ''
    const poster = findSingleMatch(chunk, 'data-original="([^"]+)"')
      || findSingleMatch(chunk, '<img[^>]+src="([^"]+)"')
    const metaSpans = findMultipleMatches(chunk, /<span>([^<]{1,60})<\/span>/)
    const year = metaSpans.map(s => s[1]).find(t => /^(19|20)\d{2}$/.test(t.trim())) || ''
    const quality = findSingleMatch(chunk, 'wolf-card-format[^>]*>\\s*<strong>([^<]+)</strong>')
      || extractQualityFromText(full)
    items.push({
      id: `wolfmax4k:${absoluteUrl(path, host())}`,
      type,
      name: full,
      title: base || full,
      poster: poster ? absoluteUrl(decodeEntities(poster), host()) : null,
      url: absoluteUrl(path, host()),
      year: year ? parseInt(year, 10) : undefined,
      quality: quality || '',
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Página N del catálogo: la 1ª va server-rendered; las siguientes son POST
// /api/catalogo {url, checkpoint} → {html, cursor, has_more}.
async function fetchListingPage(section, pageIdx, signal) {
  const url = `${host()}/${section}`
  if (pageIdx === 0) {
    const { res } = await rotator.rotate(h => fetchHtml(`${h}/${section}`, signal), r => !!r)
    return res || ''
  }
  // checkpoint del listing + Referer obligatorio (sin él: 403).
  const first = await fetchHtml(url, signal)
  const checkpoint = findSingleMatch(first, 'data-catalog-checkpoint="([0-9a-f]+)"')
  if (!checkpoint) return ''
  const headers = { Referer: url, 'X-Requested-With': 'XMLHttpRequest' }
  let body = { url: `/${section}`, checkpoint }
  for (let p = 1; p <= pageIdx; p++) {
    const j = await postJson(`${host()}/api/catalogo`, body, signal, headers)
    if (!j || j.error || !j.html) return ''
    if (p === pageIdx) return j.html
    if (!j.has_more || !j.cursor) return ''
    body = { url: `/${section}`, cursor: j.cursor }
  }
  return ''
}

// Filas de episodio de la ficha de serie/temporada:
// .wolf-episode → a[href="/{sec}/episodio/{code}"] "6x01" + formato + tamaño.
function parseEpisodes(html, fichaPath) {
  const rows = findMultipleMatches(html,
    /<a[^>]+href="(\/(?:serie|documental|animacion|telenovela)\/episodio\/([a-z0-9]+))"[^>]*>(\d+)x(\d+)<\/a>[\s\S]{0,400}?wolf-episode-format">([^<]+)<span class="wolf-episode-size"[^>]*>([^<]+)</)
  const seen = new Set()
  const eps = []
  for (const m of rows) {
    if (seen.has(m[2])) continue
    seen.add(m[2])
    const season = parseInt(m[3], 10)
    const episode = parseInt(m[4], 10)
    eps.push({
      id: `wolfmax4k-ep:${m[2]}|${m[1]}|${fichaPath}`,
      name: `${season}x${String(episode).padStart(2, '0')} · ${m[5].trim()} ${m[6].trim()}`,
      season,
      episode,
      url: absoluteUrl(m[1], host()),
    })
  }
  return eps
}

export const wolfmax4k = {
  id: 'wolfmax4k',
  name: 'Wolfmax4k',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOSTS[0],

  catalogs: [
    { id: 'wolfmax4k-peliculas', name: 'Wolfmax: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'wolfmax4k-series', name: 'Wolfmax: Series', type: CONTENT_TYPES.SERIES },
    { id: 'wolfmax4k-documentales', name: 'Wolfmax: Documentales', type: CONTENT_TYPES.SERIES },
    { id: 'wolfmax4k-animaciones', name: 'Wolfmax: Animaciones', type: CONTENT_TYPES.SERIES },
    { id: 'wolfmax4k-telenovelas', name: 'Wolfmax: Telenovelas', type: CONTENT_TYPES.SERIES },
    { id: 'wolfmax4k-ultimos', name: 'Wolfmax: Últimos', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const section = id.replace(/^wolfmax4k-/, '')
    const page = Math.floor(skip / PAGE_SIZE)
    const html = cleanHtml(await fetchListingPage(section, page, signal))
    const typeFilter = section === 'peliculas' ? CONTENT_TYPES.MOVIE
      : section === 'ultimos' ? undefined
        : CONTENT_TYPES.SERIES
    return parseCards(html, typeFilter).slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async search({ query, type, signal }) {
    const html = cleanHtml(await fetchHtml(`${host()}/buscar?q=${encodeURIComponent(query.trim())}`, signal))
    return parseCards(html, type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const url = toLiveHost(String(id).replace(/^wolfmax4k:/, '').split('#')[0])
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const secPath = url.match(/\/(pelicula|serie|documental|animacion|telenovela)\//)?.[1]
    const isMovie = secPath === 'pelicula'
    const rawTitle = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>')?.replace(/<[^>]+>/g, '')
      || findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')
      || ''
    ).replace(/\s*\|\s*WolfTorrent.*$/i, '').trim()
    const { base } = baseTitle(rawTitle.replace(/^Descargar\s+/i, '').replace(/\s+Torrent Gratis.*$/i, ''))
    const poster = findSingleMatch(html, 'class="wolf-detail-art"[^>]*data-original="([^"]+)"')
      || findSingleMatch(html, 'class="wolf-detail-art"[^>]*src="([^"]+)"')
      || findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')
    const quality = findSingleMatch(html, '<dt>Calidad</dt>\\s*<dd>([^<]+)</dd>') || extractQualityFromText(rawTitle)
    const year = parseInt(findSingleMatch(html, '>Año\\s*(\\d{4})<') || findSingleMatch(html, '[( ]((?:19|20)\\d{2})[) ]') || '', 10) || undefined
    const sinopsis = decodeEntities(
      findSingleMatch(html, 'class="[^"]*(?:synopsis|sinopsis|summary)[^"]*"[^>]*>([\\s\\S]{0,900}?)</') || ''
    ).replace(/<[^>]+>/g, '').trim()
    const meta = {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES,
      name: base || rawTitle,
      title: base || rawTitle,
      poster: poster ? absoluteUrl(decodeEntities(poster), host()) : null,
      url,
      year,
      quality: quality || '',
      description: sinopsis || undefined,
      pluginId: 'plurtasko',
    }
    if (!isMovie) {
      const eps = parseEpisodes(html, secPath)
      if (eps.length) meta.episodes = eps
      const sm = rawTitle.match(/(\d+)[ªº]?\s*Temporada/i)
      if (sm) meta.seasonsList = [{ seasonNumber: parseInt(sm[1], 10) }]
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    // Episodio: wolfmax4k-ep:{epCode}|{epPath}|{fichaSec} — el gateway es
    // /descarga/{gateFicha}/{epCode} (la ficha-ep tiene data-tabla propia).
    if (raw.startsWith('wolfmax4k-ep:')) {
      const [, epPath] = raw.slice('wolfmax4k-ep:'.length).split('|')
      const code = epPath.match(/\/episodio\/([a-z0-9]+)$/)?.[1]
      const secPath = epPath.match(/^\/(serie|documental|animacion|telenovela)\//)?.[1]
      if (!code || !secPath) return []
      return [{
        name: `Wolfmax Torrent`,
        lang: 'Esp',
        url: gatewayUrl(secPath, code),
        streamType: 'embed',
        quality: extractQualityFromText(raw) || '',
        server: 'wolfmax',
        pluginName: 'Wolfmax4k',
        pluginId: 'plurtasko',
      }]
    }
    // Película/ficha: botón principal data-content-code + "Otras calidades"
    // (links a otras fichas — cada una es un .torrent distinto).
    const url = toLiveHost(raw.replace(/^wolfmax4k:/, '').split('#')[0])
    const secPath = url.match(/\/(pelicula|serie|documental|animacion|telenovela)\//)?.[1]
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html || !secPath) return []
    const streams = []
    const seen = new Set()
    const main = html.match(/protected-download[^>]*data-content-code="([a-z0-9]+)"[^>]*data-tabla="([^"]+)"[^>]*>/)
      || html.match(/data-content-code="([a-z0-9]+)"[^>]*data-tabla="([^"]+)"/)
    const fichaCode = url.match(/\/[a-z]+\/([a-z0-9]+)$/)?.[1]
    const mainQuality = findSingleMatch(html, '<dt>Calidad</dt>\\s*<dd>([^<]+)</dd>')
    const mainSize = findSingleMatch(html, '<dt>Tamaño</dt>\\s*<dd>([^<]+)</dd>')
    const emit = (path, code, label) => {
      const key = `${path}:${code}`
      if (seen.has(key)) return
      seen.add(key)
      streams.push({
        name: `Wolfmax ${label || 'Torrent'}`.trim(),
        lang: 'Esp',
        url: gatewayUrl(path, code),
        streamType: 'embed',
        quality: extractQualityFromText(label || '') || '',
        server: 'wolfmax',
        pluginName: 'Wolfmax4k',
        pluginId: 'plurtasko',
      })
    }
    if (main) {
      const tablaPath = Object.keys(FICHA_SECTION).find(p => SECTIONS[FICHA_SECTION[p]]?.tabla === main[2]) || secPath
      emit(tablaPath, main[1], `${mainQuality || ''} ${mainSize || ''}`.trim())
    } else if (fichaCode) {
      emit(secPath, fichaCode, `${mainQuality || ''} ${mainSize || ''}`.trim())
    }
    // Otras calidades: <a href="/pelicula/{code}" aria-label="Ver ficha de X
    // en {quality}, {size}">
    for (const m of findMultipleMatches(html,
      /<a href="\/(pelicula|serie|documental|animacion|telenovela)\/([a-z0-9]+)"[^>]*aria-label="[^"]*?en ([^",]+), ([^"]+)"[^>]*data-wolf-quality-option/)) {
      emit(m[1], m[2], `${m[3].trim()} ${m[4].trim()}`)
    }
    return streams
  },
}
