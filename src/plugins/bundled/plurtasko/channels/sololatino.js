// SoloLatino channel — películas y series en castellano/latino/VOSE.
// Portado de Balandro sololatino.py:
//   cards     : <div class="card">…</div></div></a> con href + img
//   episodios : bloques data-season-panel="{S}" → <a href> + <p class="ep-num">E{n}</p>
//   player    : data-player-id / data-server-url / data-player-token →
//               POST /api/player-url {t: token} → URL player →
//               /player.pelisserieshoy.com/ ≡ embed69.org (PoW) → resolveEmbed69All.
//   langs     : data-lang 0=LAT 1=ESP 2=VOSE 3=JAP

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postJson, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer } from '../scraper.js'
import { resolveEmbed69All } from '../resolver.js'

const HOST = 'https://sololatino.net/'

function pushItem(items, seen, url, title, poster, typeFilter) {
  if (!url || !title || seen.has(url)) return
  const isSeries = /\/serie\//.test(url) || /\/anime\//.test(url)
  if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) return
  if (typeFilter === CONTENT_TYPES.SERIES && !isSeries) return
  seen.add(url)
  items.push({
    id: `sololatino:${url}`,
    type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title.trim(),
    title: title.trim(),
    poster: poster ? absoluteUrl(poster, HOST) : null,
    url,
    pluginId: 'plurtasko',
  })
}

