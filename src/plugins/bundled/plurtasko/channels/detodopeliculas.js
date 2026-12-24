// DeTodoPelículas (detodopeliculas.nu) — tema hijo DooPlay con markup
// propio (no el archive estándar del tema). Verificado live dic/2026:
//   cards     : <a class="hv2-card" href="/pelicula|serie/slug/" title="…">
//               + img (tmdb) + span.hv2-t (título) + div.hv2-meta (★·año·tipo)
//   serie     : episodios en <a class="fv2-epcard" href="/episodio/slug/"
//               data-ep="postId" data-s data-e data-servers='[{nume,lang}]'>
//   película  : window.FV2_PL={post:N,servers:[{nume,lang,clean}]}
//   player    : POST /wp-admin/admin-ajax.php
//               action=doo_player_ajax&post=N&nume=N&type=movie|tv
//               → {embed_url:"https://voe.sx/…"|"<IFRAME SRC=…>",type}
// CF da challenge gestionado (403+jsd) a GETs de página — el WebView del
// scraper y el solver lo pasan. Los POST al ajax NO van por CF… pero sin
// la sesión validada devuelven el señuelo aviso.mp4: en Android el jar
// lleva la cf_clearance del scrape; fuera de Android se reintenta el
// POST por el solver (request.post).
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, postViaFlareSolverr, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://detodopeliculas.nu/'
const CARD_RE = /<a class="hv2-card"[^>]*>([\s\S]*?)<\/a>/g
const EP_CARD_RE = /<a class="fv2-epcard"[^>]*>/g
const AVISO_RE = /\/wp-content\/uploads\/epix\/aviso\.mp4/

function parseLang(lang) {
  const t = (lang || '').toLowerCase()
  if (/castellano|españ/.test(t)) return 'ESP'
  if (/lat/.test(t)) return 'LAT'
  if (/sub|vose|ingl/.test(t)) return 'VOSE'
  return ''
}

function parseCard(block, typeFilter) {
  const itemUrl = absoluteUrl(findSingleMatch(block, 'href="([^"]+)"'), HOST)
  if (!itemUrl || !/\/(?:pelicula|serie)\/[a-z0-9]/i.test(itemUrl)) return null
  const isSeries = /\/serie\//.test(itemUrl)
  if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) return null
  if (typeFilter === CONTENT_TYPES.SERIES && !isSeries) return null
  const title = decodeEntities(
    findSingleMatch(block, 'title="([^"]*)"') ||
    findSingleMatch(block, '<span class="hv2-t">([\\s\\S]*?)</span>')
  ).replace(/<[^>]*>/g, '').trim()
  const poster = findSingleMatch(block, '<img[^>]*(?:data-src|src)="([^"]*)"')
  const meta = findSingleMatch(block, '<div class="hv2-meta">([\\s\\S]*?)</div>')
  const year = (meta || '').match(/(\d{4})/)?.[1] || (title.match(/\((\d{4})\)/) || [])[1] || ''
  return {
    id: `detodopeliculas:${itemUrl}`,
    type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title,
    title,
    poster: poster ? absoluteUrl(poster, HOST) : null,
    year: year ? parseInt(year, 10) : null,
    url: itemUrl,
    pluginId: 'plurtasko',
  }
}

function parseCards(html, typeFilter) {
  const items = []
  for (const m of html.matchAll(CARD_RE)) {
    const item = parseCard(m[0], typeFilter)
    if (item) items.push(item)
  }
  return items
}

// window.FV2_PL={post:N,servers:[{nume,lang,clean}]} — objeto JS con
// claves sin comillas (no es JSON): post por regex; servers sí lleva
// claves quotadas y se parsea como JSON.
function extractFv2Pl(html) {
  const i = html.indexOf('window.FV2_PL=')
  if (i < 0) return null
  const seg = html.slice(i, i + 8000)
  const post = parseInt(seg.match(/post\s*:\s*(\d+)/)?.[1] || '0', 10)
  let servers = []
  const arr = seg.match(/servers\s*:\s*(\[[\s\S]*?\])/)?.[1]
  if (arr) {
    try { servers = JSON.parse(arr) } catch { servers = [] }
  }
  return post ? { post, servers } : null
}

// <a class="fv2-epcard" …> por episodio → {ep, s, e, title, url, servers[]}.
function parseEpCards(html) {
  const eps = []
  for (const m of html.matchAll(EP_CARD_RE)) {
    const tag = m[0]
    const ep = tag.match(/data-ep="(\d+)"/)?.[1]
    const href = tag.match(/href="([^"]+)"/)?.[1]
    if (!ep || !href) continue
    let servers = []
    const raw = tag.match(/data-servers="([^"]*)"/)?.[1]
    if (raw) {
      try { servers = JSON.parse(decodeEntities(raw)) } catch { servers = [] }
    }
    eps.push({
      ep,
      url: absoluteUrl(href, HOST),
      season: parseInt(tag.match(/data-s="(\d+)"/)?.[1] || '1', 10),
      episode: parseInt(tag.match(/data-e="(\d+)"/)?.[1] || '0', 10),
      name: decodeEntities(tag.match(/data-eptitle="([^"]*)"/)?.[1] || tag.match(/title="([^"]*)"/)?.[1] || ''),
      servers,
    })
  }
  return eps
}

