// Pelispedia channel - ported from Plurtasko's pelispediais.py
// Provides movies and series in Spanish (Latino, Castellano, Vose)

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, detectType, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'
import { detectLangFromText } from '../meta.js'

const HOST = 'https://pelispedia.is/'

export const pelispedia = {
  id: 'pelispedia',
  name: 'PelisPedia',
  defaultLang: 'Lat',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'pelispedia-movies', name: 'PelisPedia: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelispedia-series', name: 'PelisPedia: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50 , signal }) {
    let url
    if (id === 'pelispedia-movies') url = `${HOST}cartelera-peliculas/`
    else if (id === 'pelispedia-series') url = `${HOST}cartelera-series/`
    else return []

    const html = cleanHtml(await fetchHtml(url, signal))
    const items = []
    // Pelispedia uses <article> with links
    const matches = findMultipleMatches(html, '<article[^>]*>(.*?)</article>')
    for (const m of matches) {
      const block = m[1]
      const itemUrl = findSingleMatch(block, 'href="(https?://[^"]*(?:pelicula|serie)/[^"]*)"')
      if (!itemUrl) continue
      let title = findSingleMatch(block, 'alt="([^"]*)"') || findSingleMatch(block, '<h2[^>]*>(.*?)</h2>')
      title = decodeEntities(title).replace(/^(?:Image|Ver)\s+/i, '').replace(/\s+online.*$/i, '').trim()
      const thumb = findSingleMatch(block, 'src="([^"]*)"')
      const itemType = detectType(itemUrl)
      items.push({
        id: `pelispedia:${itemUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: thumb || null,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }
    return items.slice(skip, skip + top)
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^pelispedia:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    let title = findSingleMatch(html, '<h1[^>]*>(.*?)</h1>') || findSingleMatch(html, '<title>(.*?)</title>')
    title = decodeEntities(title).replace(/\s*\|.*$/, '').trim()
    const poster = findSingleMatch(html, '<img[^>]*src="([^"]*)"[^>]*class="[^"]*poster[^"]*"') || findSingleMatch(html, 'poster[^>]*src="([^"]*)"')
    const description = findSingleMatch(html, '<div[^>]*class="[^"]*description[^"]*"[^>]*>(.*?)</div>') || findSingleMatch(html, '<p>(.*?)</p>')
    // Año anclado al bloque del h1 — un (\d{4}) sobre todo el documento
    // captura el primer número de 4 cifras (menús, ids, copyright).
    const h1m = html.search(/<h1[\s>]/)
    const yearScope = h1m >= 0 ? html.slice(h1m, h1m + 3000) : ''
    const year = findSingleMatch(title, '(\\d{4})') || findSingleMatch(yearScope, /(\d{4})/)

    const meta = {
      id,
      type: detectType(url) === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster || null,
      backdrop: poster || null,
      description: decodeEntities(description) || '',
      year: year ? parseInt(year, 10) : null,
      url,
      pluginId: 'plurtasko',
    }

    if (meta.type === CONTENT_TYPES.SERIES) {
      // Firma del contrato: (url, html, signal) — llamar (url, signal)
      // metía el AbortSignal en el parámetro html y la request iba sin
      // señal (inabortable).
      meta.episodes = await this._getEpisodes(url, null, signal)
    }
    return meta
  },

  // Tema torofilm: la ficha solo precarga la temporada 1; el resto llega por
  // POST admin-ajax action=action_select_season (post, season). El selector
  // de temporada lleva <a data-post="N" data-season="S">. URLs de episodio:
  // /capitulo/{slug}-temporada-{S}-capitulo-{E}/
  // Firma del contrato index.js: (url, html, signal) — el html se ignora
  // (se refetchea) pero sin el hueco el signal llegaba en el parámetro
  // html y los fetches quedaban INABORTABLES.
  async _getEpisodes(url, _html, signal) {
    const html = await fetchHtml(url, signal)
    if (!html) return []
    const post = findSingleMatch(html, 'data-post="(\\d+)"[^>]*data-season="1"') ||
      findSingleMatch(html, 'data-season="1"[^>]*data-post="(\\d+)"')
    const seasons = [...new Set(
      findMultipleMatches(html, 'data-season="(\\d+)"').map(m => parseInt(m[1], 10)).filter(Boolean)
    )].sort((a, b) => a - b)

    const host = (url.match(/^https?:\/\/[^/]+/) || [null])[0]
    if (!host) return []
    const parseEps = (pageHtml) => {
      const out = []
      for (const m of findMultipleMatches(pageHtml, 'href="([^"]*\\/capitulo\\/[^"]*-temporada-(\\d+)-capitulo-(\\d+)\\/?)"')) {
        out.push({ epUrl: m[1], season: parseInt(m[2], 10), episode: parseInt(m[3], 10) })
      }
      return out
    }

    const all = parseEps(html)
    // Temporadas no precargadas: una petición AJAX por cada una (paralelo)
    const missing = seasons.filter(s => s > 1 && !all.some(e => e.season === s))
    if (post && missing.length) {
      const pages = await Promise.all(missing.map(async s => {
        const body = new URLSearchParams({ action: 'action_select_season', post, season: String(s) })
        return postHtml(`${host}/wp-admin/admin-ajax.php`, body.toString(), signal, { Referer: url })
      }))
      for (const pageHtml of pages) {
        if (pageHtml) all.push(...parseEps(pageHtml))
      }
    }

    const seen = new Set()
    return all
      .filter(e => {
        const k = `${e.season}x${e.episode}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      .sort((a, b) => a.season - b.season || a.episode - b.episode)
      .map(e => ({
        id: `pelispedia:${absoluteUrl(e.epUrl, host + '/')}`,
        name: `T${e.season} E${e.episode}`,
        season: e.season,
        episode: e.episode,
        url: absoluteUrl(e.epUrl, host + '/'),
      }))
  },

  async getStreams({ id , signal }) {
    const url = id.replace(/^pelispedia:/, '')
    const rawHtml = await fetchHtml(url, signal)
    if (!rawHtml) return []

    const streams = []

    // Find all option sections with their language
    const seen = new Set()
    const optMatches = findMultipleMatches(rawHtml, 'id="options-(\\d+)"[^>]*>([\\s\\S]*?)(?=id="options-\\d+"|$)')
    for (const m of optMatches) {
      const block = m[2]
      // Extract language
      let lang = findSingleMatch(block, '<span class="server">\\s*(.*?)\\s*</span>').trim()
      if (lang.includes('Latino')) lang = 'LAT'
      else if (lang.includes('Castellano') || lang.includes('Español')) lang = 'ESP'
      else if (lang.includes('Subtitulado') || lang.includes('VOSE')) lang = 'VOSE'
      else lang = ''

      // Extract iframe src (embed page) — relativos también: el tema puede
      // emitir "/?trembed=N&trid=..." sin esquema y el patrón lo saltaba.
      const iframeSrc = findSingleMatch(block, 'src="([^"]*trembed=[^"]*)"')
      if (!iframeSrc) continue

      const embedUrl = absoluteUrl(iframeSrc.replace(/&#038;/g, '&').replace(/&amp;/g, '&'), HOST)
      if (seen.has(embedUrl)) continue
      seen.add(embedUrl)
      // Fetch the embed page to get the actual video iframe
      try {
        const embedHtml = await fetchHtml(embedUrl, signal)
        let videoUrl = findSingleMatch(embedHtml, '<IFRAME SRC="(.*?)"') || findSingleMatch(embedHtml, '<iframe src="(.*?)"')
        if (videoUrl) {
          videoUrl = videoUrl.replace(/&amp;/g, '&')
          const server = detectServerFromUrl(videoUrl)
          streams.push({
            name: `${server}${lang ? ` (${lang})` : ""}`,
            lang,
            url: videoUrl,
            streamType: normalizeServer(server),
            quality: '',
            server,
            pluginName: 'PelisPedia',
            pluginId: 'plurtasko',
          })
        }
      } catch (e) {
        // If embed fetch fails, use the embed URL directly
        const server = detectServerFromUrl(embedUrl)
        streams.push({
          name: `${server}${lang ? ` (${lang})` : ""}`,
          lang,
          url: embedUrl,
          streamType: normalizeServer(server),
          quality: '',
          server,
          pluginName: 'PelisPedia',
          pluginId: 'plurtasko',
        })
      }
    }

    // Fallback: direct iframe extraction
    if (streams.length === 0) {
      const pageLang = detectLangFromText(findSingleMatch(rawHtml, '<title[^>]*>(.*?)</title>') || '')
      const iframeMatches = findMultipleMatches(rawHtml, '<iframe[^>]*src="([^"]*trembed=[^"]*)"')
      for (const m of iframeMatches) {
        const embedUrl = absoluteUrl(m[1].replace(/&#038;/g, '&').replace(/&amp;/g, '&'), HOST)
        if (seen.has(embedUrl)) continue
        seen.add(embedUrl)
        try {
          const embedHtml = await fetchHtml(embedUrl, signal)
          const videoUrl = findSingleMatch(embedHtml, '<IFRAME SRC="(.*?)"') || findSingleMatch(embedHtml, '<iframe src="(.*?)"')
          if (videoUrl) {
            const server = detectServerFromUrl(videoUrl)
            streams.push({
              name: `${server}${pageLang ? ` (${pageLang})` : ''}`,
              lang: pageLang,
              url: videoUrl.replace(/&amp;/g, '&'),
              streamType: normalizeServer(server),
              quality: '',
              server,
              pluginName: 'PelisPedia',
              pluginId: 'plurtasko',
            })
          }
        } catch (e) {
          // skip
        }
      }
    }

    return streams
  },

  async search({ query, type, signal }) {
    const url = `${HOST}?s=${encodeURIComponent(query)}`
    const rawHtml = await fetchHtml(url, signal)
    const items = []

    // Extract articles (each contains a content link with title)
    const articles = findMultipleMatches(rawHtml, '<article[^>]*>([\\s\\S]*?)</article>')
    for (const m of articles) {
      const block = m[1]
      const itemUrl = findSingleMatch(block, 'href="(https?://[^"]*(?:pelicula|serie)/[^"]*)"')
      if (!itemUrl) continue
      if (itemUrl.endsWith('/cartelera-peliculas/') || itemUrl.endsWith('/cartelera-series/')) continue

      let title = findSingleMatch(block, '<h2[^>]*>(.*?)</h2>')
      if (!title) title = findSingleMatch(block, 'alt="([^"]*)"')
      title = title.replace(/^Image\s+/i, '').replace(/^Ver\s+/i, '').replace(/\s+online.*$/i, '').trim()
      title = decodeEntities(title)
      if (!title) title = itemUrl.split('/').filter(Boolean).pop().replace(/-/g, ' ')

      const itemType = detectType(itemUrl)
      if (type === CONTENT_TYPES.MOVIE && itemType === 'series') continue
      if (type === CONTENT_TYPES.SERIES && itemType === 'movie') continue

      items.push({
        id: `pelispedia:${itemUrl}`,
        type: itemType === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: title,
        title,
        poster: null,
        url: itemUrl,
        pluginId: 'plurtasko',
      })
    }

    // Deduplicate
    const seen = new Set()
    const deduped = items.filter(item => {
      if (seen.has(item.url)) return false
      seen.add(item.url)
      return true
    })

    // El ?s= de WordPress matchea por contenido y no solo por título — el
    // ruido superaba al acierto en auditoría (7/14). Filtrar por título;
    // si el filtro vacía, devolver todo por si el título difiere mucho.
    const filtered = deduped.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
    return filtered.length ? filtered : deduped
  },
}