function parseCards(html, typeFilter) {
  const items = []
  const seen = new Set()
  // 1. JSON-LD ItemList (catálogo y listados SSR):
  //    itemListElement [{url,name,image}]
  for (const m of findMultipleMatches(html, '"url":"(https?:[^"]*sololatino\\.net/(?:pelicula|serie|anime)/[^"]+)"[\\s\\S]*?"name":"([^"]+)"[\\s\\S]*?"image":"([^"]*)"')) {
    const url = m[1].replace(/\\\//g, '/')
    pushItem(items, seen, url, decodeEntities(m[2]), m[3].replace(/\\\//g, '/'), typeFilter)
  }
  // 2. Anchors a fichas (búsqueda y páginas sin JSON-LD) — hrefs relativos
  // también: el host entre paréntesis quedaba exigido y se saltaban
  // tarjetas "/pelicula/x" enteras.
  for (const m of findMultipleMatches(html, 'href="((?:https?:\\/\\/(?:www\\.)?sololatino\\.net)?\\/(?:pelicula|serie|anime)\\/[a-z0-9-]+)"([\\s\\S]{0,600}?)</a>')) {
    const url = absoluteUrl(m[1], HOST)
    if (seen.has(url)) continue
    const near = m[2] || ''
    const title = decodeEntities(
      findSingleMatch(near, 'alt="([^"]+)"') ||
      findSingleMatch(near, '<h[23][^>]*>([\\s\\S]*?)</h[23]>') || ''
    ).replace(/<[^>]+>/g, '').trim()
    const poster = findSingleMatch(near, 'src="([^"]+)"') || findSingleMatch(near, 'data-src="([^"]+)"')
    const slug = url.replace(/^.*\/(?:pelicula|serie|anime)\//, '').replace(/\/+$/, '')
    pushItem(items, seen, url, title || slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), poster, typeFilter)
  }
  return items
}

async function playerUrlsFrom(html, referer, signal) {
  const urls = new Set()
  // iframes directos
  for (const m of findMultipleMatches(html, '<iframe[^>]*src="([^"]+)"')) {
    const u = m[1]
    if (/youtube|googletagmanager|facebook/i.test(u)) continue
    urls.add(absoluteUrl(u, HOST))
  }
  // tokens de player → POST api/player-url (puede fallar por CSRF; abajo
  // va el fallback de Balandro: embed69.org/f/tt{imdbId} directo).
  const tokens = []
  for (const m of findMultipleMatches(html, 'data-(?:player-id|server-url|player-token)="([^"]+)"')) {
    // Un data-server-url que ya ES una URL va directo — mandarlo como
    // token {t:url} al POST era una petición desperdiciada.
    if (/^(?:https?:)?\/\//.test(m[1])) { urls.add(absoluteUrl(m[1], HOST)); continue }
    if (!tokens.includes(m[1])) tokens.push(m[1])
  }
  for (const t of tokens) {
    if (/iframe|player|embed/i.test(t)) { urls.add(absoluteUrl(t, HOST)); continue }
    try {
      const res = await postJson(`${HOST}api/player-url`, { t }, signal, { Referer: referer, 'X-Requested-With': 'XMLHttpRequest' })
      let u = typeof res === 'string' ? res : (res?.url || res?.player_url || res?.data || '')
      // La API a veces devuelve la URL percent-encoded — decodificarla o
      // absoluteUrl la trata como path relativo y la corrompe.
      try { if (u && !u.startsWith('http')) u = decodeURIComponent(u) } catch { /* malformed % */ }
      if (u) urls.add(absoluteUrl(u.replace(/\\\//g, '/'), HOST))
    } catch { /* CSRF/token caído → fallback imdb */ }
  }
  // Fallback: la página lleva el imdbId en /title/ttNNN → embed69 directo.
  // EXCEPTO en fichas de serie/anime: /f/tt{imdb} resuelve al embed del SHOW
  // (siempre el mismo episodio) — en ficha sin capítulo es un stream de
  // episodio equivocado; la ruta correcta pasa por las páginas de episodio
  // del meta.
  const imdb = findSingleMatch(html, '/title/tt(\\d+)')
  // Solo en fichas /pelicula/: las rutas /episodio/, /serie/ y /anime/
  // resuelven /f/tt al embed del show o a otra SxE — stream equivocado.
  if (imdb && /\/pelicula\//.test(String(referer))) urls.add(`https://embed69.org/f/tt${imdb}`)
  return [...urls]
}

const emitEmbed69 = async (urls, signal) => {
  const streams = []
  const seen = new Set()
  for (let u of urls) {
    if (/\/player\.pelisserieshoy\.com\//i.test(u)) u = u.replace('/player.pelisserieshoy.com/', '/embed69.org/')
    try {
      const servers = await resolveEmbed69All(u, signal)
      for (const s of servers || []) {
        if (!s?.url || seen.has(s.url)) continue
        seen.add(s.url)
        const server = s.server || (s.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
        const raw = (s.lang || '').toUpperCase()
        const lang = raw.startsWith('LAT') ? 'LAT' : raw.startsWith('ESP') || raw.startsWith('CAS') ? 'ESP' : raw.startsWith('SUB') ? 'VOSE' : ''
        streams.push({
          name: `${server} (${lang || 'embed69'})`,
          url: s.url,
          streamType: normalizeServer(server),
          quality: 'HD',
          server,
          lang,
          pluginName: 'SoloLatino',
          pluginId: 'plurtasko',
        })
      }
    } catch { /* player caído */ }
  }
  return streams
}

export const sololatino = {
  id: 'sololatino',
  name: 'SoloLatino',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,
  catalogs: [
    { id: 'sololatino-movies', name: 'SoloLatino: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'sololatino-series', name: 'SoloLatino: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'sololatino-series' ? 'series' : 'peliculas'
    const page = Math.floor(skip / 24) + 1
    const html = await fetchHtml(`${HOST}${path}${page > 1 ? `?page=${page}` : ''}`, signal)
    const typeFilter = id === 'sololatino-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, typeFilter).slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query).replace(/%20/g, '+')}`, signal)
    return parseCards(html, type)
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^sololatino:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"') || ''
    // Strip solo el sufijo del sitio ("- Solo Latino", "| ver online"),
    // no cualquier guion — "Spider-Man: No Way Home" quedaba "Spider".
    ).replace(/\s*[-–|]\s*(?:Solo\s*Latino|ver\s+online.*|pel[ií]cula.*)$/i,'').trim() || url
    const poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"') ||
      findSingleMatch(html, 'data-image="([^"]+)"') ||
      findSingleMatch(html, '<img[^>]*src="([^"]+)"')
    const isAnime = /\/anime\//.test(url)
    const isSeries = /\/serie\//.test(url) || isAnime
    const meta = {
      id, type: isAnime ? CONTENT_TYPES.ANIME : (isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE),
      name: title, title, url,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      pluginId: 'plurtasko',
    }
    if (isSeries) {
      const episodes = []
      const seen = new Set()
      for (const sm of findMultipleMatches(html, 'data-season-panel="(\\d+)"([\\s\\S]*?)(?:data-season-panel="\\d+"|$)')) {
        const s = parseInt(sm[1], 10) || 1
        for (const em of findMultipleMatches(sm[2], '<a href="([^"]+)"[\\s\\S]*?ep-num">\\s*(?:E|Ep(?:isodio)?\\.?\\s*|)(\\d+)')) {
          const e = parseInt(em[2], 10)
          const key = `${s}x${e}`
          if (!e || seen.has(key)) continue
          seen.add(key)
          const epUrl = absoluteUrl(em[1], HOST)
          episodes.push({ id: `sololatino:${epUrl}`, name: `Episodio ${e}`, season: s, episode: e, url: epUrl })
        }
      }
      episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
      meta.episodes = episodes
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^sololatino:/, '')
    // Igual que repelis28/pelisgratishd/serieskao: en ficha /serie//anime/ el
    // player precargado es del show entero (episodio ambiguo — servía E1).
    if (/\/(serie|anime)\//i.test(url)) return []
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return []
    const urls = await playerUrlsFrom(html, url, signal)
    return emitEmbed69(urls, signal)
  },
}
