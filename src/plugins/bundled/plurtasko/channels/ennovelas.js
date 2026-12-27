// EnNovelasTv channel — ported from Balandro's ennovelastv.py.
// WP de telenovelas latinoamericanas: tarjetas <article> con data-img,
// episodios /{novela}-capitulo-N/, y streams por varias vías
// (data-src de opciones, ?do=watch, iframe.php AJAX, ?do=downloads).

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { httpGetText } from '../../../../utils/httpClient.js'
import { isFetchableUrl } from '../../../netguard.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://l.ennovelas-tv.com/'
// UA completo: el truncado (sin "(KHTML, like Gecko)") era marcado como bot
// y el sitio devolvía 403 con cualquier fetch directo (dic/2026).
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}
const SKIP_URL = /\/wp-admin\/|\/lylxan\.|\/live\.demand\.|\/argtesa\./i

// GET auxiliar: una respuesta vacía/corta es legítima en estas rutas
// (iframe.php devuelve '' como señal de "sin más mirrors") — no debe
// pasar por fetchHtml, que la clasificaría 'down' y marcaría el dominio.
async function auxGet(url, signal, extraHeaders) {
  // Mismo gate SSRF que fetchHtml: vo_theme_dir/linkSrv salen del HTML de
  // la página — un tLink hostil apuntaba a la LAN o a 169.254.x.x.
  if (!isFetchableUrl(url)) return ''
  try { return await httpGetText(url, { ...DESKTOP_HEADERS, ...(extraHeaders || {}) }, signal) || '' } catch { return '' }
}

