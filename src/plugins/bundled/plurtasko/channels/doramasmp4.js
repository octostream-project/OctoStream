// DoramasMp4 channel — ported from Balandro's doramasmp4cyou.py.
// REDISEÑO TOTAL del sitio (dic/2026): el tema WP "bs" murió; ahora es una
// SPA Next.js sobre el backend GraphQL de seriesapi (white-label, compartido
// con doramasflix etc.). Estructura actual:
//
//   catalogo  GraphQL paginationDorama/paginationMovie (sort _ID_DESC,
//             filter {emision:true} | {isTVShow:true} para variedades)
//   busqueda  GraphQL searchFullDoramas/searchFullMovies (la /buscar?q= es
//             SSR pero el JSON del API es más limpio y paginable)
//   serie     /doramas/{slug} — RSC con name_es/overview + hrefs de
//             episodios /capitulos/{slug}-{s}x{e}
//   pelicula  /peliculas/{slug} — RSC Movie {_id}; links_online viene null,
//             los enlaces se piden aparte con getMovieLinks(_id)
//   episodio  /capitulos/{slug}-{s}x{e} — RSC initialLinks[] LinksOnline
//             {server,lang,link} donde link = embedshortener.co/e/{JWT}:
//             payload.link = base64(url real del embed)
//   servers   code_flix → nombre (Dood=7286, Voe=1230, Streamwish=38585…)
//   idiomas   code_flix → nombre (38=Latino, 37=Castellano, 192=Subtitulado,
//             13109=Coreano, 13110=Japones, 13111=Mandarín — todos hardsub ES)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postJson, cleanHtml, decodeEntities, makeHostRotator } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

// .cyou murió y el dominio actual es .io (dic/2026) — rotador.
const HOSTS = [
  'https://doramasmp4.io/',
  'https://doramasmp4.cyou/',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_doramasmp4')
const GQL = 'https://user-api.seriesapi.co/graphql'
const APP_ID = 'com.asiapp.doramasgo' // valor `f.android` del bundle JS del sitio
const TMDB_IMG = 'https://image.tmdb.org/t/p/w300'
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}

// Dominios de "ver más tarde"/playlists que no son stream reproducible.
const SKIP_STREAM = /abyssplayer|\/short\.|trailer|youtube\.com\/embed|dramacool\.city\/d\/|dailymotion\.com\/embed\/x/i

// code_flix → nombre de servidor (listServers del payload; fallback estático).
const SERVER_NAMES = {
  '7286': 'Dood', '958695': 'Filemoon', '453634': 'Mega', '3889': 'Mixdrop',
  '1234': 'Mp4Upload', '1113': 'Ok', '4721': 'Primeload', '8309': 'Streamtape',
  '38585': 'Streamwish', '1233': 'Uqload', '576857': 'VidHide', '1230': 'Voe',
}
// code_flix → idioma (listLanguages del payload).
const LANG_NAMES = {
  '38': 'Latino', '37': 'Castellano', '192': 'Subtitulado',
  '13109': 'Coreano', '13110': 'Japones', '13111': 'Mandarín',
}
// code_flix → tag de idioma del plugin. Los audios originales (coreano/
// japonés/mandarín/subtitulado) llevan hardsubs ES → VOSE.
const LANG_TAG = { '38': 'Lat', '37': 'Esp', '192': 'VOSE' }

function b64(s) {
  try { return atob(String(s).trim().replace(/-/g, '+').replace(/_/g, '/')) } catch { return '' }
}

// link = https://embedshortener.co/e/{JWT} — payload.link = base64(url real).
// Si no es shortener/JWT se devuelve tal cual (algunos van directos).
function decodeEmbedLink(link) {
  const raw = String(link || '')
  const m = raw.match(/embedshortener\.co\/e\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/)
  if (!m) return raw
  try {
    const payload = JSON.parse(b64(m[2]))
    const inner = payload?.link
    if (typeof inner !== 'string' || !inner) return raw
    return /^https?:/i.test(inner) ? inner : (b64(inner) || raw)
  } catch { return raw }
}

