// MundoDonghua channel — ported from Balandro's mundodonghuaxyz.py.
// Donghua (anime chino) sub español. Catálogo HTML (.item cards); las
// fichas listan episodios /ver/{slug}/{n}. Los players van empaquetados
// en eval(p.a.c.k.e.r) — radix 33/62 — que tras unpack revelan:
//   · iframes literales: filemoon/voe/vgembed…
//   · jwplayer "asura": sources:[{file:"…/redirector.php?slug=…"}] (HLS)
//   · tabs tamamo/protea: ajax api_donghua.php?slug=X → [{url:token}] →
//     iframe mdnemonicplayer.xyz / mdplayer.xyz …/dmplayer.php?key=TOKEN

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'
import { unpackPackedScripts } from '../resolver.js'

const HOST = 'https://www.mundodonghua.xyz/'
const HEADERS = { 'Referer': HOST }

const cleanTitle = (t) => decodeEntities(t || '')
  .split('Episodio')[0].split('Capitulo')[0].split('Season')[0]
  .replace(/\s*Sub\s*Espa[ñn]ol\s*/i, '').replace(/\s+/g, ' ').trim()

function parseItems(html) {
  const bloque = findSingleMatch(html, '> Lista de([\\s\\S]*?)</center>') ||
    findSingleMatch(html, '> Resultados de la busqueda([\\s\\S]*?)<center>') || html
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(bloque, '<div class="item[^"]*">([\\s\\S]*?)</div>\\s*</div>\\s*</div>')) {
    const block = m[1]
    const url = findSingleMatch(block, '<a href="([^"]+)"')
    const title = cleanTitle(findSingleMatch(block, '<h5[^>]*>([\\s\\S]*?)</h5>'))
    if (!url || !title || seen.has(url)) continue
    seen.add(url)
    const thumb = findSingleMatch(block, '<img src="([^"]+)"')
    items.push({
      id: `mundodonghua:${absoluteUrl(url, HOST)}`,
      type: CONTENT_TYPES.SERIES,
      name: title,
      title,
      poster: absoluteUrl(thumb, HOST) || null,
      url: absoluteUrl(url, HOST),
      pluginId: 'plurtasko',
    })
  }
  return items
}