function extractEmbedUrl(jsonText, referer) {
  let raw = jsonText
  // Respuesta del solver: <html><body><pre>{json}</pre>… — sacar el JSON.
  const pre = raw.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i)
  if (pre) raw = decodeEntities(pre[1])
  try {
    const data = JSON.parse(raw)
    let embed = data?.embed_url
    if (!embed) return ''
    const m = embed.match(/src=["'](https?:[^"']+)["']/i)
    if (m) embed = m[1]
    if (!/^https?:\/\//i.test(embed) || AVISO_RE.test(embed)) return ''
    return absoluteUrl(decodeEntities(embed), referer)
  } catch { return '' }
}

// POST al player ajax; si la respuesta es el señuelo (sin sesión
// validada) reintenta por el solver externo.
async function playerPost(post, nume, dtype, referer, signal) {
  const body = `action=doo_player_ajax&post=${post}&nume=${encodeURIComponent(nume)}&type=${dtype}`
  const headers = { Referer: referer, 'X-Requested-With': 'XMLHttpRequest' }
  const ajax = `${HOST}wp-admin/admin-ajax.php`
  let text = await postHtml(ajax, body, signal, headers)
  let embed = extractEmbedUrl(text, HOST)
  if (embed) return embed
  const solved = await postViaFlareSolverr(ajax, body, signal)
  return extractEmbedUrl(solved, HOST)
}

export const detodopeliculas = {
  id: 'detodopeliculas',
  name: 'DeTodoPelículas',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'detodopeliculas-movies', name: 'DeTodoPelículas: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'detodopeliculas-series', name: 'DeTodoPelículas: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const path = catId === 'detodopeliculas-movies' ? 'pelicula/' : catId === 'detodopeliculas-series' ? 'serie/' : null
    if (!path) return []
    const page = Math.floor(skip / 24) + 1
    const html = await fetchHtml(`${HOST}${path}${page > 1 ? `page/${page}/` : ''}`, signal)
    return parseCards(html, catId === 'detodopeliculas-movies' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES)
      .slice(skip % 24, skip % 24 + top)
  },

  async getMeta({ id: metaId, signal }) {
    const url = metaId.replace('detodopeliculas:', '')
    const html = cleanHtml(await fetchHtml(url, signal))
    const isSeries = url.includes('/serie/')
    const title = decodeEntities(
      findSingleMatch(html, '<span class="fv2-title-text">([\\s\\S]*?)</span>') ||
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/<[^>]*>/g, '')
      .replace(/^Ver\s+/i, '')
      .replace(/\s*[|–-]\s*(DeTodoPeliculas|.*(online|gratis|hd|latino|castellano|temporada).*)$/i, '')
      .trim()
    const poster = absoluteUrl(findSingleMatch(html, 'og:image"\\s+content="([^"]*)"'), url) || null
    const description = decodeEntities(
      findSingleMatch(html, '<p class="fv2-hsyn[^"]*"[^>]*>([\\s\\S]*?)</p>') ||
      findSingleMatch(html, 'name="description"\\s+content="([^"]*)"')
    ).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    const year = (findSingleMatch(html, 'og:title"\\s+content="[^"]*\\((\\d{4})\\)') || '').trim()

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
      meta.episodes = parseEpCards(html).map(e => ({
        id: `detodopeliculas:${e.url}`,
        name: e.name || `Episodio ${e.episode}`,
        season: e.season,
        episode: e.episode,
        url: e.url,
      }))
    }
    return meta
  },

  async getStreams({ id: streamId, signal }) {
    const url = streamId.replace('detodopeliculas:', '')
    const html = await fetchHtml(url, signal)
    if (!html) return []

    // Episodio: post/servers salen de la tarjeta fv2-epcard de este ep.
    let post = null, servers = [], dtype = 'movie'
    if (url.includes('/episodio/')) {
      const card = parseEpCards(html).find(e => e.url === url || e.url === url.replace(/\/$/, '') + '/')
      if (card) { post = card.ep; servers = card.servers; dtype = 'tv' }
    } else {
      const pl = extractFv2Pl(html)
      if (pl) { post = pl.post; servers = pl.servers || [] }
    }
    if (!post || !servers.length) return []

    const embeds = await Promise.all(servers.map(s => playerPost(post, s.nume, dtype, url, signal)))
    const streams = []
    const seen = new Set()
    servers.forEach((s, i) => {
      const videoUrl = embeds[i]
      if (!videoUrl || seen.has(videoUrl)) return
      seen.add(videoUrl)
      const lang = parseLang(s.lang)
      const server = detectServerFromUrl(videoUrl) || 'embed'
      streams.push({
        name: `${server}${lang ? ` (${lang})` : ''}`,
        lang,
        url: videoUrl,
        streamType: normalizeServer(server),
        quality: '',
        server,
        pluginName: 'DeTodoPelículas',
        pluginId: 'plurtasko',
      })
    })
    // Fuera de Android sin jar de sesión el POST devuelve el señuelo y el
    // solver Byparr no soporta request.post (cmd ignorado → GET) — la ficha
    // como embed WebView al menos abre el player real del sitio.
    if (!streams.length && /^https?:\/\//.test(url)) {
      streams.push({
        name: 'DeTodoPelículas',
        lang: '',
        url,
        streamType: 'embed',
        quality: '',
        server: 'detodopeliculas',
        pluginName: 'DeTodoPelículas',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal)
    const items = parseCards(html, type)
    const seen = new Set()
    return items
      .filter(it => (seen.has(it.url) ? false : seen.add(it.url)))
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
