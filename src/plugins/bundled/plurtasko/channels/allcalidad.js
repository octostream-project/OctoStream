// AllCalidad (allcalidad.re) — películas en latino (mismo backend que
// lamovie/allpeliculas pero API REST con snake_case y prefijo /api/rest).
// El Alfa channel lo trata como fuente de películas latino; la API también
// lista tvshows pero no hay endpoint público de episodios — solo movies:
//
//   catálogo  GET /api/rest/listing?post_type=movies&posts_per_page=16&page=N
//             → data.posts[] {_id, title (con año), overview, slug,
//               images{poster,backdrop,logo}, rating, years, type}
//   búsqueda  GET /api/rest/search?post_type=movies,tvshows,animes&query={q}
//                    &posts_per_page=16&page=1
//   streams   GET /api/rest/player?post_id={_id}&_any=1
//             → data.embeds[] {lang ("latino - inglés"), quality
//               ("Dual 1080p"), url} — hosters estándar (vimeos, videoapp…)
//   imágenes  rutas relativas /thumbs/… y /backdrops/… cuelgan de
//             /wp-content/uploads (verificado live dic/2026)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { normalizeServer } from '../scraper.js'

const HOST = 'https://allcalidad.re'

async function apiGet(path, signal) {
  const raw = await fetchHtml(`${HOST}${path}`, signal)
  if (!raw) return null
  try {
    const json = JSON.parse(raw)
    return json?.error ? null : (json?.data ?? null)
  } catch { return null }
}

const imageUrl = (p) => p?.images?.poster
  ? (p.images.poster.startsWith('http') ? p.images.poster : `${HOST}/wp-content/uploads${p.images.poster}`)
  : null

const backdropUrl = (p) => p?.images?.backdrop
  ? (p.images.backdrop.startsWith('http') ? p.images.backdrop : `${HOST}/wp-content/uploads${p.images.backdrop}`)
  : null

function postToItem(p) {
  const title = decodeEntities(p.title || '').replace(/\s*\((\d{4})\)\s*$/, '').trim()
  const year = (p.title || '').match(/\((\d{4})\)/)?.[1] || p.years?.[0] || ''
  return {
    id: `allcalidad:${p._id}${p.slug ? ':' + p.slug : ''}`,
    type: CONTENT_TYPES.MOVIE,
    name: title,
    title,
    url: p.slug ? `${HOST}/${p.slug}` : undefined,
    overview: p.overview || '',
    poster: imageUrl(p),
    backdrop: backdropUrl(p),
    year: year ? parseInt(year, 10) || undefined : undefined,
    rating: parseFloat(p.imdb_rating || p.rating) || undefined,
    pluginId: 'plurtasko',
  }
}

export const allcalidad = {
  id: 'allcalidad',
  name: 'AllCalidad',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'allcalidad-movies', name: 'AllCalidad: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    const perPage = 16
    const page = Math.floor(skip / perPage) + 1
    const data = await apiGet(`/api/rest/listing?post_type=movies&posts_per_page=${perPage}&page=${page}`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    return posts.map(postToItem).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const data = await apiGet(`/api/rest/search?post_type=movies%2Ctvshows%2Canimes&query=${encodeURIComponent(query)}&posts_per_page=16&page=1`, signal)
    const posts = Array.isArray(data?.posts) ? data.posts : []
    // solo movies — los posts de series no tienen fuente de streams
    return posts.filter(p => p.type === 'movies' || p.type === 'movie').map(postToItem)
  },

  async getMeta({ id, signal }) {
    const slug = String(id).split(':')[2]
    if (slug) {
      const p = await apiGet(`/api/rest/single?post_name=${encodeURIComponent(slug)}`, signal)
      if (p && !p.error) {
        const item = postToItem(p)
        return { ...item, episodes: [] }
      }
    }
    const numId = String(id).replace(/^allcalidad:/, '').split(':')[0]
    if (!/^[\w-]+$/.test(numId)) return null
    return { id, type: CONTENT_TYPES.MOVIE, episodes: [], pluginId: 'plurtasko' }
  },

  async getStreams({ id, signal }) {
    const numId = String(id).replace(/^allcalidad:/, '').split(':')[0].split('#')[0]
    if (!/^[\w-]+$/.test(numId)) return []
    const data = await apiGet(`/api/rest/player?post_id=${numId}&_any=1`, signal)
    const embeds = Array.isArray(data?.embeds) ? data.embeds : []
    const streams = []
    const seen = new Set()
    for (const e of embeds) {
      if (!e.url || seen.has(e.url)) continue
      seen.add(e.url)
      const server = (e.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
      streams.push({
        name: `${server} (Lat)`,
        url: e.url,
        streamType: normalizeServer(server),
        quality: /1080|fhd/i.test(e.quality || '') ? 'FHD' : /720|hd/i.test(e.quality || '') ? 'HD' : undefined,
        server,
        lang: 'LAT',
        pluginName: 'AllCalidad',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
