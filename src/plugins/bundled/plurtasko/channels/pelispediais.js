// PelisPedia.is — tema torofilm (mismo layout que magistv24/pelisforte).
// Verificado live dic/2026 (respuesta directa, sin solver):
//   catalogo  /cartelera-peliculas/ y /cartelera-series/ (18/página,
//             paginación .../page/N/). Cards <li id="post-N"><article class
//             ="post dfx fcl"> con h2.entry-title, span.year y
//             a.lnk-blk → /pelicula/{slug}/ o /serie/{slug}/.
//   busqueda  WP estándar /?s={q} — mismas cards.
//   serie     ficha /serie/{slug}/ precarga T1 en ul#episode_by_temp; el
//             resto por POST wp-admin/admin-ajax.php
//             action=action_select_season&post=&season= (el selector trae
//             <a data-post="N" data-season="S">).
//             Episodios /capitulo/{slug}-temporada-S-capitulo-E/ — la
//             página de episodio lleva el mismo bloque de player.
//   streams   divs #options-N con iframe ?trembed=N&trid={post}&trtype=
//             {1|2} (1=película, 2=episodio); la pestaña a[href="#options-N"]
//             lleva <span class="server"> con el idioma ("-Castellano",
//             "-VOSE"…). La página trembed es un wrapper mínimo con
//             <IFRAME SRC="https://fastream.to/embed-…"> al hoster real.
// OJO: existe channels/pelispedia.js (id 'pelispedia') para el mismo host —
// este archivo es la reimplementación con la mecánica torofilm verificada.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, normalizeServer, detectServerFromUrl, matchesQueryLoose } from '../scraper.js'
import { detectLangFromText } from '../meta.js'

const HOST = 'https://pelispedia.is/'
const NAME = 'PelisPedia'
const PAGE_SIZE = 18

const fixUrl = (u) => (u || '').startsWith('//') ? `https:${u}` : u

