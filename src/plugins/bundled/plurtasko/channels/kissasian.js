// kissasian.com.ci — rebuild WordPress del clasico kissasian (kdrama/cdrama/
// jdrama sub ingles). Server-rendered sin Cloudflare challenge — verificado
// live dic/2026. Estructura:
//
//   busqueda  GET /?s={q} — tarjetas <a href="/series/{slug}/" title="...">
//             con poster en cover/background o <img>. Sin posts de episodio
//             mezclados (solo entradas de serie).
//   catalogo  /most-popular-drama/page/{n}/ (51/pagina, /page/N/ paginacion)
//   ficha     /series/{slug}/ lista los episodios como posts
//             /{slug-con-year}-episode-{N}/ en raiz (ojo: el slug del
//             episodio lleva el year aunque el de la serie no).
//   streams   la pagina de episodio lleva <li class="Server" data-video=
//             "https://catalog.dramavibe.cfd/player_embed.php?episode={numId}">
//             → GET player_source.php?episode={numId} (mismo host, referer
//             del embed) → {"ok":true,"src":m3u8,"list":[m3u8 mirrors]}
//             — HLS directo en CDN propio (cdn.dramav2.xyz/cdn.drama3.click),
//             sin WebView ni ofuscacion. Reproducible en ExoPlayer tal cual.

import { matchesQueryLoose } from '../scraper.js'
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'

const HOST = 'https://kissasian.com.ci'
const EMBED_HOST = 'https://catalog.dramavibe.cfd'

