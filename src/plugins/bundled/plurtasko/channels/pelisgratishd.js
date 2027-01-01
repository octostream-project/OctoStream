// PelisGratishD channel - ported from Plurtasko's pelisgratishd.py
// Movies and series in Spanish (Castilian, Latin, Vose)
// Uses embed69/vidurl like SeriesKao

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectType, normalizeServer, matchesQueryLoose } from '../scraper.js'
import { resolveEmbed69All } from '../resolver.js'

const HOST = 'https://pelisgratishd.zip/'

function cleanSeoTitle(value) {
  return decodeEntities(String(value || '').trim())
    .replace(/^image\s*\d+\s*:\s*/i, '')
    .replace(/^ver\s+/i, '')
    .replace(/\s+online\s+en\s+hd\b[\s\S]*$/i, '')
    .replace(/\s+-\s+(?:serie|pel[ií]cula)\s+completa\b[\s\S]*$/i, '')
    .trim()
}

export const pelisgratishd = {
  id: 'pelisgratishd',
  name: 'PelisGratishD',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'pelisgratishd-movies', name: 'PelisGratishD: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelisgratishd-series', name: 'PelisGratishD: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    let base = id === 'pelisgratishd-movies' ? `${HOST}peliculas`
      : id === 'pelisgratishd-series' ? `${HOST}series`
      : null
    if (!base) return []

    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const url = page > 1 ? `${base}?page=${page}` : base

    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    const matches = findMultipleMatches(html, '<article(.*?)</article>')
    for (const m of matches.slice(skip % perPage, skip % perPage + top)) {
      let title = findSingleMatch(m, 'alt="(.*?)"')
      if (!title) title = findSingleMatch(m, '<h2 class="title">(.*?)</h2>')
      const itemUrl = findSingleMatch(m, 'href="(.*?)"')
      const thumb = findSingleMatch(m, '<img src="([^"]+)"')
      if (!title || !itemUrl) continue

      title = cleanSeoTitle(title)
      const fullUrl = absoluteUrl(itemUrl, HOST)
      const itemType = detectType(fullUrl)

      items.push({
        id: `pelisgratishd:${fullUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: thumb ? absoluteUrl(thumb, HOST) : null,
        url: fullUrl,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^pelisgratishd:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    const title = findSingleMatch(html, '<h1[^>]*>(.*?)</h1>') || ''
    const poster = findSingleMatch(html, '<img[^>]*src="([^"]*)"[^>]*alt="[^"]*poster')
    const description = findSingleMatch(html, '<p[^>]*>(.*?)</p>') || ''
    // Año anclado al bloque del h1 — un (\d{4}) suelto captura el primer
    // número de 4 cifras de la página (menús, copyright, datos de scripts).
    const h1m = html.search(/<h1[\s>]/)
    const yearScope = h1m >= 0 ? html.slice(h1m, h1m + 3000) : ''
    const year = findSingleMatch(yearScope, '(\\d{4})')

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
    // index.js pasa html=null — refetchear (con signal para abort/timeout).
    html = html || await fetchHtml(url, signal)
    const episodes = []
    const seen = new Set()
    const addEpisode = (rawUrl, season, episode) => {
      const epUrl = absoluteUrl(rawUrl, HOST)
      const key = `${season}x${episode}`
      if (!epUrl || seen.has(key)) return
      seen.add(key)
      episodes.push({ id: `pelisgratishd:${epUrl}`, name: `S${season}E${episode}`, season, episode, url: epUrl })
    }
    // Engine repelis28/torotaku (migración del sitio): anchors
    // /serie/{slug}#s{S}-e{E}; los players salen de /api/episodio/…
    for (const m of findMultipleMatches(html, 'href=["\']([^"\']*#s(\\d+)-e(\\d+))["\']')) {
      const s = parseInt(m[2], 10)
      const e = parseInt(m[3], 10)
      const key = `${s}x${e}`
      if (!s || !e || seen.has(key)) continue
      // m[1] puede apuntar a OTRA serie (sidebar): solo anchors cuya URL
      // base sea esta ficha; usar `url` fija atribuía los ajenos a esta.
      if (absoluteUrl(m[1], HOST).split('#')[0].replace(/\/+$/, '') !== url.split('#')[0].replace(/\/+$/, '')) continue
      seen.add(key)
      episodes.push({ id: `pelisgratishd:${url}#s${s}-e${e}`, name: `S${s}E${e}`, season: s, episode: e, url })
    }
    for (const m of findMultipleMatches(html, 'href=["\']([^"\']*/temporada/(\\d+)/capitulo/(\\d+)[^"\']*)["\']')) {
      addEpisode(m[1], parseInt(m[2], 10), parseInt(m[3], 10))
    }
    if (episodes.length === 0) {
      for (const m of findMultipleMatches(html, 'href=["\']([^"\']*)["\'][^>]*>([\\s\\S]*?)</a>')) {
        const sm = m[2].match(/(\\d+)x(\\d+)/)
        // Sin filtro de href, los "recomendados"/sidebar con texto NxM
        // inyectaban episodios de OTRA serie (su id apunta a su ficha).
        if (sm && /capitulo|episodio|episode/i.test(m[1]))
          addEpisode(m[1], parseInt(sm[1], 10), parseInt(sm[2], 10))
      }
    }
    return episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
  },

  async getStreams({ id, signal }) {
    const raw = id.replace(/^pelisgratishd:/, '')
    const embedUrls = []
    const seenEmbeds = new Set()
    // Episodio engine repelis28: id "…/serie/{slug}#s{S}-e{E}" →
    // /api/episodio/serie/{slug}/{S}/{E} → {html} con data-url /vidurl/.
    const epM = raw.match(/^(.*?)#s(\d+)-e(\d+)$/)
    if (epM) {
      const slug = (epM[1].match(/\/([^/?#]+)\/?$/) || [])[1]
      if (!slug) return []
      try {
        const res = await fetchHtml(`${HOST}api/episodio/serie/${slug}/${epM[2]}/${epM[3]}`, signal)
        const epHtml = JSON.parse(res)?.html || ''
        for (const m of findMultipleMatches(epHtml, '(?:data-url|src)=["\']([^"\'\\s]*\\/vidurl\\/[^"\'\\s]+)["\']')) {
          const u = absoluteUrl(m[1], HOST)
          if (u && !seenEmbeds.has(u)) { seenEmbeds.add(u); embedUrls.push(u) }
        }
      } catch { /* api caída */ }
    } else {
      // Ficha de serie sin #s-e: los iframes/vidurl son del player
      // precargado (episodio ambiguo) — fallar para que la ruta por meta
      // resuelva la SxE pedida.
      // Una URL /temporada/N/capitulo/M SI es pagina de episodio
      // (inequivoca): se fetcheada — el guard solo rechaza fichas
      // de serie ambiguas (player precargado sin SxE).
      if (/\/(serie|anime)\//i.test(raw) && !/\/temporada\//i.test(raw)) return []
      const html = await fetchHtml(raw, signal)
      if (!html) return []
      // Iterate ALL iframe/data-src embeds (before: only the first — when the
      // first iframe was a trailer or dead player the channel returned 0).
      for (const pat of ['<iframe[^>]*src=["\']([^"\']+)', 'data-src=["\']([^"\']+)']) {
        for (const m of findMultipleMatches(html, pat)) {
          const u = absoluteUrl(m[1], HOST)
          if (!u || seenEmbeds.has(u) || /youtube\.com\/embed|trailer/i.test(u)) continue
          seenEmbeds.add(u)
          embedUrls.push(u)
        }
      }
    }
    if (!embedUrls.length) return []

    const streams = []
    const seen = new Set()
    for (const embedUrl of embedUrls) {
      // embed69 / vidurl — use shared resolver (handles POW + AES decryption)
      if (/embed69\.|\/vidurl\//.test(embedUrl)) {
        const resolved = await resolveEmbed69All(embedUrl, signal).catch(() => [])
        for (const r of resolved) {
          if (!r?.url || seen.has(r.url)) continue
          seen.add(r.url)
          streams.push({
            name: `${r.server}${r.lang ? ` (${r.lang})` : ''}`,
            url: r.url,
            streamType: normalizeServer(r.server),
            quality: '',
            server: r.server,
            lang: r.lang,
            pluginName: 'PelisGratishD',
            pluginId: 'plurtasko',
          })
        }
        continue
      }

      // Other embeds - try resolver
      const server = this._detectServer(embedUrl)
      if (server && !seen.has(embedUrl)) {
        seen.add(embedUrl)
        streams.push({
          name: `${server} (?)`,
          url: embedUrl,
          streamType: normalizeServer(server),
          quality: '',
          server,
          pluginName: 'PelisGratishD',
          pluginId: 'plurtasko',
        })
      }
    }
    return streams
  },

  _parseEmbed69(html, embedUrl) {
    const streams = []
    let dataLink = findSingleMatch(html, 'const dataLink =(.*?);')
    if (!dataLink) dataLink = findSingleMatch(html, 'dataLink(.*?);')
    if (!dataLink) return []

    // Parse language blocks
    const eLinks = dataLink.replace(']},', '"type":"file"').replace(']}]', '"type":"file"')
    const langs = findMultipleMatches(eLinks, '"video_language":(.*?)"type":"file"')

    for (let langBlock of langs) {
      let lang = ''
      if (/SUB/.test(langBlock)) lang = 'Vose'
      else if (/LAT/.test(langBlock)) lang = 'Lat'
      else if (/ESP/.test(langBlock)) lang = 'Esp'

      langBlock = langBlock + '"type":"video"'
      const links = findMultipleMatches(langBlock, '"servername":"(.*?)","link":"(.*?)".*?"type":"video"')

      for (const m of links) {
        const srv = m[1]
        const link = m[2]
        const serverName = srv.toLowerCase().trim()
        if (!serverName) continue
        if (/1fichier|plustream|embedsito|disable|xupalace|uploadfox|streamsito/.test(serverName)) continue
        if (serverName === 'download' || serverName === 'up2box') continue

        const server = this._detectServer(link)
        if (!server) continue

        streams.push({
          name: `${server}${lang ? ` (${lang})` : ''}`,
          url: link,
          streamType: normalizeServer(server),
          quality: '',
          server,
          lang,
          pluginName: 'PelisGratishD',
          pluginId: 'plurtasko',
        })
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

  async search({ query, type, signal }) {
    const url = `${HOST}search?s=${encodeURIComponent(query).replace(/%20/g, '+')}`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    // Parse <a href="URL"><img src="POSTER" alt="TITLE"/></a>
    const matches = findMultipleMatches(html, '<a[^>]*href="([^"]*(?:/serie/|/pelicula/|/movie/)[^"]*)"[^>]*>[\\s\\S]*?<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*>')
    for (const m of matches) {
      const itemUrl = absoluteUrl(m[1], HOST)
      const poster = m[2]
      // El alt de las imágenes lleva boilerplate SEO:
      // "Image 1: Ver Padre de Familia (1999) online en HD - Serie completa".
      const title = cleanSeoTitle(m[3])
      if (!itemUrl || !title) continue

      const itemType = detectType(itemUrl)
      if (type === CONTENT_TYPES.MOVIE && itemType !== 'movie') continue
      if (type === CONTENT_TYPES.SERIES && itemType !== 'series') continue

      items.push({
        id: `pelisgratishd:${itemUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        // data:/blob: src absolutizarlos producía 'host/data:…' corrupto.
        poster: /^https?:|^\/|^\//.test(poster || '') ? absoluteUrl(poster, HOST) : (poster || null),
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