// Cards <article class="post …"> del listado/búsqueda. El tipo sale de la
// URL: el <article> marca class="movies" incluso en fichas de serie.
function parseCards(html) {
  const items = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '<article class="post[^>]*>([\\s\\S]*?)</article>')) {
    const body = m[1]
    const url = findSingleMatch(body, 'href="([^"]+)"[^>]*class="lnk-blk"') ||
      findSingleMatch(body, 'class="lnk-blk"[^>]*href="([^"]+)"')
    if (!url || !/\/(pelicula|serie)\//.test(url) || seen.has(url)) continue
    seen.add(url)
    const type = url.includes('/serie/') ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    const title = decodeEntities(findSingleMatch(body, '<h2 class="entry-title">([\\s\\S]*?)</h2>')
      .replace(/<[^>]+>/g, '')).trim() || url.split('/').filter(Boolean).pop().replace(/-/g, ' ')
    const poster = fixUrl(findSingleMatch(body, '<img[^>]*(?:data-src|src)="([^"]+)"')) || null
    const year = parseInt(findSingleMatch(body, '<span class="year">\\s*(\\d{4})'), 10) || null
    const slug = url.replace(/\/+$/, '').split('/').pop()
    items.push({
      id: `pelispediais:${type === CONTENT_TYPES.SERIES ? 'serie' : 'pelicula'}:${slug}`,
      type,
      name: title,
      title,
      poster,
      year,
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Pestañas "OPCIÓN N": <a href="#options-N"> con <span class="server"> —
// el texto trae el idioma ("-Castellano"); el nombre de hoster suele ir
// vacío (todo acaba en fastream).
function parseOptionLangs(html) {
  const langs = []
  for (const m of findMultipleMatches(html, 'href="#options-(\\d+)"[^>]*>([\\s\\S]*?)</a>')) {
    const server = findSingleMatch(m[2], '<span class="server">([\\s\\S]*?)</span>')
    langs.push({ optId: m[1], lang: detectLangFromText(server) })
  }
  return langs
}

// Divs #options-N → URL ?trembed (src directo o data-src lazy; &#038; → &).
function parseTrembeds(html) {
  const out = []
  const seen = new Set()
  for (const m of findMultipleMatches(html, '<div id="options-(\\d+)"[^>]*>[\\s\\S]{0,1500}?<iframe[^>]*(?:data-src|src)="([^"]*trembed=[^"]+)"')) {
    const u = absoluteUrl(decodeEntities(m[2]).replace(/&#0?38;/g, '&'), HOST)
    if (!u || seen.has(m[1])) continue
    seen.add(m[1])
    out.push({ optId: m[1], url: u })
  }
  return out
}

// Wrapper ?trembed → src del iframe del hoster (llega como <IFRAME SRC=…>
// o minúsculas según la opción).
async function trembedToEmbed(url, referer, signal) {
  const html = await fetchHtml(url, signal, { Referer: referer }).catch(() => '')
  return findSingleMatch(html, '<iframe[^>]+src="([^"]+)"')
}

async function streamsFromPage(url, signal) {
  const html = await fetchHtml(url, signal).catch(() => '')
  if (!html) return []
  const trembeds = parseTrembeds(html)
  if (!trembeds.length) return []
  const langByOpt = new Map(parseOptionLangs(html).map(o => [o.optId, o.lang]))
  const embeds = await Promise.all(trembeds.map(t => trembedToEmbed(t.url, url, signal).catch(() => '')))
  const streams = []
  const seen = new Set()
  trembeds.forEach((t, i) => {
    let embedUrl = embeds[i]
    if (!/^https?:/i.test(embedUrl || '')) embedUrl = t.url // fallback: el wrapper también se resuelve en el WebView
    if (seen.has(embedUrl)) return
    seen.add(embedUrl)
    const server = detectServerFromUrl(embedUrl)
    const lang = langByOpt.get(t.optId) || ''
    streams.push({
      name: `${server}${lang ? ` (${lang})` : ''}`,
      url: embedUrl,
      streamType: normalizeServer(server),
      server,
      lang,
      pluginName: NAME,
      pluginId: 'plurtasko',
    })
  })
  return streams
}

export const pelispediais = {
  id: 'pelispediais',
  name: NAME,
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'pelispediais-movies', name: 'PelisPedia: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pelispediais-series', name: 'PelisPedia: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const base = id === 'pelispediais-series' ? `${HOST}cartelera-series/` : `${HOST}cartelera-peliculas/`
    const page = Math.floor(skip / PAGE_SIZE) + 1
    const url = page > 1 ? `${base}page/${page}/` : base
    const html = await fetchHtml(url, signal).catch(() => '')
    return parseCards(html).slice(skip % PAGE_SIZE, skip % PAGE_SIZE + top)
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^pelispediais:(pelicula|serie|capitulo):(.+)$/)
    if (!m) return null
    const [, kind, slug] = m
    const url = `${HOST}${kind}/${slug}/`
    const html = await fetchHtml(url, signal).catch(() => '')
    if (!html) return { id, type: kind === 'pelicula' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES, pluginId: 'plurtasko' }

    const title = decodeEntities(findSingleMatch(html, '<h1[^>]*class="entry-title"[^>]*>([\\s\\S]*?)</h1>')
      || findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"'))
      .replace(/<[^>]+>/g, '')
      .replace(/\s*[-–|].*pelispedia.*$/i, '')
      .replace(/^Ver\s+/i, '').replace(/\s+(Completa|Temporadas Completas)\s+en\s+HD.*$/i, '')
      .trim()
    const poster = absoluteUrl(fixUrl(findSingleMatch(html, 'post-thumbnail[^>]*>[\\s\\S]*?<img[^>]*src="([^"]+)"')
      || findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')), HOST) || null
    const description = decodeEntities(findSingleMatch(html, '<div class="description">([\\s\\S]*?)</div>')
      .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    const year = parseInt(findSingleMatch(html, '<span class="year[^"]*">\\s*(\\d{4})'), 10) || null

    const meta = {
      id,
      type: kind === 'pelicula' ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.SERIES,
      name: title,
      title,
      poster,
      backdrop: poster,
      description,
      year,
      url,
      pluginId: 'plurtasko',
    }

    if (kind === 'serie') {
      const postId = findSingleMatch(html, 'data-post="(\\d+)"')
      // Temporada precargada en el documento + el resto por admin-ajax.
      const episodeHtml = [html]
      const extraSeasons = postId
        ? findMultipleMatches(html, 'data-season="(\\d+)"').map(x => +x[1]).filter(n => n > 1)
        : []
      await Promise.all(extraSeasons.map(async (season) => {
        const body = `action=action_select_season&post=${postId}&season=${season}`
        const more = await postHtml(`${HOST}wp-admin/admin-ajax.php`, body, signal, { Referer: url }).catch(() => '')
        if (more) episodeHtml.push(more)
      }))
      const epMatches = []
      for (const block of episodeHtml) {
        for (const e of findMultipleMatches(block, 'href="[^"]*capitulo/([^"/]+)-temporada-(\\d+)-capitulo-(\\d+)/?"')) {
          epMatches.push(e)
        }
      }
      // Solo capítulos de ESTA ficha: enlaces de series recomendadas
      // comparten el patrón (magistv24 — mismo tema).
      const slugCount = new Map()
      for (const e of epMatches) slugCount.set(e[1], (slugCount.get(e[1]) || 0) + 1)
      const ownSlug = slugCount.has(slug) ? slug : ([...slugCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '')
      const seen = new Set()
      meta.episodes = []
      for (const e of epMatches) {
        const [, eslug, season, episode] = e
        if (eslug !== ownSlug) continue
        const key = `${season}x${episode}`
        if (seen.has(key)) continue
        seen.add(key)
        meta.episodes.push({
          id: `pelispediais:capitulo:${eslug}-temporada-${season}-capitulo-${episode}`,
          name: `${title} ${season}x${String(episode).padStart(2, '0')}`,
          season: +season,
          episode: +episode,
          url: `${HOST}capitulo/${eslug}-temporada-${season}-capitulo-${episode}/`,
        })
      }
      meta.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const m = String(id).match(/^pelispediais:(pelicula|serie|capitulo):(.+)$/)
    if (!m) return []
    const [, kind, slug] = m
    return streamsFromPage(`${HOST}${kind}/${slug}/`, signal)
  },

  async search({ query, type, signal }) {
    const html = await fetchHtml(`${HOST}?s=${encodeURIComponent(query)}`, signal).catch(() => '')
    const items = parseCards(html).filter(it => !type || it.type === type)
    // El ?s= de WordPress matchea por contenido — filtrar por título. Si
    // vacía se devuelve [] para que el agregador pruebe el título original;
    // devolver todo convertía búsquedas sin resultados en ruido.
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
