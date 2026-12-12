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
import { fetchHtml, postJson, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl } from '../scraper.js'

const HOST = 'https://cinehdplus.stream/'
const PLAYER = 'https://playlatinsrc.co'

const VERSION_LANG = { castellano: 'ESP', latino: 'LAT', subtitulado: 'VOSE' }

function parseCards(html, typeFilter) {
  const items = []
  for (const m of findMultipleMatches(html, '<a[^>]*class="cv[^"]*"[^>]*href="(/(?:film|serie)/[^"]+)"[^>]*>([\\s\\S]*?)</a>')) {
    const itemUrl = absoluteUrl(m[1], HOST)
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
      poster: poster ? absoluteUrl(poster, HOST) : null,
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
  return data?.ok ? data : null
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
// corazón" → 60 tarjetas de ruido). Filtro local: se queda lo que comparte
// al menos la mitad de las palabras significativas (≥3 letras) de la query
// o la contiene/está contenido en ella.
function normTitleFilter(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/^(the|el|la|los|las|un|una|unos|unas|a|an)\s+/i, '')
    .replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
}

function matchesQueryLoose(query, title) {
  const q = normTitleFilter(query)
  const t = normTitleFilter(title)
  if (!q || !t) return false
  if (t.includes(q) || q.includes(t)) return true
  const qTok = new Set(q.split(' ').filter(w => w.length >= 3))
  const tTok = new Set(t.split(' ').filter(w => w.length >= 3))
  if (!qTok.size) return t.includes(q)
  let shared = 0
  for (const w of qTok) if (tTok.has(w)) shared++
  return shared / qTok.size >= 0.5
}

export const repelishd = {
  id: 'repelishd',
  name: 'CineHDPlus',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'repelishd-movies', name: 'CineHDPlus: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'repelishd-series', name: 'CineHDPlus: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'repelishd-movies' ? 'film' : id === 'repelishd-series' ? 'series' : null
    if (!path) return []
    const page = Math.floor(skip / 48) + 1
    const html = await fetchHtml(`${HOST}${path}${page > 1 ? `?page=${page}` : ''}`, signal)
    const type = id === 'repelishd-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, type).slice(page > 1 ? 0 : skip % 48, (page > 1 ? 0 : skip % 48) + top)
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^repelishd:/, '').split('?')[0]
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
      poster: poster ? absoluteUrl(poster, HOST) : null,
      backdrop: backdrop ? absoluteUrl(backdrop, HOST) : null,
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

  async getStreams({ id, signal }) {
    const full = id.replace(/^repelishd:/, '')
    const se = parseInt((full.match(/[?&]se=(\d+)/) || [])[1] || '0', 10)
    const ep = parseInt((full.match(/[?&]ep=(\d+)/) || [])[1] || '0', 10)
    const url = full.split('?')[0]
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
    const html = await fetchHtml(`${HOST}buscar?q=${encodeURIComponent(query)}`, signal)
    // Las tarjetas ya distinguen /film/ de /serie/ — filtrar por el tipo pedido.
    const cards = parseCards(html, type === CONTENT_TYPES.SERIES ? CONTENT_TYPES.SERIES : null)
    return cards.filter(it => matchesQueryLoose(query, it.title || it.name))
  },
}
