// DoramasFlix channel — ported from Balandro's doramasflixin.py.
// No scraping HTML: el sitio consume una API GraphQL pública
// (user-api.seriesapi.co) con cabecera x-access-platform fija. Cubre
// doramas (isTVShow:false), series y películas asiáticas. Los links de
// vídeo vienen como links_online[]; algunos van detrás de un JWT
// "embedshortener" cuyo payload.link es la URL real en base64.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, postJson, absoluteUrl } from '../http.js'
import { findSingleMatch, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://doramasflix.in/'
const API = 'https://user-api.seriesapi.co/graphql'
const APP_ID = 'com.asiapp.doramasgo'
const API_HEADERS = {
  'Referer': HOST,
  'x-access-platform': 'U2NawX0Ich_zzDkRzxRzpw8_ukt9EMTcxNTM2NDAzNQ==',
}
const TMDB_IMG = 'https://image.tmdb.org/t/p/original'
const PER_PAGE = 24

// code_flix → etiqueta de idioma (tabla de get_idiomas() del canal fuente)
const LANGS = {
  '37': 'ESP', '38': 'LAT', '192': 'VOSE', '36': 'VOSEN', 'en': 'VOSE',
  '1327': 'PORT', '13109': 'COREANO', '13110': 'JAPONÉS', '13111': 'MANDARÍN',
  '13112': 'TAILANDÉS', '13113': 'FILIPINO', '13114': 'INDONÉSIO', '343422': 'VIETNAMITA',
}
const langName = (code) => LANGS[String(code)] || String(code).toUpperCase()

function gql(query, variables, signal) {
  return postJson(API, { query, variables }, signal, API_HEADERS)
}

// embedshortener JWT: /e/<token> → payload {link: b64} → URL real.
function decodeLink(link) {
  if (!link || !/embedshortener/i.test(link)) return link || ''
  try {
    const token = link.replace(/\/+$/, '').split('/').pop()
    const payload = token.split('.')[1]
    if (!payload) return link
    const b64url = (s) => {
      s = s.replace(/-/g, '+').replace(/_/g, '/')
      while (s.length % 4) s += '='
      return atob(s)
    }
    const data = JSON.parse(b64url(payload))
    return b64url(data.link || '') || link
  } catch { return link }
}

const ITEM_FIELDS = '_id name name_es slug languages isTVShow first_air_date poster_path poster backdrop_path backdrop __typename'

function itemFromGql(match, kind) {
  const isMovie = kind === 'movie' || match.__typename === 'Movie'
  // Título original en name — name_es lo pisaba y las búsquedas en inglés
  // devolvían []; el filtro de search casa la query contra ambos.
  const nameEs = decodeEntities(match.name_es || '').trim()
  const title = decodeEntities(match.name || '').trim() || nameEs
  if (!title) return null
  const img = match.poster_path || match.poster || match.backdrop_path || match.backdrop
  const poster = img && img.startsWith('/') ? `${TMDB_IMG}${img}` : img || null
  const langs = (match.languages || []).map(langName).join('/')
  // 'd' dorama / 's' serie — antes ambas eran 's' y getMeta devolvía
  // type DORAMA hasta para el catálogo de series.
  const k = isMovie ? 'm' : (match.isTVShow === false ? 'd' : 's')
  return {
    id: `doramasflix:${k}:${match._id}:${match.slug || ''}`,
    type: isMovie ? CONTENT_TYPES.MOVIE : (match.isTVShow === false ? CONTENT_TYPES.DORAMA : CONTENT_TYPES.SERIES),
    name: langs ? `${title} (${langs})` : title,
    title,
    name_es: nameEs || undefined,
    poster,
    url: isMovie ? `${HOST}movies/${match.slug}/` : `${HOST}tvshows/${match.slug}/`,
    year: (match.release_date || match.first_air_date || '').slice(0, 4) || undefined,
    pluginId: 'plurtasko',
  }
}

const PUSH_SKIP = /embedshortener|\/pelisplus\.|\/fplayer\.|\/fkplayer\./i

export const doramasflix = {
  id: 'doramasflix',
  name: 'DoramasFlix',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.DORAMA, CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'doramasflix-doramas', name: 'DoramasFlix: Doramas', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasflix-series', name: 'DoramasFlix: Series', type: CONTENT_TYPES.SERIES },
    { id: 'doramasflix-movies', name: 'DoramasFlix: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / PER_PAGE) + 1
    const isMovie = catId === 'doramasflix-movies'
    const isSerie = catId === 'doramasflix-series'
    const variables = { page, limit: PER_PAGE, filter: isMovie ? {} : { isTVShow: isSerie } }
    const field = isMovie ? 'paginationMovie' : 'paginationDorama'
    // Movie no tiene isTVShow/first_air_date/poster — un campo desconocido
    // invalida la query entera (GraphQL devuelve null en data).
    const items = isMovie
      ? '_id name name_es slug languages release_date poster_path backdrop_path __typename'
      : ITEM_FIELDS
    const query = isMovie
      ? `query PaginationMovie($limit: Int, $filter: FilterMoviesInput, $page: Int) { paginationMovie(limit: $limit, filter: $filter, page: $page) { pageInfo { hasNextPage } items { ${items} } } }`
      : `query PaginationDorama($limit: Int, $filter: FilterDoramasInput, $page: Int) { paginationDorama(limit: $limit, filter: $filter, page: $page) { pageInfo { hasNextPage } items { ${items} } } }`
    const data = await gql(query, variables, signal)
    const list = data?.data?.[field]?.items || []
    return list.map(it => itemFromGql(it, isMovie ? 'movie' : 'tvshow')).filter(Boolean).slice(skip % PER_PAGE, skip % PER_PAGE + top)
  },

  async search({ query: q, type, signal }) {
    const query = `query searchFull($input: String!, $page: Int, $perPage: Int) {
      searchFullDoramas(input: $input, page: $page, perPage: $perPage) { items { ${ITEM_FIELDS} } }
      searchFullMovies(input: $input, page: $page, perPage: $perPage) { items { _id name name_es slug languages release_date poster_path backdrop_path __typename } }
    }`
    const data = await gql(query, { input: q, page: 1, perPage: PER_PAGE }, signal)
    const series = (data?.data?.searchFullDoramas?.items || []).map(it => itemFromGql(it, 'tvshow'))
    const movies = (data?.data?.searchFullMovies?.items || []).map(it => itemFromGql(it, 'movie'))
    return [...series, ...movies].filter(Boolean)
      .filter(it => !type || it.type === type)
      .filter(it => (matchesQueryLoose(q, it.name) || matchesQueryLoose(q, it.title)
        || (it.name_es && matchesQueryLoose(q, it.name_es))))
  },

  async getMeta({ id, signal }) {
    const [, kind, objId, slug] = id.split(':')
    if (kind === 'm') {
      // Meta mínima + descripción desde la página HTML de la película
      const meta = { id, type: CONTENT_TYPES.MOVIE, name: '', title: '', poster: null, backdrop: null, description: '', url: `${HOST}movies/${slug}/`, pluginId: 'plurtasko' }
      if (slug) {
        const html = cleanHtml(await fetchHtml(meta.url, signal, { Referer: HOST }))
        if (html) {
          meta.title = decodeEntities(findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || '').replace(/<[^>]+>/g, '').trim()
          meta.name = meta.title
          meta.poster = findSingleMatch(html, 'og:image"\\s*content="([^"]*)"') || meta.poster
          meta.description = decodeEntities(
            findSingleMatch(html, '<div[^>]*class="[^"]*(?:description|sinopsis|wp-content|entry-content)[^"]*"[^>]*>([\\s\\S]*?)</div>') ||
            findSingleMatch(html, '<meta name="description"\\s*content="([^"]*)"')
          ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        }
      }
      return meta
    }
    // kind 'e' (últimos episodios): meta mínima apuntando a la ficha de
    // la serie — antes caía al ramal de serie con slug undefined → null.
    if (kind === 'e') {
      return {
        id,
        type: CONTENT_TYPES.DORAMA,
        name: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
        title: slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined,
        url: slug ? `${HOST}tvshows/${slug}/` : undefined,
        pluginId: 'plurtasko',
      }
    }
    // Serie/dorama: seasons + episodes por GraphQL
    const query = `query detailSeasonExtra($slug: String!, $season_number: Int!) {
      listSeasons(sort: NUMBER_ASC, filter: {serie_slug: $slug}) {
        slug season_number poster_path serie_backdrop_path air_date serie_name overview _id name emision
      }
      listEpisodes(sort: NUMBER_ASC, filter: {serie_slug: $slug, season_number: $season_number}) {
        _id name slug serie_name still_path air_date season_number episode_number languages
      }
    }`
    const episodes = []
    let title = ''
    let poster = null
    let backdrop = null
    let description = ''
    // Primera llamada para temporada 1 + lista de temporadas
    const first = await gql(query, { slug, season_number: 1 }, signal)
    const seasons = first?.data?.listSeasons || []
    if (!seasons.length) return null
    title = decodeEntities(seasons[0].serie_name || seasons[0].name || '').trim()
    poster = seasons[0].poster_path ? `${TMDB_IMG}${seasons[0].poster_path}` : null
    backdrop = seasons[0].serie_backdrop_path ? `${TMDB_IMG}${seasons[0].serie_backdrop_path}` : poster
    description = decodeEntities(seasons[0].overview || '')
    const seasonNums = [...new Set(seasons.map(s => s.season_number))]
    // Temporadas extra en paralelo — una serie de 5 temporadas costaba 5
    // round-trips GraphQL en serie.
    const extraSeasons = await Promise.all(
      seasonNums.filter(n => n !== 1).map(s => gql(query, { slug, season_number: s }, signal))
    )
    const seasonData = [first, ...extraSeasons]
    // La API devuelve una entrada de episodio POR IDIOMA (mismo SxE con
    // distinto _id) — deduplicar por número quedándose con el mejor idioma
    // (Latino > Castellano > VOSE > resto) o la lista salía duplicada x2/x3.
    const LANG_SCORE = { '38': 4, '37': 3, '192': 2 } // Latino, Castellano, Subtitulado
    const epLangScore = (ep) => Math.max(0, ...(ep.languages || []).map(l => LANG_SCORE[String(l)] || 1))
    const bestByKey = new Map()
    for (const sd of seasonData) {
      for (const ep of sd?.data?.listEpisodes || []) {
        const key = `${ep.season_number || 1}x${ep.episode_number || 0}`
        const score = epLangScore(ep)
        const prev = bestByKey.get(key)
        if (!prev || score > prev.score) bestByKey.set(key, { ep, score })
      }
    }
    for (const { ep } of bestByKey.values()) {
      episodes.push({
        id: `doramasflix:e:${ep._id}:${slug}`,
        name: `${ep.season_number}x${ep.episode_number} ${decodeEntities(ep.name || '').trim()}`,
        season: ep.season_number || 1,
        episode: ep.episode_number || episodes.length + 1,
        url: `${HOST}tvshows/${slug}/`,
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    return {
      id, type: kind === 's' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.DORAMA, name: title, title,
      poster, backdrop: backdrop || poster, description, episodes,
      url: `${HOST}tvshows/${slug}/`, pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const [, kind, objId] = id.split(':')
    const isEp = kind === 'e' || kind === 's' || kind === 'd'
    const query = isEp
      ? `query EpisodeLinksOnline($episode_id: ID!) { getEpisodeLinks(id: $episode_id, app: "${APP_ID}") { links_online { lang link server is_recommended embed } } }`
      : `query MovieLinks($movie_id: ID!) { getMovieLinks(id: $movie_id, app: "${APP_ID}") { links_online { lang link server is_recommended embed } } }`
    const variables = isEp ? { episode_id: objId } : { movie_id: objId }
    const data = await gql(query, variables, signal)
    const videos = data?.data?.getEpisodeLinks?.links_online || data?.data?.getMovieLinks?.links_online || []
    const streams = []
    const seen = new Set()
    for (const v of videos) {
      // v.embed puede ser un link embedshortener también — sin decodeLink
      // caía directo en PUSH_SKIP y ese mirror se perdía.
      let url = decodeLink(v.embed || '') || decodeLink(v.link || '')
      url = absoluteUrl(url, HOST)
      if (!/^https?:/i.test(url) || PUSH_SKIP.test(url) || seen.has(url)) continue
      seen.add(url)
      const server = detectServerFromUrl(url)
      const lang = langName(v.lang)
      streams.push({
        name: `${server} (${lang})`,
        lang,
        url,
        streamType: normalizeServer(server),
        quality: 'HD',
        server,
        pluginName: 'DoramasFlix',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },

  // Últimos episodios: premiereEpisodes GraphQL.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const query = `query premiereEpisodes($limit: Int!) {
      premiereEpisodes(limit: $limit) {
        _id name air_date serie_name serie_name_es slug still_path still_image backdrop season_number episode_number
      }
    }`
    const data = await gql(query, { limit: top }, signal)
    const items = []
    for (const ep of data?.data?.premiereEpisodes || []) {
      const title = decodeEntities(ep.serie_name_es || ep.serie_name || '').trim()
      if (!title || !ep._id) continue
      const img = ep.still_path || ep.still_image || ep.backdrop
      items.push({
        id: `doramasflix:e:${ep._id}${ep.slug ? ':' + ep.slug : ''}`,
        type: CONTENT_TYPES.DORAMA,
        name: `${title} E${ep.episode_number || 1}`,
        title,
        season: ep.season_number || 1,
        episode: ep.episode_number || 1,
        poster: img && img.startsWith('/') ? `${TMDB_IMG}${img}` : img || null,
        url: `${HOST}tvshows/${ep.slug}/`,
        pluginId: 'plurtasko',
      })
    }
    return items
  },
}
