// LaMovie (lamovie.org) — películas, series, anime y novelas en castellano/
// latino. SPA React pero con API JSON propia completamente abierta
// (descubierta en window.siteConfig: fastApi). Sin scraping HTML:
//
//   catálogo  GET /wp-api/v1/listing/{movies|tvshows|animes|novels}
//                    ?page=N&postType={t}&postsPerPage=20
//             → posts[] {_id, type, title (con año), overview ES, slug,
//               images{poster,backdrop,logo}, rating, years, latest_episode}
//   búsqueda  GET /wp-api/v1/search?q=query → mismo shape + pagination
//   episodios GET /wp-api/v1/single/episodes/list?_id={serieId}&season=N&page=1
//             → posts[] (cada episodio con _id propio), seasons[]
//   streams   GET /wp-api/v1/player?postId={id|episodeId}&demo=0
//             → embeds[] {server, language ("Latino"/"Castellano"/…),
//               quality ("Dual 1080p"), url} + downloads[]
//             Los embeds son hosters estándar (vimeos.net, videoapp.zip…)
//             que resuelve la cadena embed normal del plugin.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://lamovie.org'
const API = `${HOST}/wp-api/v1`

async function apiGet(path, signal) {
  const raw = await fetchHtml(`${API}${path}`, signal)
  if (!raw) return null
  try {
    const json = JSON.parse(raw)
    return json?.error ? null : (json?.data ?? null)
  } catch { return null }
}

const typeOf = (t) =>
  t === 'movies' ? CONTENT_TYPES.MOVIE
    : t === 'animes' ? CONTENT_TYPES.ANIME
      : CONTENT_TYPES.SERIES

const imageUrl = (p) => p?.images?.poster
  ? (p.images.poster.startsWith('http') ? p.images.poster : `${HOST}/wp-content/uploads${p.images.poster}`)
  : null

function postToItem(p) {
  const title = (p.title || '').replace(/\s*\((\d{4})\)\s*$/, '').trim()
  const year = (p.title || '').match(/\((\d{4})\)/)?.[1] || p.years?.[0] || ''
  const type = typeOf(p.type)
  return {
    // slug en el id: getMeta lo usa para name/url (la API no expone
    // single-post) y index.js lo necesita para el fallback de slug.
    id: `lamovie:${p._id}${p.slug ? ':' + p.slug : ''}`,
    type,
    name: title,
    title,
    url: p.slug ? `${HOST}/${p.slug}` : undefined,
    overview: p.overview || '',
    poster: imageUrl(p),
    backdrop: p.images?.backdrop ? (String(p.images.backdrop).startsWith('http') ? p.images.backdrop : `${HOST}/wp-content/uploads${p.images.backdrop}`) : null,
    year: year ? parseInt(year, 10) || undefined : undefined,
    rating: parseFloat(p.imdb_rating || p.rating) || undefined,
    pluginId: 'plurtasko',
    _lamovieType: p.type,
  }
}

const parseLang = (l) => {
  const t = String(l || '').toLowerCase()
  if (/castellano|español/.test(t)) return 'ESP'
  if (/latino/.test(t)) return 'LAT'
  if (/sub|vose/.test(t)) return 'VOSE'
  if (/ingl[eé]s/.test(t)) return 'ENG'
  return ''
}

