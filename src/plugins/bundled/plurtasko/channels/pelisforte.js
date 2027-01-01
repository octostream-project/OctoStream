// PelisForte (www2.pelisforte.se) — peliculas y series en castellano/latino/
// subtitulado. Tema torofilm. El home es portal señuelo: el sitio real
// arranca en /portal003/. Integracion:
//
//   catalogo  /portal003/ (ultimas peliculas) y /series-1746289646
//             tarjetas <li id="post-N" class="...movies|series..."> con
//             srcset wp-content/uploads y <a class="lnk-blk" href>
//   busqueda  WP estandar /?s={q} — resultados reales verificados
//   series    /serie/{slug} lista /episodio/{slug}-{temporada}x{episodio}
//   streams   la ficha agrupa players por idioma: divs #ln0 latino / ln1
//             castellano / ln2 subtitulado, cada <a href="#options-N"> con
//             <span class="server">Nombre -Idioma</span>; el iframe de
//             options-N es mp4.nu/?h={hash} (click-gate). La cadena se
//             rompe sola: mp4.nu/r.php?h={hash} devuelve 302 al embed real
//             (vidara.to/e/...) — se emite la URL r.php como embed y la
//             redireccion ocurre sola en el WebView de playback.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, decodeEntities, absoluteUrl } from '../http.js'
import { normalizeServer, findSingleMatch, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www2.pelisforte.se'

const LANG_LABEL = { ln0: 'LAT', ln1: 'ESP', ln2: 'VOSE' }

function parseCards(html) {
  const items = []
  const seen = new Set()
  const re = /<li id="post-\d+" class="[^"]*\b(movies|series)\b[^"]*"[\s\S]{0,2500}?<a href="(https:\/\/www2\.pelisforte\.se\/(pelicula|serie)\/([a-z0-9-]+))" class="lnk-blk">/gi
  let m
  while ((m = re.exec(html))) {
    const block = m[0]
    const [, , url, kind, slug] = m
    if (seen.has(url)) continue
    seen.add(url)
    const img = block.match(/(?:src|data-src)="(https:\/\/www2\.pelisforte\.se\/wp-content\/uploads\/[^"]+\.(?:jpg|webp|png))"/i)?.[1]
    const title = (block.match(/<h2[^>]*>([^<]+)<\/h2>/i)?.[1]
      || slug.replace(/-\d{4}-\d{6,10}$/, '').replace(/-/g, ' ')).trim()
    const year = (slug.match(/-(19|20)(\d{2})-/) || slug.match(/\b(19|20)(\d{2})\b/))?.[0]?.replace(/-/g, '')
    items.push({
      id: `pelisforte:${kind === 'serie' ? 'serie' : 'movie'}:${slug}`,
      type: kind === 'serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      url,
      poster: img || null,
      year: year ? parseInt(year, 10) || undefined : undefined,
      pluginId: 'plurtasko',
    })
  }
  return items
}

function parsePlayers(html) {
  // menu: div#lnN > ul > li > a[href="#options-M"] con span.server
  const entries = []
  // posiciones de los grupos lnN — cortar por indice, no por regex acotada
  // (la variante con limite de caracteres no matcha cuando hay un solo
  // idioma y el final del documento queda mas lejos del limite)
  const lnPositions = []
  const posRe = /<div id="(ln\d)" class="lrt[^"]*">/gi
  let posM
  while ((posM = posRe.exec(html))) lnPositions.push({ id: posM[1], start: posM.index })
  const lnBlocks = lnPositions.map((p, i) => ({
    lnId: p.id,
    block: html.slice(p.start, i + 1 < lnPositions.length ? lnPositions[i + 1].start : undefined),
  }))
  for (const { lnId, block } of lnBlocks) {
    const lang = LANG_LABEL[lnId] || ''
    const aRe = /<a class="btn[^"]*" href="#options-(\d+)"[^>]*>[\s\S]{0,200}?<span class="server">([^<]+)<\/span>/gi
    let aM
    while ((aM = aRe.exec(block))) {
      entries.push({
        optId: aM[1],
        server: aM[2].replace(/-(Español Latino|Castellano|Subtitulado)\s*$/i, '').trim(),
        lang,
      })
    }
  }
  // iframes por options-N
  const iframes = {}
  const ifRe = /<div id="options-(\d+)"[^>]*>[\s\S]{0,900}?<iframe[^>]*(?:data-src|src)=["'](?:https?:)?\/\/mp4\.nu\/\?h=([A-Za-z0-9+/=]+)["']/gi
  let ifM
  while ((ifM = ifRe.exec(html))) {
    iframes[ifM[1]] = ifM[2]
  }
  return entries.filter(e => iframes[e.optId]).map(e => ({ ...e, hash: iframes[e.optId] }))
}

