// RaroVHS (rarovhs.com) — archivo de películas/TV raras: VHS argentino y
// español, cine bizarro, directo-a-VHS, archivo televisivo. WordPress tema
// astra con WP REST abierto (CF+turnstile presente pero un GET con UA de
// navegador pasa). Integración:
//
//   catálogo   GET /wp-json/wp/v2/posts?categories={id}&per_page=20&page=N
//              (+ &_embed para la imagen destacada en la misma respuesta).
//              Un catálogo por categoría WP (ids sondeados en vivo).
//   búsqueda   GET /wp-json/wp/v2/posts?search={q}&per_page=20&_embed —
//              relevancia del lado WP, sin refiltrar.
//   streams    GET /wp-json/wp/v2/posts/{id} → content.rendered: los posts
//              incrustan la película completa en YouTube (a veces varios
//              vídeos: tráiler + film). Cada embed se resuelve a directo
//              con resolveYouTubeStream (NewPipeExtractor/yt-dlp) — igual
//              que documaniatv; si la resolución falla queda el embed YT.
//              iframes de otros hosts (archive.org…) se emiten como embed
//              con filtro de ads/trackers.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { detectServerFromUrl } from '../scraper.js'
import { resolveYouTubeStream } from '../../../../utils/youtube.js'

const HOST = 'https://www.rarovhs.com'
const PAGE_SIZE = 20
const API = `${HOST}/wp-json/wp/v2`

// Categorías WP (id numérico — sondeado en /wp-json/wp/v2/categories).
// La primera columna es el id WP real; el slug solo sirve para el id de
// catálogo del canal.
const CATEGORIES = [
  [857, 'archivo-tv', 'Archivo de TV'],
  [811, 'directo-a-vhs', 'Directo a VHS'],
  [147, 'cine-argentino', 'Cine argentino'],
  [468, 'terror', 'Terror'],
  [125, 'ciencia-ficcion', 'Ciencia ficción'],
  [88, 'accion', 'Acción'],
  [60, 'comedia', 'Comedia'],
  [1474, 'doblaje-latino', 'Doblaje latino'],
  [1475, 'subs-espanol', 'Subtítulos en español'],
  [177, 'spaghetti-western', 'Spaghetti western'],
  [56, 'giallo', 'Giallo'],
  [1029, 'exploitation', 'Exploitation'],
  [80, 'documental', 'Documental'],
]

// fetchHtml devuelve texto siempre (re-serializa JSON parseado por
// CapacitorHttp en Android) — parseo propio con guardia.
async function fetchJson(url, signal) {
  const raw = await fetchHtml(url, signal)
  if (!raw) return null
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
}

async function fetchPost(postId, signal) {
  const post = await fetchJson(`${API}/posts/${postId}?_embed`, signal)
  return post && post.id ? post : null
}

