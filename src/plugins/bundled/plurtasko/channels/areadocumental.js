// Área Documental (www.area-documental.com) — documentales en castellano,
// PHP propio server-rendered. Sin Cloudflare: fetch directo. Verificado
// live dic/2026:
//   catálogo : /index.php?page=N (6/pág, ~369 págs, 0-based) y
//              /resultados.php?genero=X&page=N (5/pág, 0-based;
//              totalRows_Recordset1 del paginador es opcional)
//   búsqueda : GET /resultados.php?buscar=q — mismo layout de cards
//   card     : <a href="/player.php?titulo=T"><img title="T" src=…></a>
//              + <h2><a href="/player.php?titulo=T">T</a></h2>
//              + "&nbsp;&nbsp;&nbsp;2026 &nbsp;&nbsp; Historia" (año+género)
//   player   : /player.php?titulo=T — JSON-LD VideoObject con
//              contentUrl = MP4 DIRECTO auto-hospedado (/Videos/….mp4);
//              sources JW: file:"/video.php?playback=<token>" label SD/HD;
//              tracks .srt spa/eng (kind:"captions") → subtitles del stream.
//   series   : /resultados-serie.php?buscar=<serie> agrupa episodios, pero
//              cada ep es un player.php independiente — se tratan como
//              películas sueltas (el título lleva "Ep N-M").
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www.area-documental.com/'
// Cards: único <a …><img> por item tanto en el listado grande
// (wthree-news-left) como en los sliders col-md-2 — dedup por href.
const CARD_RE = /<a[^>]+href="(\/player\.php\?titulo=[^"]+)"[^>]*>\s*<img([^>]*?)\/?\s*>/gi
const INDEX_PAGE_SIZE = 6
const GENRE_PAGE_SIZE = 5

const GENRES = [
  ['arte', 'Arte'],
  ['ciencia', 'Ciencia'],
  ['cultura', 'Cultura'],
  ['historia', 'Historia'],
  ['medicina', 'Medicina'],
  ['naturaleza', 'Naturaleza'],
  ['tecnologia', 'Tecnologia'],
]

