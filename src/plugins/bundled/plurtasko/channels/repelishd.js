// RepelisHD channel — el sitio migró de CineHDPlus DLE a una app Next.js
// (cinehdplus.stream; cinehdplus.surf redirige 301). Estructura verificada:
//   tarjetas : <a class="cv" href="/film|serie/NNN-ver-slug-online" title="X">
//              <img src="…"> — mismo markup en catálogo (/film, /series,
//              /explorar?page=N) y búsqueda (/buscar?q=)
//   ficha    : "embedUrl":"playlatinsrc.co/movie|serial/<imdb>" (también en
//              el iframe del player con ?lang=), "versioni":["latino",…],
//              poster chh-loc>img, backdrop "sfondo", año b-nudo>YYYY
//   player   : playlatinsrc.co/movie|serial/<imdb> → token:"<b64>.<sig>"
//              POST /api/embed-links {type:'movie'|'tv', id, token} →
//              movie: sources[{name,url,version:latino|castellano|subtitulado}]
//              tv:    tv.seasons[].episodes[]{episode_number,title,sources[]}

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postJson, decodeEntities, absoluteUrl, makeHostRotator, makeHtmlFetcher } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'

// El dominio rota: .stream quedó obsoleto, .org/.work confirmados (dic/2026).
const HOSTS = [
  'https://cinehdplus.org/',
  'https://cinehdplus.work/',
  'https://cinehdplus.stream/',
]
const rotator = makeHostRotator(HOSTS, 'octostream_host_repelishd')
const fetchHost = makeHtmlFetcher(rotator, fetchHtml)
// Un id persistido lleva el host que estaba vivo al listarlo — si rotó,
// re-escribir el origen al host vivo actual antes de fetchear.
const toLiveHost = (url) => String(url || '').replace(
  /^https?:\/\/[^/]+/, rotator.working.replace(/\/+$/, ''))
const PLAYER = 'https://playlatinsrc.co'

const VERSION_LANG = { castellano: 'ESP', latino: 'LAT', subtitulado: 'VOSE' }

function parseCards(html, typeFilter, host = rotator.working) {
  const items = []
  for (const m of findMultipleMatches(html, '<a[^>]*class="cv[^"]*"[^>]*href="(/(?:film|serie)/[^"]+)"[^>]*>([\\s\\S]*?)</a>')) {
    const itemUrl = absoluteUrl(m[1], host)
    const inner = m[2]
    const tag = m[0].slice(0, m[0].indexOf('>'))
    const title = decodeEntities(
      findSingleMatch(tag, 'title="([^"]+)"') ||
      findSingleMatch(inner, 'alt="([^"]+)"')).trim()
    if (!itemUrl || !title) continue
    const type = itemUrl.includes('/serie/') ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    if (typeFilter && type !== typeFilter) continue
    const poster = findSingleMatch(inner, '(?:data-src|src)="([^"]+\\.(?:webp|jpe?g|png)[^"]*)"')
    const year = findSingleMatch(itemUrl, 'ver-[^/]*?-(\\d{4})-online')
    items.push({
      id: `repelishd:${itemUrl}`,
      type,
      name: title,
      title,
      year: year ? parseInt(year, 10) : null,
      poster: poster ? absoluteUrl(poster, host) : null,
      url: itemUrl,
      pluginId: 'plurtasko',
    })
  }
  const seen = new Set()
  return items.filter(it => (seen.has(it.url) ? false : seen.add(it.url)))
}

function pageIds(html) {
  // "embedUrl":"https://playlatinsrc.co/movie|serial/ttNNN" — aparece tanto
  // literal como escapado (\") dentro del payload RSC de Next.js.
  const m = html.match(/playlatinsrc\.co\\?\/(movie|serial)\\?\/(tt\d+)/)
  return {
    imdb: m ? m[2] : null,
    isSerial: m ? m[1] === 'serial' : /b-serie/.test(html),
    isMovie: m ? m[1] === 'movie' : /b-film/.test(html),
  }
}

async function playerApi(kind, imdb, signal) {
  const page = await fetchHtml(`${PLAYER}/${kind === 'tv' ? 'serial' : 'movie'}/${imdb}`, signal)
  const token = findSingleMatch(page, 'token:\\s*"([^"]+)"')
  if (!token) return null
  const data = await postJson(`${PLAYER}/api/embed-links`, { type: kind, id: imdb, token }, signal,
    { Referer: `${PLAYER}/${kind === 'tv' ? 'serial' : 'movie'}/${imdb}` })
  // La API a veces responde sin flag `ok` pero con payload válido — aceptar
  // cualquier respuesta que traiga sources/tv; solo null si está vacía.
  return data && (data.sources?.length || data.tv) ? data : null
}

