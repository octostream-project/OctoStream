// AnimeD23 channel — anime sub-español (wvw.animed23.com).
// WordPress propio: búsqueda ?s= con tarjetas article.bs (los article
// .d23-rec-card son un rail "Quizás te interese" — descartarlos), fichas
// /anime/{slug}/ y episodios /{postId}/capitulo/{slug}-ep-{n}/. La ficha
// solo publica los últimos 3 episodios (li.asan-episodio-item) — la lista
// completa sale del sitemap WP (post-sitemapN.xml). Streams — dos
// variantes de player según antigüedad del episodio:
//  vieja: iframe play.animed23.com/multiplayer/options.php?value={vid}
//         → mytsumi.com/multiplayer/contenedor.php?id={vid} con el JSON
//         literal `videoTabs` (tab_name/url/is_mp4/is_fake_player).
//  nueva: iframe animed23.online/container.php?id={vid} → &open=1
//         devuelve <button data-player-url data-player-label title="N·720p">.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { httpGetText } from '../../../../utils/httpClient.js'
import { findSingleMatch, findMultipleMatches, detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://wvw.animed23.com'
const DESKTOP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
}
const CONTENEDOR = 'https://mytsumi.com/multiplayer/contenedor.php?id='
const PLAY_REFERER = 'https://play.animed23.com/'

// Caché por sesión de los <loc> de los post-sitemaps (~4MB entre 4 ficheros)
// — sin ella cada getMeta descargaba todos los sitemaps del sitio.
const sitemapCache = new Map()

