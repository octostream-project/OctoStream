// FlizzMovies channel - películas en español (Castellano, Latino, Vose)
// Estructura: /pelicula/slug, streams vía POST ajax=1&idF=ID → JSON {link}

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://flizzmovies.org/'

export const flizzmovies = {
  id: 'flizzmovies',
  name: 'FlizzMovies',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'flizzmovies-movies', name: 'FlizzMovies: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    if (id !== 'flizzmovies-movies') return []
    const perPage = 28
    const page = Math.floor(skip / perPage) + 1
    const url = page > 1 ? `${HOST}peliculas/page/${page}` : `${HOST}peliculas`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    // Cards: <a href="URL"><img data-src="POSTER"></a> ... <h3>TITLE</h3>
    const matches = findMultipleMatches(html, 'href="((?:https?:)?//(?:www\\.)?flizzmovies\\.org/pelicula/[^"]+|/pelicula/[^"]+)"')
    const seen = new Set()
    for (const m of matches) {
      const itemUrl = absoluteUrl(m[1].startsWith('//') ? 'https:' + m[1] : m[1], HOST)
      if (seen.has(itemUrl)) continue
      seen.add(itemUrl)

      // Find poster near the link
      const thumbMatch = findSingleMatch(html, `href="${itemUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[\\s\\S]{0,300}?data-src="([^"]+)"`)
                   || findSingleMatch(html, `href="${itemUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[\\s\\S]{0,300}?src="([^"]+)"`)
      const poster = thumbMatch ? absoluteUrl(thumbMatch, HOST) : null

      // Title from slug (guiones y guiones bajos = espacios)
      const slug = itemUrl.split('/pelicula/')[1].replace(/[-_]/g, ' ')
      const title = decodeEntities(slug.trim())

      items.push({
        id: `flizzmovies:${itemUrl}`,
        type: CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(skip % perPage, skip % perPage + top)
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^flizzmovies:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    const title = findSingleMatch(html, '<h1[^>]*>(.*?)</h1>') || findSingleMatch(html, '<title>(.*?)</title>') || ''
    const cleanTitle = decodeEntities(title.replace(/\s*[|·].*$/, '').replace(/\s*Sub.*$/i, '').trim())
    const poster = findSingleMatch(html, '<img[^>]*data-src="([^"]*image\\.tmdb[^"]*)"')
                   || findSingleMatch(html, '<img[^>]*src="([^"]*image\\.tmdb[^"]*)"')
    const description = findSingleMatch(html, '<p[^>]*>(.*?)</p>') || ''
    // El primer \d{4} del documento puede ser de un menú/script — preferir
    // un campo de año marcado y acotar a rangos plausibles tras el h1.
    const h1 = html.search(/<h1/i)
    const year = findSingleMatch(html, 'class="[^"]*(?:year|fecha|date)[^"]*"[^>]*>\\s*(1[89]\\d{2}|20\\d{2})')
      || findSingleMatch(h1 >= 0 ? html.slice(h1, h1 + 3000) : html, '(1[89]\\d{2}|20\\d{2})')

    return {
      id,
      type: CONTENT_TYPES.MOVIE,
      name: cleanTitle,
      title: cleanTitle,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      description: decodeEntities(description) || '',
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^flizzmovies:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const streams = []
    // Find server options — attrs por nombre (el orden data-id→type→
    // lang→num→server era frágil: cualquier reordenamiento mataba todo).
    const serverMatches = findMultipleMatches(html, '<a[^>]*data-type="Reproductor"[^>]*>')
    const seen = new Set()
    const jobs = []
    for (const m of serverMatches) {
      const tag = m[0]
      const dataId = findSingleMatch(tag, 'data-id="(\\d+)"')
      const lang = findSingleMatch(tag, 'data-lang="([^"]+)"')
      const serverName = findSingleMatch(tag, 'data-server="([^"]+)"').toLowerCase().trim()
      if (!dataId || seen.has(dataId)) continue
      seen.add(dataId)

      // Skip download-only servers
      if (/multiup|abyss|krakenfiles|rpmvid/.test(serverName)) continue
      jobs.push({ dataId, lang, serverName })
    }

    // Un POST por opción, en paralelo — la cadena secuencial costaba
    // ~1s × servidor dentro del presupuesto del canal.
    const resps = await Promise.all(jobs.map(j =>
      postHtml(url, `ajax=1&idF=${j.dataId}`, signal, {
        'Referer': url,
        'X-Requested-With': 'XMLHttpRequest',
      }).catch(() => '')
    ))
    for (let i = 0; i < jobs.length; i++) {
      const { lang, serverName } = jobs[i]
      try {
        const resp = resps[i]
        if (!resp) continue

        let link = findSingleMatch(resp, '"link":"(.*?)"')
        if (!link) continue
        link = link.replace(/\\\//g, '/')
        if (!link || /\.esplay\./.test(link)) continue

        const server = this._detectServer(link) || serverName
        if (server) {
          let langLabel = ''
          if (/castellano|esp/i.test(lang)) langLabel = 'Esp'
          else if (/latino|lat/i.test(lang)) langLabel = 'Lat'
          else if (/sub|vose/i.test(lang)) langLabel = 'Vose'

          streams.push({
            name: `${server}${langLabel ? ` (${langLabel})` : ''}`,
            url: link,
            streamType: normalizeServer(server),
            quality: '',
            server,
            lang: langLabel,
            pluginName: 'FlizzMovies',
            pluginId: 'plurtasko',
          })
        }
      } catch { /* ignorado */ }
    }

    return streams
  },

  _detectServer(url) {
    const u = url.toLowerCase()
    if (/voe|voex/.test(u)) return 'voe'
    if (/streamwish|streamsss|wish|sbspeed|sbplay|watchsb|lvturbo/.test(u)) return 'streamwish'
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
    if (/turbovid|turboviplay/.test(u)) return 'turbovid'
    if (/vidara/.test(u)) return 'vidara'
    if (/byse/.test(u)) return 'byse'
    if (/fastream/.test(u)) return 'fastream'
    if (/\.mp4|\.mkv|\.m3u8/.test(u)) return 'directo'
    return ''
  },

  async search({ query, type, signal }) {
    // Solo películas: rechaza tipos explícitos distintos, pero permite llamadas
    // sin type (el agregador busca en todos los canales sin filtrar)
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    // FlizzMovies search: POST AJAX to home page with {s: query}
    const html = await postHtml(`${HOST}`, `s=${encodeURIComponent(query)}`, signal, {
      'Referer': HOST,
      'X-Requested-With': 'XMLHttpRequest',
    })
    if (!html) return []

    const items = []
    const matches = findMultipleMatches(html, 'href="((?:https?:)?//(?:www\\.)?flizzmovies\\.org/pelicula/[^"]+|/pelicula/[^"]+)"')
    const seen = new Set()
    for (const m of matches) {
      const itemUrl = absoluteUrl(m[1].startsWith('//') ? 'https:' + m[1] : m[1], HOST)
      if (seen.has(itemUrl)) continue
      seen.add(itemUrl)
      // Find title near the link
      const titleMatch = findSingleMatch(html, `href="${itemUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[\\s\\S]{0,200}?<h[1-6][^>]*>(.*?)</h`)
      const slug = itemUrl.split('/pelicula/')[1].replace(/[-_]/g, ' ')
      const title = titleMatch ? decodeEntities(titleMatch.trim()) : decodeEntities(slug)
      items.push({
        id: `flizzmovies:${itemUrl}`,
        type: CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: null,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