export const lamovie = {
  id: 'lamovie',
  name: 'LaMovie',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,
  catalogs: [
    { id: 'lamovie-movies', name: 'LaMovie: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'lamovie-series', name: 'LaMovie: Series', type: CONTENT_TYPES.SERIES },
    { id: 'lamovie-animes', name: 'LaMovie: Anime', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const postType = id === 'lamovie-series' ? 'tvshows' : id === 'lamovie-animes' ? 'animes' : 'movies'
    const perPage = 20
    const page = Math.floor(skip / perPage) + 1
    const data = await apiGet(`/listing/${postType}?page=${page}&postType=${postType}&postsPerPage=${perPage}`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    return posts.map(postToItem).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    // Sin postsPerPage la API devuelve 1 solo resultado de los ~29 que casa.
    const data = await apiGet(`/search?q=${encodeURIComponent(query)}&postsPerPage=20`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    return posts
      .filter(p => !type || typeOf(p.type) === type ||
        // las novelas entran como series
        (type === CONTENT_TYPES.SERIES && p.type === 'novels'))
      .map(postToItem)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const numId = String(id).replace(/^lamovie:/, '').split(':')[0]
    if (!/^[\w-]+$/.test(numId)) return null
    // la API no tiene endpoint single público — la ficha se reconstruye
    // desde lo que ya trae search/listing (lo pasa el caller en el item).
    // Aquí solo se resuelven los episodios de series/anime.
    const slug = String(id).split(':')[2] || ''
    const meta = {
      id,
      // El tipo real se decide con la respuesta (anime items quedaban
      // etiquetados SERIES); name se recupera del slug del id.
      type: CONTENT_TYPES.SERIES,
      name: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
      title: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
      url: slug ? `${HOST}/${slug}` : undefined,
      pluginId: 'plurtasko',
    }
    const data = await apiGet(`/single/episodes/list?_id=${numId}&season=1&page=1`, signal)
    // Ids sin :slug (los emite listing/search sin slug a veces) dejaban la
    // ficha sin name — rellenar desde la API si lo trae.
    if (!slug) {
      const apiName = data?.name || data?.title || data?.post_title || data?.post?.title
      if (apiName) { meta.name = apiName; meta.title = apiName }
    }
    const seasons = Array.isArray(data?.seasons) ? data.seasons : []
    // Solo degradar a MOVIE cuando la API respondió con contenido vacío —
    // si data es null (fallo transitorio) degradaría una serie real.
    if (data && !seasons.length && !(data.posts || []).length) {
      meta.type = CONTENT_TYPES.MOVIE
      return meta
    }
    if (data?.type === 'anime' || data?.post_type === 'anime') meta.type = CONTENT_TYPES.ANIME
    const episodes = []
    const seasonNums = seasons.length
      ? seasons.map(s => Number(s.season_number ?? s)).filter(Boolean)
      : [1]
    for (const sn of seasonNums.slice(0, 12)) {
      let page = 1
      // paginar hasta vaciar (postsPerPage por defecto ~15-20)
      for (;;) {
        const d = sn === 1 && page === 1 ? data
          : await apiGet(`/single/episodes/list?_id=${numId}&season=${sn}&page=${page}`, signal)
        const posts = Array.isArray(d?.posts) ? d.posts : []
        if (!posts.length) break
        for (const ep of posts) {
          episodes.push({
            id: `lamovie:${ep._id}`,
            name: ep.title || `Episodio ${ep.episode_number || episodes.length + 1}`,
            overview: ep.overview || '',
            season: Number(ep.season_number ?? sn) || sn,
            episode: ep.episode_number != null ? Number(ep.episode_number) : undefined,
            poster: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : null,
          })
        }
        const total = d?.pagination?.total ?? d?.pagination?.total_posts ?? 0
        if (!total || episodes.filter(e => e.season === sn).length >= total || page > 20) break
        page++
      }
    }
    episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const numId = String(id).replace(/^lamovie:/, '').split('#')[0].split(':')[0]
    if (!/^[\w-]+$/.test(numId)) return []
    const data = await apiGet(`/player?postId=${numId}&demo=0`, signal)
    const embeds = Array.isArray(data?.embeds) ? data.embeds : []
    const streams = []
    const seen = new Set()
    for (const e of embeds) {
      if (!e.url || seen.has(e.url)) continue
      seen.add(e.url)
      const lang = parseLang(e.language)
      const server = (e.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || e.server || 'embed'
      streams.push({
        name: `${server} (${lang || 'embed'})`,
        url: e.url,
        streamType: normalizeServer(server),
        quality: /1080|fhd/i.test(e.quality || '') ? 'FHD' : /720|hd/i.test(e.quality || '') ? 'HD' : undefined,
        server,
        lang,
        pluginName: 'LaMovie',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
