// SrNovelas (srnovelas.com) — portado de Balandro. Telenovelas completas
// (Televisa/ViX, turcas, colombianas…) en latino/castellano. WP
// server-rendered:
//
//   catálogo   / → <article> con <a href> + title/alt + img; el título trae
//              "(año)" y sufijos "Temporada N"/"Capitulos" que se limpian
//   búsqueda   /?s={q} (WP estándar)
//   episodios  ficha → <ul class="su-posts su-posts-list-loop"> con <a href>
//              a páginas de capítulo (o <span class="su-spoiler-icon"> por
//              temporada — se usan TODAS las que haya)
//   streams    página de capítulo: iframes data-title="Opción…" data-src,
//              o iframes src a secas; rewrites de hoster de Balandro:
//              api.mycdn.moe → uqload/dood, mirrors ennovelas/novelas360 →
//              waaw.to, vidmoly/w/ → embed-

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://srnovelas.com/'

const HOSTER_REWRITES = [
  [/api\.mycdn\.moe\/uqlink\.php\?id=/, 'https://uqload.com/embed-'],
  [/api\.mycdn\.moe\/dourl\.php\?id=/, 'https://dood.to/e/'],
  [/api\.mycdn\.moe\/dl\/\?uptobox=/, 'https://uptobox.com/'],
  // vidmoly.to/w/{id} → /embed-{id}: la regla anterior sin TLD
  // (vidmoly/w/) nunca casaba con las URLs reales vidmoly.to/w/…
  [/https?:\/\/vidmoly\.to\/w\//, 'https://vidmoly.to/embed-'],
  [/https:\/\/(?:sr\.ennovelas\.net|sr\.ennovelas\.watch|video\.ennovelas\.net|reproductor\.telenovelas-turcas\.com\.es|novelas360\.cyou(?:\/player)?)\//, 'https://waaw.to/'],
]

function normalizeEmbed(url) {
  let u = url.trim().replace(/&amp;/g, '&')
  if (u.startsWith('//')) u = 'https:' + u
  for (const [re, rep] of HOSTER_REWRITES) u = u.replace(re, rep)
  return u
}

function cleanTitle(t) {
  let s = decodeEntities(t || '')
    .replace(/ vix| ViX/g, '').replace(/ televisa/i, '')
  if (s.startsWith('Serie ')) s = s.slice(6)
  return s.trim()
}

function articleToItem(html) {
  // Hrefs relativos: sin absolutizar, el id/url quedaba relativo y el
  // guard startsWith('http') de getStreams/getMeta devolvía vacío.
  const url = absoluteUrl(findSingleMatch(html, '<a href="([^"]+)"'), HOST)
  let title = cleanTitle(findSingleMatch(html, ' title="([^"]+)"') || findSingleMatch(html, ' alt="([^"]+)"'))
  if (!url || !title) return null
  const yearM = title.match(/\((\d{4})[-\d]*\)/)
  const name = title.replace(/\s*\(\d{4}[-\d]*\)\s*/, '')
    .replace(/\s*(?:Temporada|temporada|Capitulos|capitulos)\s*\d*.*$/, '').trim()
  return {
    id: `srnovelas:${url}`,
    url,
    type: CONTENT_TYPES.SERIES,
    name: name || title,
    title: name || title,
    year: yearM ? parseInt(yearM[1], 10) : undefined,
    // La primera img del documento era el logo del sitio — og:image primero.
    poster: absoluteUrl(
      findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"') ||
      findSingleMatch(html, 'data-src="([^"]+)"') ||
      findSingleMatch(html, 'src="([^"]+)"') || '', HOST) || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html) {
  let bloque = findSingleMatch(html, '>Novelas Completas Gratis<([\\s\\S]*?)</main>') || html
  const articles = findMultipleMatches(bloque, '<article([\\s\\S]*?)</article>')
  return articles.map(m => articleToItem(m[1])).filter(Boolean)
}

export const srnovelas = {
  id: 'srnovelas',
  name: 'SrNovelas',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'srnovelas-novelas', name: 'SrNovelas: Novelas', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ skip = 0, top = 50, signal }) {
    // la home lista TODO sin paginar — paginado cliente (como hace Balandro)
    const html = await fetchHtml(HOST, signal)
    if (!html) return []
    return listFromPage(html).slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.SERIES) return []
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    // Sin contenedor reconocible listFromPage cae al documento entero y el
    // ?s= de WP trae relleno sin relación — filtrar por relevancia.
    return listFromPage(html)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const url = String(id).replace(/^srnovelas:/, '')
    if (!url.startsWith('http')) return null
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const title = cleanTitle(
      findSingleMatch(compact, '<h1[^>]*>([^<]+)</h1>') ||
      findSingleMatch(compact, '<title>(.*?)(?:\||—| - )'))
    // episodios: lista su-posts global o spoilers por temporada
    const episodes = []
    // temporadas: spoilers "Temporada N" o la lista su-posts a secas
    let blocks = []
    const spoilerSpans = findMultipleMatches(compact, 'Temporada\\s*(\\d+)[\\s\\S]{0,400}?<ul[^>]*>([\\s\\S]*?)</ul>')
    if (spoilerSpans.length) {
      blocks = spoilerSpans.map(m => ({ season: parseInt(m[1], 10) || 1, html: m[2] }))
    } else {
      blocks = findMultipleMatches(compact, '<ul class="su-posts su-posts-list-loop([\\s\\S]*?)</ul>')
        .map(m => ({ season: 1, html: m[1] }))
    }
    const seenEp = new Set()
    for (const { season, html: b } of blocks) {
      for (const m of findMultipleMatches(b, '<a href="([^"]+)"[^>]*>([^<]*)</a>')) {
        // '#'/'javascript:' no son episodios; hrefs relativos absolutizar.
        if (/^#|^javascript:/i.test(m[1])) continue
        const epUrl = absoluteUrl(m[1], HOST)
        if (seenEp.has(epUrl)) continue
        seenEp.add(epUrl)
        const epTitle = m[2]
        const numM = epTitle.match(/Capitulo\s*(\d+)/i) || epUrl.match(/capitulo-(\d+)/i)
        episodes.push({
          id: `srnovelas:ep:${epUrl}`,
          name: decodeEntities(epTitle).trim() || `Capítulo ${numM?.[1] || episodes.length + 1}`,
          season,
          // episode:undefined rompía el matching SxE de index.js —
          // caer al contador como último recurso.
          episode: numM ? parseInt(numM[1], 10) : episodes.length + 1,
          url: epUrl,
        })
      }
    }
    episodes.sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0))
    return {
      id,
      type: CONTENT_TYPES.SERIES,
      name: title || undefined,
      title: title || undefined,
      poster: absoluteUrl(findSingleMatch(compact, '<img[^>]+src="([^"]+)"') || '', url) || null,
      episodes,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const url = String(id).replace(/^srnovelas:ep:/, '').replace(/^srnovelas:/, '')
    if (!url.startsWith('http')) return []
    const html = await fetchHtml(url, signal)
    if (!html) return []
    // Colapsar a un espacio: pegar palabras/atributos ("Opción  1"→"Opción1")
    // rompía los matches de data-title.
    const compact = html.replace(/[\n\r\t]|\s{2}|&nbsp;/g, ' ')
    let embeds = findMultipleMatches(compact, 'data-title="Opción[^>]*data-src="([^"]+)"')
    if (!embeds.length) embeds = findMultipleMatches(compact, 'data-title="Opción[^>]*src="([^"]+)"')
    if (!embeds.length) embeds = findMultipleMatches(compact, '<iframe[^>]*data-src="([^"]+)"')
    if (!embeds.length) embeds = findMultipleMatches(compact, '<iframe[^>]*src="([^"]+)"')
    const streams = []
    const seen = new Set()
    for (const m of embeds) {
      const raw = m[1]
      if (raw.includes('/likessb.')) continue
      // El fallback iframe suelto recoge trailers/widgets sociales — no
      // son streams de vídeo.
      if (/youtube|youtu\.be|facebook|twitter|googletagmanager|instagram|tiktok/i.test(raw)) continue
      const u = normalizeEmbed(raw)
      if (!u.includes('http') || seen.has(u)) continue
      seen.add(u)
      const server = (u.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
      streams.push({
        name: `${server} (Lat)`,
        url: u,
        streamType: normalizeServer(server),
        server,
        lang: 'LAT',
        pluginName: 'SrNovelas',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