function postTitle(p) {
  return decodeEntities(String(p?.title?.rendered || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
}

function postPoster(p) {
  const media = p?._embedded?.['wp:featuredmedia']?.[0]
  return media?.source_url
    || media?.media_details?.sizes?.medium_large?.source_url
    || media?.media_details?.sizes?.medium?.source_url
    || media?.media_details?.sizes?.full?.source_url
    || null
}

function postToItem(p) {
  const name = postTitle(p)
  if (!name || !p.id) return null
  return {
    id: `rarovhs:${p.id}`,
    type: CONTENT_TYPES.MOVIE,
    name,
    title: name,
    poster: postPoster(p),
    url: p.link || null,
    pluginId: 'plurtasko',
  }
}

const postIdOf = (id) => String(id).match(/^rarovhs:(\d+)$/)?.[1] || null

// URLs de vídeo del post: YouTube (embed/watch/short) resoluble a directo +
// otros iframes/embeds (archive.org, vimeo, ok.ru…). YouTube va aparte y
// dedupeado por videoId — un mismo vídeo puede salir como iframe y como
// enlace en el contenido.
function parseVideoUrls(content) {
  const yt = []
  const embeds = []
  const seenYt = new Set()
  const pushYt = (vid) => {
    if (seenYt.has(vid)) return
    seenYt.add(vid)
    yt.push(`https://www.youtube.com/watch?v=${vid}`)
  }
  const pushEmbed = (url) => {
    if (!/^https?:/i.test(url) || embeds.includes(url)) return
    // Trackers/ads/sociales se cuelan como iframe en el contenido — antes
    // se emitían como "stream" reproducible (muerto).
    if (/googletagmanager|google-analytics|doubleclick|googlesyndication|adservice|facebook\.com|twitter\.com|x\.com|instagram\.com|tiktok\.com/i.test(url)) return
    if (/youtube\.com|youtu\.be/i.test(url)) return // ya capturados como YT
    embeds.push(url)
  }
  for (const m of content.matchAll(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{6,})/gi)) {
    pushYt(m[1])
  }
  for (const m of content.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)) {
    pushEmbed(m[1].replace(/&amp;/g, '&'))
  }
  // Embeds enlazados sin iframe (archive.org/details, dailymotion…).
  for (const m of content.matchAll(/https?:\/\/(?:archive\.org\/(?:details|embed)|(?:www\.)?dailymotion\.com\/(?:embed\/)?video|player\.vimeo\.com\/video|(?:www\.)?ok\.ru\/(?:videoembed|video)|rumble\.com\/embed)[^\s"'<>)\\]*/gi)) {
    pushEmbed(m[0].replace(/&amp;/g, '&'))
  }
  return { yt, embeds }
}

async function streamsFromPost(post, signal) {
  const streams = []
  const { yt, embeds } = parseVideoUrls(post?.content?.rendered || '')
  for (const url of yt) {
    // NewPipe: URL directa (dash/hls/mp4) — el iframe solo de respaldo.
    const resolved = await resolveYouTubeStream(url).catch(() => null)
    if (resolved?.url) {
      streams.push({
        ...resolved,
        name: `RaroVHS (YT) ${resolved.quality || ''}`.trim(),
        server: 'YouTube',
        lang: 'Esp',
        pluginName: 'RaroVHS',
        pluginId: 'plurtasko',
        _refreshUrl: async () => (await resolveYouTubeStream(url, { force: true }))?.url || null,
      })
      continue
    }
    if (signal?.aborted) break
    streams.push({
      name: 'RaroVHS (YouTube)',
      url,
      streamType: 'embed',
      referer: HOST,
      lang: 'Esp',
      server: 'youtube',
      pluginName: 'RaroVHS',
      pluginId: 'plurtasko',
    })
  }
  for (const url of embeds) {
    const server = detectServerFromUrl(url)
    streams.push({
      name: `RaroVHS (${server})`,
      url,
      streamType: 'embed',
      referer: HOST,
      lang: 'Esp',
      server,
      pluginName: 'RaroVHS',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

export const rarovhs = {
  id: 'rarovhs',
  name: 'RaroVHS',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'rarovhs-novedades', name: 'RaroVHS: Novedades', type: CONTENT_TYPES.MOVIE },
    ...CATEGORIES.map(([, slug, name]) => ({
      id: `rarovhs-${slug}`, name: `RaroVHS: ${name}`, type: CONTENT_TYPES.MOVIE,
    })),
  ],

  async getCatalog({ id, skip = 0, top = 40, signal }) {
    const page = Math.floor(skip / PAGE_SIZE) + 1
    let url
    if (id === 'rarovhs-novedades') {
      url = `${API}/posts?per_page=${PAGE_SIZE}&page=${page}&_embed`
    } else {
      const slug = String(id).replace(/^rarovhs-/, '')
      const cat = CATEGORIES.find(([, s]) => s === slug)
      if (!cat) return []
      url = `${API}/posts?categories=${cat[0]}&per_page=${PAGE_SIZE}&page=${page}&_embed`
    }
    const posts = await fetchJson(url, signal)
    // WP devuelve {code:'rest_post_invalid_page_number'} al pasar de la
    // última página — objeto, no array → fin del scroll infinito.
    if (!Array.isArray(posts)) return []
    return posts.map(postToItem).filter(Boolean)
      .slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const posts = await fetchJson(
      `${API}/posts?search=${encodeURIComponent(query)}&per_page=${PAGE_SIZE}&_embed`, signal)
    if (!Array.isArray(posts)) return []
    // Sin refiltro local: el search de WP ya va por relevancia sobre
    // título/extracto/contenido (los posts tienen extractos curados).
    return posts.map(postToItem).filter(Boolean)
  },

  async getMeta({ id, signal }) {
    const postId = postIdOf(id)
    if (!postId) return null
    const post = await fetchPost(postId, signal)
    if (!post) return null
    const name = postTitle(post)
    if (!name) return null
    const yearM = name.match(/\b(19|20)\d{2}\b/)
    const description = decodeEntities(
      String(post.excerpt?.rendered || post.content?.rendered || '')
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    return {
      id,
      type: CONTENT_TYPES.MOVIE,
      name,
      title: name,
      poster: postPoster(post),
      description: description.slice(0, 500) || null,
      year: yearM ? parseInt(yearM[0], 10) : null,
      url: post.link || null,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const postId = postIdOf(id)
    if (!postId) return []
    const post = await fetchPost(postId, signal)
    if (!post) return []
    return streamsFromPost(post, signal)
  },
}
