// AllCalidad (allcalidad.cc) — películas y series en latino. El dominio .re
// murió; el sitio oficial migró a un tema React ("imnest") servido por una
// API JSON pública (videoapi.la backend):
//
//   catálogo   GET /api/rest/v1/listing?kind=movie|serie&order=recent&page=N
//              → items[] {catalog_item_id, kind, title, slug, url,
//                poster_path (TMDB), year, vote_average, playback_metadata}
//   búsqueda   GET /api/rest/v1/search?q={q} → items[] (mismo shape)
//   meta       GET /api/rest/v1/content/{movie|serie}/{slug}
//              → {item{player_url, catalog_item_id,…}, episode_seasons[]}
//   episodios  GET /api/rest/v1/episodes?item_id={id}&season=N
//              → episodes[] {episode, title, player_url, playable}
//   streams    item.player_url / ep.player_url = https://videoapp.mov/e/…
//              (embed vimeos.net con JWT) — sale como streamType 'embed'
//   imágenes   poster_path/backdrop_path/still_path cuelgan del CDN TMDB
//              (https://image.tmdb.org/t/p/wNNN + path)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities } from '../http.js'
import { normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://allcalidad.cc'
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500'
const TMDB_STILL = 'https://image.tmdb.org/t/p/w300'

async function apiGet(path, signal) {
  const raw = await fetchHtml(`${HOST}${path}`, signal)
  if (!raw) return null
  try {
    const json = JSON.parse(raw)
    return json?.error ? null : json
  } catch { return null }
}

const tmdb = (p, still) => p ? `${still ? TMDB_STILL : TMDB_IMG}${p}` : null

function postToItem(p) {
  const kind = p.kind === 'serie' || p.kind === 'tv' ? 'serie' : 'movie'
  const title = decodeEntities(p.title || p.name || '').trim()
  return {
    id: `allcalidad:${kind}:${p.slug}`,
    type: kind === 'serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title,
    title,
    url: p.url ? `${HOST}${p.url}` : undefined,
    overview: p.overview || '',
    poster: tmdb(p.poster_path),
    backdrop: tmdb(p.backdrop_path),
    year: p.year ? parseInt(p.year, 10) || undefined : undefined,
    rating: parseFloat(p.vote_average) || undefined,
    tmdbId: p.tmdb_id || undefined,
    pluginId: 'plurtasko',
  }
}

// kind en la API: el path /content usa 'movie'/'serie'; el campo kind de los
// items puede llegar como 'serie' o 'tv'.
const apiKind = (k) => (k === 'serie' || k === 'tv' ? 'serie' : 'movie')

export const allcalidad = {
  id: 'allcalidad',
  name: 'AllCalidad',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'allcalidad-movies', name: 'AllCalidad: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'allcalidad-series', name: 'AllCalidad: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const kind = id === 'allcalidad-series' ? 'serie' : 'movie'
    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const data = await apiGet(`/api/rest/v1/listing?kind=${kind}&order=recent&page=${page}`, signal)
    const items = Array.isArray(data?.items) ? data.items : []
    return items.map(postToItem).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    const data = await apiGet(`/api/rest/v1/search?q=${encodeURIComponent(query)}`, signal)
    const items = Array.isArray(data?.items) ? data.items : []
    return items
      .filter(p => apiKind(p.kind) === 'movie' || apiKind(p.kind) === 'serie')
      .filter(p => !type || (apiKind(p.kind) === 'serie' ? type === CONTENT_TYPES.SERIES : type === CONTENT_TYPES.MOVIE))
      .map(postToItem)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^allcalidad:(movie|serie):([a-z0-9-]+)$/)
    if (!m) return null
    const [, kind, slug] = m
    const data = await apiGet(`/api/rest/v1/content/${kind}/${slug}`, signal)
    const item = data?.item
    if (!item) return null
    const meta = {
      ...postToItem({ ...item, kind, slug }),
      overview: data.overview || item.overview || '',
      episodes: [],
    }
    if (kind === 'serie') {
      const seasons = Array.isArray(data.episode_seasons) ? data.episode_seasons : []
      const itemId = item.catalog_item_id
      const episodes = []
      for (const s of seasons) {
        const sn = Number(s.season)
        if (!sn || sn < 1 || !itemId) continue
        const ed = await apiGet(`/api/rest/v1/episodes?item_id=${itemId}&season=${sn}&limit=100&page=1`, signal)
        const eps = Array.isArray(ed?.episodes) ? ed.episodes : []
        for (const ep of eps) {
          const en = Number(ep.episode)
          if (!en) continue
          episodes.push({
            id: `allcalidad:ep:${slug}:${sn}:${en}`,
            name: ep.title || `Episodio ${en}`,
            overview: ep.overview || '',
            season: sn,
            episode: en,
            poster: tmdb(ep.still_path, true),
          })
        }
      }
      episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
      meta.episodes = episodes
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    let playerUrl = null

    const epM = raw.match(/^allcalidad:ep:([a-z0-9-]+):(\d+):(\d+)$/)
    if (epM) {
      const [, slug, sn, en] = epM
      const data = await apiGet(`/api/rest/v1/content/serie/${slug}`, signal)
      const itemId = data?.item?.catalog_item_id
      if (!itemId) return []
      const ed = await apiGet(`/api/rest/v1/episodes?item_id=${itemId}&season=${sn}&limit=100&page=1`, signal)
      const eps = Array.isArray(ed?.episodes) ? ed.episodes : []
      const ep = eps.find(e => Number(e.episode) === Number(en))
      playerUrl = ep?.player_url || null
    } else {
      const m = raw.match(/^allcalidad:(movie|serie):([a-z0-9-]+)$/)
      if (!m) return []
      const data = await apiGet(`/api/rest/v1/content/${m[1]}/${m[2]}`, signal)
      playerUrl = data?.item?.player_url || null
    }

    if (!playerUrl || !/^https?:\/\//.test(playerUrl)) return []
    const server = (playerUrl.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
    return [{
      name: `${server} (Lat)`,
      url: playerUrl,
      streamType: normalizeServer(server),
      server,
      lang: 'LAT',
      pluginName: 'AllCalidad',
      pluginId: 'plurtasko',
    }]
  },
}
