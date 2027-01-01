// Factoría para sitios de la red "Cuevana" con Next.js server-rendered —
// mismo codebase que cuevana3.eu con dominio/rutas distintos. Todo viaja en
// el payload __NEXT_DATA__ (sin ejecutar JS):
//
//   catalogo  /peliculas?page=N /series?page=N → pageProps.movies[] con
//             titles.name, releaseDate, url.slug ("movies/{id}/{slug}")
//   pelicula  {movieBase}/{slug} → pageProps.thisMovie.videos.{latino,
//             spanish,english,japanese}[] {cyberlocker,result,quality}
//   serie     {serieBase}/{slug} → pageProps.thisSerie.seasons[].episodes[]
//   streams   result = {playerHost}/player.php?h={token} — página intermedia
//             (10KB) con la URL real del hoster extraíble por regex
//
// Variantes de ruta soportadas:
//   'slug'    pelicula/{slug}  serie/{slug}  episodio/{name}-temporada-{s}-episodio-{e}
//   'idslug'  pelicula/{id}/{slug}  serie/{id}/{slug}
//             serie/{id}/{slug}/temporada/{s}/episodio/{e}
//   'ver'     ver-pelicula/{slug}  ver-serie/{slug}  episodio/{name}-temporada-{s}-episodio-{e}

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { matchesQueryLoose } from '../scraper.js'

const LANG_MAP = { latino: 'Lat', spanish: 'Esp', english: 'ENG', japanese: 'Jap' }

function nextDataOf(html) {
  const m = html?.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) return null
  try { return JSON.parse(m[1]).props?.pageProps || null } catch { return null }
}

function yearOf(dateStr) {
  const y = parseInt(String(dateStr || '').slice(0, 4), 10)
  return Number.isInteger(y) ? y : null
}

