// PoseidonHD2 channel — películas y series en castellano/latino/VOSE.
// Portado de Balandro poseidonhd2.py. Tema React (marcadores <!-- -->):
//   catálogo  : /peliculas, /series → <div class="TPost..."> cards
//   búsqueda  : /search?q=query
//   temporadas: <option value="N">; episodios en JSON "title"/"number"/"image"
//   episodio  : {serie}/temporada/{S}/episodio/{E}
//   streams   : <li class="open_submenu active actives"> → opts data-tr="URL"
//               + <span>servidor</span>; lang Español/Latino/Subtitulado.
// Las URLs llevan el TMDB id numérico: /pelicula/{tmdbId}/slug.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'
import { detectLangFromText } from '../meta.js'

const HOST = 'https://www.poseidonhd2.co/'

const SRV_MAP = { drive: 'gvideo', 'ok-ru': 'okru', voex: 'voe' }
const SKIP_SRV = new Set(['plustream', '1fichier'])

function mapLang(t) {
  const l = detectLangFromText(t)
  return l || 'ESP'
}

function parseCards(html, typeFilter) {
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '<div class="TPost[\\s\\S]*?</div></li>')) {
    const block = m[0]
    const href = findSingleMatch(block, 'href="([^"]+)"')
    if (!href || seen.has(href)) continue
    let title = decodeEntities(
      findSingleMatch(block, '<h2[^>]*>([\\s\\S]*?)</h2>') ||
      findSingleMatch(block, 'title="([^"]+)"') ||
      findSingleMatch(block, 'alt="([^"]+)"') || ''
    ).replace(/^Ver\s+/i, '').replace(/\s*online.*$/i, '').trim()
    if (!title) continue
    const url = absoluteUrl(href, HOST)
    const isSeries = /\/serie\//.test(url)
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) continue
    if (typeFilter === CONTENT_TYPES.SERIES && !isSeries) continue
    const poster = findSingleMatch(block, 'src="([^"]+)"') || findSingleMatch(block, 'data-src="([^"]+)"')
    seen.add(href)
    items.push({
      id: `poseidonhd2:${url}`,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

function parsePlayerOptions(html, signal) {
  const streams = []
  const seen = new Set()
  const sections = findMultipleMatches(html, '<li class="open_submenu active actives">([\\s\\S]*?)</div></li>')
  for (const s of sections) {
    const opts = findMultipleMatches(s[1], '</svg><div class="_([\\s\\S]*?)</ul>')
    for (const o of opts) {
      const opt = o[1]
      const lang = mapLang(findSingleMatch(opt, '<span>([^<]*)<span>'))
      const quality = findSingleMatch(opt, '<span>[^<]*<span>([^<]*)</span>')
      for (const l of findMultipleMatches(opt, 'data-tr="([^"]+)"[\\s\\S]*?<span>([\\s\\S]*?)</span>')) {
        const url = l[1]
        // El span trae "1. voesx - hd" (numeración + calidad): quedarse solo
        // con el nombre del servidor.
        let srv = (l[2] || '').replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '')
          .replace(/^\d+\.\s*/, '').replace(/\s*-\s*(hd|sd|cam|4k|1080p?|720p?)\s*$/i, '')
          .trim().toLowerCase()
        if (!srv || SKIP_SRV.has(srv)) continue
        srv = SRV_MAP[srv] || srv
        const embed = absoluteUrl(url, HOST)
        if (!/^https?:/i.test(embed) || seen.has(embed)) continue
        seen.add(embed)
        streams.push({
          name: `${srv === 'player' || srv === 'embed' ? 'embed' : srv} (${lang})`,
          url: embed,
          streamType: normalizeServer(srv),
          quality: (quality || 'HD').replace(/CALIDAD/i, '').trim() || 'HD',
          server: srv === 'player' || srv === 'embed' ? 'embed' : srv,
          lang,
          pluginName: 'PoseidonHD2',
          pluginId: 'plurtasko',
        })
      }
    }
  }
  return streams
}

export const poseidonhd2 = {
  id: 'poseidonhd2',
  name: 'PoseidonHD2',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  // Las URLs llevan el id numérico de TMDB: /pelicula/1381071/godzilla…
  extractId(url) {
    const m = url.match(/poseidonhd2\.co\/(?:pelicula|serie)\/(\d+)\//)
    return m ? m[1] : null
  },

  catalogs: [
    { id: 'poseidonhd2-movies', name: 'PoseidonHD2: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'poseidonhd2-series', name: 'PoseidonHD2: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'poseidonhd2-series' ? 'series' : 'peliculas'
    const page = Math.floor(skip / 24) + 1
    const html = await fetchHtml(`${HOST}${path}${page > 1 ? `?page=${page}` : ''}`, signal)
    const typeFilter = id === 'poseidonhd2-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, typeFilter).slice(skip % 24, skip % 24 + top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}search?q=${encodeURIComponent(query).replace(/%20/g, '+')}`, signal)
    // Su búsqueda es OR por palabra (29-31 items para cualquier query) —
    // filtrar el ruido aquí en vez de pagar el matching downstream.
    return parseCards(html, type).filter(it => (matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title)))
  },

  async getMeta({ id, signal }) {
    const url = id.replace(/^poseidonhd2:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const title = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"') || ''
    ).replace(/\s*[-–|].*$/,'').trim() || url
    const poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"') ||
      findSingleMatch(html, '<img[^>]*src="([^"]+)"')
    const isSeries = /\/serie\//.test(url)
    const meta = {
      id, type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title, title, url,
      poster: poster ? absoluteUrl(poster, HOST) : null,
      pluginId: 'plurtasko',
    }
    if (isSeries) {
      // Temporadas: <option value="N"> + episodios en JSON embebido
      // ("title":"…","number":N,…,"image":"…") por temporada.
      const episodes = []
      // Acotar al select de temporadas — la página lleva otros <select>
      // (servidor/idioma) cuyos options se colaban como temporadas falsas.
      const seasonSel = findSingleMatch(html, '<select[^>]*id="select-season"[^>]*>([\\s\\S]*?)</select>') || ''
      const seasonNums = findMultipleMatches(seasonSel, '<option value="(\\d+)"').map(m => parseInt(m[1], 10)).filter(Boolean)
      const seasons = seasonNums.length ? seasonNums : [1]
      // Las temporadas son independientes: se piden en paralelo (antes una
      // por una — una serie de 10 temporadas pagaba 9 viajes en serie).
      const seasonPages = await Promise.all(seasons.map(async (s) => {
        // Los episodios de cada temporada se cargan al cambiar el select;
        // el JSON del SSR lleva al menos la temporada 1. Pedimos /temporada/S
        // cuando hace falta.
        if (s !== 1 && seasons.length > 1) {
          // Si falla o viene vacía se omite la temporada: caer a `html` (la
          // temporada 1) fabricaba episodios con el número de temporada mal.
          return cleanHtml(await fetchHtml(`${url.replace(/\/+$/, '')}/temporada/${s}`, signal).catch(() => '')) || ''
        }
        return html
      }))
      for (const [si, s] of seasons.entries()) {
        const pageHtml = seasonPages[si]
        if (!pageHtml) continue
        for (const m of findMultipleMatches(pageHtml, '"title":"([^"]*)"[\\s\\S]*?"number":(\\d+)[\\s\\S]*?"image":"([^"]*)"')) {
          const epNum = parseInt(m[2], 10)
          if (!epNum) continue
          const epUrl = `${url.replace(/\/+$/, '')}/temporada/${s}/episodio/${epNum}`
          episodes.push({
            id: `poseidonhd2:${epUrl}`,
            name: decodeEntities(m[1].replace(/\\u0026/g, '&')) || `Episodio ${epNum}`,
            season: s,
            episode: epNum,
            poster: m[3] ? absoluteUrl(m[3].replace(/\\\//g, '/'), HOST) : null,
            url: epUrl,
          })
        }
      }
      // Dedupe + orden
      const seen = new Set()
      meta.episodes = episodes.filter(e => {
        const k = `${e.season}x${e.episode}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      }).sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const url = id.replace(/^poseidonhd2:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return []
    const streams = parsePlayerOptions(html, signal)
    // Los enlaces son wrappers player.poseidonhd2.co/player.php?h=… — una
    // página intermedia que redirige por JS (`var url = '<embed real>'`).
    // El pipeline de resolución no atraviesa ese redirect: desenvolvemos
    // aquí (en paralelo) para emitir el embed real del hoster.
    await Promise.all(streams.map(async s => {
      if (!/player\.poseidonhd2\.co\/player\.php/.test(s.url)) return
      try {
        const page = await fetchHtml(s.url, signal)
        const real = page && findSingleMatch(page, "var url = '(https?[^']+)'")
        if (real) s.url = real
      } catch { /* se queda como wrapper — embed no resoluble */ }
    }))
    return streams
  },

  // Últimos episodios subidos — /episodios → sección "Destacadas" con
  // <article> (alt=título, srcSet=póster, span.Year="SxE"). El href ya es
  // la URL del episodio (/temporada/S/episodio/E) — se emite la ficha de
  // serie + season/episode para que Details abra el capítulo correcto.
  async getLatestEpisodes({ top, limit = top ?? 10, signal } = {}) {
    const html = cleanHtml(await fetchHtml(`${HOST}episodios`, signal))
    if (!html) return []
    const bloque = findSingleMatch(html, '<h1[\\s\\S]*?Destacadas</h3>') || html
    const items = []
    for (const m of findMultipleMatches(bloque, '<article[\\s\\S]*?</article>')) {
      const block = m[0]
      const epUrl = findSingleMatch(block, '<a href="([^"]+)"')
      let title = findSingleMatch(block, 'alt="([^"]+)"')
      if (!epUrl || !title) continue
      const abs = absoluteUrl(epUrl, HOST)
      const serieUrl = abs.replace(/\/temporada\/.*$/, '')
      if (serieUrl === abs) continue // no es episodio de serie
      const sx = findSingleMatch(block, '<span class="[^"]*Year[^"]*">([^<]*)</span>')
      // El "SxE" puede venir en el span o embebido en el título ("Doctora X 1x9")
      const sm = (sx && sx.match(/(\d+)\s*x\s*(\d+)/i)) || title.match(/(\d{1,2})\s*x\s*(\d{1,3})/i)
      const season = sm ? parseInt(sm[1], 10) : 1
      const episode = sm ? parseInt(sm[2], 10) : 1
      title = decodeEntities(title).trim()
      // Next.js image optimizer: srcSet/src = /_next/image?url=<tmdb-url-encoded>&w=…
      const imgRaw = findSingleMatch(block, 'srcSet="([^"]+)"') || findSingleMatch(block, 'src="([^"]+)"') || ''
      const imgFirst = imgRaw.split(',')[0].trim()
      const imgParam = imgFirst.match(/[?&]url=([^&\s]+)/)
      let poster = null
      if (imgParam) { try { poster = decodeURIComponent(imgParam[1]) } catch { poster = null } }
      if (!poster) poster = imgFirst.startsWith('http') ? imgFirst : null
      items.push({
        id: `poseidonhd2:${serieUrl}`,
        name: title,
        title,
        type: CONTENT_TYPES.SERIES,
        poster: poster ? absoluteUrl(poster, HOST) : null,
        url: serieUrl,
        season,
        episode,
        pluginId: 'plurtasko',
      })
      if (items.length >= limit) break
    }
    return items
  },
}