// Reescrituras del .py: dominios espejo y APIs del tema "vostream".
function normalizeEmbed(url) {
  let u = (url || '').trim().replace(/&amp;/g, '&')
  if (u.startsWith('//')) u = 'https:' + u
  if (u.includes('api.mycdn.moe/uqlink.php?id=')) u = u.replace(/.*uqlink\.php\?id=/, 'https://uqload.com/embed-')
  else if (u.includes('api.mycdn.moe/dourl.php?id=')) u = u.replace(/.*dourl\.php\?id=/, 'https://dood.to/e/')
  else if (u.includes('api.mycdn.moe/dl/?uptobox=')) u = u.replace(/.*uptobox=/, 'https://uptobox.com/')
  else if (u.startsWith('http://vidmoly/')) u = u.replace('http://vidmoly/w/', 'https://vidmoly/embed-').replace('http://vidmoly/', 'https://vidmoly/')
  else if (/^https?:\/\/(sr|video)\.ennovelas\.(net|watch)\//.test(u)) u = u.replace(/https?:\/\/[^/]+\//, 'https://waaw.to/')
  else if (u.startsWith('https://reproductor.telenovelas-turcas.com.es/')) u = u.replace('https://reproductor.telenovelas-turcas.com.es/', 'https://waaw.to/')
  else if (u.startsWith('https://novelas360.cyou/')) u = u.replace('https://novelas360.cyou/', 'https://waaw.to/').replace('/player/', '/')
  else if (u.includes('/e//')) u = u.replace('/e//', '/e/')
  else if (u.includes('/www.ok.ru/videoembed/video/')) u = u.replace('/www.ok.ru/videoembed/video/', '/ok.ru/videoembed/')
  else if (u.includes(':2096/')) u = u.replace(':2096/', '/')
  return u
}

function serieName(title) {
  let s = decodeEntities(title).trim()
  for (const cut of [' (', '(En Espanol)', 'En Español', '[Español Subtitulado]', '[SUB Espanol]',
    ' Temporada', ' Capitulos', ' Capítulos', ' Capitulo', ' Capítulo']) {
    if (s.includes(cut)) s = s.split(cut)[0]
  }
  return s.trim() || s
}

export const ennovelas = {
  id: 'ennovelas',
  name: 'EnNovelas',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.SERIES, CONTENT_TYPES.DORAMA],
  host: HOST,

  catalogs: [
    { id: 'ennovelas-series', name: 'EnNovelas: Series', type: CONTENT_TYPES.SERIES },
    { id: 'ennovelas-episodios', name: 'EnNovelas: Últimos capítulos', type: CONTENT_TYPES.SERIES },
  ],

  // Tarjetas <article>: href + title + data-img. En búsqueda, las entradas
  // "…Capitulo/Capítulo…" son episodios sueltos reproducibles.
  _parseCards(html, { conEps } = {}) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article(.*?)</article>')) {
      const block = m[1]
      const url = absoluteUrl(findSingleMatch(block, '<a href="(.*?)"'), HOST)
      const title = decodeEntities(findSingleMatch(block, 'title="(.*?)"').replace(/&#8211;|–/g, '')).trim()
      if (!url || !title || /\/movies\//.test(url) || seen.has(url)) continue
      seen.add(url)
      const poster = absoluteUrl(findSingleMatch(block, 'data-img="(.*?)"'), HOST)
      const year = findSingleMatch(block, '(\\d{4})')
      const isEp = conEps || /-capitulo-\d+|capitulos?\s*[-:]?\s*\d+/i.test(url + ' ' + title)
      if (isEp) {
        const season = parseInt(findSingleMatch(block, '>Temporada\\s*(.*?)</span>') || findSingleMatch(title, '[Tt]emporada\\s*(\\d+)') || '1', 10)
        const episode = parseInt(findSingleMatch(block, '<span>Cap[^<]*<span>(.*?)</span>') || findSingleMatch(title, '[Cc]ap[ií]tulos?\\s*(\\d+)') || findSingleMatch(url, 'capitulo-(\\d+)') || '1', 10)
        const base = serieName(title)
        items.push({
          id: `ennovelas:${url}`,
          type: CONTENT_TYPES.SERIES,
          name: `S${season}E${episode} ${base}`,
          title: base,
          season,
          episode,
          poster: poster || null,
          url,
          pluginId: 'plurtasko',
        })
      } else {
        items.push({
          id: `ennovelas:${url}`,
          type: CONTENT_TYPES.SERIES,
          name: title,
          title,
          year: year ? parseInt(year, 10) : null,
          poster: poster || null,
          url,
          pluginId: 'plurtasko',
        })
      }
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    if (catId === 'ennovelas-episodios') {
      const html = cleanHtml(await fetchHtml(`${HOST}episodes11/`, signal, DESKTOP_HEADERS))
      const bloque = findSingleMatch(html, '>[Úu]ltimos Cap[ií]tulos<([\\s\\S]*?)>[Úu]ltimos Series<') || html
      return this._parseCards(bloque, { conEps: true }).slice(skip, skip + top)
    }
    const html = cleanHtml(await fetchHtml(`${HOST}series/`, signal, DESKTOP_HEADERS))
    return this._parseCards(html).slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    // Solo novelas (series/doramas) — ANIME/MOVIE no aplica.
    if (type && type !== CONTENT_TYPES.SERIES && type !== CONTENT_TYPES.DORAMA) return []
    const html = cleanHtml(await fetchHtml(`${HOST}search/${encodeURIComponent(query)}/`, signal, DESKTOP_HEADERS))
    // En búsqueda se mezclan fichas y episodios sueltos — conEps:true solo
    // en el rail "últimos capítulos" (forzaba TODA card a episodio aquí).
    return this._parseCards(html).filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^ennovelas:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/<[^>]+>/g, ' ')
      // '|'/'–' siempre separan sufijo del sitio; '-' solo con cola de
      // sufijo real ("online", "gratis", ≥2 tokens) — "Spider-Man" quedaba "Spider".
      .replace(/\s*[|–]\s*[^|–]*$/, '')
      .replace(/\s+-\s*(?:[^-]*(?:online|gratis|ennovelas|cap[ií]tulo)[^-]*|(?:\S+\s+){2,}\S+.*)$/i, '')
      .replace(/\s+/g, ' ').trim()
    const poster = absoluteUrl(findSingleMatch(html, 'data-img="([^"]*)"') ||
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"'), HOST)
    const description = decodeEntities(
      findSingleMatch(html, '<div[^>]*class="(?:wp-content|description|resumen|sinopsis|entry-content)[^"]*"[^>]*>([\\s\\S]*?)</div>') ||
      findSingleMatch(html, 'og:description"\\s*content="([^"]*)"') ||
      findSingleMatch(html, '<p[^>]*>([\\s\\S]*?)</p>')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    // Episodios: <ul class="eplist"> … <a class="epNum" href title><span>N</span>
    const episodes = []
    const seen = new Set()
    const eplist = findSingleMatch(html, '<ul class="eplist">([\\s\\S]*?)</ul>')
    if (eplist) {
      for (const m of findMultipleMatches(eplist, '<a class="epNum"([\\s\\S]*?)</a>')) {
        const block = m[1]
        const epUrl = absoluteUrl(findSingleMatch(block, 'href="(.*?)"'), HOST)
        const epTitle = decodeEntities(findSingleMatch(block, 'title="(.*?)"')).trim()
        const epNum = parseInt(findSingleMatch(block, '<span>(.*?)</span>') || '0', 10) || episodes.length + 1
        if (!epUrl || seen.has(epUrl)) continue
        seen.add(epUrl)
        const season = parseInt(findSingleMatch(epTitle + ' ' + epUrl, '[Tt]emporada\\s*(\\d+)') || '1', 10)
        episodes.push({ id: `ennovelas:${epUrl}`, name: epTitle || `Episodio ${epNum}`, season, episode: epNum, url: epUrl })
      }
      episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return {
      id,
      type: CONTENT_TYPES.SERIES,
      name: title,
      title,
      poster: poster || null,
      backdrop: poster || null,
      description,
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, season, episode, signal }) {
    const url = id.replace(/^ennovelas:/, '')
    const html = await fetchHtml(url, signal, DESKTOP_HEADERS)
    if (!html) return []
    const streams = []
    const seen = new Set()
    const push = (rawUrl) => {
      const link = normalizeEmbed(rawUrl)
      if (!/^https?:/i.test(link) || SKIP_URL.test(link) || seen.has(link)) return
      seen.add(link)
      const server = detectServerFromUrl(link)
      streams.push({
        name: `${server} (Lat)`,
        url: link,
        streamType: normalizeServer(server),
        quality: '',
        server,
        lang: 'LAT',
        pluginName: 'EnNovelas',
        pluginId: 'plurtasko',
      })
    }

    // 1) Embeds directos: data-title="Opción…" data-src=… + iframes data-src
    let embeds = findMultipleMatches(html, 'data-title="Opci[óo]n[\\s\\S]*?data-src="(.*?)"')
    if (!embeds.length) embeds = findMultipleMatches(html, '<iframe[^>]*data-src="(.*?)"')
    for (const m of embeds) push(m[1])

    // 2) Formularios watch/download de la página ?do=watch (POST → iframes)
    const watchHtml = await auxGet(`${url}?do=watch`, signal)
    const cleanWatch = cleanHtml(watchHtml || '')
    for (const m of findMultipleMatches(cleanWatch, '<form method="post"[\\s\\S]*?action="(.*?)"[\\s\\S]*?<input type="hidden"[\\s\\S]*?name="(.*?)"[\\s\\S]*?value="(.*?)"')) {
      const [link, type, value] = [m[1], m[2], m[3]]
      if (!link) continue
      const body = `${type}=${encodeURIComponent(value)}&submit=`
      const page = await postHtml(link, body, signal, { Referer: url })
      for (const im of findMultipleMatches(page || '', '<iframe[^>]*[sS][rR][cC]=["\']([^"\']+)["\']')) push(im[1])
      for (const tm of findMultipleMatches(page || '', '<td>Server[\\s\\S]*?href="(.*?)"')) push(tm[1])
    }

    // 3) AJAX iframe.php?id=POSTID&video=0..5 (tema "vostream")
    const tLink = findSingleMatch(html, 'var vo_theme_dir = "(.*?)"')
    const idLink = findSingleMatch(html, 'vo_postID = "(.*?)"')
    if (tLink && idLink) {
      for (let i = 0; i <= 5; i++) {
        const data = await auxGet(`${tLink}/temp/ajax/iframe.php?id=${idLink}&video=${i}`,
          signal, { 'x-requested-with': 'XMLHttpRequest', Referer: url })
        if (!data || !data.trim()) break
        let link = findSingleMatch(data, '<iframe[^>]*[sS][rR][cC]=["\']([^"\']+)["\']')
        if (!link) link = data.trim().startsWith('http') ? data.trim() : ''
        if (link) push(link)
      }
    }

    // 4) Tabla de servidores de ?do=downloads (muchos son mirrors reproducibles)
    const dlHtml = await auxGet(`${url}?do=downloads`, signal, { 'x-requested-with': 'XMLHttpRequest', Referer: url })
    for (const m of findMultipleMatches(dlHtml || '', '<td>Server[\\s\\S]*?href="(.*?)"')) push(m[1])

    // 5) Botón "btnServers" → página con iframes
    const linkSrv = findSingleMatch(cleanWatch, '<div id="btnServers">[\\s\\S]*?href="(.*?)"')
    if (linkSrv) {
      const data = await auxGet(linkSrv, signal, { Referer: HOST })
      for (const m of findMultipleMatches(data || '', '<iframe[^>]*[sS][rR][cC]=["\']([^"\']+)["\']')) push(m[1])
    }
    return streams
  },
}
