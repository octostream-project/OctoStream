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
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'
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

// data-lang-group="mx|es|sub…" → etiqueta de idioma del bloque.
const LANG_GROUPS = { mx: 'LAT', lat: 'LAT', es: 'ESP', esp: 'ESP', cast: 'ESP', sub: 'VOSE', vose: 'VOSE', en: 'ENG', jp: 'VOSE' }

async function playerUrlsFrom(html, referer, signal) {
  const urls = new Set()
  const urlLangs = new Map() // url → lang del data-lang-group del botón
  // iframes directos
  for (const m of findMultipleMatches(html, '<iframe[^>]*src="([^"]+)"')) {
    const u = m[1]
    if (/youtube|googletagmanager|facebook/i.test(u)) continue
    urls.add(absoluteUrl(u, HOST))
  }
  // Botones <button class="server-btn" data-server-btn data-player-token|id="…"
  // (data-player-model="…"> → GET api/player-url/{model}/{id}). El idioma
  // sale del data-lang-group envolvente.
  const groupAt = (offset) => {
    let lang = ''
    for (const g of findMultipleMatches(html.slice(0, offset), 'data-lang-group="([^"]+)"')) lang = g[1]
    return LANG_GROUPS[String(lang).toLowerCase()] || ''
  }
  const buttons = []
  // Tolerante a las tres formas vistas: data-server-btn (atributo),
  // class="server-btn" (rediseño Tailwind) o cualquier <button> con
  // data-player-token|model|id — el regex literal de antes exigía el
  // atributo exacto y caía al fallback sin data-player-model.
  for (const m of findMultipleMatches(html, '<button[^>]*(?:server-btn|data-player-(?:token|model|id))[^>]*>[\\s\\S]*?</button>')) {
    const tag = m[0]
    const label = decodeEntities(findSingleMatch(tag, '>([\\s\\S]*?)</button>') || '').replace(/<[^>]+>/g, '').trim()
    if (/premium/i.test(label)) continue // servers premium de pago — Alfa los omite
    const model = findSingleMatch(tag, 'data-player-model="([^"]+)"')
    const token = findSingleMatch(tag, 'data-player-(?:token|id)="([^"]+)"') || findSingleMatch(tag, 'data-server-url="([^"]+)"')
    if (!token && !model) continue
    buttons.push({ token, model, lang: groupAt(m.index), label })
  }
  // Fallback legacy: atributos sueltos sin wrapper server-btn.
  if (!buttons.length) {
    for (const m of findMultipleMatches(html, 'data-(?:player-id|server-url|player-token)="([^"]+)"')) {
      if (/^(?:https?:)?\/\//.test(m[1])) { urls.add(absoluteUrl(m[1], HOST)); continue }
      buttons.push({ token: m[1], model: '', lang: '', label: '' })
    }
  }
  // CSRF: Sanctum valida el token de sesión — el meta csrf-token de la
  // página equivale al X-CSRF-TOKEN (las cookies de sesión van por el jar).
  const csrf = findSingleMatch(html, 'csrf-token"\\s*content="([^"]+)"') || ''
  const apiHeaders = () => ({ Referer: referer, 'X-Requested-With': 'XMLHttpRequest', ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}) })
  const pushApiUrl = (u, lang) => {
    try { if (u && !u.startsWith('http')) u = decodeURIComponent(u) } catch { /* malformed % */ }
    if (u) {
      const abs = absoluteUrl(u.replace(/\\\//g, '/'), HOST)
      urls.add(abs)
      if (lang) urlLangs.set(abs, lang)
    }
  }
  let csrfRefreshed = false
  for (const b of buttons) {
    const t = b.token
    // Un data-server-url que ya ES una URL va directo — mandarlo como
    // token {t:url} al POST era una petición desperdiciada.
    if (t && (/^(?:https?:)?\/\//.test(t) || /iframe|player|embed/i.test(t))) { pushApiUrl(t, b.lang); continue }
    try {
      // data-player-model: GET api/player-url/{model}/{id}; si no, POST {t}.
      if (b.model && t) {
        const res = await fetchHtml(`${HOST}api/player-url/${b.model}/${encodeURIComponent(t)}`, signal, apiHeaders())
        let u = ''
        try { const j = JSON.parse(res); u = j?.url || j?.player_url || j?.data || '' } catch { u = res }
        pushApiUrl(u, b.lang)
        continue
      }
      if (!t) continue
      let res = await postJson(`${HOST}api/player-url`, { t }, signal, apiHeaders())
      let u = typeof res === 'string' ? res : (res?.url || res?.player_url || res?.data || '')
      if (!u && !csrfRefreshed) {
        // Sesión XSRF caducada (419/403): /sanctum/csrf-cookie renueva el
        // jar y se reintenta — mismo baile que hace streamflix.
        csrfRefreshed = true
        await fetchHtml(`${HOST}sanctum/csrf-cookie`, signal, { Referer: referer })
        res = await postJson(`${HOST}api/player-url`, { t }, signal, apiHeaders())
        u = typeof res === 'string' ? res : (res?.url || res?.player_url || res?.data || '')
      }
      pushApiUrl(u, b.lang)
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
  return { urls: [...urls], urlLangs }
}

const emitEmbed69 = async ({ urls, urlLangs }, signal) => {
  const streams = []
  const seen = new Set()
  const pushPlain = (u, lang) => {
    if (!/^https?:/i.test(u) || seen.has(u)) return
    seen.add(u)
    const server = detectServerFromUrl(u) !== 'embed' ? detectServerFromUrl(u) : ((u.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed')
    streams.push({
      name: `${server} (${lang || 'embed'})`,
      url: u,
      streamType: normalizeServer(server),
      quality: 'HD',
      server,
      lang,
      pluginName: 'SoloLatino',
      pluginId: 'plurtasko',
    })
  }
  for (let u of urls) {
    const btnLang = urlLangs?.get(u) || ''
    // URLs que NO son embed69/pelisserieshoy: embeds directos de hoster
    // (voe, streamwish…) — emitirlos tal cual, resolveEmbed69All los
    // trituraría buscando dataLink/PoW que no existe ahí.
    if (!/embed69\.org|player\.pelisserieshoy\.com/i.test(u)) { pushPlain(u, btnLang); continue }
    if (/\/player\.pelisserieshoy\.com\//i.test(u)) u = u.replace('/player.pelisserieshoy.com/', '/embed69.org/')
    try {
      const servers = await resolveEmbed69All(u, signal)
      for (const s of servers || []) {
        if (!s?.url || seen.has(s.url)) continue
        seen.add(s.url)
        const server = s.server || (s.url.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
        const raw = (s.lang || btnLang || '').toUpperCase()
        const lang = raw.startsWith('LAT') ? 'LAT' : raw.startsWith('ESP') || raw.startsWith('CAS') ? 'ESP' : raw.startsWith('SUB') || raw.startsWith('VOS') ? 'VOSE' : btnLang || ''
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
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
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
    // OJO: las páginas de EPISODIO también cuelgan de /serie/{slug}/
    // temporada-{s}/episodio-{e} — el guard las rechazaba a todas y las
    // series devolvían 0 streams siempre.
    if (/\/(serie|anime)\//i.test(url) && !/episodio-\d+|capitulo-\d+|\/\d+x\d+\b/i.test(url)) return []
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return []
    const { urls, urlLangs } = await playerUrlsFrom(html, url, signal)
    return emitEmbed69({ urls, urlLangs }, signal)
  },
}