export const animed23 = {
  id: 'animed23',
  name: 'AnimeD23',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'animed23-ultimos', name: 'AnimeD23: Últimos episodios', type: CONTENT_TYPES.ANIME },
    { id: 'animed23-destacados', name: 'AnimeD23: Destacados', type: CONTENT_TYPES.ANIME },
  ],

  // Tarjetas de ficha /anime/{slug}: en búsqueda `<article class="bs">`,
  // en home las del slider `.sliderD23-slide`. Se ignoran los raíles
  // .d23-rec-card (recomendaciones) y .ast3-item (episodios).
  _parseCards(html) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article([^>]*)>([\\s\\S]*?)</article>')) {
      const cls = m[1] || ''
      const block = m[2]
      if (/d23-rec-card|ast3-item/i.test(cls)) continue
      const href = findSingleMatch(block, 'href="([^"]+)"')
      if (!href) continue
      const url = absoluteUrl(href, HOST)
      if (!/\/anime\//.test(url) || seen.has(url)) continue
      seen.add(url)
      const title = decodeEntities(
        (findSingleMatch(block, 'itemprop="headline"[^>]*>([\\s\\S]*?)</h2>') ||
        findSingleMatch(block, 'sliderD23-title[^>]*>[\\s\\S]*?<a[^>]*>([\\s\\S]*?)</a>') ||
        findSingleMatch(block, 'title="([^"]+)"') ||
        findSingleMatch(block, 'alt="([^"]+)"')).replace(/<[^>]+>/g, ' ')
      ).replace(/\s+/g, ' ').trim()
      if (!title) continue
      const poster = findSingleMatch(block, 'itemprop="image"[^>]*src="([^"]+)"') ||
        findSingleMatch(block, '<img[^>]*src="([^"]+)"')
      items.push({
        id: `animed23:${url}`,
        type: CONTENT_TYPES.ANIME,
        name: title,
        title,
        poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
        url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  // Tarjetas de episodio (home "últimos capítulos"): article.bs.ast3-item
  // con href /{postId}/capitulo/{slug}-ep-{n}/ y span.ast3-episodio "EP N".
  _parseEpisodeCards(html) {
    const items = []
    const seen = new Set()
    for (const m of findMultipleMatches(html, '<article[^>]*class="[^"]*ast3-item[^"]*"[^>]*>([\\s\\S]*?)</article>')) {
      const block = m[1]
      const href = findSingleMatch(block, 'href="([^"]+)"')
      if (!href) continue
      const url = absoluteUrl(href, HOST)
      if (!/\/capitulo\//.test(url) || seen.has(url)) continue
      seen.add(url)
      const epMatch = url.match(/-ep-(\d+)\//)
      const episode = parseInt(
        findSingleMatch(block, 'ast3-episodio"[^>]*>\\s*EP\\s*(\\d+)') || epMatch?.[1] || '', 10
      ) || null
      const title = decodeEntities(
        findSingleMatch(block, 'ast3-titulo"[^>]*>([\\s\\S]*?)</h2>') ||
        findSingleMatch(block, 'title="([^"]+)"') ||
        findSingleMatch(block, 'alt="([^"]+)"')
      ).trim()
      if (!title) continue
      const poster = findSingleMatch(block, '<img[^>]*src="([^"]+)"')
      items.push({
        id: `animed23:${url}`,
        type: CONTENT_TYPES.ANIME,
        name: episode ? `${title} E${episode}` : title,
        title,
        episode,
        poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
        url,
        pluginId: 'plurtasko',
      })
    }
    return items
  },

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const html = cleanHtml(await fetchHtml(`${HOST}/`, signal, DESKTOP_HEADERS))
    if (!html) return []
    const items = catId === 'animed23-ultimos'
      ? this._parseEpisodeCards(html)
      : catId === 'animed23-destacados'
        ? this._parseCards(html)
        : []
    return items.slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.ANIME && type !== CONTENT_TYPES.SERIES) return []
    const html = cleanHtml(await fetchHtml(`${HOST}/?s=${encodeURIComponent(query)}`, signal, DESKTOP_HEADERS))
    if (!html) return []
    return this._parseCards(html)
      .filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  // <loc> de todos los post-sitemap*.xml del índice /wp-sitemap.xml.
  async _episodeLocs(signal) {
    const cached = sitemapCache.get('locs')
    if (cached) return cached
    const index = await fetchHtml(`${HOST}/wp-sitemap.xml`, signal, DESKTOP_HEADERS)
    if (!index) return []
    const sitemaps = findMultipleMatches(index, '<loc>([^<]+)</loc>')
      .map(m => m[1])
      .filter(u => /post-sitemap\d*\.xml/.test(u))
    const locs = []
    await Promise.all(sitemaps.map(async (u) => {
      const xml = await fetchHtml(u, signal, DESKTOP_HEADERS)
      for (const m of findMultipleMatches(xml, '<loc>([^<]+)</loc>')) locs.push(m[1])
    }))
    sitemapCache.set('locs', locs)
    return locs
  },

  // Lista completa de episodios del anime vía sitemap — la ficha solo
  // lleva los últimos 3 (li.asan-episodio-item). Dedupe + sort por ep.
  async _episodes(animeUrl, signal) {
    const slug = (animeUrl.match(/\/anime\/([^/]+)/) || [])[1]
    if (!slug) return []
    const locs = await this._episodeLocs(signal)
    const episodes = []
    const seen = new Set()
    const prefix = `/capitulo/${slug}-ep-`
    for (const loc of locs) {
      if (!loc.includes(prefix) || seen.has(loc)) continue
      seen.add(loc)
      const m = loc.match(/\/(\d+)\/capitulo\/[a-z0-9-]+-ep-(\d+)\//i)
      const num = m ? parseInt(m[2], 10) : episodes.length + 1
      episodes.push({
        id: `animed23:${loc}`,
        name: `Episodio ${num}`,
        season: 1,
        episode: num,
        url: loc,
      })
    }
    episodes.sort((a, b) => a.episode - b.episode)
    return episodes
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^animed23:/, '')
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'og:title"\\s*content="([^"]*)"') ||
      findSingleMatch(html, '<title>([\\s\\S]*?)</title>')
    ).replace(/\s*\(\d{4}\)\s*Anime.*$/i, '').replace(/\s*[|–-]\s*[^|–-]*$/, '').replace(/^Ver\s+/i, '').trim()
    const poster = findSingleMatch(html, 'og:image"\\s*content="([^"]*)"') ||
      findSingleMatch(html, 'itemprop="image"[^>]*src="([^"]+)"')
    const description = decodeEntities(
      findSingleMatch(html, 'og:description"\\s*content="([^"]*)"')
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const year = parseInt(findSingleMatch(html, '((?:19|20)\\d{2})'), 10) || null
    const episodes = /\/anime\//.test(url) ? await this._episodes(url, signal) : []
    return {
      id,
      type: CONTENT_TYPES.ANIME,
      name: title,
      title,
      poster: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
      backdrop: poster ? absoluteUrl(decodeEntities(poster), HOST) : null,
      description,
      year,
      episodes,
      url,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, season, episode, signal }) {
    let url = id.replace(/^animed23:/, '')
    // Ítem de ficha: resolver la URL del episodio pedido vía sitemap.
    if (/\/anime\//.test(url)) {
      const eps = await this._episodes(url, signal)
      const ep = episode
        ? eps.find(e => e.episode === episode)
        : eps[eps.length - 1]
      if (!ep) return []
      url = ep.url
    }
    const html = cleanHtml(await fetchHtml(url, signal, DESKTOP_HEADERS))
    if (!html) return []
    // Salto 1: el iframe del episodio. Dos variantes de player:
    //  - viejo: play.animed23.com/multiplayer/options.php?value={vid}
    //  - nuevo: animed23.online/container.php?id={vid}
    const playerUrl = decodeEntities(
      findSingleMatch(html, '<iframe[^>]*src="([^"]*(?:options|container)\\.php[^"]*)"') ||
      findSingleMatch(html, '<iframe[^>]*src="([^"]+)"')
    )

    const lang = 'VOSE'
    const streams = []
    const seen = new Set()
    const push = (embed, srvName, { isMp4 = false, quality = '' } = {}) => {
      const link = absoluteUrl(decodeEntities(String(embed || '')).replace(/&amp;/g, '&').trim(), HOST)
      if (!/^https?:/i.test(link) || seen.has(link)) return
      seen.add(link)
      const server = (srvName || '').trim() || detectServerFromUrl(link)
      streams.push({
        name: `${server} (${lang})`,
        url: link,
        streamType: isMp4 ? 'mp4' : normalizeServer(server),
        quality,
        server,
        lang,
        pluginName: 'AnimeD23',
        pluginId: 'plurtasko',
      })
    }

    // Salto 2 (variante vieja): options.php es un splash — el contenedor
    // real es mytsumi.com/multiplayer/contenedor.php?id={vid} con el JSON
    // literal `videoTabs` ({tab_name, url, is_mp4, is_fake_player}).
    const vid = (playerUrl.match(/[?&]value=([^&]+)/) || [])[1]
    if (vid) {
      const cont = await fetchHtml(`${CONTENEDOR}${encodeURIComponent(vid)}`, signal,
        { ...DESKTOP_HEADERS, Referer: PLAY_REFERER })
      const tabsRaw = findSingleMatch(cont, 'videoTabs\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;')
      let tabs = []
      try { tabs = JSON.parse(tabsRaw) } catch { tabs = [] }
      for (const tab of tabs) {
        // is_fake_player = pestañas de publicidad disfrazadas de player.
        if (!tab || tab.is_fake_player === true || !/^https?:/i.test(tab.url || '')) continue
        push(tab.url, tab.tab_name, { isMp4: tab.is_mp4 === true })
      }
    }

    // Salto 2 (variante nueva): container.php?id=X es una intro "play" —
    // con &open=1 devuelve <button data-player-url data-player-label
    // title="Nombre · 720p"> por servidor.
    if (!streams.length && /container\.php/.test(playerUrl)) {
      const openUrl = playerUrl + (playerUrl.includes('?') ? '&' : '?') + 'open=1'
      const open = cleanHtml(await fetchHtml(openUrl, signal, { ...DESKTOP_HEADERS, Referer: url }))
      for (const m of findMultipleMatches(open, '<button[^>]*data-player-url="([^"]+)"[^>]*>')) {
        const tag = m[0]
        const label = findSingleMatch(tag, 'data-player-label="([^"]*)"')
        const quality = findSingleMatch(tag, '((?:\\d{3,4})p)')
        const kind = findSingleMatch(tag, 'data-player-kind="([^"]*)"')
        push(m[1], label, { isMp4: /mp4/i.test(kind), quality })
      }
    }

    // Fallback: emitir el propio splash del player como embed WebView.
    if (!streams.length && /^https?:/i.test(playerUrl)) push(playerUrl, 'multi')
    return streams
  },

  // Últimos episodios publicados (tarjetas article.bs.ast3-item de la home).
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = cleanHtml(await fetchHtml(`${HOST}/`, signal, DESKTOP_HEADERS))
    if (!html) return []
    return this._parseEpisodeCards(html).slice(0, top)
  },
}
