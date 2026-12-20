// Shared scraper for DooPlay WordPress theme sites (estrenoscinesaa, cinemitas…).
// Structure verified live:
//   catalog cards : <article class="item"> → <a href="/movies|tvshows/slug/"> + img + h3.title + span.item_type
//   search        : ?s=query → <article class="w_item_a"> (same inner markup)
//   player options: <li class='dooplay_player_option' data-post=N data-type=movie|tv data-nume=N>
//                   + <span class='title'>ServerCastellano|ServerLatino|…</span>
//   player call   : POST /wp-admin/admin-ajax.php  action=doo_player_ajax&post=N&nume=N&type=movie|tv
//                   → {embed_url:"<IFRAME SRC=…>" | "https://…", type:"iframe"|"dtshcode"}
//   episodes      : #seasons .se-c → ul.episodios li → div.numerando "S - E" + a[href=/episodes/…]

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, cleanHtml, decodeEntities, absoluteUrl, googleSiteSearch } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const ARTICLE_RE = '<article[^>]*>([\\s\\S]*?)</article>'
// The data-post/data-type/data-nume attribute order varies between options
// on the same page — parse each attribute independently from the <li> tag.
const OPTION_LI_RE = /<li[^>]*dooplay_player_option[^>]*>([\s\S]*?)<\/li>/g

function parseLangFromTitle(title) {
  const t = (title || '').toLowerCase()
  if (/castellano|español(?!.*latino)/.test(t)) return 'ESP'
  if (/latino|lat\b/.test(t)) return 'LAT'
  if (/vose|subtitulad|sub\b/.test(t)) return 'VOSE'
  if (/ingl[eé]s|english|\beng\b/.test(t)) return 'ENG'
  return ''
}

function stripLangFromTitle(title) {
  return (title || '')
    .replace(/\s*(castellano|español|latino|vose|subtitulado|sub|ingl[eé]s|english)\s*/gi, ' ')
    .trim() || 'embed'
}

function extractEmbedUrl(json, referer) {
  try {
    const data = JSON.parse(json)
    let embed = data?.embed_url
    if (!embed) return ''
    // Some sites wrap the player URL in an <IFRAME SRC="…"> snippet.
    const m = embed.match(/src=["'](https?:[^"']+)["']/i)
    if (m) embed = m[1]
    return absoluteUrl(decodeEntities(embed), referer)
  } catch {
    return ''
  }
}

