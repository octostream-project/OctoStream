// CuevanaVip (ver.cuevana3.one) — portado de Balandro. El cuevana3 WP clásico
// (diverso del Next.js de cuevana3.eu/cuevana-3.mx): películas y series en
// latino/castellano/VOSE. Verificado live dic/2026:
//
//   catálogo  /movies/(/page/N) /series/(/page/N) → <article> con alt/h2,
//             href, img(+data-lazy-src), span.year, flags idioma-*.png;
//             /movies/ en la url = película, si no tvshow
//   búsqueda  GET /wp-json/c3/v1/buscar?q={q} → {items[]} {title,url,img}
//             (el ?s= de WP devuelve página vacía — el tema usa su API REST)
//   serie     ficha → enlaces /episode/{slug}-{s}x{e}/
//   players   ficha/episodio → div#options-N iframe (data-)src=
//             "/?trembed=N&trid={id}&trtype={1|2}" + title
//             "Reproductor {Server} {Lang}"
//   cadena    trembed → <iframe src="links.fiuxy2.com/play/{id}.html#lang=X">
//             → <button class="pl__srv" data-src="{embed}#lang=X"> directo

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://ver.cuevana3.one'

const LANG_OF = (t) => /latino/i.test(t) ? 'LAT' : /castellano|español/i.test(t) ? 'ESP' : /subtitulado|vose|sub/i.test(t) ? 'VOSE' : ''

function articleToItem(html, forceType) {
  // El anchor del TÍTULO (no el primero del card — puede haber links de
  // imagen/genre antes). hrefs https?: cualquiera de los dos esquemas.
  const url = findSingleMatch(html, '<h2[^>]*>[\\s\\S]*?href="(https?:[^"]+)"')
    || findSingleMatch(html, 'href="(https?:[^"]+)"')
  const title = decodeEntities(
    findSingleMatch(html, 'alt="([^"]+)"') ||
    findSingleMatch(html, '<h2[^>]*>([\\s\\S]*?)</h2>')
  ).trim()
  if (!url || !title || !url.includes('/movies/') && !url.includes('/series/')) return null
  // Un card a /episode/ ya no entra como "serie" (getMeta la trataba de
  // ficha y devolvía episodios vacíos).
  const isSerie = url.includes('/series/')
  if (forceType === CONTENT_TYPES.MOVIE && isSerie) return null
  if (forceType === CONTENT_TYPES.SERIES && !isSerie) return null
  const langs = []
  if (/idioma-espanol-espana/i.test(html)) langs.push('ESP')
  if (/idioma-espanol-latino/i.test(html)) langs.push('LAT')
  if (/idioma-subtitulado/i.test(html)) langs.push('VOSE')
  const year = findSingleMatch(html, '<span class="year">(\\d{4})</span>')
  return {
    id: `cuevanavip:${isSerie ? 'serie' : 'movie'}:${url}`,
    url,
    type: isSerie ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
    name: title,
    title,
    year: year ? parseInt(year, 10) : undefined,
    poster: findSingleMatch(html, '<img[^>]+(?:data-lazy-)?src="([^"]+)"') || null,
    pluginId: 'plurtasko',
  }
}

function listFromPage(html, forceType) {
  // Colapsar a un espacio (no ''): "Spider Man" quedaba "SpiderMan" y
  // rompía títulos y el match de palabras.
  const compact = String(html || '').replace(/[\n\r\t]|\s{2}|&nbsp;/g, ' ')
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(compact, '<article(.*?)</article>')) {
    const it = articleToItem(m[1], forceType)
    if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it) }
  }
  return items
}

