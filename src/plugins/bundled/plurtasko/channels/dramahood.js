// Dramahood (dramahood.mom) — doramas/kdrama episodio-por-post, tema
// alidramacool (clon dramacool). Subtitulado en ingles (SUB) — el usuario
// lo pidio igualmente. Integracion:
//
//   catalogo  GET /page/N/ — tarjetas de episodios server-rendered
//             (<a href="/slug-episode-N/" class="img"> con data-original
//             poster, h2.title, span.ep). Se agrupan por serie.
//   busqueda  WP REST abierto: /wp-json/wp/v2/posts?search={q}&per_page=30
//             devuelve posts de episodios (link, title) — agrupar por slug
//   episodios la pagina de cualquier episodio lista TODOS los de la serie
//             (hasta 40+ verificados)
//   streams   iframe unico vidnest.fun/tv/{tmdbId}/{season}/{episode}
//             vidnest es SPA Next.js multi-fuente — se emite como embed
//             para reproduccion WebView.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'

const HOST = 'https://dramahood.mom'

const stripEp = (slug) => slug.replace(/-episode-\d+(?:-\d+)?\/?$/, '')

function parseCards(html) {
  const items = []
  const seen = new Set()
  const re = /<a href="((?:https:\/\/dramahood\.mom)?\/([a-z0-9-]*?)-episode-(\d+)(?:-\d+)?\/)"[^>]*class="[^"]*img[^"]*"[\s\S]{0,700}?data-original="([^"]+)"[\s\S]{0,500}?<h2 class="title">([^<]+)<\/h2>/gi
  let m
  while ((m = re.exec(html))) {
    const [, , slugEp, , poster, rawTitle] = m
    const seriesSlug = stripEp(slugEp)
    if (seen.has(seriesSlug)) continue
    seen.add(seriesSlug)
    // "… Episode N" del card no es parte del nombre de la serie.
    const title = rawTitle.replace(/&#038;/g, '&').replace(/&#8217;/g, "'")
      .replace(/\s+Episode\s+\d+\s*$/i, '').trim()
    items.push({
      id: `dramahood:${seriesSlug}`,
      url: `${HOST}/${seriesSlug}-episode-1/`,
      type: CONTENT_TYPES.DORAMA,
      name: title,
      title,
      poster,
      pluginId: 'plurtasko',
    })
  }
  return items
}

async function fetchEpisodeLinks(seriesSlug, signal) {
  // cualquier pagina de episodio lista todos — usar el 1 como canonico
  const html = await fetchHtml(`${HOST}/${seriesSlug}-episode-1/`, signal)
  if (!html) return { episodes: [], html: null }
  // El slug se interpola en un RegExp — escapar metacaracteres o un id
  // con '.'/'(' guardado en biblioteca rompe la regex entera.
  const escSlug = seriesSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`href="(?:https:\\/\\/dramahood\\.mom)?\\/${escSlug}-episode-(\\d+)(?:-\\d+)?\\/"`, 'gi')
  const nums = new Set()
  let m
  while ((m = re.exec(html))) nums.add(parseInt(m[1], 10))
  const episodes = [...nums].sort((a, b) => a - b)
  return { episodes, html }
}

export const dramahood = {
  id: 'dramahood',
  name: 'Dramahood',
  defaultLang: 'ENG',
  types: [CONTENT_TYPES.DORAMA, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'dramahood-recent', name: 'Dramahood: Recientes', type: CONTENT_TYPES.DORAMA },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    const perPage = 30
    const page = Math.floor(skip / perPage) + 1
    const html = await fetchHtml(page === 1 ? `${HOST}/` : `${HOST}/page/${page}/`, signal)
    if (!html) return []
    return parseCards(html).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.DORAMA && type !== CONTENT_TYPES.SERIES) return []
    const raw = await fetchHtml(
      `${HOST}/wp-json/wp/v2/posts?search=${encodeURIComponent(query)}&per_page=30`, signal)
    if (!raw) return []
    let posts
    try { posts = JSON.parse(raw) } catch { return [] }
    if (!Array.isArray(posts)) return []
    const series = new Map()
    for (const p of posts) {
      const slugMatch = (p.link || '').match(/dramahood\.mom\/([a-z0-9-]*?)-episode-\d+(?:-\d+)?\//i)
      if (!slugMatch) continue
      const seriesSlug = slugMatch[1]
      if (series.has(seriesSlug)) continue
      const title = (p.title?.rendered || '')
        .replace(/\s*episode\s*\d+.*$/i, '')
        .replace(/&#038;/g, '&').replace(/&#8217;/g, "'").trim()
      series.set(seriesSlug, {
        id: `dramahood:${seriesSlug}`,
        url: `${HOST}/${seriesSlug}-episode-1/`,
        type: CONTENT_TYPES.DORAMA,
        name: title || seriesSlug.replace(/-/g, ' '),
        title: title || seriesSlug.replace(/-/g, ' '),
        pluginId: 'plurtasko',
      })
    }
    return [...series.values()]
  },

  async getMeta({ id, signal }) {
    const seriesSlug = String(id).replace(/^dramahood:/, '')
    const { episodes, html } = await fetchEpisodeLinks(seriesSlug, signal)
    // La ficha necesita título/poster — antes devolvía solo los episodios y
    // la página quedaba sin nombre ni carátula.
    const ogTitle = html?.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1]
      || html?.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1]
      || ''
    const name = ogTitle.replace(/\s*episode\s*\d+.*$/i, '').replace(/&#038;/g, '&').replace(/&#8217;/g, "'").trim()
      || seriesSlug.replace(/-/g, ' ')
    const poster = html?.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] || null
    return {
      id,
      type: CONTENT_TYPES.DORAMA,
      name,
      title: name,
      poster,
      pluginId: 'plurtasko',
      episodes: episodes.map(n => ({
        id: `dramahood:${seriesSlug}:ep${n}`,
        name: `Episodio ${n}`,
        season: 1,
        episode: n,
      })),
    }
  },

  async getStreams({ id, signal }) {
    const m = String(id).replace(/^dramahood:/, '').match(/^([a-z0-9-]+):ep(\d+)$/)
    if (!m) return []
    const [, seriesSlug, epNum] = m
    const html = await fetchHtml(`${HOST}/${seriesSlug}-episode-${epNum}/`, signal)
    if (!html) return []
    const vidnest = html.match(/(https:\/\/vidnest\.fun\/(?:tv|movie)\/\d+(?:\/\d+\/\d+)?)/i)?.[1]
    if (!vidnest) return []
    return [{
      name: 'VidNest (ENG)',
      url: vidnest,
      streamType: 'embed',
      server: 'vidnest',
      lang: 'ENG',
      pluginName: 'Dramahood',
      pluginId: 'plurtasko',
    }]
  },
}
