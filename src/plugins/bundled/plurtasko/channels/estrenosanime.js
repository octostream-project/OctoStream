// EstrenosAnime channel — ported from Balandro's estrenosanime.py.
// Sitio Astro con tema Zoro/HiAnime: tarjetas .flw-item, episodios
// /ver/{slug}/episodio-N y player por API JSON /ajax/episode/servers +
// /ajax/server/{id} (embeds + mirrors multiserver cifrados).

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postJson, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { httpGetText } from '../../../../utils/httpClient.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://estrenosanime.net/'
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}
const XHR = { ...DESKTOP_HEADERS, 'X-Requested-With': 'XMLHttpRequest' }
// Trackers de descarga/mirror que no se pueden reproducir.
const SKIP_STREAM = /krakenfiles|1fichier|vikingfile|transfer|^https?:\/\/sb|youtube\.com\/embed|trailer/i

// Sección "Catálogo" -> path del listado y filtro de tipo.
const LIST_PAGES = {
  'estrenosanime-ultimo': 'ultimo-actualizado',
  'estrenosanime-anime': 'ultimo-anime',
  'estrenosanime-emision': 'estado/En+Emision',
  'estrenosanime-finalizados': 'estado/Completado',
  'estrenosanime-popular': 'popular',
  'estrenosanime-latino': 'ultimo-latino',
  'estrenosanime-peliculas': 'tipo/Pelicula',
}

function stripSerieName(t) {
  let s = ` ${t} `
  s = s.split(/\s(Season|season|Temporada|temporada|Movie|Especiales|Especial|Specials?|\(TV\)|\(Latino\)|Jap[oó]n[eé]s|2nd|3rd|[4-9]th|[ST]\d)/i)[0] || s
  // ': ' no se puede cortar a secas — "Re: Zero" quedaba "Re". Solo se
  // descarta el sufijo si la primera parte tiene al menos dos palabras.
  const colonIdx = s.indexOf(': ')
  if (colonIdx > 0 && s.slice(0, colonIdx).trim().includes(' ')) s = s.slice(0, colonIdx)
  return s.trim() || t.trim()
}

function cardType(block, url) {
  const info = findSingleMatch(block, '<div class="fd-infor">([\\s\\S]*?)</div>') || ''
  if (/Pelicula|Movie/i.test(info) || /-movie\b/i.test(url)) return CONTENT_TYPES.MOVIE
  return CONTENT_TYPES.ANIME
}

