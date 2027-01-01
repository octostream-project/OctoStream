// VerAnimes channel — anime sub-español/latino (wwv.veranimes.net).
// Mismo engine que animeav1/monoschinos: tarjetas article.li, ficha
// /anime/{slug} con data-sl + `var eps = ["220",...]` (los VALORES son el
// número de episodio y el sufijo de la URL /ver/{sl}-{ep}). El player se
// abre con POST urlencoded acc=opt&i={data-encrypt} a /process, que
// devuelve <li encrypt="hex"> — hex2a → URL del hoster.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, hex2a, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://wwv.veranimes.net'
const PAGE_SIZE = 20
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}
const SKIP_STREAM = /youtube\.com\/embed|trailer|\.(webp|jpe?g|png|gif|svg|css|js|ico|woff2?)(\?|$)/i
const LATINO_RE = /latino|castellano|español\s*latino|\bdub\b/i

const LIST_PATHS = {
  'veranimes-catalogo': 'animes?orden=desc',
  'veranimes-emision': 'animes?estado=en-emision&orden=desc',
}

// El href de las tarjetas puede venir relativo: './anime/{slug}'.
function normHref(href) {
  return absoluteUrl(String(href || '').replace(/^\.\//, '/'), HOST)
}

function isMovieBlock(block, url) {
  const span = findSingleMatch(block, '<span[^>]*>([^<]*)</span>')
  return /pel[ií]cula|movie/i.test(span) || /pel[ií]cula|movie/i.test(url)
}

export const veranimes = {
  id: 'veranimes',
  name: 'VerAnimes',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'veranimes-catalogo', name: 'VerAnimes: Catálogo', type: CONTENT_TYPES.ANIME },
    { id: 'veranimes-emision', name: 'VerAnimes: En emisión', type: CONTENT_TYPES.ANIME },
  ],

  // Tarjetas article.li del listado/búsqueda: figure.i a → /anime/{slug},
  // img data-src (el src es un placeholder local), h3.h a → título.
  _parseCards(html) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article class="li">([\\s\\S]*?)</article>')) {
      const block = m[1]
      const href = findSingleMatch(block, 'href="([^"]*anime/[^"]+)"')
      if (!href) continue
      const url = normHref(href)
      if (seen.has(url)) continue
      seen.add(url)
      const title = decodeEntities(
        findSingleMatch(block, '<h3[^>]*>\\s*<a[^>]*>([\\s\\S]*?)</a>') ||
        findSingleMatch(block, 'title="([^"]+)"')
      ).replace(/<[^>]+>/g, '').trim()
      if (!title) continue
      const poster = findSingleMatch(block, 'data-src="([^"]+)"') ||
        findSingleMatch(block, '<img[^>]*src="((?:https?:)?//[^"]+)"')
      items.push({
        id: `veranimes:${url}`,
        type: isMovieBlock(block, url) ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
        name: title,
        title,
        latino: LATINO_RE.test(title),
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const path = LIST_PATHS[catId]
    if (!path) return []
    const page = Math.floor(skip / PAGE_SIZE) + 1
    const html = cleanHtml(await fetchHtml(`${HOST}/${path}&pag=${page}`, signal, DESKTOP_HEADERS))
    if (!html) return []
    const items = this._parseCards(html)
    return items.slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async search({ query, type, signal }) {
    const items = []
    const seen = new Set()
    // La serie principal a menudo cae en página 2+ (la 1 se llena de
    // especiales/películas — 'naruto' → Naruto y Shippuden en página 2).
    // Seguir la paginación mientras exista el enlace "Siguiente".
    for (let page = 1; page <= 5 && items.length < 60; page++) {
      const html = cleanHtml(await fetchHtml(
        `${HOST}/animes?buscar=${encodeURIComponent(query)}&pag=${page}`,
        signal, DESKTOP_HEADERS
      ))
      if (!html) break
      for (const it of this._parseCards(html)) {
        if (seen.has(it.url)) continue
        seen.add(it.url)
        items.push(it)
      }
      if (!/title="Siguiente/i.test(html)) break
    }
    const filtered = items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
    return type ? filtered.filter(it => it.type === type) : filtered
  },

  // Episodios de la ficha /anime/{slug}: data-sl + `var eps = ["N",...]`.
  // El valor del array ES el número de episodio y el sufijo /ver/{sl}-{ep}
  // (el JS del sitio genera los enlaces igual: './ver/'+sl+'-'+epn).
  _parseEpisodes(html) {
    const sl = findSingleMatch(html, 'data-sl="([^"]+)"')
    const raw = findSingleMatch(html, 'var\\s+eps\\s*=\\s*(\\[[^\\]]*\\])')
    if (!sl || !raw) return { sl, list: [] }
    let arr = []
    try { arr = JSON.parse(raw) } catch { /* array JS malformado */ }
    if (!Array.isArray(arr)) arr = []
    const seen = new Set()
    const list = []
    for (const v of arr) {
      const ep = parseInt(v, 10)
      if (!Number.isFinite(ep) || seen.has(ep)) continue
      seen.add(ep)
      const epUrl = `${HOST}/ver/${sl}-${String(v).trim()}`
      list.push({ id: `veranimes:${epUrl}`, name: `Episodio ${ep}`, season: 1, episode: ep, url: epUrl })
    }
    list.sort((a, b) => a.episode - b.episode)
    return { sl, list }
  },

  async getMeta({ id, signal }) {
    let url = id.replace(/^veranimes:/, '')
    // Un id de episodio (/ver/{sl}-{ep}) apunta a su ficha /anime/{sl}.
    const verM = url.match(/\/ver\/(.+)-\d+\/?$/)
    if (verM) url = `${HOST}/anime/${verM[1]}`
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null

    const title = decodeEntities(
      findSingleMatch(html, 'class="ti"[^>]*>\\s*<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/<[^>]+>/g, '').replace(/\s*[|–-]\s*[^|–-]*$/, '').replace(/^Ver\s+/i, '').trim()

    // El src es siempre el placeholder ./cdn/img/anime.png — el póster
    // real viaja en data-src.
    let poster = findSingleMatch(html, '<figure class="i">[\\s\\S]*?data-src="([^"]+)"') ||
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"')
    if (!poster || /cdn\/img\/anime\.png/.test(poster)) {
      poster = findSingleMatch(html, '<figure class="i">[\\s\\S]*?<img[^>]*src="((?:https?:)?//[^"]+)"') || poster
    }

    const description = decodeEntities(
      findSingleMatch(html, 'class="tx"[^>]*>[\\s\\S]*?<p[^>]*>([\\s\\S]*?)</p>') ||
      findSingleMatch(html, 'og:description"\\s*content="([^"]*)"')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    const genres = findMultipleMatches(html, 'class="gn"[^>]*>([\\s\\S]*?)</ul>')
      .flatMap(m => findMultipleMatches(m[1], '<a[^>]*>([^<]+)</a>'))
      .map(m => decodeEntities(m[1]).trim()).filter(Boolean)

    const kindTag = findSingleMatch(html, '<span class="t">([^<]*)</span>')
    const isMovie = /pel[ií]cula|movie/i.test(kindTag) || /class="[^"]*movie/.test(html)
    const year = parseInt(findSingleMatch(html, '<span class="a">((?:19|20)\\d{2})</span>'), 10) ||
      parseInt(findSingleMatch(html, '((?:19|20)\\d{2})'), 10) || null

    const { list: episodes } = this._parseEpisodes(html)

    return {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
      name: title,
      title,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      backdrop: poster ? absoluteUrl(poster, HOST) : null,
      description,
      genres,
      year,
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, season, episode, signal }) {
    let url = id.replace(/^veranimes:/, '')
    let html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return []

    // Ítem de ficha /anime/{slug}: localizar el episodio pedido (o el
    // primero) en el array eps y saltar a su página /ver/{sl}-{ep}.
    if (/\/anime\//.test(url) && !/data-encrypt=/.test(html)) {
      const { sl, list } = this._parseEpisodes(html)
      if (!sl || !list.length) return []
      const wanted = episode != null
        ? list.find(e => e.episode === Number(episode)) || list.find(e => e.episode >= Number(episode)) || list[list.length - 1]
        : list[0]
      url = wanted.url
      html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
      if (!html) return []
    }

    const streams = []
    const seen = new Set()
    const lang = LATINO_RE.test(findSingleMatch(html, '<h2[^>]*>([\\s\\S]*?)</h2>') + url) ? 'LAT' : 'VOSE'
    const push = (rawUrl, label) => {
      const link = String(rawUrl || '').trim()
      if (!/^https?:/i.test(link) || SKIP_STREAM.test(link) || seen.has(link)) return
      seen.add(link)
      const server = detectServerFromUrl(link)
      const name = label || server
      streams.push({
        name: `${name} (${lang})`,
        url: link,
        streamType: normalizeServer(server),
        referer: HOST,
        quality: '',
        server,
        lang,
        pluginName: 'VerAnimes',
        pluginId: 'plurtasko',
      })
    }

    // Token del player → POST urlencoded acc=opt&i={token} a /process con
    // Referer de la página del episodio → <li encrypt="hex" title="Srv">.
    const enc = findSingleMatch(html, 'data-encrypt="([^"]+)"')
    if (enc) {
      const body = await postHtml(`${HOST}/process`, `acc=opt&i=${encodeURIComponent(enc)}`, signal, {
        Referer: url,
        'X-Requested-With': 'XMLHttpRequest',
      })
      for (const m of findMultipleMatches(body, '<li[^>]*encrypt="([0-9a-fA-F]+)"[^>]*>([\\s\\S]*?)</li>')) {
        const label = findSingleMatch(m[0], 'title="([^"]+)"') ||
          decodeEntities(findSingleMatch(m[2], '<span[^>]*>([\\s\\S]*?)</span>')).trim()
        push(hex2a(m[1]), label)
      }
    }

    // Fallback: iframes literales en la página del episodio.
    if (!streams.length) {
      for (const m of findMultipleMatches(html, '<iframe[^>]*src=["\']([^"\']+)["\']')) {
        push(absoluteUrl(m[1], HOST), '')
      }
    }
    return streams
  },

  // Portada: sección "Nuevos episodios agregados" (div.ul.episodes) con
  // tarjetas /ver/{sl}-{ep} — id de ficha para que abrir el item resuelva.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(HOST, signal, DESKTOP_HEADERS))
    if (!html) return []
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article class="li">([\\s\\S]*?)</article>')) {
      const block = m[1]
      const href = findSingleMatch(block, 'href="([^"]*/ver/[^"]+)"')
      if (!href) continue
      const epUrl = normHref(href)
      const epM = epUrl.match(/\/ver\/(.+)-(\d+)\/?$/)
      if (!epM || seen.has(epUrl)) continue
      seen.add(epUrl)
      const [, sl, epStr] = epM
      const episode = parseInt(epStr, 10)
      const title = decodeEntities(
        findSingleMatch(block, '<h3[^>]*>\\s*<a[^>]*>([\\s\\S]*?)</a>') ||
        findSingleMatch(block, 'title="Ver\\s+([^"]+?)\\s+episodio\\s+\\d+"')
      ).replace(/<[^>]+>/g, '').replace(/\s*episodio\s*\d+\s*$/i, '').trim()
      if (!title) continue
      const poster = findSingleMatch(block, 'data-src="([^"]+)"') ||
        findSingleMatch(block, '<img[^>]*src="((?:https?:)?//[^"]+)"')
      items.push({
        id: `veranimes:${HOST}/anime/${sl}`,
        type: CONTENT_TYPES.ANIME,
        name: `${title} E${episode}`,
        title,
        episode,
        latino: LATINO_RE.test(title),
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url: epUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
