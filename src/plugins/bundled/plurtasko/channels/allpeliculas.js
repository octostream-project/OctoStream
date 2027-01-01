// AllPeliculas (allpeliculas.la) — mismo backend/theme que lamovie.org
// (comentarios del Alfa channel apuntan a la.movie; los hashes de imagen se
// comparten entre ambos dominios). Peliculas, series y animes en
// castellano/latino via API JSON abierta — sin scraping:
//
//   catálogo  GET /wp-api/v1/listing/{movies|tvshows|animes}
//                    ?page=N&postType={t}&postsPerPage=20
//   búsqueda  GET /wp-api/v1/search?filter={}&postType=any&q={q}
//             (OJO: el param filter={} es OBLIGATORIO — sin él 0 posts;
//              verificado live dic/2026)
//   episodios GET /wp-api/v1/single/episodes/list?_id={serieId}&season=N&page=1
//   streams   GET /wp-api/v1/player?postId={id}&demo=0
//             → data.embeds[] {language, quality, url} + downloads[]
//             (mismo shape que lamovie pero con campo `language` y
//              `legacyLanguageLabel`; urls de hosters estándar)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://allpeliculas.la'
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
  const title = decodeEntities(p.title || '').replace(/\s*\((\d{4})\)\s*$/, '').trim()
  const year = (p.title || '').match(/\((\d{4})\)/)?.[1] || p.years?.[0] || ''
  const type = typeOf(p.type)
  return {
    id: `allpeliculas:${p._id}${p.slug ? ':' + p.slug : ''}`,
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
    _allpeliculasType: p.type,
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

export const allpeliculas = {
  id: 'allpeliculas',
  name: 'AllPeliculas',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,
  catalogs: [
    { id: 'allpeliculas-movies', name: 'AllPeliculas: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'allpeliculas-series', name: 'AllPeliculas: Series', type: CONTENT_TYPES.SERIES },
    { id: 'allpeliculas-animes', name: 'AllPeliculas: Anime', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const postType = id === 'allpeliculas-series' ? 'tvshows' : id === 'allpeliculas-animes' ? 'animes' : 'movies'
    const perPage = 20
    const page = Math.floor(skip / perPage) + 1
    const data = await apiGet(`/listing/${postType}?page=${page}&postType=${postType}&postsPerPage=${perPage}`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    return posts.map(postToItem).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    // filter={} y postType=any obligatorios (sin ellos devuelve 0 posts)
    const data = await apiGet(`/search?filter=%7B%7D&postType=any&q=${encodeURIComponent(query)}&postsPerPage=26`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    return posts
      .filter(p => !type || typeOf(p.type) === type ||
        (type === CONTENT_TYPES.SERIES && p.type === 'novels'))
      .map(postToItem)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const numId = String(id).replace(/^allpeliculas:/, '').split(':')[0]
    if (!/^[\w-]+$/.test(numId)) return null
    const slug = String(id).split(':')[2] || ''
    const meta = {
      id,
      type: CONTENT_TYPES.SERIES,
      name: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
      title: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
      url: slug ? `${HOST}/${slug}` : undefined,
      pluginId: 'plurtasko',
    }
    const data = await apiGet(`/single/episodes/list?_id=${numId}&season=1&page=1`, signal)
    // Ids sin :slug dejaban la ficha sin name — rellenar desde la API.
    if (!slug) {
      const apiName = data?.name || data?.title || data?.post_title || data?.post?.title
      if (apiName) { meta.name = apiName; meta.title = apiName }
    }
    // Un item ANIME del catálogo salía tipado SERIES en la ficha — la API
    // declara el post_type cuando existe.
    if (/anime/i.test(String(data?.type || data?.post_type || data?.post?.type || ''))) {
      meta.type = CONTENT_TYPES.ANIME
    }
    const seasons = Array.isArray(data?.seasons) ? data.seasons : []
    // Solo degradar a MOVIE si la API respondió de verdad: un data null
    // (timeout/WARP) dejaba las series como película en fallo transitorio.
    if (data && !seasons.length && !(data.posts || []).length) {
      meta.type = /anime/i.test(String(data.type || data.post_type || '')) ? CONTENT_TYPES.ANIME : CONTENT_TYPES.MOVIE
      meta.episodes = []
      return meta
    }
    const episodes = []
    // Coerce a número — un objeto season sin season_number generaba
    // `season=[object%20Object]` en la request y NaN en los campos.
    const seasonNums = seasons.length
      ? seasons.map(s => Number(s.season_number ?? s)).filter(Boolean)
      : [1]
    for (const sn of seasonNums.slice(0, 12)) {
      let page = 1
      for (;;) {
        const d = sn === 1 && page === 1 ? data
          : await apiGet(`/single/episodes/list?_id=${numId}&season=${sn}&page=${page}`, signal)
        const posts = Array.isArray(d?.posts) ? d.posts : []
        if (!posts.length) break
        for (const ep of posts) {
          episodes.push({
            id: `allpeliculas:${ep._id}`,
            name: ep.title || `Episodio ${ep.episode_number || episodes.length + 1}`,
            overview: ep.overview || '',
            season: Number(ep.season_number ?? sn) || sn,
            episode: ep.episode_number != null ? Number(ep.episode_number) : undefined,
            poster: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : null,
          })
        }
        const total = d?.pagination?.total ?? d?.pagination?.total_posts ?? 0
        if (!total || episodes.filter(e => Number(e.season || sn) === sn).length >= total || page > 20) break
        page++
      }
    }
    episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const numId = String(id).replace(/^allpeliculas:/, '').split('#')[0].split(':')[0]
    if (!/^[\w-]+$/.test(numId)) return []
    const data = await apiGet(`/player?postId=${numId}&demo=0`, signal)
    const embeds = Array.isArray(data?.embeds) ? data.embeds : []
    const streams = []
    const seen = new Set()
    for (const e of embeds) {
      if (!e.url || seen.has(e.url)) continue
      seen.add(e.url)
      const lang = parseLang(e.language || e.legacyLanguageLabel)
      const server = (e.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || e.server || 'embed'
      streams.push({
        name: `${server} (${lang || 'embed'})`,
        url: e.url,
        streamType: normalizeServer(server),
        quality: /1080|fhd/i.test(e.quality || '') ? 'FHD' : /720|hd/i.test(e.quality || '') ? 'HD' : undefined,
        server,
        lang,
        pluginName: 'AllPeliculas',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