export const estrenosanime = {
  id: 'estrenosanime',
  name: 'EstrenosAnime',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.ANIME, CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'estrenosanime-ultimo', name: 'EstrenosAnime: Catálogo', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-anime', name: 'EstrenosAnime: Últimos animes', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-emision', name: 'EstrenosAnime: En emisión', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-finalizados', name: 'EstrenosAnime: Finalizados', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-popular', name: 'EstrenosAnime: Más populares', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-latino', name: 'EstrenosAnime: En latino', type: CONTENT_TYPES.ANIME },
    { id: 'estrenosanime-peliculas', name: 'EstrenosAnime: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  // Tarjetas .flw-item: link /anime/{slug} (ficha) o /ver/{slug}/episodio-N
  // (últimos episodios). conEps=true devuelve items de episodio.
  _parseCards(html, { typeFilter, conEps } = {}) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<div class="flw-item[^"]*">([\\s\\S]*?)<div class="clearfix"></div>')) {
      const block = m[1]
      const href = findSingleMatch(block, 'class="film-poster-ahref" href="([^"]+)"') ||
        findSingleMatch(block, 'href="([^"]+)"')
      const title = decodeEntities(findSingleMatch(block, 'title="([^"]+)"') || findSingleMatch(block, 'alt="([^"]+)"')).trim()
      if (!href || !title) continue
      const url = absoluteUrl(href, HOST)
      if (seen.has(url)) continue
      seen.add(url)
      const poster = findSingleMatch(block, 'class="film-poster-img"[^>]*src="([^"]+)"') ||
        findSingleMatch(block, 'data-src="([^"]+)"') || findSingleMatch(block, '<img[^>]*src="([^"]+)"')
      const latino = /tick-item-latino|-latino\//i.test(block + url) || /\(Latino\)/i.test(title)
      const epMatch = url.match(/\/episodio-(\d+)/)

      if (conEps || epMatch) {
        if (!epMatch) continue
        const episode = parseInt(findSingleMatch(block, 'tick-item[^"]*">EP\\s*(\\d+)') || epMatch[1], 10)
        const slug = url.replace(/^.*?\/ver\//, '').replace(/\/episodio-\d+.*$/, '')
        items.push({
          id: `estrenosanime:${url}`,
          type: CONTENT_TYPES.ANIME,
          name: `${title} E${episode}`,
          title: stripSerieName(title),
          episode,
          latino,
          poster: poster ? absoluteUrl(poster, HOST) : null,
          url,
          pluginId: 'plurtasko',
        })
        continue
      }
      if (!/\/anime\//.test(url)) continue
      const type = cardType(block, url)
      if (typeFilter === CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.MOVIE) continue
      if (typeFilter === CONTENT_TYPES.ANIME && type === CONTENT_TYPES.MOVIE) continue
      items.push({
        id: `estrenosanime:${url}`,
        type,
        name: title,
        title,
        latino,
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const path = LIST_PAGES[catId]
    if (!path) return []
    const page = Math.floor(skip / 24) + 1
    const url = `${HOST}${path}${page > 1 ? `?page=${page}` : ''}`
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    const type = catId === 'estrenosanime-peliculas' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME
    const items = this._parseCards(html, { typeFilter: type })
    return items.slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    // API de autocompletado: JSON con title/url/type/languageClass.
    try {
      const raw = await httpGetText(`${HOST}ajax/search/suggest?keyword=${encodeURIComponent(query)}`, XHR, signal)
      const data = JSON.parse(raw)
      const items = []
      const seen = new Set()
      for (const r of data?.items || []) {
        const url = absoluteUrl(r?.url, HOST)
        const title = decodeEntities(String(r?.title || '')).trim()
        if (!url || !title || !/\/anime\//.test(url) || seen.has(url)) continue
        seen.add(url)
        const isMovie = /pelicula|movie/i.test(r?.type || '') || /-movie\b/i.test(url)
        const itemType = isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME
        if (type === CONTENT_TYPES.MOVIE && !isMovie) continue
        if (type === CONTENT_TYPES.ANIME && isMovie) continue
        items.push({
          id: `estrenosanime:${url}`,
          type: itemType,
          name: title,
          title,
          year: r?.release ? parseInt(r.release, 10) : null,
          latino: r?.languageClass === 'latino',
          poster: r?.imageUrl ? absoluteUrl(r.imageUrl, HOST) : null,
          url,
          pluginId: 'plurtasko',
        })
      }
      if (items.length) return items.filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
    } catch { /* cae a SSR */ }
    const html = cleanHtml(await fetchHtml(`${HOST}search?keyword=${encodeURIComponent(query)}`, signal, DESKTOP_HEADERS))
    return this._parseCards(html, { typeFilter: type }).filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  // Devuelve la URL /ver/{slug}/episodio-{ep} de la ficha /anime/{slug}.
  _verUrl(animeUrl, ep = 1) {
    return animeUrl.replace('/anime/', '/ver/').replace(/\/?$/, '') + `/episodio-${ep}`
  },

  async _episodes(animeUrl, signal) {
    // La lista de episodios se sirve en la página del episodio 1.
    const html = cleanHtml(await fetchHtml(this._verUrl(animeUrl), signal, DESKTOP_HEADERS))
    if (!html) return []
    const episodes = []
    const seen = new Set()
    // Solo episodios del propio anime — la página del episodio 1 lleva
    // un rail "últimos capítulos" con /ver/otro-anime/episodio-N.
    const slug = (animeUrl.match(/\/anime\/([^/]+)/) || [])[1]
    for (const m of findMultipleMatches(html, 'title="Episodio\\s*([^"]*)"[^>]*href="([^"]+)"')) {
      const epUrl = absoluteUrl(m[2], HOST)
      if (slug && !epUrl.includes(`/ver/${slug}/`)) continue
      if (seen.has(epUrl)) continue
      seen.add(epUrl)
      const num = parseInt(m[1], 10) || episodes.length + 1
      episodes.push({
        id: `estrenosanime:${epUrl}`,
        name: `Episodio ${num}`,
        season: 1,
        episode: num,
        url: epUrl,
      })
    }
    episodes.sort((a, b) => a.episode - b.episode)
    return episodes
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^estrenosanime:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h2[^>]*class="[^"]*film-name[^"]*"[^>]*>([\\s\\S]*?)</h2>') ||
      findSingleMatch(html, 'class="dynamic-name[^"]*"[^>]*>([\\s\\S]*?)</a>') ||
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/\s*[|–-]\s*[^|–-]*$/, '').replace(/^Ver\s+/i, '').trim()
    const poster = findSingleMatch(html, 'class="film-poster-img"[^>]*src="([^"]+)"') ||
      findSingleMatch(html, 'og:image"\\s*content="([^"]*)"')
    const description = decodeEntities(
      findSingleMatch(html, '<div class="description"[^>]*>([\\s\\S]*?)</div>') ||
      findSingleMatch(html, 'og:description"\\s*content="([^"]*)"')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    // (19|20) capturaba solo el siglo → año 20. El grupo debe envolver todo.
    const year = parseInt(findSingleMatch(html, '((?:19|20)\\d{2})'), 10) || null
    const episodes = /\/anime\//.test(url) ? await this._episodes(url, signal) : []
    return {
      id,
      type: /pelicula|movie/i.test(url) ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
      name: title,
      title,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      backdrop: poster ? absoluteUrl(poster, HOST) : null,
      description,
      year,
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, season, episode, signal }) {
    let url = id.replace(/^estrenosanime:/, '')
    // Ítem de ficha /anime/{slug} (catálogo movies/search): data-slug/num
    // solo existen en la página del episodio — ir a la del episodio pedido.
    if (/\/anime\//.test(url)) url = this._verUrl(url, episode || 1)
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return []
    const dSlug = findSingleMatch(html, 'data-slug="([^"]+)"')
    const dNum = findSingleMatch(html, 'data-num="([^"]+)"')
    if (!dSlug || !dNum) return []
    const latino = /-latino\b/i.test(url)

    let list
    try {
      const raw = await httpGetText(
        `${HOST}ajax/episode/servers?slug=${encodeURIComponent(dSlug)}&num=${encodeURIComponent(dNum)}`,
        { ...XHR, Referer: url, slug: dSlug, num: dNum }, signal
      )
      list = JSON.parse(raw)
    } catch { return [] }
    if (!list?.status) return []

    const streams = []
    const seen = new Set()
    const lang = latino ? 'LAT' : 'VOSE'
    const push = (embed, srvName) => {
      embed = decodeEntities(String(embed || '')).replace(/&amp;/g, '&').trim()
      const link = absoluteUrl(embed, HOST)
      if (!/^https?:/i.test(link) || SKIP_STREAM.test(link) || seen.has(link)) return
      seen.add(link)
      const server = srvName && srvName !== 'multiserver' ? srvName : detectServerFromUrl(link)
      streams.push({
        name: `${server} (${lang})`,
        url: link,
        streamType: normalizeServer(server),
        quality: '',
        server,
        lang,
        pluginName: 'EstrenosAnime',
        pluginId: 'plurtasko',
      })
    }

    // Solo servidores EMBED — los DOWNLOAD son enlaces de descarga.
    const embeds = (list.servers || []).filter(s => s?.type === 'EMBED')
    await Promise.all(embeds.map(async (srv) => {
      let link = ''
      try {
        const raw = await httpGetText(`${HOST}ajax/server/${srv.id}`, { ...XHR, Referer: url }, signal)
        link = JSON.parse(raw)?.link || ''
      } catch { return }
      if (!link) return
      // Multiserver: listado con go_to_player → descifrado por API.
      if (/\/multiserver\./.test(link)) {
        const sub = await fetchHtml(link, signal, DESKTOP_HEADERS)
        const enc = findMultipleMatches(sub || '', '<li onclick="go_to_player[^\'"]*[\'"]([^\'"]+)[\'"]')
        await Promise.all(enc.map(async (m) => {
          try {
            const dec = await postJson('https://multiserver.sbs/embed/api/decrypt-stream',
              { encrypted: m[1] }, signal, XHR)
            push(dec?.url || dec?.data?.url || '', 'multiserver')
          } catch { /* mirror caído */ }
        }))
        return
      }
      push(link, srv.name)
    }))
    return streams
  },

  // Últimos episodios publicados (tarjetas /ver/{slug}/episodio-N con EP N).
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(`${HOST}ultimo-episodios`, signal, DESKTOP_HEADERS))
    if (!html) return []
    return this._parseCards(html, { conEps: true }).slice(0, top)
  },
}
