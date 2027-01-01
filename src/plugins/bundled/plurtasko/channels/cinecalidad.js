// cinecalidad.am — peliculas y series latino/castellano, tema dooplay custom.
// Verificado live dic/2026: sin Cloudflare. Los embeds de los hosters van
// LITERALES en el markup de la ficha: <li class="dooplay_player_option"
// data-option="https://vimeos.net/embed-….html"> — no hay ajax ni cifrado.
// Rutas: /ver-pelicula/{slug}/ — busqueda real ?s= (server-side).
// OJO: el primer "server" suele ser un trailer de youtube — se descarta.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { findSingleMatch, findMultipleMatches, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://www.cinecalidad.am'

function parseItems(html) {
  // cards con link /ver-pelicula/ o /ver-serie/
  const items = []
  const seen = new Set()
  const re = /<a[^>]+href="(https:\/\/www\.cinecalidad\.am\/(ver-pelicula|ver-serie)\/([a-z0-9-]+)\/?)"[^>]*>([\s\S]{0,900}?)<\/a>/g
  let m
  while ((m = re.exec(html))) {
    const key = m[3]
    if (seen.has(key)) continue
    seen.add(key)
    const inner = m[4]
    // div.in_title lleva el título limpio — el fallback `text` arrastraba
    // año+sinopsis completa ("Batman 2008 En cada episodio…"). En la versión
    // simplificada que sirven algunos proxys el <img> queda FUERA del <a> y
    // el propio anchor concatena título+sinopsis; el alt cercano anterior es
    // la única fuente limpia ("Image 2: Padre de Familia").
    const inTitle = inner.match(/class="[^"]*in_title[^"]*"[^>]*>([^<]{2,90})/i)?.[1]
    const before = typeof m.index === 'number' ? html.slice(Math.max(0, m.index - 1000), m.index) : ''
    const beforeAlt = [...before.matchAll(/<img[^>]*alt="([^"]{2,90})"/gi)].pop()?.[1]
    const alt = (inner.match(/alt="([^"]{2,90})"/)?.[1] || beforeAlt || '')
      .replace(/^image\s*\d+\s*:\s*/i, '').trim()
    const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const slugTitle = m[3].replace(/-/g, ' ')
    const safeText = text.length <= 90 ? text : ''
    const name = (inTitle || alt || safeText || slugTitle).replace(/\s*online gratis.*$/i, '').trim()
    if (!name || name.length < 2) continue
    // El CDN propio ya no sirve — los posters vienen de image.tmdb.org.
    const poster = inner.match(/(?:data-src|src)="(https:\/\/(?:www\.cinecalidad\.am|image\.tmdb\.org)\/[^"]*\.(?:jpg|webp|png)[^"]*)"/i)?.[1] || null
    const isSerie = m[2] === 'ver-serie'
    items.push({
      id: `cinecalidad:${isSerie ? 'serie' : 'movie'}:${m[3]}`,
      url: m[1],
      type: isSerie ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name,
      title: name,
      poster,
      pluginId: 'plurtasko',
    })
  }
  return items
}

function parsePlayers(html) {
  const players = []
  // Tag entero + extracción por atributo: el orden class→data-option y el
  // `[^<]{1,30}` (sin markup interno en el li) descartaban opciones reales.
  for (const m of findMultipleMatches(html, '<li[^>]*dooplay_player_option[^>]*>([\\s\\S]{0,200}?)<\\/li>')) {
    const li = m[0]
    const url = findSingleMatch(li, 'data-option="([^"]+)"')
    if (!url || /youtube\.com|youtu\.be/.test(url)) continue // trailers
    const name = li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 30)
    players.push({ url, name })
  }
  return players
}