function parseCards(html) {
  // Acotar a la columna principal (col-md-8 wthree-top-news-left): el
  // sidebar wthree-news-right y los sliders llevan las mismas cards de
  // player.php y colaban items de otros géneros en catálogo/búsqueda.
  const mainAt = html.indexOf('wthree-top-news-left')
  const sideAt = html.indexOf('wthree-news-right')
  const scope = mainAt >= 0
    ? html.slice(mainAt, sideAt > mainAt ? sideAt : html.length)
    : html
  const items = []
  const seen = new Set()
  for (const m of scope.matchAll(CARD_RE)) {
    const path = decodeEntities(m[1])
    if (seen.has(path)) continue
    seen.add(path)
    const imgAttrs = m[2]
    const url = absoluteUrl(path, HOST)
    // Ventana tras la card: el listado grande lleva "<h2>título</h2>
    // &nbsp;&nbsp;&nbsp;2026 &nbsp;&nbsp; Género" — año y género del item.
    const tail = scope.slice(m.index, m.index + 1600)
    const title = decodeEntities(
      findSingleMatch(tail, '<h2><a[^>]*>([\\s\\S]*?)</a></h2>') ||
      findSingleMatch(imgAttrs, 'title="([^"]*)"') ||
      findSingleMatch(imgAttrs, 'alt="([^"]*)"')
    ).replace(/<[^>]*>/g, '').trim()
    if (!title) continue
    const yearM = tail.match(/&nbsp;+\s*((?:19|20)\d{2})\b/) || tail.match(/\b((?:19|20)\d{2})\b/)
    const genreM = tail.match(/\b(?:19|20)\d{2}\b\s*(?:&nbsp;|\s)+([^&<\d][^&<]*?)(?:&nbsp;|<|\s{2,})/)
    const poster = findSingleMatch(imgAttrs, 'src="([^"]*)"')
    items.push({
      id: `areadocumental:${url}`,
      type: CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
      year: yearM ? parseInt(yearM[1] ?? yearM[0], 10) : null,
      genres: genreM ? [decodeEntities(genreM[1]).trim()] : [],
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Fuentes del player: JSON-LD contentUrl (mp4 directo) + sources jwplayer
// (/video.php?playback=<token> con label SD/HD). Devuelve {sources, subtitles}.
function parsePlayer(html) {
  const sources = []
  const seen = new Set()
  const push = (u, label) => {
    const abs = absoluteUrl(decodeEntities(u), HOST)
    if (!/^https?:/i.test(abs) || seen.has(abs)) return
    seen.add(abs)
    sources.push({ url: abs, label: label || '' })
  }
  push(findSingleMatch(html, '"contentUrl"\\s*:\\s*"([^"]+)"'), '')
  // sources: [ { file: "/video.php?playback=…", type:"video/mp4", label:"SD" } ]
  for (const m of html.matchAll(/\{[^{}]*file:\s*"([^"]+)"[^{}]*\}/g)) {
    const block = m[0]
    const file = m[1]
    if (!/video\.php\?playback=|\.mp4/i.test(file)) continue
    push(file, findSingleMatch(block, 'label:\\s*"([^"]*)"'))
  }
  const subtitles = []
  for (const m of html.matchAll(/\{[^{}]*file:\s*"([^"]+\.(?:srt|vtt))"[^{}]*kind:\s*"captions"[^{}]*\}/g)) {
    const url = absoluteUrl(m[1], HOST)
    if (!/^https?:/i.test(url)) continue
    const label = findSingleMatch(m[0], 'label:\\s*"([^"]*)"')
    subtitles.push({
      url,
      lang: /\.spa\.|español/i.test(`${url} ${label}`) ? 'es' : /\.eng\.|ingl|english/i.test(`${url} ${label}`) ? 'en' : '',
      label: decodeEntities(label) || 'CC',
    })
  }
  return { sources, subtitles }
}

export const areadocumental = {
  id: 'areadocumental',
  name: 'Área Documental',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'areadocumental-novedades', name: 'Área Documental: Novedades', type: CONTENT_TYPES.MOVIE },
    ...GENRES.map(([slug, name]) => ({
      id: `areadocumental-${slug}`, name: `Área Documental: ${name}`, type: CONTENT_TYPES.MOVIE,
    })),
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const isIndex = catId === 'areadocumental-novedades'
    const genre = isIndex ? null : GENRES.find(([slug]) => catId === `areadocumental-${slug}`)?.[1]
    if (!isIndex && !genre) return []
    const pageSize = isIndex ? INDEX_PAGE_SIZE : GENRE_PAGE_SIZE
    const page = Math.floor(skip / pageSize)
    const url = isIndex
      ? `${HOST}index.php${page ? `?page=${page}` : ''}`
      : `${HOST}resultados.php?genero=${encodeURIComponent(genre)}${page ? `&page=${page}` : ''}`
    const html = await fetchHtml(url, signal)
    return parseCards(html).slice(skip % pageSize, skip % pageSize + top)
  },

  async getMeta({ id: metaId, signal }) {
    const url = metaId.replace('areadocumental:', '')
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, 'og:title"\\s+content="([^"]*)"') ||
      findSingleMatch(html, '"name"\\s*:\\s*"([^"]+)"') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/\s*[-–|]\s*(?:Área|Area) ?Documental.*$/i, '').trim()
    if (!title) return null
    // La description del JSON-LD viene completa; og:description va
    // truncada con "…".
    const description = decodeEntities(
      findSingleMatch(html, '"description"\\s*:\\s*"([\\s\\S]*?)"\\s*,') ||
      findSingleMatch(html, 'og:description"\\s+content="([^"]*)"')
    ).replace(/\s+/g, ' ').trim()
    const poster = findSingleMatch(html, 'og:image"\\s+content="([^"]*)"')
      || findSingleMatch(html, '"thumbnailUrl"\\s*:\\s*"([^"]+)"')
    const duration = findSingleMatch(html, '"duration"\\s*:\\s*"PT(\\d+)M"')
    const upload = findSingleMatch(html, '"uploadDate"\\s*:\\s*"(\\d{4})')
    return {
      id: metaId,
      type: CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
      description,
      year: upload ? parseInt(upload, 10) : null,
      duration: duration ? `${duration} min` : '',
      genres: ['Documental'],
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id: streamId, signal }) {
    const url = streamId.replace('areadocumental:', '')
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const { sources, subtitles } = parsePlayer(html)
    return sources.map(({ url: videoUrl, label }, i) => ({
      name: `Área Documental${label ? ` ${label}` : ''}`,
      lang: 'Esp',
      url: videoUrl,
      // MP4 auto-hospedado directo (contentUrl o /video.php?playback=).
      streamType: 'mp4',
      quality: label || (i === 0 ? 'HD' : ''),
      server: 'direct',
      pluginName: 'Área Documental',
      pluginId: 'plurtasko',
      // Adjuntar los .srt solo al primer source — son del mismo vídeo.
      ...(i === 0 && subtitles.length ? { subtitles } : {}),
    }))
  },

  async search({ query, signal }) {
    const html = await fetchHtml(`${HOST}resultados.php?buscar=${encodeURIComponent(query)}`, signal)
    return parseCards(html)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
