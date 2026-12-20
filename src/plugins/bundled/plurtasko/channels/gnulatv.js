// GnulaHD channel — mirror vivo de Gnula (ww3.gnulahd.nu).
// Movies and series in Spanish (Castilian, Latin, Vose).
//
// El dominio original (gnula.one) quedó detrás de reCAPTCHA — este clon
// mantiene el catálogo con un player propio:
//   - Ficha de película: `_gnrdPid` + `_gnrdTok` inline en el HTML.
//   - Ficha de serie: cada `a.gnrd-epc` lleva data-id/data-t/data-s/data-e.
//   - Player: GET /wp-json/gnrd/v1/player?id=PID&t=TOK → {p: base64 XOR}
//     gnrdUnpack: atob → XOR con [103,78,55,100] → JSON
//     {langs:[{label,servers:[{title,src}]}], dl:[{name,lang,qual,url}]}.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { httpGetJson } from '../../../../utils/httpClient.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://ww3.gnulahd.nu/'
const API = `${HOST}wp-json/gnrd/v1/player`

// gnrdUnpack del propio player: atob → XOR 4-byte key → JSON.
function gnrdUnpack(b64) {
  try {
    const bin = atob(b64)
    const k = [103, 78, 55, 100]
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ k[i & 3]
    return JSON.parse(new TextDecoder('utf-8').decode(bytes))
  } catch { return null }
}

// Tarjetas: "LAT"/"CAST"/"SUB" — player API: "Latino"/"Castellano"/"Subtitulado"
const LANG_LABEL = {
  lat: 'Lat', latino: 'Lat',
  cast: 'Esp', esp: 'Esp', castellano: 'Esp', español: 'Esp', espaniol: 'Esp',
  sub: 'VOSE', subtitulado: 'VOSE', subtitulada: 'VOSE', vose: 'VOSE',
}
const langFromLabel = (l) => LANG_LABEL[String(l || '').toLowerCase().trim()] || ''