export const cinecalidad = {
  id: 'cinecalidad',
  name: 'Cinecalidad',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,
  catalogs: [
    { id: 'cinecalidad-movies', name: 'Cinecalidad: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'cinecalidad-series', name: 'Cinecalidad: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id: catId, skip = 0, top = 48, signal }) {
    const page = Math.floor(skip / 20) + 1
    // peliculas: la home pagina como /page/N/ — series: /ver-serie/page/N/
    const base = catId === 'cinecalidad-series' ? '/ver-serie' : ''
    const path = page > 1 ? `${base}/page/${page}/` : `${base}/`
    const html = await fetchHtml(`${HOST}${path}`, signal)
    if (!html) return []
    // La home mezcla películas y series — filtrar por el tipo pedido o el
    // catálogo de películas deja entrar tarjetas /ver-serie/.
    const type = catId === 'cinecalidad-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseItems(html).filter(i => i.type === type).slice(skip % 20, skip % 20 + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE && type !== CONTENT_TYPES.SERIES) return []
    const html = await fetchHtml(`${HOST}/?s=${encodeURIComponent(query)}`, signal)
    if (!html) return []
    // El ?s= del tema incrusta "destacadas" fijas aunque no casen con la
    // query — filtrar por relevancia o entran como ruido en todo resultado.
    const items = parseItems(html)
      .filter(i => matchesQueryLoose(query, i.name) || matchesQueryLoose(query, i.title))
    if (!type) return items
    return items.filter(i => i.type === type)
  },

  async getMeta({ id, signal }) {
    const m = String(id).match(/^cinecalidad:(movie|serie):([a-z0-9-]+)$/)
    if (!m) return null
    const [, kind, slug] = m
    const html = await fetchHtml(`${HOST}/ver-${kind === 'serie' ? 'serie' : 'pelicula'}/${slug}/`, signal)
    if (!html) return null
    // El primer h1 de la ficha es el logo "Cinecalidad" — tomar el primero
    // que no sea la marca, con og:title como preferencia.
    const ogTitle = html.match(/property="og:title" content="([^"]{2,150})"/)?.[1]
    const h1s = [...html.matchAll(/<h1[^>]*>([^<]{2,90})<\/h1>/g)].map(x => x[1].trim())
    const name = ((ogTitle || h1s.find(h => !/^cinecalidad$/i.test(h)) || slug.replace(/-/g, ' ')))
      .replace(/^ver\s+/i, '')
      .replace(/\s*online gratis.*$/i, '')
      .replace(/\s*[-–|]\s*cinecalidad.*$/i, '')
      .trim()
    const poster = html.match(/<img[^>]+src="(https:\/\/www\.cinecalidad\.am\/[^"]*\.(?:jpg|webp|png)[^"]*)"[^>]+class="[^"]*poster/i)?.[1]
      || html.match(/(?:data-src|src)="(https:\/\/www\.cinecalidad\.am\/[^"]*\/uploads\/[^"]*\.(?:jpg|webp|png)[^"]*)"/i)?.[1]
      || html.match(/(?:data-src|src)="(https:\/\/image\.tmdb\.org\/[^"]*\.(?:jpg|webp|png)[^"]*)"/i)?.[1] || null
    const desc = html.match(/<meta name="description" content="([^"]{10,300})"/)?.[1] || ''
    const episodes = []
    if (kind === 'serie') {
      // episodios: links /episodio/ en la ficha
      const epRe = /href="(https:\/\/www\.cinecalidad\.am\/episodio\/([a-z0-9-]*?)-(\d+)x(\d+)\/?)"/g
      const seen = new Set()
      let em
      while ((em = epRe.exec(html))) {
        // La ficha enlaza episodios de OTRAS series en el sidebar —
        // dedupe por SxE dejaba ganar al ajeno. Acotar al slug propio.
        if (em[2] !== slug) continue
        const key = `${em[3]}x${em[4]}`
        if (seen.has(key)) continue
        seen.add(key)
        episodes.push({
          id: `cinecalidad:ep:${em[1].replace(/\/$/, '').split('/').pop()}`,
          name: `Episodio ${em[4]}`,
          season: parseInt(em[3], 10),
          episode: parseInt(em[4], 10),
        })
      }
      episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return {
      id,
      type: kind === 'serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name,
      title: name,
      poster,
      backdrop: poster,
      description: desc,
      episodes,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id, signal }) {
    const raw = String(id)
    let pageUrl = null
    const epM = raw.match(/^cinecalidad:ep:([a-z0-9-]+)$/)
    if (epM) {
      pageUrl = `${HOST}/episodio/${epM[1]}/`
    } else {
      const m = raw.match(/^cinecalidad:(movie|serie):([a-z0-9-]+)$/)
      if (!m) return []
      pageUrl = `${HOST}/ver-${m[1] === 'serie' ? 'serie' : 'pelicula'}/${m[2]}/`
    }
    const html = await fetchHtml(pageUrl, signal)
    if (!html) return []
    return parsePlayers(html).map(p => ({
      name: `${p.name} (Lat)`,
      url: p.url,
      streamType: 'embed',
      server: p.name,
      lang: 'Lat',
      pluginName: 'Cinecalidad',
      pluginId: 'plurtasko',
    }))
  },
}