const SERIES_CARD_RE = /<a[^>]*href="(https:\/\/kissasian\.com\.ci\/series\/([a-z0-9-]+)\/?)"[^>]*title="([^"]+)"[\s\S]{0,500}?(?:background-image:\s*url\('([^']+)'\)|<img[^>]*(?:src|data-original)="([^"]+)")/g

function cleanTitle(raw) {
  return (raw || '')
    .replace(/&#038;/g, '&').replace(/&#8217;/g, "'").replace(/&#8211;/g, '–')
    .trim()
}

function parseSeriesCards(html, type = CONTENT_TYPES.DORAMA) {
  const items = []
  const seen = new Set()
  for (const m of html.matchAll(SERIES_CARD_RE)) {
    const [, url, slug, rawTitle, bgPoster, imgPoster] = m
    if (seen.has(slug)) continue
    seen.add(slug)
    const fullTitle = cleanTitle(rawTitle)
    const yearM = fullTitle.match(/\((\d{4})\)\s*$/)
    items.push({
      // Prefijo m: para películas — el catálogo movies emite slugs
      // indistinguibles de series y getMeta siempre fetchaba /series/ (404).
      id: type === CONTENT_TYPES.MOVIE ? `kissasian:m:${slug}` : `kissasian:${slug}`,
      url,
      type,
      name: yearM ? fullTitle.slice(0, fullTitle.length - yearM[0].length).trim() : fullTitle,
      title: yearM ? fullTitle.slice(0, fullTitle.length - yearM[0].length).trim() : fullTitle,
      year: yearM ? parseInt(yearM[1], 10) : null,
      poster: bgPoster || imgPoster || null,
      pluginId: 'plurtasko',
    })
  }
  return items
}

export const kissasian = {
  id: 'kissasian',
  name: 'KissAsian',
  defaultLang: 'ENG',
  types: [CONTENT_TYPES.DORAMA, CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'kissasian-popular', name: 'KissAsian: Populares', type: CONTENT_TYPES.DORAMA },
    // 'kissasian-movies' eliminado (sonda dic/2026): las fichas /movie/
    // no llevan player_embed → todas las películas emiten 0 streams.
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const perPage = 51
    const page = Math.floor(skip / perPage) + 1
    const base = catId === 'kissasian-movies' ? 'recently-added-movie' : 'most-popular-drama'
    const url = page > 1 ? `${HOST}/${base}/page/${page}/` : `${HOST}/${base}/`
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const items = parseSeriesCards(html, catId === 'kissasian-movies' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA)
    return items.slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.DORAMA && type !== CONTENT_TYPES.SERIES && type !== CONTENT_TYPES.MOVIE) return []
    // el ?s= del tema es decorativo (devuelve el home para todo) — la busqueda
    // real es la API REST de WP, precisa y con entradas por temporada.
    const raw = await fetchHtml(
      `${HOST}/wp-json/wp/v2/series?search=${encodeURIComponent(query)}&per_page=20&_embed`, signal)
    if (!raw) return []
    let posts
    try { posts = JSON.parse(raw) } catch { return [] }
    if (!Array.isArray(posts)) return []
    const mapped = posts.filter(p => p && p.slug && p.title?.rendered).map(p => {
      const fullTitle = cleanTitle(p.title.rendered)
      const yearM = fullTitle.match(/\((\d{4})\)\s*$/)
      const media = p._embedded?.['wp:featuredmedia']?.[0]
      return {
        id: `kissasian:${type === CONTENT_TYPES.MOVIE ? 'm:' : ''}${p.slug}`,
        url: p.link || `${HOST}/series/${p.slug}/`,
        // Respetar el tipo pedido: emitir DORAMA en búsquedas MOVIE hacía
        // que el item entrara como serie episódica (sin episodios → roto).
        type: type === CONTENT_TYPES.MOVIE ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA,
        name: yearM ? fullTitle.slice(0, fullTitle.length - yearM[0].length).trim() : fullTitle,
        title: yearM ? fullTitle.slice(0, fullTitle.length - yearM[0].length).trim() : fullTitle,
        year: yearM ? parseInt(yearM[1], 10) : null,
        poster: media?.source_url || media?.media_details?.sizes?.medium?.source_url || null,
        pluginId: 'plurtasko',
      }
    })
    return mapped.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const raw = String(id).replace(/^kissasian:/, '')
    const isMovie = raw.startsWith('m:')
    const slug = raw.replace(/^m:/, '').split(':')[0]
    // Movies: probar /movie/ primero (su catálogo enlaza ahí), luego /series/.
    let html = isMovie ? await fetchHtml(`${HOST}/movie/${slug}/`, signal) : null
    if (!html) html = await fetchHtml(`${HOST}/series/${slug}/`, signal)
    if (!html) return null
    const titleM = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || html.match(/<title>([^<|]+)/)
    const title = cleanTitle((titleM?.[1] || slug.replace(/-/g, ' ')).replace(/<[^>]+>/g, ''))
    const posterM = html.match(/<img[^>]*(?:src|data-original)="(https:\/\/kissasian\.com\.ci\/wp-content\/uploads\/[^"]+)"[^>]*class="[^"]*(?:poster|cover|thumb)/)
      || html.match(/class="(?:poster|cover|thumb)"[\s\S]{0,300}?<img[^>]*(?:src|data-original)="([^"]+)"/)
    const descM = html.match(/<div class="(?:description|synopsis|summary|plot)[^"]*"[^>]*>([\s\S]*?)<\/div>/)
    // episodios: posts raiz /{slug-extendido}-episode-{N}/
    const epRe = /href="https:\/\/kissasian\.com\.ci\/([a-z0-9-]*-episode-(\d+))\/?"/g
    const epMap = new Map()
    for (const m of html.matchAll(epRe)) {
      const [, epSlug, numStr] = m
      // Solo episodios de ESTA serie: el slug de episodio puede llevar el
      // año ({slug}-2020-episode-1) aunque la ficha no — pero otro drama
      // numerado ({slug}-2-episode-3) es una ficha distinta. Patrón:
      // {slug}(-YYYY)?-episode-{N}.
      if (!epSlug.startsWith(slug)) continue
      const rest = epSlug.slice(slug.length)
      if (!/^(-\d{4})?-episode-\d+$/.test(rest)) continue
      const num = parseInt(numStr, 10)
      if (!epMap.has(num)) epMap.set(num, epSlug)
    }
    const episodes = [...epMap.entries()].sort((a, b) => a[0] - b[0])
      .map(([num, epSlug]) => ({
        id: `kissasian:ep:${epSlug}`,
        name: `Episodio ${num}`,
        season: 1,
        episode: num,
      }))
    return {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA,
      name: title.replace(/\s*\(\d{4}\)\s*$/, ''),
      title: title.replace(/\s*\(\d{4}\)\s*$/, ''),
      poster: posterM?.[1] || null,
      description: descM ? descM[1].replace(/<[^>]+>/g, '').trim() : '',
      episodes,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const m = String(id).match(/^kissasian:(?:ep|m):([a-z0-9-]+)$/)
    if (!m) return []
    const slug = m[1]
    // ep: post raíz /{slug-extendido}-episode-N/; m: ficha /movie/{slug}/
    // (fallback /series/ si el slug vive ahí).
    let html = String(id).startsWith('kissasian:m:')
      ? await fetchHtml(`${HOST}/movie/${slug}/`, signal)
      : await fetchHtml(`${HOST}/${slug}/`, signal)
    if (!html && String(id).startsWith('kissasian:m:')) {
      html = await fetchHtml(`${HOST}/series/${slug}/`, signal)
    }
    if (!html) return []
    // el player intermediario: catalog.dramavibe.cfd/player_embed.php?episode={numId}
    const embedM = html.match(/player_embed\.php\?episode=(\d+)/)
    if (!embedM) return []
    const numId = embedM[1]
    const srcRaw = await fetchHtml(
      `${EMBED_HOST}/player_source.php?episode=${numId}`, signal,
      { referer: `${EMBED_HOST}/player_embed.php?episode=${numId}` }
    )
    if (!srcRaw) return []
    let data
    try { data = JSON.parse(srcRaw) } catch { return [] }
    const urls = [...new Set([data.src, ...(Array.isArray(data.list) ? data.list : [])].filter(Boolean))]
    return urls.map((u, i) => ({
      name: `KissAsian${i > 0 ? ` mirror ${i + 1}` : ''} (ENG sub)`,
      url: u,
      streamType: 'hls',
      server: 'kissasian',
      lang: 'ENG',
      pluginName: 'KissAsian',
      pluginId: 'plurtasko',
    }))
  },
}
