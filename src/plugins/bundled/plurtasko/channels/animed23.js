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
  // Además de `{slug}-ep-{n}` el sitemap publica películas/especiales como
  // `{slug}-{año}` (sin -ep-): el filtro viejo los descartaba y la ficha
  // salía con 0 episodios (p.ej. Avatar Aang).
  async _episodes(animeUrl, signal, fichaHtml = '') {
    const slug = (animeUrl.match(/\/anime\/([^/]+)/) || [])[1]
    if (!slug) return []
    const locs = await this._episodeLocs(signal)
    const episodes = []
    const seen = new Set()
    const pushEp = (loc, num) => {
      if (seen.has(loc)) return
      seen.add(loc)
      episodes.push({
        id: `animed23:${loc}`,
        name: num ? `Episodio ${num}` : 'Episodio 1',
        season: 1,
        episode: num || 1,
        url: loc,
      })
    }
    // Bases de slug aceptadas: el del anime y — cuando difiere — el de los
    // posts de episodio, derivado de los hrefs /capitulo/ del listado de la
    // ficha (li.asan-episodio-item, que es de ESTE anime por construcción).
    // Sin esto un post slug distinto ("ao-haruka" vs ficha "/anime/ao-haruka-2024/")
    // dejaba el sitemap entero fuera y la ficha salía con 0 episodios.
    const slugBases = new Set([slug])
    if (fichaHtml) {
      for (const m of findMultipleMatches(fichaHtml, 'asan-episodio-item[\\s\\S]{0,500}?href="[^"]*\\/capitulo\\/([a-z0-9-]+?)\\/?"')) {
        const base = m[1].replace(/-ep-\d+$/i, '')
        if (base) slugBases.add(base)
      }
    }
    for (const loc of locs) {
      const rest = (loc.split('/capitulo/')[1] || '').replace(/\/+$/, '')
      if (!rest) continue
      // {slug}-ep-N normal; {slug}-YYYY película/especial; {slug} exacto.
      // Sufijos distintos ({slug}-otra-cosa-ep-2) son OTRA serie — excluir.
      for (const base of slugBases) {
        if (rest === base) { pushEp(loc, 1); break }
        if (!rest.startsWith(`${base}-`)) continue
        const suffix = rest.slice(base.length + 1)
        if (/^ep-\d+$/i.test(suffix)) { pushEp(loc, parseInt(suffix.slice(3), 10)); break }
        if (/^\d{4}$/.test(suffix)) { pushEp(loc, 1); break }
      }
    }
    // Complemento: la ficha lista los últimos episodios como
    // li.asan-episodio-item — cubre posts que el sitemap aún no indexa.
    // Matcher por data-episodio-id/numero: cuando el slug del post difiere
    // del slug del anime el filtro de prefijo los descartaba TODOS y la
    // ficha salía con 0 episodios — los li del listado son de ESTE anime
    // por construcción, no hace falta casar el slug.
    if (fichaHtml) {
      let any = false
      for (const m of findMultipleMatches(fichaHtml, 'asan-episodio-item[^"]*"[^>]*data-episodio-numero="(\\d+)"[^>]*>[\\s\\S]{0,400}?href="([^"]*\\/capitulo\\/[^"]+)"')) {
        const num = parseInt(m[1], 10) || 1
        const loc = absoluteUrl(decodeEntities(m[2]), HOST)
        pushEp(loc, num)
        any = true
      }
      if (!any) {
        // Markup antiguo sin data-episodio-numero: filtrar por slug.
        for (const m of findMultipleMatches(fichaHtml, 'asan-episodio-item[^>]*>[\\s\\S]*?href="([^"]*\\/capitulo\\/[^"]+)"')) {
          const loc = absoluteUrl(decodeEntities(m[1]), HOST)
          const rest = (loc.split('/capitulo/')[1] || '').replace(/\/+$/, '')
          if (rest !== slug && !rest.startsWith(slug + '-')) continue
          const num = parseInt((loc.match(/-ep-(\d+)\//) || [])[1] || '', 10) || 1
          pushEp(loc, num)
        }
      }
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
    const episodes = /\/anime\//.test(url) ? await this._episodes(url, signal, html) : []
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
      // episode llega como string desde la UI — === contra el parseInt del
      // sitemap nunca casaba y la ficha devolvía 0 streams.
      const epNum = Number(episode)
      const ep = epNum
        ? eps.find(e => e.episode === epNum)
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

    const streams = []
    const seen = new Set()
    const push = (embed, srvName, { isMp4 = false, quality = '', lang = 'VOSE' } = {}) => {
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
    // real es {host}/multiplayer/contenedor.php?id={vid} con el JSON
    // literal `videoTabs` ({tab_name, url, is_mp4, is_fake_player}).
    // ACTUALIZACIÓN: mytsumi.com murió — el contenedor vive ahora en
    // animed23.online (mismo formato). Y `value=` ya puede llevar
    // `{b64json}.{firma}` con ids por idioma ({"sub","lat","cast"})
    // en vez de un vid simple — decodificarlo y pedir cada contenedor.
    const vid = (playerUrl.match(/[?&]value=([^&]+)/) || [])[1]
    if (vid) {
      // Los contenedores viven en animed23.online — derivarlo del host de
      // playerUrl (play.animed23.com) apuntaba a un host que no los sirve.
      const contBase = 'https://animed23.online/multiplayer/contenedor.php?id='
      const pushTabs = (cont, lang, isMp4Hint) => {
        const tabsRaw = findSingleMatch(cont, 'videoTabs\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;')
        let tabs = []
        try { tabs = JSON.parse(tabsRaw) } catch { tabs = [] }
        for (const tab of tabs) {
          // is_fake_player = pestañas de publicidad disfrazadas de player.
          if (!tab || tab.is_fake_player === true || !/^https?:/i.test(tab.url || '')) continue
          if (tab.status && tab.status !== 'active') continue
          push(tab.url, tab.tab_name, { isMp4: tab.is_mp4 === true || isMp4Hint || /\.mp4(?:[?#]|$)/i.test(tab.url), lang })
        }
      }
      // ¿value={b64json}.{firma}? → ids de contenedor por idioma.
      let byLang = null
      try {
        const j = JSON.parse(decodeURIComponent(escape(atob(vid.split('.')[0]))))
        if (j && (j.sub || j.lat || j.cast)) byLang = j
      } catch { byLang = null }
      if (byLang) {
        for (const [key, lang] of [['sub', 'VOSE'], ['lat', 'LAT'], ['cast', 'ESP']]) {
          const cid = byLang[key]
          if (!cid) continue
          const cont = await fetchHtml(`${contBase}${encodeURIComponent(cid)}`, signal,
            { ...DESKTOP_HEADERS, Referer: playerUrl })
          pushTabs(cont, lang)
        }
      } else {
        // vid simple: animed23.online primero (los contenedores nuevos
        // solo existen ahí); mytsumi queda de último recurso (muerto).
        for (const base of [contBase, CONTENEDOR]) {
          if (streams.length) break
          const cont = await fetchHtml(`${base}${encodeURIComponent(vid)}`, signal,
            { ...DESKTOP_HEADERS, Referer: /mytsumi/.test(base) ? PLAY_REFERER : playerUrl })
          pushTabs(cont, 'VOSE')
        }
      }
    }

    // Salto 2 (variante nueva): container.php?id=X es una intro "play" —
    // con &open=1 devuelve <button data-player-url data-player-label
    // title="Nombre · 720p"> por servidor. ACTUALIZACIÓN (dic/2026): open=1
    // ahora muestra un selector de idioma (a.d23-language-option con
    // &lang=SUB/LAT) — hay que pedir open=1&lang=… para ver los botones.
    if (!streams.length && /container\.php/.test(playerUrl)) {
      const openUrl = playerUrl + (playerUrl.includes('?') ? '&' : '?') + 'open=1'
      const extractButtons = (openHtml, lang) => {
        for (const m of findMultipleMatches(openHtml, '<button[^>]*data-player-url="([^"]+)"[^>]*>')) {
          const tag = m[0]
          const label = findSingleMatch(tag, 'data-player-label="([^"]*)"')
          const quality = findSingleMatch(tag, '((?:\\d{3,4})p)')
          const kind = findSingleMatch(tag, 'data-player-kind="([^"]*)"')
          push(m[1], label, { isMp4: /mp4/i.test(kind), quality, lang })
        }
      }
      const open = cleanHtml(await fetchHtml(openUrl, signal, { ...DESKTOP_HEADERS, Referer: url }))
      extractButtons(open, 'VOSE')
      if (!streams.length) {
        // Selector de idioma: una entrada por idioma disponible.
        const langLinks = []
        for (const m of findMultipleMatches(open, 'd23-language-option[^"]*"[^>]*href="([^"]+)"')) {
          const href = decodeEntities(m[1]).replace(/&amp;/g, '&')
          const code = ((href.match(/[?&]lang=([A-Z]+)/i) || [])[1] || 'SUB').toUpperCase()
          langLinks.push({ href: absoluteUrl(href, playerUrl), code })
        }
        const LANG_MAP = { SUB: 'VOSE', LAT: 'LAT', CAST: 'ESP', ESP: 'ESP' }
        await Promise.all(langLinks.map(async ({ href, code }) => {
          const page = cleanHtml(await fetchHtml(href, signal, { ...DESKTOP_HEADERS, Referer: url }))
          extractButtons(page, LANG_MAP[code] || 'VOSE')
        }))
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