export const mundodonghua = {
  id: 'mundodonghua',
  name: 'MundoDonghua',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'mundodonghua-all', name: 'MundoDonghua: Donghuas', type: CONTENT_TYPES.SERIES },
    { id: 'mundodonghua-emision', name: 'MundoDonghua: En emisión', type: CONTENT_TYPES.SERIES },
    { id: 'mundodonghua-finalizados', name: 'MundoDonghua: Finalizados', type: CONTENT_TYPES.SERIES },
  ],

  _catalogUrl(catId, page) {
    const base = {
      'mundodonghua-all': 'lista-donghuas',
      'mundodonghua-emision': 'lista-donghuas-emision',
      'mundodonghua-finalizados': 'lista-donghuas-finalizados',
    }[catId]
    return base ? `${HOST}${base}${page > 1 ? `/${page}` : ''}` : null
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / 24) + 1
    const url = this._catalogUrl(catId, page)
    if (!url) return []
    const html = cleanHtml(await fetchHtml(url, signal, HEADERS))
    return parseItems(html).slice(skip % 24, skip % 24 + top)
  },

  async search({ query, signal }) {
    const html = cleanHtml(await fetchHtml(`${HOST}busquedas/${encodeURIComponent(query)}`, signal, HEADERS))
    return parseItems(html).filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^mundodonghua:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, HEADERS))
    if (!html) return null
    const title = cleanTitle(findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || findSingleMatch(html, '<title>([\\s\\S]*?)</title>'))
    const poster = absoluteUrl(
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"') ||
      findSingleMatch(html, 'class="[^"]*img[^"]*"[\\s\\S]*?<img[^>]*src="([^"]*)"'), HOST)
    const description = decodeEntities(
      findSingleMatch(html, 'meta name="description"\\s*content="([^"]*)"') ||
      findSingleMatch(html, 'class="[^"]*(?:sinopsis|description|details)[^"]*"[^>]*>([\\s\\S]*?)</')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

    const episodes = []
    const seen = new Set()
    const bloque = findSingleMatch(html, 'Lista\\s*de\\s*Episodios<([\\s\\S]*?)</ul>') || html
    // Slug propio para acotar los /ver/: cuando el bloque "Lista de
    // Episodios" no aparece, el fallback a `html` recogía links de otras
    // fichas (relacionados/footer).
    const ownSlug = (url.match(/\/([^/?#]+)\/?$/) || [])[1] || ''
    for (const m of findMultipleMatches(bloque, '<a href="([^"]+)"[\\s\\S]*?<img src="([^"]+)"[\\s\\S]*?<blockquote[^>]*>([\\s\\S]*?)</blockquote>')) {
      const epUrl = absoluteUrl(m[1], HOST)
      if (!/\/ver\//.test(epUrl) || (ownSlug && !epUrl.includes(`/${ownSlug}/`)) || seen.has(epUrl)) continue
      seen.add(epUrl)
      const epTitle = decodeEntities(m[3]).trim()
      const epNum = parseInt(findSingleMatch(epTitle, '-\\s*(\\d+)\\s*$') || '0', 10) || episodes.length + 1
      episodes.push({ id: `mundodonghua:${epUrl}`, name: `1x${epNum} ${epTitle}`, season: 1, episode: epNum, url: epUrl })
    }
    episodes.sort((a, b) => a.episode - b.episode)
    return {
      id, type: CONTENT_TYPES.SERIES, name: title, title,
      poster: poster || null, backdrop: poster || null, description, episodes, url, pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^mundodonghua:/, '')
    const html = await fetchHtml(url, signal, HEADERS)
    if (!html) return []
    const streams = []
    const seen = new Set()
    const push = (embed, lang) => {
      const u = absoluteUrl(embed.replace(/\\\//g, '/').replace(/\\+$/, ''), HOST)
      if (!/^https?:/i.test(u) || seen.has(u)) return
      seen.add(u)
      const server = detectServerFromUrl(u)
      streams.push({
        name: `${server} (${lang})`,
        lang,
        url: u,
        streamType: normalizeServer(server),
        quality: '',
        server,
        pluginName: 'MundoDonghua',
        pluginId: 'plurtasko',
      })
    }

    const unpacked = []
    for (const b of unpackPackedScripts(html)) {
      unpacked.push(b, ...unpackPackedScripts(b))
    }
    const slugs = []
    for (const u of unpacked) {
      // iframes literales y sources de jwplayer — el unpacked conserva los
      // backslashes dobles del payload (src=\\"url\\"): \\* cubre 0, 1 o 2.
      for (const m of u.matchAll(/src=\\*"([^"]+)/g)) push(m[1], 'VOSE')
      for (const m of u.matchAll(/file:\s*"([^"]+redirector\.php\?slug=[^"]+)"/g)) push(m[1], 'VOSE')
      for (const m of u.matchAll(/"file"\s*:\s*"(https?:[^"]+)"/g)) push(m[1], 'VOSE')
      // slugs tamamo/protea → api_donghua
      for (const m of u.matchAll(/"slug":"([^"]+)"/g)) slugs.push(m[1])
    }

    // api_donghua.php?slug=X → [{url:token}] → iframe dmplayer.php?key=TOKEN
    const apiResults = await Promise.all(slugs.slice(0, 6).map(async (slug) => {
      const res = await fetchHtml(`${HOST}api_donghua.php?slug=${encodeURIComponent(slug)}`, signal, { 'Referer': url })
      const token = findSingleMatch(res, '"url":"([^"]+)"')
      return token || ''
    }))
    // Los dos dominios del dmplayer: tamamo→mdnemonicplayer, protea→mdplayer.
    // Con un solo slug no sabemos cuál es: se emiten ambos y el resolver
    // descarta el que no responda (misma respuesta del sitio).
    for (const token of apiResults) {
      if (!token) continue
      push(`https://www.mdnemonicplayer.xyz/nemonicplayer/dmplayer.php?key=${encodeURIComponent(token)}`, 'VOSE')
      push(`https://www.mdplayer.xyz/nemonicplayer/dmplayer.php?key=${encodeURIComponent(token)}`, 'VOSE')
    }
    return streams
  },

  // lista-episodios: últimos caps publicados.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(`${HOST}lista-episodios`, signal, HEADERS))
    if (!html) return []
    const bloque = findSingleMatch(html, '> Lista de([\\s\\S]*?)</center>') || html
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(bloque, '<div class="item[^"]*">([\\s\\S]*?)</div>\\s*</div>\\s*</div>')) {
      const block = m[1]
      const epUrl = absoluteUrl(findSingleMatch(block, '<a href="([^"]+)"'), HOST)
      const title = decodeEntities(findSingleMatch(block, '<h5[^>]*>([\\s\\S]*?)</h5>')).trim()
      if (!epUrl || !title || seen.has(epUrl)) continue
      seen.add(epUrl)
      const thumb = findSingleMatch(block, '<img src="([^"]+)"')
      const epNum = parseInt(findSingleMatch(title, 'Episodio\\s*(\\d+)') || '1', 10)
      items.push({
        id: `mundodonghua:${epUrl}`,
        type: CONTENT_TYPES.SERIES,
        name: title,
        title: title.replace(/\s*Episodio\s*\d+\s*/i, '').trim() || title,
        season: 1,
        episode: epNum,
        poster: absoluteUrl(thumb, HOST) || null,
        url: epUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
