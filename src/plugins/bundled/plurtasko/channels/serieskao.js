// SeriesKao channel - ported from Plurtasko's serieskao.py
// Provides series in Spanish (Latino, Castellano, Vose)
// Uses streamwish, filemoon, vidhide, voe, fastream servers
// NOTA (auditoría dic/2026): las fichas de episodio no llevan player en el
// HTML del sitio — solo las películas exponen server-btn data-url="/vidurl/"
// (embed69). Las series listan episodios pero sin streams disponibles.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectType, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://serieskao.top/'

export const serieskao = {
  id: 'serieskao',
  name: 'SeriesKao',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'serieskao-series', name: 'SeriesKao: Series', type: CONTENT_TYPES.SERIES },
    { id: 'serieskao-movies', name: 'SeriesKao: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    let base
    if (id === 'serieskao-series') base = `${HOST}series`
    else if (id === 'serieskao-movies') base = `${HOST}peliculas`
    else return []

    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const url = page > 1 ? `${base}?page=${page}` : base

    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    const matches = findMultipleMatches(html, '<article[^>]*class="[^"]*card[^"]*"[^>]*>(.*?)</article>')
    for (const m of matches) {
      const block = m[1]
      const itemUrl = absoluteUrl(findSingleMatch(block, '<a[^>]*href="([^"]+)"'), HOST)
      if (!itemUrl.includes('/serie/') && !itemUrl.includes('/pelicula/')) continue
      // Cross-links del tema: una promo de /serie/ en el listado de
      // películas no debe entrar en el catálogo de movies (ni al revés).
      const wantSeries = id === 'serieskao-series'
      if (itemUrl.includes('/serie/') !== wantSeries) continue
      const poster = findSingleMatch(block, '<img[^>]*src="([^"]+)"')
      const title = decodeEntities(findSingleMatch(block, '<img[^>]*alt="([^"]+)"').trim())
      if (!itemUrl || !title) continue

      const itemType = detectType(itemUrl)
      items.push({
        id: `serieskao:${itemUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: absoluteUrl(poster, HOST),
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(skip % perPage, skip % perPage + top)
  },

  async getMeta({ id , signal }) {
    const url = id.replace(/^serieskao:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    const title = findSingleMatch(html, '<h1[^>]*>(.*?)</h1>') || ''
    const poster = findSingleMatch(html, '<img[^>]*class="[^"]*poster[^"]*"[^>]*src="([^"]*)"')
    const description = findSingleMatch(html, '<p[^>]*>(.*?)</p>') || ''
    // Año anclado al bloque del h1 — un (\d{4}) sobre todo el documento
    // captura el primer número de 4 cifras (menús, ids, timestamps).
    const h1m = html.search(/<h1[\s>]/)
    const yearScope = h1m >= 0 ? html.slice(h1m, h1m + 3000) : ''
    const year = findSingleMatch(title, '(\\d{4})') || findSingleMatch(yearScope, '(\\d{4})')

    const isSeries = url.includes('/serie/')
    const meta = {
      id,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: decodeEntities(title.replace(/\s*\|.*$/, '').trim()),
      title: decodeEntities(title.replace(/\s*\|.*$/, '').trim()),
      poster: poster ? absoluteUrl(poster, HOST) : null,
      description: decodeEntities(description) || '',
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }

    if (isSeries) {
      meta.episodes = await this._getEpisodes(url, html, signal)
    }
    return meta
  },

  async _getEpisodes(url, html, signal) {
    html = html || await fetchHtml(url, signal)
    const episodes = []
    const seen = new Set()
    const addEpisode = (rawUrl, season, episode) => {
      const epUrl = absoluteUrl(rawUrl, HOST)
      const key = `${season}x${episode}`
      if (!epUrl || seen.has(key)) return
      seen.add(key)
      episodes.push({
        id: `serieskao:${epUrl}`,
        name: `S${season}E${episode}`,
        season,
        episode,
        url: epUrl,
      })
    }
    // Engine repelis28/torotaku (migración del sitio): anchors
    // /serie/{slug}#s{S}-e{E}; players vía /api/episodio/serie/{slug}/{S}/{E}.
    for (const m of findMultipleMatches(html, 'href=["\']([^"\']*#s(\\d+)-e(\\d+))["\']')) {
      const s = parseInt(m[2], 10)
      const e = parseInt(m[3], 10)
      const key = `${s}x${e}`
      if (!s || !e || seen.has(key)) continue
      // Acotar a esta ficha: anchors #s-e del sidebar son de otra serie y
      // con `url` fija se atribuían aquí (colisión de SxE con ajenos).
      if (absoluteUrl(m[1], HOST).split('#')[0].replace(/\/+$/, '') !== url.split('#')[0].replace(/\/+$/, '')) continue
      seen.add(key)
      episodes.push({ id: `serieskao:${url}#s${s}-e${e}`, name: `S${s}E${e}`, season: s, episode: e, url })
    }
    for (const m of findMultipleMatches(html, 'href=["\']([^"\']*/temporada/(\\d+)/capitulo/(\\d+)[^"\']*)["\']')) {
      addEpisode(m[1], parseInt(m[2], 10), parseInt(m[3], 10))
    }
    // Compatibilidad con el formato antiguo 1x1 mostrado en el texto.
    // Filtro de href: un NxM tras cualquier anchor (relacionados, footer)
    // generaba episodios fantasma de otras series.
    if (episodes.length === 0) {
      for (const m of findMultipleMatches(html, 'href=["\']([^"\']+)["\'][^>]*>[\\s\\S]*?(\\d+)x(\\d+)')) {
        if (!/temporada|capitulo|episodio|episode|ver-/i.test(m[1])) continue
        addEpisode(m[1], parseInt(m[2], 10), parseInt(m[3], 10))
      }
    }
    return episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
  },

  async getStreams({ id , signal }) {
    const raw = id.replace(/^serieskao:/, '')
    // Episodio engine repelis28: id "…/serie/{slug}#s{S}-e{E}" →
    // /api/episodio/serie/{slug}/{S}/{E} → {html} con data-url /vidurl/.
    const epM = raw.match(/^(.*?)#s(\d+)-e(\d+)$/)
    if (epM) {
      const slug = (epM[1].match(/\/([^/?#]+)\/?$/) || [])[1]
      if (!slug) return []
      const streams = []
      try {
        const res = await fetchHtml(`${HOST}api/episodio/serie/${slug}/${epM[2]}/${epM[3]}`, signal)
        const epHtml = JSON.parse(res)?.html || ''
        for (const m of findMultipleMatches(epHtml, '(?:data-url|src)=["\']([^"\'\\s]*\\/vidurl\\/[^"\'\\s]+)["\']')) {
          const u = absoluteUrl(m[1], HOST)
          if (!u || streams.some(s => s.url === u)) continue
          streams.push({
            name: 'Embed69 [SeriesKao]',
            url: u,
            streamType: 'embed',
            quality: '',
            server: 'embed69',
            pluginName: 'SeriesKao',
            pluginId: 'plurtasko',
          })
        }
      } catch { /* api caída */ }
      return streams
    }
    // Ficha de serie sin #s-e: player precargado del show (episodio
    // ambiguo) — fallar para que la ruta por meta resuelva la SxE pedida.
    // Una URL /temporada/N/capitulo/M SI es pagina de episodio
    // (inequivoca): se fetcheada — el guard solo rechaza fichas
    // de serie ambiguas (player precargado sin SxE).
    if (/\/(serie|anime)\//i.test(raw) && !/\/temporada\//i.test(raw)) return []
    const url = raw
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const streams = []

    // Find player iframe
    let embedUrl = findSingleMatch(html, '<iframe[^>]*id="player-iframe"[^>]*src="(.*?)"')
    if (!embedUrl) embedUrl = findSingleMatch(html, '<iframe[^>]*src="(.*?)"')
    // Sin iframe: los "server-btn" del player cargan data-url="/vidurl/ttXXX/"
    // (embed69) al hacer click — extraerlos directo (caso común en películas).
    const btns = []
    if (!embedUrl) {
      // TODOS los server-btn vidurl — el primero puede ser un server
      // muerto/trailer; pelisgratishd ya itera todos los embeds.
      for (const bm of findMultipleMatches(html, 'server-btn[^>]*data-url="([^"]+)"')) btns.push(bm[1])
      if (!btns.length) {
        for (const bm of findMultipleMatches(html, 'data-url="([^"]*vidurl[^"]*)"')) btns.push(bm[1])
      }
      embedUrl = btns.shift() || ''
    }
    if (!embedUrl) return []

    embedUrl = absoluteUrl(embedUrl, HOST)
    if (!embedUrl || /youtube\.com\/embed|trailer/i.test(embedUrl)) return []

    // If it's embed69, pass it to the resolver
    if (/embed69\.|vidurl\//.test(embedUrl)) {
      const emit = (u) => {
        const abs = absoluteUrl(u, HOST)
        if (!abs || /youtube\.com\/embed|trailer/i.test(abs)) return
        if (!/embed69\.|vidurl\//.test(abs)) return
        if (streams.some(s => s.url === abs)) return
        streams.push({
          name: 'Embed69 [SeriesKao]',
          url: abs,
          streamType: 'embed',
          quality: '',
          server: 'embed69',
          pluginName: 'SeriesKao',
          pluginId: 'plurtasko',
        })
      }
      emit(embedUrl)
      for (const b of btns) emit(b) // el resto de server-btn como embeds
      return streams
    }

    // Fetch the embed page
    const embedHtml = await fetchHtml(embedUrl, signal)
    if (!embedHtml) return []

    // Extract go_to_player links
    const goToMatches = findMultipleMatches(embedHtml, 'onclick="go_to_player.*?\'(.*?)\'')
    for (const m of goToMatches) {
      let link = m[1]
      if (!link || link === '#') continue
      // Try base64 decode
      try {
        const decoded = atob(link)
        if (decoded.startsWith('http')) link = decoded
      } catch { /* ignorado */ }

      if (/1fichier\.|short\.|plustream\.|player-cdn\.|embedsito|disable|xupalace|uploadfox/i.test(link)) continue

      const server = this._detectServer(link)
      if (server) {
        streams.push({
          name: `${server} (?)`,
          url: link,
          streamType: normalizeServer(server),
          quality: '',
          server,
          pluginName: 'SeriesKao',
          pluginId: 'plurtasko',
        })
      }
    }

    // Extract dataLink JSON - has video_language and sortedEmbeds
    const dataLink = findSingleMatch(embedHtml, 'const dataLink =(.*?);') || findSingleMatch(embedHtml, 'let dataLink =(.*?);')
    if (dataLink) {
      try {
        const data = JSON.parse(dataLink)
        for (const entry of data) {
          const lang = entry.video_language || ''
          const embeds = entry.sortedEmbeds || []
          for (const embed of embeds) {
            const srv = (embed.servername || '').toLowerCase().trim()
            const link = embed.link || ''
            if (!srv || !link) continue
            if (/1fichier|plustream|embedsito|disable|xupalace|uploadfox|download|up2box/i.test(srv)) continue

            const server = this._corregirServer(srv)
            if (server) {
              streams.push({
                name: `${server} (${lang})`,
                url: link,
                streamType: normalizeServer(server),
                quality: '',
                server,
                lang,
                pluginName: 'SeriesKao',
                pluginId: 'plurtasko',
              })
            }
          }
        }
      } catch {
        // Fallback to regex if JSON parse fails
        const links = findMultipleMatches(dataLink, '"servername":"(.*?)","link":"(.*?)"')
        for (const m of links) {
          const srv = m[1].toLowerCase().trim()
          const link = m[2]
          if (!srv || !link) continue
          if (/1fichier|plustream|embedsito|disable|xupalace|uploadfox|download|up2box/i.test(srv)) continue

          const server = this._corregirServer(srv)
          if (server) {
            streams.push({
              name: `${server} (?)`,
              url: link,
              streamType: normalizeServer(server),
              quality: '',
              server,
              pluginName: 'SeriesKao',
              pluginId: 'plurtasko',
            })
          }
        }
      }
    }

    return streams
  },

  _detectServer(url) {
    const u = url.toLowerCase()
    if (/streamwish|streamsss|wish|sbspeed|sbplay|watchsb|lvturbo/.test(u)) return 'streamwish'
    if (/filemoon|filelions|fmoon/.test(u)) return 'filemoon'
    if (/vidhide/.test(u)) return 'vidhide'
    if (/voe|voex/.test(u)) return 'voe'
    if (/fastream/.test(u)) return 'fastream'
    if (/streamtape/.test(u)) return 'streamtape'
    if (/doodstream|dood\./.test(u)) return 'doodstream'
    if (/upstream/.test(u)) return 'upstream'
    if (/mixdrop/.test(u)) return 'mixdrop'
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
    if (/\.mp4|\.mkv|\.m3u8/.test(u)) return 'directo'
    return ''
  },

  _corregirServer(srv) {
    const s = srv.toLowerCase().trim()
    if (/streamwish|streamsss|wish/.test(s)) return 'streamwish'
    if (/filemoon|fmoon/.test(s)) return 'filemoon'
    if (/filelions|lions/.test(s)) return 'filelions'
    if (/vidhide|hide/.test(s)) return 'vidhide'
    if (/voe|voex/.test(s)) return 'voe'
    if (/fastream/.test(s)) return 'fastream'
    if (/streamtape|tape/.test(s)) return 'streamtape'
    if (/doodstream|dood/.test(s)) return 'doodstream'
    if (/upstream/.test(s)) return 'upstream'
    if (/mixdrop/.test(s)) return 'mixdrop'
    if (/uqload/.test(s)) return 'uqload'
    if (/mp4upload/.test(s)) return 'mp4upload'
    if (/yourupload/.test(s)) return 'yourupload'
    if (/ok\.ru|okru|ok-ru/.test(s)) return 'okru'
    if (/kwik/.test(s)) return 'kwik'
    if (/vidmoly/.test(s)) return 'vidmoly'
    if (/vidoza/.test(s)) return 'vidoza'
    if (/supervideo/.test(s)) return 'supervideo'
    if (/fastplay/.test(s)) return 'fastplay'
    if (/lulustream|lulu/.test(s)) return 'lulustream'
    if (/maxstream/.test(s)) return 'maxstream'
    if (/sendvid/.test(s)) return 'sendvid'
    if (/turbovid/.test(s)) return 'turbovid'
    if (/mega/.test(s)) return 'mega'
    if (/vimeo/.test(s)) return 'vimeo'
    if (/dailymotion/.test(s)) return 'dailymotion'
    if (/rumble/.test(s)) return 'rumble'
    if (/vk/.test(s)) return 'vk'
    return ''
  },

  async search({ query, type, signal }) {
    const url = `${HOST}search?s=${encodeURIComponent(query).replace(/%20/g, '+')}`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    const seen = new Set()
    // Parse <article class="card"><a href="URL"><img src="POSTER" alt="TITLE"/></a></article>
    const matches = findMultipleMatches(html, '<a[^>]*href="([^"]*(?:/serie/|/pelicula/|/movie/)[^"]*)"[^>]*>[\\s\\S]*?<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*>')
    for (const m of matches) {
      const itemUrl = absoluteUrl(m[1], HOST)
      const poster = m[2]
      const title = decodeEntities(m[3].trim())
      if (!itemUrl || !title || seen.has(itemUrl)) continue
      seen.add(itemUrl)

      const itemType = detectType(itemUrl)
      if (type === CONTENT_TYPES.MOVIE && itemType !== 'movie') continue
      if (type === CONTENT_TYPES.SERIES && itemType !== 'series') continue
      if (!matchesQueryLoose(query, title)) continue

      items.push({
        id: `serieskao:${itemUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: absoluteUrl(poster, HOST),
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items
  },
}