export const pelisforte = {
  id: 'pelisforte',
  name: 'PelisForte',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'pelisforte-movies', name: 'PelisForte: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelisforte-series', name: 'PelisForte: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const url = id === 'pelisforte-series' ? `${HOST}/series-1746289646` : `${HOST}/portal003/`
    const html = await fetchHtml(url, signal)
    if (!html) return []
    return parseCards(html)
      .filter(it => id === 'pelisforte-series' ? it.type === CONTENT_TYPES.SERIES : it.type === CONTENT_TYPES.MOVIE)
      .slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}/?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    return parseCards(html).filter(it => !type || it.type === type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^pelisforte:(movie|serie):([a-z0-9-]+)$/)
    if (!m) return null
    const [, kind, slug] = m
    if (kind === 'movie') {
      const html = await fetchHtml(`${HOST}/pelicula/${slug}`, signal)
      const meta = { id, type: CONTENT_TYPES.MOVIE, pluginId: 'plurtasko' }
      if (!html) return meta
      meta.name = meta.title = decodeEntities(findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || slug.replace(/-/g, ' ')).replace(/\s*[-–|].*pelisforte.*$/i, '').trim()
      meta.poster = absoluteUrl(findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"'), HOST) || null
      return meta
    }
    const html = await fetchHtml(`${HOST}/serie/${slug}`, signal)
    const meta = { id, type: CONTENT_TYPES.SERIES, pluginId: 'plurtasko', episodes: [] }
    if (html) {
      meta.name = meta.title = decodeEntities(findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"')
        || findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') || slug.replace(/-/g, ' ')).replace(/\s*[-–|].*pelisforte.*$/i, '').trim()
      meta.poster = absoluteUrl(findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"'), HOST) || null
    }
    if (!html) return meta
    // El slug de la ficha lleva sufijo numérico ("-1796626773") que los
    // enlaces /episodio/ NO llevan — con el slug completo el regex nunca
    // casaba y las series quedaban con 0 episodios.
    const epSlug = slug.replace(/-\d{6,}$/, '')
    const epRe = new RegExp(`href="https:\\/\\/www2\\.pelisforte\\.se\\/episodio\\/(${epSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})-(\\d+)x(\\d+)"`, 'gi')
    const eps = new Map()
    let epM
    while ((epM = epRe.exec(html))) {
      const key = `${epM[2]}x${epM[3]}`
      if (!eps.has(key)) {
        eps.set(key, {
          id: `pelisforte:ep:${epSlug}-${epM[2]}x${epM[3]}`,
          name: `T${epM[2]} E${epM[3]}`,
          season: parseInt(epM[2], 10),
          episode: parseInt(epM[3], 10),
          url: `https://www2.pelisforte.se/episodio/${epSlug}-${epM[2]}x${epM[3]}`,
        })
      }
    }
    meta.episodes = [...eps.values()].sort((a, b) => a.season - b.season || a.episode - b.episode)
    return meta
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    let pageUrl = null
    let m = raw.match(/^pelisforte:movie:([a-z0-9-]+)$/)
    if (m) pageUrl = `${HOST}/pelicula/${m[1]}`
    else {
      m = raw.match(/^pelisforte:ep:([a-z0-9-]+-\d+x\d+)$/)
      if (m) pageUrl = `${HOST}/episodio/${m[1]}`
    }
    if (!pageUrl) return []
    const html = await fetchHtml(pageUrl, signal)
    if (!html) return []
    const players = parsePlayers(html)
    const seen = new Set()
    const streams = []
    for (const p of players) {
      if (seen.has(p.hash)) continue
      seen.add(p.hash)
      const server = p.server.toLowerCase().replace(/\s+/g, '')
      streams.push({
        name: `${p.server} (${p.lang || 'embed'})`,
        url: `https://mp4.nu/r.php?h=${p.hash}`,
        streamType: normalizeServer(server),
        server: server || 'embed',
        lang: p.lang,
        pluginName: 'PelisForte',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },
}