// Cadena trembed → links.fiuxy2 → data-src embeds (2 fetches por opción)
async function resolveTrembed(trembedUrl, lang, signal) {
  const absTrembed = absoluteUrl(trembedUrl.replace(/&#038;/g, '&'), HOST)
  if (!absTrembed) return []
  const page = await fetchHtml(absTrembed, signal, { referer: `${HOST}/` })
  if (!page) return []
  const linksPage = findSingleMatch(page, '<iframe[^>]*src="([^"]+)"')
  if (!linksPage) return []
  const page2 = await fetchHtml(linksPage.replace(/&amp;/g, '&'), signal, { referer: `${HOST}/` })
  if (!page2) return []
  const streams = []
  const seen = new Set()
  for (const m of findMultipleMatches(page2, 'data-src="([^"]+)"')) {
    let src = m[1].replace(/&amp;/g, '&')
    if (src.startsWith('//')) src = 'https:' + src // protocol-relative común en fiuxy2
    if (!/^https?:/i.test(src) || seen.has(src)) continue // 'javascript:…http' colaba
    seen.add(src)
    const hashLang = src.match(/#(?:lang|idioma)=(\w+)/i)?.[1]
    const server = (src.match(/^https?:\/\/(?:www\.)?([a-z0-9-]+)/i) || [])[1] || 'embed'
    streams.push({
      name: `${server} (${hashLang?.toUpperCase() || lang || 'embed'})`,
      url: src.split('#')[0],
      streamType: normalizeServer(server),
      server,
      lang: hashLang ? hashLang.toUpperCase() : (lang || ''),
      pluginName: 'CuevanaVip',
      pluginId: 'plurtasko',
    })
  }
  return streams
}

async function streamsFromOptions(html, signal) {
  const compact = html.replace(/[\n\r\t]|\s{2}/g, '')
  const jobs = []
  // src y title por separado — el orden fijo src→title se rompía si el
  // tema emitía title primero o metía markup entre div e iframe.
  for (const m of findMultipleMatches(compact, '<div id="options-\\d+"[^>]*>([\\s\\S]{0,1500}?)(?=<div id="options-|$)')) {
    const tag = findSingleMatch(m[1], '<iframe[^>]*>')
    if (!tag) continue
    const trembed = findSingleMatch(tag, '(?:data-src|src)="([^"]+)"')
    const lang = LANG_OF(findSingleMatch(tag, 'title="([^"]+)"'))
    if (trembed) jobs.push(resolveTrembed(trembed, lang, signal))
  }
  const results = await Promise.all(jobs)
  const streams = []
  const seen = new Set()
  for (const s of results.flat()) {
    if (seen.has(s.url)) continue
    seen.add(s.url)
    streams.push(s)
  }
  return streams
}

export const cuevanavip = {
  id: 'cuevanavip',
  name: 'CuevanaVip',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'cuevanavip-movies', name: 'CuevanaVip: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'cuevanavip-series', name: 'CuevanaVip: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const perPage = 24
    const page = Math.floor(skip / perPage) + 1
    const base = id === 'cuevanavip-series' ? '/series/' : '/movies/'
    const url = page > 1 ? `${HOST}${base}page/${page}/` : `${HOST}${base}`
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return listFromPage(html, id === 'cuevanavip-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE)
      .slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES) return []
    const raw = await fetchHtml(`${HOST}/wp-json/c3/v1/buscar?q=${encodeURIComponent(query)}`, signal)
    if (!raw) return []
    let items
    try { items = JSON.parse(raw)?.items } catch { return [] }
    if (!Array.isArray(items)) return []
    const out = []
    for (const it of items) {
      const url = it.url || ''
      const isSerie = !url.includes('/movies/')
      if (type === CONTENT_TYPES.MOVIE && isSerie) continue
      if (type === CONTENT_TYPES.SERIES && !isSerie) continue
      out.push({
        id: `cuevanavip:${isSerie ? 'serie' : 'movie'}:${url}`,
        url,
        type: isSerie ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
        name: decodeEntities(it.title || '').trim(),
        title: decodeEntities(it.title || '').trim(),
        poster: it.img || it.fb || null,
        pluginId: 'plurtasko',
      })
    }
    return out.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^cuevanavip:(movie|serie):(.+)$/)
    if (!m) return null
    const [, kind, url] = m
    const html = await fetchHtml(url, signal)
    if (!html) return null
    const compact = html.replace(/[\n\r\t]|\s{2}/g, ' ')
    const title = decodeEntities(
      findSingleMatch(compact, 'class="c3-detail__title">([^<]+)') ||
      findSingleMatch(compact, '<h1[^>]*>([^<]+)</h1>') ||
      findSingleMatch(compact, '<title>(.*?)(?:\\|| - |—)'))
    const meta = {
      id,
      type: kind === 'serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title || undefined,
      title: title || undefined,
      description: decodeEntities(findSingleMatch(compact, 'class="c3-detail__lead">([\\s\\S]*?)</p>') || ''),
      poster: findSingleMatch(compact, '(https?:\\/\\/image\\.tmdb\\.org[^\'"]*w185[^\'"]*)') || findSingleMatch(compact, '<img[^>]+src="([^"]+)"') || null,
      pluginId: 'plurtasko',
    }
    if (kind !== 'serie') { meta.episodes = []; return meta }
    // episodios: enlaces /episode/{slug}-{s}x{e}/ — acotados al slug de
    // la serie: los widgets "relacionados" importaban episodios ajenos.
    const serieSlug = (url.match(/\/serie\/([^/]+)/) || url.match(/\/([^/]+)\/?$/) || [])[1]
    const episodes = []
    const seen = new Set()
    for (const am of findMultipleMatches(compact, 'href="([^"]*\\/episode\\/[^"]+-(\\d+)x(\\d+)\\/?)"')) {
      let epUrl = am[1]
      if (serieSlug && !epUrl.includes(`/${serieSlug}-`)) continue
      if (!epUrl.startsWith('http')) epUrl = HOST + (epUrl.startsWith('/') ? '' : '/') + epUrl
      if (seen.has(epUrl)) continue
      seen.add(epUrl)
      episodes.push({
        id: `cuevanavip:ep:${epUrl}`,
        name: `${am[2]}x${am[3]}`,
        season: parseInt(am[2], 10),
        episode: parseInt(am[3], 10),
      })
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    meta.episodes = episodes
    return meta
  },

  async getStreams({ id, signal }) {
    const m = String(id).match(/^cuevanavip:(?:movie|serie|ep):(.+)$/)
    if (!m) return []
    const html = await fetchHtml(m[1], signal)
    if (!html) return []
    return streamsFromOptions(html, signal)
  },
}