// Value de un campo "key":"val" dentro del JSON escapado del RSC (\\").
function rscStr(html, key) {
  const m = html.match(new RegExp(`\\\\"${key}\\\\":\\\\"((?:[^"\\\\]|\\\\.)*?)\\\\"`))
  if (!m) return ''
  try { return JSON.parse(`"${m[1]}"`) } catch { return m[1] }
}

// Entrada links_online del RSC de /capitulos/: {"server":"7286","lang":"13111",
// "link":"https://embedshortener.co/e/…"} en JSON escapado.
function parseLinksOnline(html) {
  const streams = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '\\\\"server\\\\":\\\\"(\\d+)\\\\",\\\\"lang\\\\":\\\\"(\\d+)\\\\",\\\\"link\\\\":\\\\"([^"\\\\]+)')) {
    const [, serverCode, langCode, link] = m
    const url = decodeEmbedLink(link)
    if (!/^https?:/i.test(url) || SKIP_STREAM.test(url) || seen.has(url)) continue
    seen.add(url)
    const server = SERVER_NAMES[serverCode] || detectServerFromUrl(url)
    const lang = LANG_TAG[langCode] || 'VOSE'
    streams.push({
      name: `${server} (${LANG_NAMES[langCode] || 'Sub'})`,
      url,
      streamType: normalizeServer(server),
      quality: '',
      server,
      lang,
      pluginName: 'DoramasMp4',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

async function gql(query, variables, signal) {
  const origin = (rotator.working || HOSTS[0]).replace(/\/$/, '')
  const res = await postJson(GQL, { query, variables }, signal, { Origin: origin, Referer: `${origin}/` })
  return res?.data || null
}

// Campos válidos por tipo (mezclarlos da GRAPHQL_VALIDATION_FAILED → 400:
// Movie no tiene first_air_date/isTVShow, Dorama no tiene release_date).
const DORAMA_FIELDS = `slug name name_es poster_path first_air_date isTVShow`
const MOVIE_FIELDS = `slug name name_es poster_path release_date`

function gqlItem(entry, kind) {
  if (!entry?.slug) return null
  // El título original (romanizado/coreano) va en name — name_es lo pisaba
  // y las búsquedas en inglés/original nunca casaban. El filtro de search
  // casa la query contra AMBOS (name y name_es).
  const nameEs = (entry.name_es || '').trim()
  const title = (entry.name || '').trim() || nameEs || entry.slug.replace(/-/g, ' ')
  const poster = entry.poster_path
    ? (/^https?:/i.test(entry.poster_path) ? entry.poster_path : `${TMDB_IMG}${entry.poster_path}`)
    : null
  const isMovie = kind === 'movie'
  return {
    id: `doramasmp4:${isMovie ? 'movie' : 'dorama'}:${entry.slug}`,
    // Todo lo no-movie es DORAMA — antes isTVShow→SERIES hacía que los
    // items de "Variedades" llegaran como SERIES y getMeta los devolviera
    // DORAMA (flip de type entre catálogo y ficha).
    type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA,
    name: title,
    title,
    name_es: nameEs || undefined,
    year: parseInt(String(entry.first_air_date || entry.release_date || '').slice(0, 4), 10) || null,
    poster,
    url: `${(rotator.working || HOSTS[0])}${isMovie ? 'peliculas' : 'doramas'}/${entry.slug}`,
    pluginId: 'plurtasko',
  }
}

// Acepta tanto el id nuevo "doramasmp4:{kind}:{slug}" como el viejo
// "doramasmp4:{url}" (guardado en bibliotecas antes del rediseño).
function splitId(raw) {
  const s = String(raw).replace(/^doramasmp4:/, '')
  let m = s.match(/^(dorama|movie|ep):([a-z0-9-]+)$/i)
  if (m) return { kind: m[1].toLowerCase(), slug: m[2] }
  m = s.match(/\/doramas\/([a-z0-9-]+)/i)
  if (m) return { kind: 'dorama', slug: m[1] }
  m = s.match(/\/peliculas\/([a-z0-9-]+)/i)
  if (m) return { kind: 'movie', slug: m[1] }
  m = s.match(/\/capitulos\/([a-z0-9-]+)/i)
  if (m) return { kind: 'ep', slug: m[1] }
  // formato WP antiguo: /series/{slug}/ o /cap/{slug}-capitulo-N/
  m = s.match(/\/series\/([a-z0-9-]+)/i)
  if (m) return { kind: 'dorama', slug: m[1] }
  m = s.match(/\/cap\/([a-z0-9-]+?)-capitulo-(\d+)/i)
  if (m) return { kind: 'ep', slug: `${m[1]}-1x${m[2]}` }
  return { kind: null, slug: s }
}

export const doramasmp4 = {
  id: 'doramasmp4',
  name: 'DoramasMp4',
  defaultLang: 'VOSE',
  // SERIES/ANIME declarados sin producirse nunca — queries de esos tipos
  // pegaban al canal para devolver siempre [].
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.DORAMA],
  host: HOSTS[0],

  catalogs: [
    { id: 'doramasmp4-doramas', name: 'DoramasMp4: Doramas', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasmp4-emision', name: 'DoramasMp4: En emisión', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasmp4-variedades', name: 'DoramasMp4: Variedades', type: CONTENT_TYPES.DORAMA },
    { id: 'doramasmp4-movies', name: 'DoramasMp4: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    let items = []
    if (catId === 'doramasmp4-movies') {
      const data = await gql(
        `query { paginationMovie(limit: ${perPage}, page: ${page}, sort: _ID_DESC) { items { ${MOVIE_FIELDS} } } }`,
        null, signal)
      items = (data?.paginationMovie?.items || []).map(e => gqlItem(e, 'movie'))
    } else {
      const filter = catId === 'doramasmp4-emision' ? '{emision: true}'
        : catId === 'doramasmp4-variedades' ? '{isTVShow: true}' : '{isTVShow: false}'
      const data = await gql(
        `query { paginationDorama(limit: ${perPage}, page: ${page}, sort: _ID_DESC, filter: ${filter}) { items { ${DORAMA_FIELDS} } } }`,
        null, signal)
      items = (data?.paginationDorama?.items || []).map(e => gqlItem(e, 'dorama'))
    }
    return items.filter(Boolean).slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    const wantMovies = !type || type === CONTENT_TYPES.MOVIE
    const wantDoramas = !type || type !== CONTENT_TYPES.MOVIE
    const jobs = []
    if (wantDoramas) jobs.push(gql(
      `query ($q: String!) { searchFullDoramas(input: $q, page: 1, perPage: 30) { items { ${DORAMA_FIELDS} } } }`,
      { q: query }, signal).then(d => (d?.searchFullDoramas?.items || []).map(e => gqlItem(e, 'dorama'))))
    if (wantMovies) jobs.push(gql(
      `query ($q: String!) { searchFullMovies(input: $q, page: 1, perPage: 30) { items { ${MOVIE_FIELDS} } } }`,
      { q: query }, signal).then(d => (d?.searchFullMovies?.items || []).map(e => gqlItem(e, 'movie'))))
    const items = (await Promise.all(jobs)).flat().filter(Boolean)
    // name/name_es ya vienen matcheados por la API (fuzzy incluido) — el
    // filtro loose es por si la API devuelve relleno sin relación. Se casa
    // contra el título original Y el español (una query en inglés solo
    // encontraba el original; una en español solo el name_es).
    return items.filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)
      || (it.name_es && matchesQueryLoose(query, it.name_es))))
  },

  async getMeta({ id, signal }) {
    const { kind, slug } = splitId(id)
    // kind null = formato no reconocido: caer a `doramas/{slug}` con un
    // slug arbitrario era un fetch garantizado-inútil.
    if (!slug || (kind !== 'movie' && kind !== 'dorama')) return null
    const base = rotator.working || HOSTS[0]
    const path = kind === 'movie' ? `peliculas/${slug}` : `doramas/${slug}`
    const html = cleanHtml(await fetchHtml(`${base}${path}`, signal, DESKTOP_HEADERS))
    if (!html) return null

    const rawTitle = decodeEntities(
      rscStr(html, 'name_es') || rscStr(html, 'name')
      || findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>')
      || findSingleMatch(html, 'og:title"\\s*content="([^"]+)"')
      || findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    )
    const title = rawTitle
      .replace(/<[^>]+>/g, '').replace(/\s*[|–-]\s*[^|–-]*$/, '')
      .replace(/^Ver\s+/i, '').replace(/\s*(?:online|sub\s*español|en MP4|dorama).*$/i, '')
      .trim() || slug.replace(/-/g, ' ')
    const poster = findSingleMatch(html, 'og:image"\\s*content="([^"]+)"')
      || findSingleMatch(html, '<img[^>]*class="[^"]*poster[^"]*"[^>]*src="([^"]*)"')
      || null
    const description = decodeEntities(rscStr(html, 'overview')
      || findSingleMatch(html, 'og:description"\\s*content="([^"]+)"') || '')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    const episodes = []
    const seen = new Set()
    if (kind !== 'movie') {
      // /capitulos/{slug}-{s}x{e} — el slug de serie puede llevar guiones.
      const escSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`href="(?:https?:\\/\\/doramasmp4\\.[a-z]+)?\\/capitulos\\/(${escSlug})-(\\d+)x(\\d+)"`, 'gi')
      let em
      while ((em = re.exec(html))) {
        const capSlug = `${em[1]}-${em[2]}x${em[3]}`
        if (seen.has(capSlug)) continue
        seen.add(capSlug)
        episodes.push({
          id: `doramasmp4:ep:${capSlug}`,
          name: `${em[2]}x${em[3]}`,
          season: parseInt(em[2], 10),
          episode: parseInt(em[3], 10),
          url: `${base}capitulos/${capSlug}`,
        })
      }
      // El SSR solo incrusta los ~8 últimos episodios — la lista completa
      // sale del mismo backend GraphQL que usa doramasflix (listSeasons +
      // listEpisodes por temporada), fusionado con lo parseado del HTML.
      try {
        const sData = await gql(
          `query ($slug: String!) { listSeasons(sort: NUMBER_ASC, filter: {serie_slug: $slug}) { season_number } }`,
          { slug }, signal)
        const seasonNums = [...new Set((sData?.listSeasons || []).map(s => s.season_number).filter(n => n != null))]
        if (seasonNums.length) {
          const epDatas = await Promise.all(seasonNums.slice(0, 20).map(sn => gql(
            `query ($slug: String!, $sn: Int!) { listEpisodes(sort: NUMBER_ASC, filter: {serie_slug: $slug, season_number: $sn}) { season_number episode_number } }`,
            { slug, sn }, signal)))
          for (const ed of epDatas) {
            for (const ep of ed?.listEpisodes || []) {
              const s = parseInt(ep.season_number, 10) || 1
              const e = parseInt(ep.episode_number, 10)
              if (!e) continue
              const capSlug = `${slug}-${s}x${e}`
              if (seen.has(capSlug)) continue
              seen.add(capSlug)
              episodes.push({
                id: `doramasmp4:ep:${capSlug}`,
                name: `${s}x${e}`,
                season: s,
                episode: e,
                url: `${base}capitulos/${capSlug}`,
              })
            }
          }
        }
      } catch { /* el SSR ya dio lo que tenía */ }
      episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }

    const isMovie = kind === 'movie'
    return {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA,
      name: title,
      title,
      poster,
      backdrop: poster,
      description,
      episodes,
      url: `${base}${path}`,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const { kind, slug } = splitId(id)
    const base = rotator.working || HOSTS[0]
    if (!slug) return []

    if (kind === 'movie') {
      // /peliculas/{slug} no lleva enlaces SSR (links_online:null) — se
      // piden al API GraphQL con el _id del objeto Movie del RSC.
      const html = await fetchHtml(`${base}peliculas/${slug}`, signal, DESKTOP_HEADERS)
      if (!html) return []
      const escSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // En la ficha el objeto Movie serializa "_id","name","slug" (en
      // /buscar y listados va "_id","slug","name" — dos órdenes reales).
      const movieId = html.match(new RegExp(`\\\\"_id\\\\":\\\\"([a-f0-9]{24})\\\\",\\\\"name\\\\":\\\\"(?:[^"\\\\]|\\\\.)*?\\\\",\\\\"slug\\\\":\\\\"${escSlug}\\\\"`))?.[1]
        || html.match(new RegExp(`\\\\"_id\\\\":\\\\"([a-f0-9]{24})\\\\",\\\\"slug\\\\":\\\\"${escSlug}\\\\"`))?.[1]
        || html.match(new RegExp(`\\\\"id\\\\":\\\\"([a-f0-9]{24})\\\\",\\\\"favoriteType\\\\":\\\\"MOVIE\\\\"`))?.[1]
      if (!movieId) return []
      const data = await gql(
        `query ($id: ID!) { getMovieLinks(id: $id, app: "${APP_ID}") { links_online { server lang link } } }`,
        { id: movieId }, signal)
      const links = data?.getMovieLinks?.links_online || []
      // Reuso del parser de LinksOnline: reconstruir el bloque escapado.
      const fake = links.map(l => `\\"server\\":\\"${l.server}\\",\\"lang\\":\\"${l.lang}\\",\\"link\\":\\"${l.link}\\"`).join(' ')
      return parseLinksOnline(fake)
    }

    if (kind === 'ep') {
      const html = await fetchHtml(`${base}capitulos/${slug}`, signal, DESKTOP_HEADERS)
      if (!html) return []
      return parseLinksOnline(html)
    }

    // dorama: getStreams a nivel serie no existe — los enlaces viven en
    // /capitulos/. La app pasa por getMeta → episodes → ep ids.
    return []
  },

  // Portada: grid "Últimos episodios" — EpisodeMin {slug:"{s}-{n}x{m}",
  // name, name_es, still_path, season_number, episode_number} en el RSC.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const { res } = await rotator.rotate(h => fetchHtml(h, signal, DESKTOP_HEADERS), r => !!r)
    const html = cleanHtml(res || '')
    if (!html) return []
    const items = []
    const seen = new Set()
    const re = /\\"_id\\":\\"[a-f0-9]+\\",\\"name\\":\\"((?:[^"\\]|\\.)*?)\\",\\"slug\\":\\"([a-z0-9-]+)-(\d+)x(\d+)\\"[\s\S]{0,600}?still_path\\":\\"([^"\\]*)\\"[\s\S]{0,400}?__typename\\":\\"EpisodeMin\\"/g
    let m
    while ((m = re.exec(html))) {
      const [, rawName, serieSlug, s, e, still] = m
      const capSlug = `${serieSlug}-${s}x${e}`
      if (seen.has(capSlug)) continue
      seen.add(capSlug)
      let name = rawName
      try { name = JSON.parse(`"${rawName}"`) } catch { /* texto plano */ }
      const title = name.replace(/\s+\d+x\d+\s*$/i, '').trim()
      items.push({
        id: `doramasmp4:ep:${capSlug}`,
        type: CONTENT_TYPES.DORAMA,
        name: title ? `${title} ${s}x${e}` : name,
        title,
        season: parseInt(s, 10),
        episode: parseInt(e, 10),
        poster: still ? `${TMDB_IMG}${still}` : null,
        url: `${(rotator.working || HOSTS[0])}capitulos/${capSlug}`,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
