// SeriesYonkis channel - películas, series y animes en español
// API: /wp-api/v1/listing, /wp-api/v1/single, /wp-api/v1/player, /wp-api/v1/search

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://seriesyonkis.cx/'
const API = `${HOST}wp-api/v1/`

// JSON por la capa http.js (WARP/proxies/WebView si el ISP lo bloquea, jar
// de cookies, caché de dominios caídos) — httpGetJson directo se quedaba
// sin esos fallbacks y el canal devolvía [] en silencio.
const getJson = async (url, signal) => {
  const text = await fetchHtml(url, signal)
  if (!text) return null
  try { return typeof text === 'string' ? JSON.parse(text) : text } catch { return null }
}

const TYPE_MAP = {
  movies: CONTENT_TYPES.MOVIE,
  tvshows: CONTENT_TYPES.SERIES,
  animes: CONTENT_TYPES.ANIME,
}

export const seriesyonkissx = {
  id: 'seriesyonkissx',
  name: 'SeriesYonkis',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'seriesyonkissx-movies', name: 'SeriesYonkis: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'seriesyonkissx-series', name: 'SeriesYonkis: Series', type: CONTENT_TYPES.SERIES },
    { id: 'seriesyonkissx-anime', name: 'SeriesYonkis: Anime', type: CONTENT_TYPES.ANIME },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const postType = id === 'seriesyonkissx-movies' ? 'movies'
      : id === 'seriesyonkissx-anime' ? 'animes' : 'tvshows'
    const page = Math.floor(skip / top) + 1
    const url = `${API}listing/${postType}?postType=${postType}&range=day&orderBy=latest&order=desc&postsPerPage=${top}&page=${page}`
    let data
    try {
      data = await getJson(url, signal)
    } catch { return [] }
    if (!data || data.error || !data.data || !data.data.posts) return []

    return data.data.posts.map(p => ({
      id: `seriesyonkissx:${postType}:${p.slug}`,
      type: TYPE_MAP[postType],
      name: p.title || '',
      title: p.title || '',
      poster: p.images?.poster ? (String(p.images.poster).startsWith('http') ? p.images.poster : `${HOST}wp-content/uploads/${String(p.images.poster).replace(/^\/+/, '')}`) : null,
      url: `${HOST}${postType === 'movies' ? 'peliculas' : postType === 'animes' ? 'animes' : 'series'}/${p.slug}/`,
      pluginId: 'plurtasko',
    }))
  },

  async getMeta({ id, signal }) {
    // ID format: seriesyonkissx:{postType}:{slug}
    const parts = id.replace(/^seriesyonkissx:/, '').split(':')
    if (parts.length < 2) return null
    const postType = parts[0]
    const slug = parts.slice(1).join(':')
    const type = TYPE_MAP[postType]
    if (!type) return null

    const url = `${API}single/${postType}?slug=${encodeURIComponent(slug)}&postType=${postType}`
    let data
    try {
      data = await getJson(url, signal)
    } catch { return null }
    if (!data || data.error || !data.data) return null

    const d = data.data
    const meta = {
      id,
      type,
      name: d.title || '',
      title: d.title || '',
      poster: d.images?.poster ? (String(d.images.poster).startsWith('http') ? d.images.poster : `${HOST}wp-content/uploads/${String(d.images.poster).replace(/^\/+/, '')}`) : null,
      backdrop: d.images?.backdrop ? (String(d.images.backdrop).startsWith('http') ? d.images.backdrop : `${HOST}wp-content/uploads/${String(d.images.backdrop).replace(/^\/+/, '')}`) : null,
      description: d.overview || '',
      year: d.release_date ? parseInt(d.release_date.slice(0, 4), 10) : null,
      url: `${HOST}${postType === 'movies' ? 'peliculas' : postType === 'animes' ? 'animes' : 'series'}/${d.slug}/`,
      pluginId: 'plurtasko',
    }

    if (type !== CONTENT_TYPES.MOVIE && d._id) {
      meta.episodes = await this._getEpisodes(d._id, null, signal)
    }
    return meta
  },

  // index.js invoca (url, html, signal): si `ref` es URL de ficha hay que
  // resolver el _id por API primero (antes recibía la URL como _id → la
  // ruta de episodios estaba muerta y el signal era null).
  async _getEpisodes(ref, _html, signal) {
    let showId = ref
    if (/^https?:/.test(String(ref))) {
      const m = String(ref).match(/\/(peliculas|animes|series)\/([^/?#]+)/)
      if (!m) return []
      // La API espera el postType REST ('movies'|'tvshows'|'animes'), no el
      // slug de la ruta web ('series' devolvía 404 → siempre [] en fichas).
      const postType = m[1] === 'peliculas' ? 'movies' : m[1] === 'series' ? 'tvshows' : 'animes'
      try {
        const d = await getJson(`${API}single/${postType}?slug=${encodeURIComponent(m[2])}&postType=${postType}`, signal)
        showId = d?.data?._id
      } catch { return [] }
      if (!showId) return []
    }
    // La API pagina por temporada — antes se pedía solo la 1 (`season <= 1`)
    // y series multi-temporada mostraban únicamente S1 (Breaking Bad: 7/62).
    // Sondeo paralelo de las temporadas 1-15 conservando las consecutivas
    // desde la 1 (no hay series con huecos de temporada).
    const fetchSeason = async (season) => {
      const url = `${API}single/episodes/list?_id=${showId}&season=${season}&page=1&postsPerPage=100`
      try {
        const data = await getJson(url, signal)
        return data?.data?.posts || []
      } catch { return [] }
    }
    // Sondar 3 en paralelo y seguir secuencial hasta la primera vacía —
    // antes se disparaban 15 requests por getMeta (un show de 2 temporadas
    // pagaba 15 llamadas igualmente).
    const seasonsPosts = await Promise.all([1, 2, 3].map(fetchSeason))
    // Una temporada intermedia vacía (fallo transitorio de la API) cortaba
    // la cadena y perdía S4+ — tolerar un hueco antes de rendirse.
    let misses = 0
    for (let s = 4; s <= 15 && misses < 2; s++) {
      const posts = await fetchSeason(s)
      seasonsPosts.push(posts)
      misses = posts.length ? 0 : misses + 1
      if (signal?.aborted) break
    }
    const episodes = []
    for (const posts of seasonsPosts) {
      if (!posts.length) continue
      for (const ep of posts) {
        episodes.push({
          id: `seriesyonkissx:episodes:${ep._id}`,
          name: `S${ep.season_number}E${ep.episode_number}`,
          season: ep.season_number,
          episode: ep.episode_number,
          url: `${HOST}episodio/${ep.slug}/`,
          _postId: ep._id,
        })
      }
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    return episodes
  },

  async getStreams({ id, signal }) {
    // ID format: seriesyonkissx:{postType}:{slug} for movies
    // or seriesyonkissx:episodes:{postId} for episodes
    let postId
    if (id.startsWith('seriesyonkissx:episodes:')) {
      postId = id.replace('seriesyonkissx:episodes:', '')
    } else {
      // Movie: resolver el _id desde el endpoint single
      const parts = id.replace(/^seriesyonkissx:/, '').split(':')
      const postType = parts[0]
      const slug = parts.slice(1).join(':')
      const url = `${API}single/${postType}?slug=${encodeURIComponent(slug)}&postType=${postType}`
      let data
      try {
        data = await getJson(url, signal)
      } catch { return [] }
      if (!data || data.error || !data.data) return []
      postId = data.data._id
    }

    if (!postId) return []

    // Get player data
    const playerUrl = `${API}player?postId=${postId}&demo=0`
    let playerData
    try {
      playerData = await getJson(playerUrl, signal)
    } catch { return [] }
    if (!playerData || playerData.error || !playerData.data || !playerData.data.embeds) return []

    const streams = []
    for (const embed of playerData.data.embeds) {
      // Validar esquema: una ruta relativa o un esquema raro salía como
      // stream.url directo a la UI.
      let url = embed.url
      if (typeof url === 'string' && url.startsWith('//')) url = 'https:' + url
      if (!url || !/^https?:\/\//i.test(url)) continue
      const server = this._detectServer(url)
      if (!server) continue

      let lang = ''
      if (/castellano|esp/i.test(embed.lang || '')) lang = 'Esp'
      else if (/latino|lat/i.test(embed.lang || '')) lang = 'Lat'
      else if (/sub|vose/i.test(embed.lang || '')) lang = 'Vose'

      streams.push({
        name: `${server}${lang ? ` (${lang})` : ''}`,
        url,
        streamType: normalizeServer(server),
        quality: embed.quality || '',
        server,
        lang,
        pluginName: 'SeriesYonkis',
        pluginId: 'plurtasko',
      })
    }

    return streams
  },

  _detectServer(url) {
    const u = url.toLowerCase()
    if (/voe|voex|voe\.sx/.test(u)) return 'voe'
    if (/streamwish|streamsss|wish|sbspeed|sbplay|watchsb|lvturbo|hlswish/.test(u)) return 'streamwish'
    if (/filemoon|filelions|fmoon/.test(u)) return 'filemoon'
    if (/vidhide/.test(u)) return 'vidhide'
    if (/streamtape/.test(u)) return 'streamtape'
    if (/doodstream|dood\./.test(u)) return 'doodstream'
    if (/mixdrop/.test(u)) return 'mixdrop'
    if (/upstream/.test(u)) return 'upstream'
    if (/uqload/.test(u)) return 'uqload'
    if (/mp4upload/.test(u)) return 'mp4upload'
    if (/yourupload/.test(u)) return 'yourupload'
    if (/ok\.ru|odnoklassniki/.test(u)) return 'okru'
    if (/kwik/.test(u)) return 'kwik'
    if (/vidmoly/.test(u)) return 'vidmoly'
    if (/vidoza/.test(u)) return 'vidoza'
    if (/supervideo/.test(u)) return 'supervideo'
    if (/fastplay/.test(u)) return 'fastplay'
    if (/lulustream/.test(u)) return 'lulustream'
    if (/maxstream/.test(u)) return 'maxstream'
    if (/sendvid/.test(u)) return 'sendvid'
    if (/turbovid/.test(u)) return 'turbovid'
    if (/goodstream/.test(u)) return 'goodstream'
    if (/vimeos/.test(u)) return 'vimeos'
    if (/lamovie|la\.movie/.test(u)) return 'lamovie'
    if (/videoapp/.test(u)) return 'videoapp'
    if (/fastream/.test(u)) return 'fastream'
    if (/\.mp4|\.mkv|\.m3u8/.test(u)) return 'directo'
    return ''
  },

  async search({ query, type, signal }) {
    // Search across all post types or specific one
    const postTypes = type === CONTENT_TYPES.MOVIE ? ['movies']
      : type === CONTENT_TYPES.ANIME ? ['animes']
      : type === CONTENT_TYPES.SERIES ? ['tvshows']
      : ['movies', 'tvshows', 'animes']

    // Los tipos son independientes: en paralelo (antes 3 viajes en serie
    // cuando no hay filtro de tipo) y con el signal del caller.
    const results = await Promise.all(postTypes.map(async (postType) => {
      const url = `${API}search?q=${encodeURIComponent(query)}&postType=${postType}&postsPerPage=50&page=1&orderBy=latest&order=desc`
      try {
        return { postType, data: await getJson(url, signal) }
      } catch { return { postType, data: null } }
    }))

    const items = []
    for (const { postType, data } of results) {
      if (!data || data.error || !data.data || !data.data.posts) continue

      for (const p of data.data.posts) {
        items.push({
          id: `seriesyonkissx:${postType}:${p.slug}`,
          type: TYPE_MAP[postType],
          name: p.title || '',
          title: p.title || '',
          poster: p.images?.poster ? (String(p.images.poster).startsWith('http') ? p.images.poster : `${HOST}wp-content/uploads/${String(p.images.poster).replace(/^\/+/, '')}`) : null,
          url: `${HOST}${postType === 'movies' ? 'peliculas' : postType === 'animes' ? 'animes' : 'series'}/${p.slug}/`,
          pluginId: 'plurtasko',
        })
      }
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