export function makeDooplayChannel({ id, name, host, defaultLang = 'ESP', paths = {}, playerApi = false }) {
  const HOST = host.endsWith('/') ? host : host + '/'
  const moviesPath = paths.movies || 'movies'
  // paths.series === false → el sitio no tiene sección de series (o está
  // muerta): no declarar el catálogo ni el type.
  const seriesPath = paths.series === false ? null : (paths.series || 'tvshows')

  async function parseCard(block, typeFilter) {
    // Host entre paréntesis opcional (hrefs relativos "/movies/x" cuentan)
    // y metacaracteres del host escapados ('.' matcheaba cualquier char).
    const escHost = HOST.replace(/[./]/g, '\\$&')
    const pathsAlt = seriesPath ? `${moviesPath}|${seriesPath}` : moviesPath
    const itemUrl = absoluteUrl(
      findSingleMatch(block, `href=["']((?:${escHost})?\\/?(?:${pathsAlt})\\/[a-z0-9-]+\\/?)["']`),
      HOST)
    if (!itemUrl) return null
    const isSeries = seriesPath ? itemUrl.includes(`/${seriesPath}/`) : false
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) return null
    if (typeFilter === CONTENT_TYPES.SERIES && !isSeries) return null
    const title = decodeEntities(
      findSingleMatch(block, "<h3[^>]*>([\\s\\S]*?)</h3>") || findSingleMatch(block, 'alt="([^"]*)"')
    ).replace(/<[^>]*>/g, '').trim()
    const poster = findSingleMatch(block, '<img[^>]*(?:data-src|src)="([^"]*)"')
    const year = findSingleMatch(block, '<span[^>]*>(\\d{4})</span>') || (title.match(/\((\d{4})\)/) || [])[1] || ''
    return {
      id: `${id}:${itemUrl}`,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      year: year ? parseInt(year, 10) : null,
      url: itemUrl,
      pluginId: 'plurtasko',
    }
  }

  async function getStreamsForPage(url, signal) {
    const rawHtml = await fetchHtml(url, signal)
    if (!rawHtml) return []
    // One POST per player option used to run sequentially — each takes
    // ~1-1.5s and a movie carries 3-6 options, blowing the channel budget.
    const options = []
    for (const m of rawHtml.matchAll(OPTION_LI_RE)) {
      const tag = m[0]
      const inner = m[1]
      const post = tag.match(/data-post=["'](\d+)["']/)?.[1]
      const dtype = tag.match(/data-type=["'](\w+)["']/)?.[1]
      const nume = tag.match(/data-nume=["']([^"']+)["']/)?.[1]
      if (!post || !nume || nume === 'trailer') continue
      const optTitle = decodeEntities(findSingleMatch(inner, "<span class=[\"']title[\"']>([\\s\\S]*?)</span>")).trim()
      options.push({ post, dtype, nume, optTitle })
    }
    const streams = []
    const seen = new Set()
    const push = (videoUrl, optTitle) => {
      // embed_url puede ser markup del player ofuscado (dtshcode:
      // "<div id=…><script src=data:…>") — absoluteUrl lo prefija con el
      // host y emitía una URL-basura. Solo aceptar http(s).
      if (!videoUrl || !/^https?:\/\//i.test(videoUrl) || seen.has(videoUrl)) return
      seen.add(videoUrl)
      const lang = parseLangFromTitle(optTitle)
      const serverTitle = stripLangFromTitle(optTitle)
      const server = /uqload|filemoon|streamtape|dood|voe|mixdrop|upstream|okru|vidmoly|lulustream|mp4upload|sendvid|vidoza|supervideo|fastream|fivemanage|turbovid|streamwish|fembed|netu|waaw|youtube|mega|dailymotion|rumble|vk\.com/i.test(videoUrl)
        ? detectServerFromUrl(videoUrl)
        : serverTitle ? serverTitle.toLowerCase().split(/[^a-z0-9]+/)[0] : detectServerFromUrl(videoUrl)
      streams.push({
        name: `${server}${lang ? ` (${lang})` : ''}`,
        lang,
        url: videoUrl,
        streamType: normalizeServer(server),
        quality: '',
        server,
        pluginName: name,
        pluginId: 'plurtasko',
      })
    }

    const embeds = await Promise.all(options.map(async ({ post, dtype, nume }) => {
      const body = new URLSearchParams({ action: 'doo_player_ajax', post, nume, type: dtype })
      const json = await postHtml(`${HOST}wp-admin/admin-ajax.php`, body.toString(), signal, { Referer: url })
      return extractEmbedUrl(json, HOST)
    }))
    options.forEach(({ optTitle }, i) => push(embeds[i], optTitle))

    // Fallback DooPlay v2 (fakeplayer): sin <li.dooplay_player_option> la
    // página expone data-id del post y el embed sale de la REST API
    // /wp-json/dooplayer/v2/{post}/{type}/{nume} → {embed_url}.
    if (playerApi && !streams.length) {
      // data-id del POST — acotar a markup de contenido: un data-id de
      // menú/widget pedía el _id equivocado a la API.
      const postId = findSingleMatch(rawHtml, /(?:single|post|player)[^>]*data-id=["'](\d+)["']/.source)
        || findSingleMatch(rawHtml, /data-id=["'](\d+)["']/.source)
      if (postId) {
        // DooPlay estándar usa rutas en inglés /episodes/{slug}-SxE/ —
        // episodios? no la cubría y se pedía dtype=movie → embed_url:null.
        const dtype = /\/(?:episodes?|episodios?|capitulos?|tvshows|series)\//i.test(url) ? 'tv' : 'movie'
        const tries = await Promise.all([1, 2, 3, 4].map(async (nume) => {
          try {
            const res = await fetchHtml(`${HOST}wp-json/dooplayer/v2/${postId}/${dtype}/${nume}`, signal, { Referer: url })
            return JSON.parse(res)?.embed_url || ''
          } catch { return '' }
        }))
        for (const raw of tries) {
          let link = raw
          const m = link.match(/src=["'](https?:[^"']+)["']/i)
          if (m) link = m[1]
          push(absoluteUrl(decodeEntities(link), HOST), '')
        }
      }
    }
    return streams
  }

  return {
    id,
    name,
    defaultLang,
    types: seriesPath ? [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES] : [CONTENT_TYPES.MOVIE],
    host: HOST,

    catalogs: [
      { id: `${id}-movies`, name: `${name}: Películas`, type: CONTENT_TYPES.MOVIE },
      ...(seriesPath ? [{ id: `${id}-series`, name: `${name}: Series`, type: CONTENT_TYPES.SERIES }] : []),
    ],

    async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
      const path = catId === `${id}-movies` ? `${moviesPath}/` : catId === `${id}-series` && seriesPath ? `${seriesPath}/` : null
      if (!path) return []
      const page = Math.floor(skip / 24) + 1
      const url = `${HOST}${path}${page > 1 ? `page/${page}/` : ''}`
      const html = await fetchHtml(url, signal)
      const type = path === `${moviesPath}/` ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES
      const items = []
      for (const m of findMultipleMatches(html, ARTICLE_RE)) {
        const item = await parseCard(m[1], type)
        if (item) items.push(item)
      }
      // El offset intra-página aplica SIEMPRE (skip%24) — antes con page>1
      // se ignoraba y se devolvían los primeros `top` items de la página.
      return items.slice(skip % 24, skip % 24 + top)
    },

    async getMeta({ id: metaId, signal }) {
      const url = metaId.replace(`${id}:`, '')
      const html = cleanHtml(await fetchHtml(url, signal))
      const isSeries = seriesPath ? url.includes(`/${seriesPath}/`) : false
      let title = decodeEntities(findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || findSingleMatch(html, '<title>([\\s\\S]*?)</title>'))
        // Strip solo sufijos de sitio (2+ tokens o vocabulario típico) —
        // sin esa condición "Spider-Man"/"X-Men" quedaban truncados.
        .replace(/\s*[|–-]\s*([^|–-]*)$/, (m, tail) =>
          /online|gratis|hd|linea|latino|castellano|subtitul|cuevana|pelis/i.test(tail) || tail.trim().split(/\s+/).length > 2 ? '' : m)
        .replace(/^Ver\s+/i, '').trim()
      const poster = absoluteUrl(
        findSingleMatch(html, '<div[^>]*class="poster"[^>]*>[\\s\\S]*?<img[^>]*(?:data-src|src)="([^"]*)"') ||
        findSingleMatch(html, '<img[^>]*class="[^"]*poster[^"]*"[^>]*(?:data-src|src)="([^"]*)"') || '',
        url) || null
      const description = decodeEntities(findSingleMatch(html, '<div[^>]*class="(?:wp-content|description|resumen|sinopsis)"[^>]*>([\\s\\S]*?)</div>')
        .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).trim()
      // Año anclado a la ficha (h1/title o metadatos) — el primer \d{4}
      // del doc podía ser un menú/© de cabecera.
      const year = (title.match(/\((\d{4})\)/) || [])[1]
        || findSingleMatch(html, '(?:año|year|estreno|release|datePublished)[^\\d]{0,30}(\\d{4})')
        || findSingleMatch(html, '<span[^>]*class="[^"]*(?:year|date)[^"]*"[^>]*>(\\d{4})')

      const meta = {
        id: metaId,
        type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: poster || null,
        backdrop: poster || null,
        description,
        year: year ? parseInt(year, 10) : null,
        url,
        pluginId: 'plurtasko',
      }

      if (isSeries) {
        const episodes = []
        // Atributos en cualquier orden + espacio antes del <a — la regex
        // estricta `class="episodiotitle"><a href` dejaba series sin
        // episodios cuando el tema metía otra clase o atributo intermedio.
        const epMatches = findMultipleMatches(html, "class=[\"'][^\"']*episodiotitle[^\"']*[\"'][^>]*>\\s*<a[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>")
        const numMatches = findMultipleMatches(html, "class=[\"']numerando[\"']>(\\d+)\\s*-\\s*(\\d+)")
        epMatches.forEach((m, i) => {
          const epUrl = absoluteUrl(m[1], url)
          const epTitle = decodeEntities(m[2]).replace(/<[^>]*>/g, '').trim()
          // Emparejar por posición (el numerando más cercano anterior), no por
          // índice: si una entrada no tiene numerando, el índice desalineaba
          // todos los pares siguientes.
          const num = numMatches.filter(n => n.index < m.index).pop()
          const snum = num ? parseInt(num[1], 10) : 1
          const enum_ = num ? parseInt(num[2], 10) : i + 1
          episodes.push({
            id: `${id}:${epUrl}`,
            name: epTitle || `Episodio ${enum_}`,
            season: snum,
            episode: enum_,
            url: epUrl,
          })
        })
        meta.episodes = episodes
      }
      return meta
    },

    async getStreams({ id: streamId, signal }) {
      const url = streamId.replace(`${id}:`, '')
      return getStreamsForPage(url, signal)
    },

    async search({ query, type, signal }) {
      const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal)
      const items = []
      for (const m of findMultipleMatches(html, ARTICLE_RE)) {
        const item = await parseCard(m[1], type)
        if (item) items.push(item)
      }
      // Some sites Cloudflare-protect the ?s= endpoint but leave content pages
      // readable — fall back to a site:-scoped Google search for URLs.
      if (!items.length) {
        const host = new URL(HOST).hostname
        const urls = await googleSiteSearch(host, query, signal)
        for (const itemUrl of urls) {
          if (!itemUrl.startsWith(HOST) && !itemUrl.startsWith(HOST.replace('www.', ''))) continue
          const isSeries = seriesPath ? itemUrl.includes(`/${seriesPath}/`) : false
          const isMovie = itemUrl.includes(`/${moviesPath}/`)
          if (!isSeries && !isMovie) continue
          if (type === CONTENT_TYPES.MOVIE && !isMovie) continue
          if (type === CONTENT_TYPES.SERIES && !isSeries) continue
          let title = ''
          try { title = decodeURIComponent(itemUrl.split('/').filter(Boolean).pop() || '').replace(/-/g, ' ') }
          catch { title = (itemUrl.split('/').filter(Boolean).pop() || '').replace(/-/g, ' ') }
          items.push({
            id: `${id}:${itemUrl}`,
            type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
            name: title,
            title,
            poster: null,
            url: itemUrl,
            pluginId: 'plurtasko',
          })
        }
      }
      const seen = new Set()
      // La búsqueda de estos temas hace OR por palabra — fuera ruido.
      return items.filter(it => (seen.has(it.url) ? false : seen.add(it.url)))
        .filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
    },
  }
}