export function makeCuevanaNext({ id, name, displayName, host, playerHost, routeStyle, hasSearch = true, searchStyle = 'param', catalogs }) {
  const HOST = host
  const PLAYER = playerHost || `https://player.${host.replace(/^https?:\/\/(www\.)?/, '')}`

  // url.slug: "movies/{tmdb}/{slug}" o "series/{tmdb}/{slug}"
  function entryPath(entry) {
    const raw = entry?.url?.slug || ''
    const parts = raw.split('/')
    const slug = parts.pop() || entry?.slug?.name
    const numId = routeStyle === 'idslug' ? parts[parts.length - 1] : null
    return { slug, numId, isSerie: raw.startsWith('series/') }
  }

  const moviePath = (slug, numId) => routeStyle === 'ver'
    ? `/ver-pelicula/${slug}`
    : routeStyle === 'idslug' ? `/pelicula/${numId}/${slug}` : `/pelicula/${slug}`

  const seriePath = (slug, numId) => routeStyle === 'ver'
    ? `/ver-serie/${slug}`
    : routeStyle === 'idslug' ? `/serie/${numId}/${slug}` : `/serie/${slug}`

  const epPath = (slug, numId, s, e) => routeStyle === 'idslug'
    ? `/serie/${numId}/${slug}/temporada/${s}/episodio/${e}`
    : `/episodio/${slug}-temporada-${s}-episodio-${e}`

  const itemId = (kind, slug, numId) =>
    routeStyle === 'idslug' ? `${id}:${kind}:${numId}~${slug}` : `${id}:${kind}:${slug}`

  function entryToItem(entry, forceSerie) {
    const { slug, numId, isSerie } = entryPath(entry)
    if (!slug || !entry?.titles?.name) return null
    const serie = forceSerie ?? isSerie
    const path = serie ? seriePath(slug, numId) : moviePath(slug, numId)
    return {
      id: itemId(serie ? 'serie' : 'movie', slug, numId),
      url: `${HOST}${path}#tmdb-${entry.TMDbId || ''}`,
      type: serie ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: entry.titles.name,
      title: entry.titles.name,
      year: yearOf(entry.releaseDate),
      poster: entry.images?.poster || null,
      pluginId: 'plurtasko',
    }
  }

  async function resolvePlayerToken(playerUrl, signal) {
    const html = await fetchHtml(playerUrl, signal, { referer: `${HOST}/` })
    if (!html) return null
    const m = html.match(/https?:\/\/(?:[a-z0-9-]+\.)*(?:voe\.sx|voesx|doodstream|dood\.|dsvplay|ds2play|streamwish|swish|filemoon|byse|mixdrop|vidhide|upstream|luluvdo|hexupload|vidmoly|userload|embedrise|ultrastream|vidara)[^"'\s\\<>]*/i)
    if (m) return m[0]
    // Fallback: solo URLs en atributos src/href — un match libre de /e|v|d|f/
    // en el body capturaba endpoints de analytics/ads como si fueran embeds.
    for (const am of html.matchAll(/(?:src|href|data-src)=["'](https?:\/\/[^"']+)/gi)) {
      const u = am[1]
      if (/\.[a-z]{2,}\/(?:e|embed|v|d|f)\/[a-z0-9]{5,}/i.test(u)
        && !/player\.|google|fonts|cloudflare|yandex|adme|facebook|twitter|analytics/i.test(u)) return u
    }
    return null
  }

  async function videosToStreams(videos, signal) {
    if (!videos || typeof videos !== 'object') return []
    const jobs = []
    for (const [langKey, entries] of Object.entries(videos)) {
      if (!Array.isArray(entries) || !entries.length) continue
      const lang = LANG_MAP[langKey] || langKey
      for (const entry of entries.slice(0, 4)) {
        if (!entry?.result) continue
        jobs.push({ lang, entry })
      }
    }
    const resolved = await Promise.all(jobs.map(async ({ lang, entry }) => {
      const hosterUrl = await resolvePlayerToken(entry.result, signal)
      if (!hosterUrl) return null
      return {
        name: `${entry.cyberlocker || 'server'} (${lang})`,
        url: hosterUrl,
        streamType: 'embed',
        server: entry.cyberlocker || displayName,
        lang,
        quality: entry.quality || null,
        pluginName: displayName,
        pluginId: 'plurtasko',
      }
    }))
    return resolved.filter(Boolean)
  }

  function splitId(raw, kind) {
    // "id~slug" (idslug) o "slug" (resto)
    const m = String(raw).match(new RegExp(`^${id}:${kind}:([a-z0-9-_~]+)$`))
    if (!m) return null
    const [a, b] = m[1].split('~')
    return routeStyle === 'idslug' ? { numId: a, slug: b } : { slug: a }
  }

  return {
    id,
    name,
    defaultLang: 'ESP',
    types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
    host: HOST,
    catalogs: catalogs || [
      { id: `${id}-movies`, name: `${name}: Películas`, type: CONTENT_TYPES.MOVIE },
      { id: `${id}-series`, name: `${name}: Series`, type: CONTENT_TYPES.SERIES },
    ],

    extractId(url) {
      const m = String(url || '').match(/#tmdb-(\d+)/)
      return m ? parseInt(m[1], 10) : null
    },

    async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
      const perPage = 24
      const page = Math.floor(skip / perPage) + 1
      const base = catId === `${id}-series` ? '/series' : '/peliculas'
      const html = await fetchHtml(`${HOST}${base}?page=${page}`, signal)
      const pp = nextDataOf(html)
      if (!pp) return []
      const arr = pp.movies || pp.series || pp.results || []
      const isSerie = catId === `${id}-series`
      const items = arr.map(e => entryToItem(e, isSerie)).filter(Boolean)
      return items.slice(skip % perPage, skip % perPage + top)
    },

    async search({ query, type, signal }) {
      if (!hasSearch) return []
      if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES) return []
      // Dos variantes de ruta vistas en la red: /search?q={q} (cuevana-3.mx)
      // y /search/{q} path-segment (areshd — su /search?q= da 404).
      const html = await fetchHtml(
        searchStyle === 'path'
          ? `${HOST}/search/${encodeURIComponent(query)}`
          : `${HOST}/search?q=${encodeURIComponent(query)}`,
        signal)
      const pp = nextDataOf(html)
      if (!pp) return []
      const items = []
      // pp.series existe en el payload de algunos despliegues — mirarlo
      // también: una búsqueda de serie solo por pp.movies devolvía [].
      for (const entry of [...(pp.movies || []), ...(pp.series || [])]) {
        const it = entryToItem(entry)
        if (!it) continue
        if (!matchesQueryLoose(query, it.name) && !matchesQueryLoose(query, it.title)) continue
        if (type === CONTENT_TYPES.MOVIE && it.type !== CONTENT_TYPES.MOVIE) continue
        if (type === CONTENT_TYPES.SERIES && it.type !== CONTENT_TYPES.SERIES) continue
        items.push(it)
      }
      return items
    },

    async getMeta({ id: rawId, signal }) {
      const raw = String(rawId)
      const serie = splitId(raw, 'serie')
      if (serie) {
        const html = await fetchHtml(`${HOST}${seriePath(serie.slug, serie.numId)}`, signal)
        const s = nextDataOf(html)?.thisSerie
        if (!s) return null
        const episodes = []
        for (const season of s.seasons || []) {
          if (!season.number || season.number < 1) continue
          for (const ep of season.episodes || []) {
            if (!ep?.number) continue
            episodes.push({
              id: `${id}:ep:${serie.numId ? serie.numId + '~' : ''}${serie.slug}:${season.number}:${ep.number}`,
              name: ep.title || `Episodio ${ep.number}`,
              season: season.number,
              episode: ep.number,
            })
          }
        }
        return {
          id: rawId,
          type: CONTENT_TYPES.SERIES,
          name: s.titles?.name || serie.slug,
          title: s.titles?.name || serie.slug,
          poster: s.images?.poster || null,
          backdrop: s.images?.backdrop || s.images?.poster || null,
          description: s.overview || '',
          year: yearOf(s.releaseDate),
          episodes,
          pluginId: 'plurtasko',
        }
      }
      const movie = splitId(raw, 'movie')
      if (movie) {
        const html = await fetchHtml(`${HOST}${moviePath(movie.slug, movie.numId)}`, signal)
        const m = nextDataOf(html)?.thisMovie
        if (!m) return null
        return {
          id: rawId,
          type: CONTENT_TYPES.MOVIE,
          name: m.titles?.name || movie.slug,
          title: m.titles?.name || movie.slug,
          poster: m.images?.poster || null,
          backdrop: m.images?.backdrop || m.images?.poster || null,
          description: m.overview || '',
          year: yearOf(m.releaseDate),
          episodes: [],
          pluginId: 'plurtasko',
        }
      }
      return null
    },

    async getStreams({ id: rawId, signal }) {
      const raw = String(rawId)
      // "ep:{numId}~{slug}:{s}:{e}" (idslug) o "ep:{slug}:{s}:{e}" (resto)
      const epM = raw.match(new RegExp(`^${id}:ep:([a-z0-9_~-]+):(\\d+):(\\d+)$`))
      if (epM) {
        const e = epM[3]
        const s = epM[2]
        const [numId, slug] = routeStyle === 'idslug' ? epM[1].split('~') : [null, epM[1]]
        const html = await fetchHtml(`${HOST}${epPath(slug, numId, s, e)}`, signal)
        const pp = nextDataOf(html)
        if (!pp?.episode?.videos) return []
        return videosToStreams(pp.episode.videos, signal)
      }
      const movie = splitId(raw, 'movie')
      if (movie) {
        const html = await fetchHtml(`${HOST}${moviePath(movie.slug, movie.numId)}`, signal)
        const pp = nextDataOf(html)
        if (!pp?.thisMovie?.videos) return []
        return videosToStreams(pp.thisMovie.videos, signal)
      }
      return []
    },
  }
}
