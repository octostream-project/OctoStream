// Dramahood (dramahood.mom) — doramas/kdrama episodio-por-post, tema
// alidramacool (clon dramacool). Subtitulado en ingles (SUB) — el usuario
// lo pidio igualmente. Integracion:
//
//   catalogo  GET /page/N/ — tarjetas de episodios server-rendered
//             (<a href="/slug-episode-N/" class="img"> con data-original
//             poster, h2.title, span.ep). Se agrupan por serie.
//   busqueda  GET /wp-json/wp/v2/search?search={q} — devuelve las series
//             ({title, url:"/series/{slug}/"}). OJO: /wp/v2/posts?search=
//             devuelve [] y /?s= renderiza la zona de resultados vacia
//             (ambos rotos dic/2026) — el endpoint /search es el unico vivo.
//   episodios /series/{slug}/ lista TODOS los episodios
//             ({slug}-episode-N[-M]/) — antes lo hacia cualquier post de
//             episodio; la pagina de serie es el indice canonico ahora.
//   streams   iframe unico vidnest.fun/tv/{tmdbId}/{season}/{episode}
//             vidnest es SPA Next.js multi-fuente — se emite como embed
//             para reproduccion WebView.

import { matchesQueryLoose } from '../scraper.js'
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
  // La pagina /series/{slug}/ es el indice canonico de episodios (dic/2026).
  // Fallback al post del episodio 1 por si una serie vieja no tiene hub.
  let html = await fetchHtml(`${HOST}/series/${seriesSlug}/`, signal)
  if (!html) html = await fetchHtml(`${HOST}/${seriesSlug}-episode-1/`, signal)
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
    // /wp/v2/posts?search= devuelve [] y /?s= sale vacia — el indice REST
    // /wp/v2/search si responde y devuelve las series directamente.
    const raw = await fetchHtml(
      `${HOST}/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=60`, signal)
    if (!raw) return []
    let hits
    try { hits = JSON.parse(raw) } catch { return [] }
    if (!Array.isArray(hits)) return []
    const items = []
    const seen = new Set()
    for (const h of hits) {
      const slug = (h.url || '').match(/\/series\/([a-z0-9-]+)\/?$/i)?.[1]
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const title = String(h.title || '')
        .replace(/&#038;/g, '&').replace(/&#8217;/g, "'").replace(/&#039;/g, "'")
        .replace(/&amp;/g, '&').trim()
      items.push({
        id: `dramahood:${slug}`,
        url: `${HOST}/series/${slug}/`,
        type: CONTENT_TYPES.DORAMA,
        name: title || slug.replace(/-/g, ' '),
        title: title || slug.replace(/-/g, ' '),
        pluginId: 'plurtasko',
      })
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    // La UI puede pasar un id de episodio (`dramahood:{slug}:epN`) —
    // fetchear /series/{slug}:epN/ devolvía una ficha degradada.
    const seriesSlug = String(id).replace(/^dramahood:/, '').replace(/:ep\d+$/i, '')
    const { episodes, html } = await fetchEpisodeLinks(seriesSlug, signal)
    // La ficha necesita título/poster — antes devolvía solo los episodios y
    // la página quedaba sin nombre ni carátula.
    const ogTitle = html?.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1]
      || html?.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1]
      || ''
    const name = ogTitle.replace(/\s*episode\s*\d+.*$/i, '').replace(/\s*(?:english\s*sub\s*)?dramahood\s*$/i, '')
      .replace(/&#038;/g, '&').replace(/&#8217;/g, "'").trim()
      || seriesSlug.replace(/-/g, ' ')
    // /series/ no trae og:image — el poster es el <img> de uploads con
    // alt = nombre de la serie (data-fallback apunta a tmdb).
    const poster = html?.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1]
      || html?.match(/<img[^>]+src="(https:\/\/dramahood\.mom\/wp-content\/uploads\/[^"]+)"/i)?.[1]
      || null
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
    // El índice redirige episodios inexistentes al último publicado (pedir
    // el ep1 puede aterrizar en el ep10) — la página servida es la del
    // episodio EQUIVOCADO y su vidnest también. Detectarlo por el canonical
    // /og:url y descartar: mejor sin stream que el capítulo que no es.
    const finalUrl = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i)?.[1]
      || html.match(/<meta[^>]+property="og:url"[^>]+content="([^"]+)"/i)?.[1]
      || ''
    const finalEp = finalUrl.match(/-episode-(\d+)(?:-\d+)?\/?$/i)?.[1]
    if (finalEp && parseInt(finalEp, 10) !== parseInt(epNum, 10)) return []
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