function sourcesToStreams(sources, lang, pluginName) {
  const streams = []
  const seen = new Set()
  for (const s of sources || []) {
    const url = String(s.url || '')
    if (!/^https?:/i.test(url) || seen.has(url)) continue
    seen.add(url)
    const sLang = VERSION_LANG[(s.version || lang || '').toLowerCase()] || ''
    const server = detectServerFromUrl(url) !== 'embed'
      ? detectServerFromUrl(url)
      : (s.name || 'embed').split('.')[0].toLowerCase()
    streams.push({
      name: `${server}${sLang ? ` (${sLang})` : ''}`,
      lang: sLang,
      url,
      streamType: normalizeServer(server),
      quality: '',
      server,
      pluginName,
      pluginId: 'plurtasko',
    })
  }
  return streams
}


// La búsqueda del sitio es OR por palabra: una query multi-palabra devuelve
// todo lo que comparta UNA sola palabra ("aterrizaje de emergencia en tu

export const repelishd = {
  id: 'repelishd',
  name: 'CineHDPlus',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOSTS[0],

  extractId(url) {
    const m = String(url || '').match(/\/(?:serie|film)\/(\d+)-/)
    return m ? parseInt(m[1], 10) : null
  },

  catalogs: [
    { id: 'repelishd-movies', name: 'CineHDPlus: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'repelishd-series', name: 'CineHDPlus: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'repelishd-movies' ? 'film' : id === 'repelishd-series' ? 'series' : null
    if (!path) return []
    const page = Math.floor(skip / 48) + 1
    const { html, host } = await fetchHost(`${path}${page > 1 ? `?page=${page}` : ''}`, signal)
    const type = id === 'repelishd-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, type, host).slice(skip % 48, skip % 48 + top)
  },

  async getMeta({ id, signal }) {
    const url = toLiveHost(id.replace(/^repelishd:/, '').split('?')[0])
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const { imdb, isSerial } = pageIds(html)
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([^<]+)<span') ||
      findSingleMatch(html, '<meta[^>]*property="og:title"[^>]*content="([^"]+)"') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/^Ver\s+/i, '').replace(/\s*\(\d{4}\)\s*(online.*)?$/i, '')
      .replace(/\s*[-–]\s*CineHDPlus.*$/i, '').trim()
    const poster = findSingleMatch(html, 'chh-loc"><img[^>]*src="([^"]+)"') ||
      findSingleMatch(html, '<meta[^>]*property="og:image"[^>]*content="([^"]+)"')
    const backdrop = findSingleMatch(html, 'sfondo.{0,6}(https?:[^"\\\\]{10,})')
    const description = decodeEntities(
      findSingleMatch(html, '<meta[^>]*name="description"[^>]*content="([^"]+)"') || '')
      .replace(/^Ver\s+\S+\s*(\(\d{4}\))?\s*online gratis[^:]*:\s*/i, '')
    const year = findSingleMatch(html, 'b-nudo">\\s*(\\d{4})') || findSingleMatch(url, 'ver-[^/]*?-(\\d{4})-online')

    const meta = {
      id,
      type: isSerial ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? absoluteUrl(poster, rotator.working) : null,
      backdrop: backdrop ? absoluteUrl(backdrop, rotator.working) : null,
      description,
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }

    if (isSerial && imdb) {
      const data = await playerApi('tv', imdb, signal)
      const episodes = []
      for (const season of data?.tv?.seasons || []) {
        for (const ep of season.episodes || []) {
          if (!(ep.sources || []).length) continue
          episodes.push({
            id: `repelishd:${url}?se=${season.season_number}&ep=${ep.episode_number}`,
            name: ep.title || `Episodio ${ep.episode_number}`,
            season: season.season_number,
            episode: ep.episode_number,
            url: `${url}?se=${season.season_number}&ep=${ep.episode_number}`,
          })
        }
      }
      meta.episodes = episodes
      meta.lang = VERSION_LANG[(data?.tv?.version || '').toLowerCase()] || ''
    }
    return meta
  },

  async getStreams({ id, season, episode, signal }) {
    const full = id.replace(/^repelishd:/, '')
    // Un id serial sin ?se&ep defaulteaba a S0E0 → find() vacío. Cuando el
    // id es la ficha (path TMDB), season/episode llegan como parámetros —
    // sin honrarlos se servían siempre los streams de S1E1.
    const se = parseInt((full.match(/[?&]se=(\d+)/) || [])[1] || season || '1', 10)
    const ep = parseInt((full.match(/[?&]ep=(\d+)/) || [])[1] || episode || '1', 10)
    const url = toLiveHost(full.split('?')[0])
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const { imdb, isSerial } = pageIds(html)
    if (!imdb) return []

    if (isSerial) {
      const data = await playerApi('tv', imdb, signal)
      const season = (data?.tv?.seasons || []).find(s => s.season_number === se)
      const episode = (season?.episodes || []).find(e => e.episode_number === ep)
      return sourcesToStreams(episode?.sources, data?.tv?.version, 'CineHDPlus')
    }
    const data = await playerApi('movie', imdb, signal)
    return sourcesToStreams(data?.sources, '', 'CineHDPlus')
  },

  async search({ query, type, signal }) {
    const { html, host } = await fetchHost(`buscar?q=${encodeURIComponent(query)}`, signal)
    // Las tarjetas ya distinguen /film/ de /serie/ — filtrar por el tipo pedido.
    const cards = parseCards(html, type || null, host)
    return cards.filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },
}