export const gnulatv = {
  id: 'gnulatv',
  name: 'Gnula',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'gnulatv-movies', name: 'Gnula: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'gnulatv-series', name: 'Gnula: Series', type: CONTENT_TYPES.SERIES },
  ],

  // Parsea las tarjetas `a.gnrd-card` (catálogo y búsqueda comparten markup).
  _parseCards(html, forcedType) {
    const items = []
    const seen = new Set()
    // La clase real es "gnrd-card gnrd-ta" — exigirla exacta dejaba el
    // catálogo siempre vacío (search/meta/streams sí iban por la API).
    for (const m of findMultipleMatches(html, '<a class="[^"]*gnrd-card[^"]*" href="([^"]+)"[^>]*title="([^"]+)"')) {
      const itemUrl = absoluteUrl(m[1], HOST)
      if (!itemUrl || !itemUrl.includes('/ver/') || seen.has(itemUrl)) continue
      seen.add(itemUrl)
      items.push({
        id: `gnulatv:${itemUrl}`,
        // Las tarjetas no distinguen tipo — getMeta lo corrige por los episodios
        type: forcedType || CONTENT_TYPES.MOVIE,
        name: decodeEntities(m[2]).trim(),
        title: decodeEntities(m[2]).trim(),
        poster: null,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    // Pósters: el title va en el <a>, la <img> dentro — segunda pasada sobre
    // el bloque de cada tarjeta para no perderlos.
    for (const m of findMultipleMatches(html, '(<a class="[^"]*gnrd-card[^"]*" href="[^"]+"[\\s\\S]*?</a>)')) {
      const cardUrl = absoluteUrl(findSingleMatch(m[1], 'href="([^"]+)"'), HOST)
      const item = items.find(it => it.url === cardUrl)
      if (!item || item.poster) continue
      const img = findSingleMatch(m[1], '<img[^>]*(?:data-src|src)="([^"]+)"')
      if (img) item.poster = absoluteUrl(img, HOST)
    }
    return items
  },

  async getCatalog({ id, skip = 0, top = 50 , signal }) {
    const base = id === 'gnulatv-movies' ? `${HOST}ver/peliculas/`
      : id === 'gnulatv-series' ? `${HOST}ver/series/`
      : null
    if (!base) return []
    const type = id === 'gnulatv-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE

    const page = Math.floor(skip / 50) + 1
    const html = await fetchHtml(`${base}?page=${page}`, signal)
    if (!html) return []
    return this._parseCards(html, type).slice(skip % 50, skip % 50 + top)
  },

  async getMeta({ id , signal }) {
    const url = id.replace(/^gnulatv:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    const title = decodeEntities(
      findSingleMatch(html, 'gnrd-sr">([^<]+)')
      || (findSingleMatch(html, '<title>(.*?)</title>') || '').replace(/\s*\(\d{4}\).*$/, '').trim()
    ).trim()
    const poster = findSingleMatch(html, '<meta[^>]*property="og:image"[^>]*content="([^"]+)"')
    const description = decodeEntities(findSingleMatch(html, '<meta name="description" content="([^"]+)"'))
    const h1 = html.search(/<h1/i)
    const year = findSingleMatch(html, 'class="[^"]*(?:year|fecha|date)[^"]*"[^>]*>\\s*(1[89]\\d{2}|20\\d{2})')
      || findSingleMatch(h1 >= 0 ? html.slice(h1, h1 + 3000) : html, '(1[89]\\d{2}|20\\d{2})')

    // Episodios: a.gnrd-epc lleva pid+token propios → getStreams los usa directo
    const episodes = []
    for (const m of findMultipleMatches(html, '<a class="gnrd-epc"([^>]*)>([\\s\\S]*?)</a>')) {
      // Atributos por nombre — el orden href/data-id/… variaba entre fichas
      // y la regex posicional dejaba series sin episodios.
      const attrs = m[1]
      const epUrl = /href="([^"]+)"/.exec(attrs)?.[1]
      const pid = /data-id="(\d+)"/.exec(attrs)?.[1]
      const tok = /data-t="([^"]+)"/.exec(attrs)?.[1]
      const s = /data-s="(\d+)"/.exec(attrs)?.[1]
      const e = /data-e="(\d+)"/.exec(attrs)?.[1]
      const body = m[2]
      if (!epUrl || !pid || !tok || !s || !e) continue
      const epTitle = decodeEntities(findSingleMatch(body, 'gnrd-epc-title">([^<]+)') || '').trim()
      const overview = decodeEntities(findSingleMatch(body, 'gnrd-epc-ov">([^<]+)') || '').trim()
      const season = parseInt(s, 10)
      const episode = parseInt(e, 10)
      episodes.push({
        id: `gnulatv:ep:${pid}:${tok}`,
        name: epTitle || `S${season}E${episode}`,
        title: epTitle || `Episodio ${episode}`,
        overview,
        season,
        episode,
        url: epUrl,
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)

    const isSeries = episodes.length > 0
    const meta = {
      id,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title || url,
      title: title || url,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      description: description || '',
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }
    if (isSeries) meta.episodes = episodes
    return meta
  },

  // Player API: pid+token → streams de todos los idiomas + descargas.
  async _playerStreams(pid, tok, referer, signal) {
    const raw = await httpGetJson(`${API}?id=${pid}&t=${encodeURIComponent(tok)}`, {
      'Referer': referer,
    }, signal ?? (AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined)).catch(() => null)
    if (!raw) return []
    const data = raw?.p ? gnrdUnpack(raw.p) : raw
    if (!data) return []

    const streams = []
    for (const lang of data.langs || []) {
      const l = langFromLabel(lang.label)
      for (const srv of lang.servers || []) {
        const src = srv.src
        if (!src || !/^https?:/i.test(src)) continue
        // aviso.mp4 es el placeholder "vídeo no disponible" del player —
        // el episodio no existe en el sitio; emitirlo es ruido puro.
        if (/aviso\.mp4/i.test(src)) continue
        const server = this._detectServer(src)
        if (!server) continue
        streams.push({
          name: `${server}${l ? ` (${l})` : ''}`,
          url: src,
          streamType: normalizeServer(server),
          quality: '',
          server,
          lang: l,
          pluginName: 'Gnula',
          pluginId: 'plurtasko',
        })
      }
    }
    return streams
  },

  async getStreams({ id , signal }) {
    // Episodio de serie: el id ya lleva pid+token
    const epMatch = id.match(/^gnulatv:ep:(\d+):(.+)$/)
    if (epMatch) return this._playerStreams(epMatch[1], epMatch[2], HOST, signal)

    const url = id.replace(/^gnulatv:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const pid = findSingleMatch(html, '_gnrdPid=(\\d+)')
    const tok = findSingleMatch(html, '_gnrdTok="([^"]+)"')
    if (!pid || !tok) return []
    return this._playerStreams(pid, tok, url, signal)
  },

  _detectServer(url) {
    const u = url.toLowerCase()
    if (/vidara/.test(u)) return 'vidara'
    if (/byse|bysevepoin/.test(u)) return 'byse'
    if (/savefiles/.test(u)) return 'savefiles'
    if (/streamwish|streamsss|sbspeed|sbplay|watchsb|lvturbo/.test(u)) return 'streamwish'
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
    if (/lulustream/.test(u)) return 'lulustream'
    if (/sendvid/.test(u)) return 'sendvid'
    if (/turbovid/.test(u)) return 'turbovid'
    if (/\.mp4|\.mkv|\.m3u8/.test(u)) return 'directo'
    // Host desconocido: dominio como nombre para no perder el enlace
    try { return new URL(url).hostname.replace(/^www\./, '').split('.')[0] } catch { return '' }
  },

  async search({ query, type, signal }) {
    // El endpoint ?s= del tema no devuelve tarjetas (la búsqueda visible es
    // live-search JS). La API wp-json/gnrd/v1/search?q= devuelve JSON con
    // title/url/img/type/year — y el tipo viene marcado, así que el filtrado
    // no necesita abrir cada ficha.
    let json = null
    try { json = JSON.parse(await fetchHtml(`${HOST}wp-json/gnrd/v1/search?q=${encodeURIComponent(query)}`, signal)) } catch { return [] }
    const results = json?.results
    if (!Array.isArray(results)) return []
    const items = []
    const seen = new Set()
    for (const r of results) {
      const itemUrl = (r.url || '').replace(/\\\//g, '/')
      if (!itemUrl.includes('/ver/') || seen.has(itemUrl)) continue
      seen.add(itemUrl)
      const isSeries = /serie/i.test(r.type || '')
      if (type === CONTENT_TYPES.MOVIE && isSeries) continue
      if ((type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.DORAMA) && !isSeries) continue
      // Tipos que el canal no sirve (ANIME, etc.) — antes pasaban sin filtro.
      if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES && type !== CONTENT_TYPES.DORAMA) continue
      const title = decodeEntities(r.title || '').trim()
      // La API rellena con populares sin relación cuando hay pocos matches
      // ("retratos" → Identity, The Painted...) — fuera.
      if (!title || !matchesQueryLoose(query, title)) continue
      items.push({
        id: `gnulatv:${itemUrl}`,
        type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: r.img ? absoluteUrl(r.img.replace(/\\\//g, '/'), HOST) : null,
        year: r.year ? parseInt(r.year, 10) || null : null,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items
  },
}
