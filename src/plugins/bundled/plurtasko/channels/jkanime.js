// JKAnime channel - ported from Plurtasko's jkanime.py
// Anime in Spanish (Vose) - movies and series
// Uses CSRF-protected AJAX for episodes, var servers + iframe arrays for videos

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'
import { detectLangFromText } from '../meta.js'

const HOST = 'https://jkanime.net/'

export const jkanime = {
  id: 'jkanime',
  name: 'JKAnime',
  defaultLang: 'VOSE',
  types: [CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE, CONTENT_TYPES.ANIME],
  host: HOST,

  catalogs: [
    { id: 'jkanime-series', name: 'JKAnime: Catálogo', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const page = Math.floor(skip / 24) + 1
    const isMovie = id === 'jkanime-movies'
    const url = `${HOST}directorio/${page}/`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    // Extraer del JSON embebido var animes = {...}
    const animesJsonMatch = findSingleMatch(html, 'var animes =\\s*(\\{.*?\\});')
    if (animesJsonMatch) {
      try {
        const parsed = JSON.parse(animesJsonMatch)
        const list = Array.isArray(parsed?.data) ? parsed.data : []
        for (const it of list) {
          const itemType = String(it.type || it.tipo || '').toLowerCase()
          const isItemMovie = itemType.includes('movie') || itemType.includes('pelicula') || itemType.includes('película')
          if (isMovie && !isItemMovie) continue
          if (!isMovie && isItemMovie) continue

          const fullUrl = absoluteUrl(it.url || `${HOST}${it.slug}/`, HOST)
          const itemTitle = it.title || it.short_title || ''
          if (!itemTitle || /\{(?:titulo|title)\}/i.test(itemTitle) || !fullUrl || /\{[^}]+\}/.test(fullUrl)) continue
          items.push({
            id: `jkanime:${fullUrl}`,
            type: isItemMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
            name: itemTitle,
            title: itemTitle,
            poster: it.image || null,
            url: fullUrl,
            pluginId: 'plurtasko',
          })
        }
      } catch { /* ignorado */ }
    }

    if (items.length > 0) return items.slice(skip % 24, skip % 24 + top)

    // Fallback: parsear HTML si no viene JSON
    const matches = findMultipleMatches(html, '<div[^>]*class="[^"]*(?:card|d-thumb|anime__item)[^"]*"[\\s\\S]*?<a[^>]*href="([^"]+)"[\\s\\S]*?<img[^>]*src="([^"]+)"[\\s\\S]*?<h5[^>]*>([^<]+)</h5>')
    for (const m of matches) {
      const itemUrl = m[1]
      const thumb = m[2]
      const title = decodeEntities(m[3].trim())
      const fullUrl = absoluteUrl(itemUrl, HOST)
      items.push({
        id: `jkanime:${fullUrl}`,
        type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
        name: title,
        title,
        poster: thumb ? absoluteUrl(thumb, HOST) : null,
        url: fullUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(skip % 24, skip % 24 + top)
  },

  async getMeta({ id , signal }) {
    const url = id.replace(/^jkanime:/, '')
    const html = await fetchHtml(url, signal)
    if (!html) return null

    const title = findSingleMatch(html, '<h1[^>]*>(.*?)</h1>')
      || findSingleMatch(html, '<meta[^>]*property="og:title"[^>]*content="([^"]+)"')
      || findSingleMatch(html, '<title>(.*?)</title>')
      || ''
    const poster = findSingleMatch(html, '<meta[^>]*property="og:image"[^>]*content="([^"]+)"')
      || findSingleMatch(html, '<img[^>]*src="([^"]*)"')
    const description = findSingleMatch(html, '<meta[^>]*name="description"[^>]*content="([^"]+)"')
      || findSingleMatch(html, '<p[^>]*>(.*?)</p>')
      || ''

    // Mismo criterio que el search: -ova/-film/-final cuentan como movie
    // (meta los tipaba ANIME e intentaba listar episodios). Anclado a
    // sufijo — '\bfinal\b' casaba "final-fantasy" y lo marcaba movie.
    const isMovie = /-(pelicula|movie|film|ova|final)\/?$/i.test(url)
    const meta = {
      id,
      type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
      name: decodeEntities(title).replace(/\s+-\s+anime\s+.*$/i, '').replace(/\s+-\s*JkAnime.*$/i, '').trim(),
      title: decodeEntities(title).replace(/\s+-\s+anime\s+.*$/i, '').replace(/\s+-\s*JkAnime.*$/i, '').trim(),
      poster: poster ? absoluteUrl(poster, HOST) : null,
      description: decodeEntities(description) || '',
      url,
      pluginId: 'plurtasko',
    }

    if (!isMovie) {
      meta.episodes = await this._getEpisodes(url, html, signal)
    }
    return meta
  },

  async _getEpisodes(url, html, signal) {
    const episodes = []

    // La pipeline de streams llama sin html — sin la ficha no hay token
    // CSRF ni id de serie y todo cae al fallback de 1 solo episodio.
    if (!html) html = await fetchHtml(url, signal).catch(() => '') || ''

    // Get CSRF token and series ID
    const token = findSingleMatch(html, '<meta name="csrf-token" content="(.*?)"')
    // JKAnime exposes episode pages as /<slug>/<number>/ even when its
    // pagination endpoint rejects the AJAX request. Keep a usable first
    // episode fallback instead of hiding the whole provider.
    const firstEpisode = () => [{
      id: `jkanime:${url.replace(/\/$/, '')}/1/`,
      name: 'S1E1',
      season: 1,
      episode: 1,
      url: `${url.replace(/\/$/, '')}/1/`,
    }]
    // Fallback: el AJAX de episodios falla con HTTP 419 (CSRF) — parsear los
    // enlaces /<slug>/<N>/ que ya vienen en el HTML SSR de la ficha.
    const htmlEpisodes = () => {
      const slug = url.replace(/\/+$/, '').split('/').pop()
      if (!slug) return null
      // La ficha solo enlaza el último capítulo (/slug/N/) — el resto carga
      // por AJAX (que da 419). Los episodios son secuenciales: generar 1..max.
      let maxEp = 0
      for (const m of findMultipleMatches(html, `href="(?:https://jkanime\\.net)?/${slug}/(\\d+)/?"`)) {
        const nro = parseInt(m[1], 10)
        if (nro > maxEp) maxEp = nro
      }
      if (!maxEp) return null
      const base = url.replace(/\/$/, '')
      const eps = []
      for (let nro = 1; nro <= maxEp; nro++) {
        const epUrl = `${base}/${nro}/`
        eps.push({ id: `jkanime:${epUrl}`, name: `Episodio ${nro}`, season: 1, episode: nro, url: epUrl })
      }
      return eps
    }
    // firstEpisode fabricado solo si la página sugiere contenido episódico
    // (un /{slug}/N/ link o el widget de episodios) — antes toda ficha
    // malformada recibía un S1E1 fantasma que luego daba 404.
    const fallbackEps = () => htmlEpisodes()
      || (new RegExp(`/${url.replace(/\/+$/, '').split('/').pop()}/\\d+/`).test(html) ? firstEpisode() : [])

    if (!token) return fallbackEps()

    const idSerie = findSingleMatch(html, '/ajax/episodes/(\\d+)/')
    if (!idSerie) return fallbackEps()

    // Fetch episodes via AJAX
    const ajaxUrl = `${HOST}ajax/episodes/${idSerie}/1/`
    const ajaxResult = await postHtml(ajaxUrl, `_token=${token}`, signal, {
      'Referer': url,
      'X-Requested-With': 'XMLHttpRequest',
      'X-CSRF-TOKEN': token,
    })
    if (!ajaxResult) return fallbackEps()

    const total = findSingleMatch(ajaxResult, '"total":(\\d+)')
    if (!total) return fallbackEps()

    // Parse episodes from JSON response
    const matches = findMultipleMatches(ajaxResult, '"number":(\\d+),"title":"([^"]+)"')
    for (const m of matches) {
      const nro = m[1]
      const epTitle = m[2]
      const cleanTitle = decodeEntities(epTitle.trim())
      const epUrl = url.endsWith('/') ? `${url}${nro}/` : `${url}/${nro}/`

      episodes.push({
        id: `jkanime:${epUrl}`,
        name: `S1E${nro} ${cleanTitle}`,
        season: 1,
        episode: parseInt(nro, 10),
        url: epUrl,
      })
    }

    // Fetch more pages if needed — cap 100 páginas AJAX: con 20 las series
    // largas quedaban truncadas (One Piece: 320 de 1130 episodios).
    let loaded = matches.length
    let pageNum = 1
    while (loaded < parseInt(total, 10) && pageNum < 100) {
      pageNum++
      const nextUrl = `${HOST}ajax/episodes/${idSerie}/${pageNum}/`
      const nextResult = await postHtml(nextUrl, `_token=${token}`, signal, {
        'Referer': url,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-TOKEN': token,
      })
      if (!nextResult) break

      const nextMatches = findMultipleMatches(nextResult, '"number":(\\d+),"title":"([^"]+)"')
      for (const m of nextMatches) {
        const nro = m[1]
        const epTitle = m[2]
        const cleanTitle = decodeEntities(epTitle.trim())
        const epUrl = url.endsWith('/') ? `${url}${nro}/` : `${url}/${nro}/`

        episodes.push({
          id: `jkanime:${epUrl}`,
          name: `S1E${nro} ${cleanTitle}`,
          season: 1,
          episode: parseInt(nro, 10),
          url: epUrl,
        })
      }
      loaded += nextMatches.length
      if (nextMatches.length === 0) break
    }

    return episodes.length ? episodes : fallbackEps()
  },

  async getStreams({ id, season, episode, signal }) {
    let url = id.replace(/^jkanime:/, '')
    let html = await fetchHtml(url, signal)
    if (!html) return []

    // Si es una página de anime (no de episodio), no tiene player.
    // JKAnime usa /<slug>/ para anime y /<slug>/<num>/ para episodios.
    if (/\/$/.test(url) && !url.match(/\/\d+\/?$/)) {
      const eps = await this._getEpisodes(url, html, signal)
      const wanted = episode != null
        ? eps.find(e => Number(e.episode) === Number(episode)
            && (season == null || Number(e.season || 1) === Number(season)))
          || eps.find(e => Number(e.episode) === Number(episode))
        : eps[0]
      if (!wanted?.url) return []
      url = wanted.url
      html = await fetchHtml(url, signal)
      if (!html) return []
    }

    const streams = []

    // Fix broken HTML (jkanime has malformed src attributes)
    html = html.replace(/src=https/g, 'src="https').replace(/\/ width="/g, '/" width="')

    // El idioma del episodio sale del <title> de la página ("Sub Español",
    // "Latino"…); sin pista queda sin etiqueta en vez de asumir VOSE.
    const pageLang = detectLangFromText(findSingleMatch(html, '<title[^>]*>(.*?)</title>') || '')

    const pushStream = (streamUrl, server, srvName) => {
      if (!streamUrl || !server) return
      if (streams.some(st => st.url === streamUrl)) return
      streams.push({
        name: `${srvName || server}${pageLang ? ` (${pageLang})` : ''}`,
        url: streamUrl,
        streamType: normalizeServer(server),
        quality: '',
        server,
        lang: pageLang,
        pluginName: 'JKAnime',
        pluginId: 'plurtasko',
      })
    }

    // Parse var servers — each object has a base64 "remote" URL and a server name.
    // The servers array is JSON: var servers = [{...},{...},...];
    // Use a greedy match up to "];" to capture all objects.
    const vServers = findSingleMatch(html, 'var servers\\s*=\\s*(\\[[\\s\\S]*?\\]);')
    if (vServers) {
      // Parse as JSON first (most reliable), fall back to regex object extraction
      let serverList = null
      try { serverList = JSON.parse(vServers) } catch { /* ignorado */ }
      if (Array.isArray(serverList)) {
        for (const obj of serverList) {
          const remoteB64 = obj.remote
          const srvName = obj.server || obj.title || obj.name
          if (!remoteB64) continue
          let remoteUrl = ''
          try { remoteUrl = atob(remoteB64) } catch { /* ignorado */ }
          if (!remoteUrl.startsWith('http')) remoteUrl = remoteB64.startsWith('http') ? remoteB64 : ''
          if (!remoteUrl) continue
          const server = this._detectServer(remoteUrl) || (srvName || '').toLowerCase()
          pushStream(remoteUrl, server, srvName)
        }
      } else {
        // Fallback: regex extraction of each {..."remote"...} object
        const serverObjs = findMultipleMatches(vServers, '\\{([^{}]*"remote"[^{}]*)\\}')
        for (const m of serverObjs) {
          const remoteB64 = findSingleMatch(m[1], '"remote"\\s*:\\s*"(.*?)"')
          const srvName = findSingleMatch(m[1], '"(?:server|title|name)"\\s*:\\s*"(.*?)"')
          if (!remoteB64) continue
          let remoteUrl = ''
          try { remoteUrl = atob(remoteB64) } catch { /* ignorado */ }
          if (!remoteUrl.startsWith('http')) remoteUrl = remoteB64.startsWith('http') ? remoteB64 : ''
          if (!remoteUrl) continue
          const server = this._detectServer(remoteUrl) || (srvName || '').toLowerCase()
          pushStream(remoteUrl, server, srvName)
        }
      }
    }

    // Parse video[N] = '<iframe ...>' array — src may be quoted or not
    const videoBlocks = findMultipleMatches(html, 'video\\[\\d+\\]\\s*=\\s*[\'"]([\\s\\S]*?)[\'"];')
    for (const m of videoBlocks) {
      let cleanUrl = findSingleMatch(m[1], 'src=["\']?([^"\'\\s>]+)')
      if (!cleanUrl || cleanUrl === "/','src=") continue

      // Rewrite um2.php to um.php
      if (cleanUrl.includes('/um2.php')) cleanUrl = cleanUrl.replace('/um2.php', '/um.php')

      // Resolve relative URLs — protocol-relative '//host/embed' empieza
      // por '/' y quedaba 'https://jkanime.net//host/embed' (URL muerta).
      if (!cleanUrl.startsWith('http')) {
        if (cleanUrl.startsWith('//')) cleanUrl = 'https:' + cleanUrl
        else if (cleanUrl.startsWith('/')) cleanUrl = HOST.slice(0, -1) + cleanUrl
        else cleanUrl = absoluteUrl(cleanUrl, HOST) // 'um.php?…' → 'https:um.php…' era basura
      }

      // Handle jkanime-specific URL rewrites
      if (cleanUrl.includes('/jkokru.php?u=')) {
        cleanUrl = cleanUrl.replace('/jkokru.php?u=', 'https://ok.ru/videoembed/')
      }
      if (cleanUrl.includes('/jkvmixdrop?u=')) {
        cleanUrl = cleanUrl.replace('/jkvmixdrop?u=', 'https://mixdrop.co/e/')
      }

      pushStream(cleanUrl, this._detectServer(cleanUrl))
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
    if (/mediafire/.test(u)) return 'mediafire'
    if (/mega\.nz|mega\.co/.test(u)) return 'mega'
    if (/\.mp4|\.mkv|\.m3u8/.test(u)) return 'directo'
    // jkanime c1.php and um.php wrappers
    if (/c1\.php|um\.php|jk\.php/.test(u)) return 'directo'
    return ''
  },

  async search({ query, type, signal }) {
    const url = `${HOST}buscar/${encodeURIComponent(query.replace(/ /g, '_'))}/`
    const html = await fetchHtml(url, signal)
    if (!html) return []

    const items = []
    // New HTML structure (2024+): <div class="anime__item"> with <a href> + data-setbg + <h5><a>title</a></h5>
    const matches = findMultipleMatches(html, '<div class="anime__item">([\\s\\S]*?)</div>\\s*</div>\\s*</div>')
    for (const m of matches) {
      const block = m[1] || m[0]
      const itemUrl = findSingleMatch(block, 'href="(https://jkanime\\.net/[^"#]+/)"')
      // Title is in <h5><a href="...">Title</a></h5>
      let title = findSingleMatch(block, '<h5>\\s*<a[^>]*>([^<]+)</a>')
      if (!title) title = findSingleMatch(block, 'alt="(.*?)"')
      if (!title) title = findSingleMatch(block, 'card-title">([^<]*)')
      // Thumb is in data-setbg attribute
      const thumb = findSingleMatch(block, 'data-setbg="([^"]+)"')
      if (!itemUrl || !title) continue

      // & suelto eliminado ANTES de decodeEntities dejaba '#039;'/'amp;'
      // sueltos en los títulos — solo quitar comillas y decodificar.
      title = decodeEntities(title.replace(/"/g, '').trim())
      const fullUrl = absoluteUrl(itemUrl, HOST)
      // Sufijo anclado — '\bfinal\b' casaba títulos tipo "Final Fantasy".
      const isMovie = /-(pelicula|movie|film|ova|final)\/?$/i.test(fullUrl)
        || /(Película|Movie|OVA|Final)\s*$/i.test(title)

      if (type === CONTENT_TYPES.MOVIE && !isMovie) continue
      if (type === CONTENT_TYPES.ANIME && isMovie) continue
      // Todo el contenido episódico es ANIME — una búsqueda SERIES/DORAMA
      // se llevaba items tipados ANIME por la puerta de atrás.
      if (type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.DORAMA) continue

      items.push({
        id: `jkanime:${fullUrl}`,
        type: isMovie ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.ANIME,
        name: title,
        title,
        poster: thumb ? absoluteUrl(thumb, HOST) : null,
        url: fullUrl,
        pluginId: 'plurtasko',
      })
    }
    // /buscar/ devuelve resultados relacionados sin filtrar por query —
    // podar ruido. NO hay fallback al catálogo completo: un resultado vacío
    // permite probar el título original/inglés en vez de servir otro anime.
    return items.filter(it => matchesQueryLoose(query, it.title))
  },

  // Últimos episodios publicados: portada de jkanime.net, tarjetas
  // <a href="/slug/N/"> con alt "Título - N" y data-animepic con el póster.
  // Devuelve items de la serie madre (id = ficha) con el nº de episodio.
  async getLatestEpisodes({ top = 20, signal } = {}) {
    const html = await fetchHtml(HOST, signal)
    if (!html) return []
    const items = []
    const seen = new Set()
    const matches = findMultipleMatches(html, '<a href="(https://jkanime\\.net/[a-z0-9-]+/(\\d+)/?)"[^>]*>([\\s\\S]*?)</a>')
    for (const m of matches) {
      const epUrl = m[1]
      const episode = parseInt(m[2], 10)
      const block = m[3]
      if (!episode || seen.has(epUrl)) continue
      seen.add(epUrl)
      const parentUrl = epUrl.replace(/\/\d+\/?$/, '/')
      let title = decodeEntities(
        findSingleMatch(block, 'alt="([^"]+)"') ||
        findSingleMatch(block, '<h5[^>]*>([^<]+)</h5>') || ''
      ).replace(/\s*-\s*\d+\s*$/, '').trim()
      const poster = findSingleMatch(block, 'data-animepic="([^"]+)"') || findSingleMatch(block, 'src="([^"]+)"')
      if (!title) continue
      items.push({
        id: `jkanime:${parentUrl}`,
        type: CONTENT_TYPES.ANIME,
        name: `${title} E${episode}`,
        title,
        episode,
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url: epUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(0, top)
  },
}
