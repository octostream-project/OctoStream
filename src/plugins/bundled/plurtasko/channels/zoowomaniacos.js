// ZooWomaniacos (zoowomaniacos.org) — comunidad PHP custom (~16k películas ES,
// mayoría ok.ru). Sin scraping de páginas: API propia en POST
// /alternativo3/server.php (form-urlencoded, campo `metodo`). Verificado
// live dic/2026:
//   catálogo : metodo=ObtenerListaTotalAlternativo + limitant=OFFSET
//              (siempre devuelve 10 items; `limit` es el tope — limitant+10)
//              + order=1..8 (select ".order-by": 1=fecha ingreso, 2=imdb…)
//              → JSON [{a1:id, a2:título, a3:director, a4:año, a5:géneros,
//              a6:país, a8:poster(/wp/wp-content/uploads/), a100:sinopsis,
//              a102:cast, imdb_id, idioma, aa:[{imdb_ratingValue,…}]}]
//   búsqueda : mismo metodo + options[search]=btoa(encodeURIComponent(q))
//              (los filtros o1..o5 del sitio se envían igual, en base64)
//   ficha    : metodo=ObtenerDataPeli + id → mismo shape + "idioma":
//              JSON-string [{name:"vose",select:"iframe",idioma:"fr",
//              url:"https://ok.ru/videoembed/…"}] — LOS EMBEDS DIRECTOS.
//   player   : la web usa iframe /testplayer.php?id={a1} (página con
//              reCAPTCHA visible → fetchHtml la clasifica 'captcha' y
//              devuelve ''), pero el campo `idioma` de ObtenerDataPeli ya
//              trae las URLs — el testplayer solo hace falta como fallback.
//   detalle  : /home/movie-details.php?value={a1} (fragmento HTML usable
//              como url pública de la ficha).
import { CONTENT_TYPES } from '../../../base.js'
import { postHtml, decodeEntities } from '../http.js'
import { detectServerFromUrl, normalizeServer, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://zoowomaniacos.org/'
const API = `${HOST}alternativo3/server.php`
const PAGE = 10 // el endpoint devuelve 10 items por llamada, fijo

const API_HEADERS = {
  'X-Requested-With': 'XMLHttpRequest',
  Referer: HOST,
}

async function api(data, signal) {
  const text = await postHtml(API, new URLSearchParams(data).toString(), signal, API_HEADERS)
  if (!text) return null
  try { return JSON.parse(text) } catch { return null }
}

// btoa(encodeURIComponent(x)) — mismo encoding que el sitio para options[].
const b64encode = (s) => btoa(encodeURIComponent(s))

const LANG_BY_NAME = [
  [/castellano|español|esp/i, 'ESP'],
  [/latino|\blat\b/i, 'LAT'],
  [/vose|subtitulad|sub/i, 'VOSE'],
  [/ingl[eé]s|english|\beng\b|\bvo\b/i, 'ENG'],
]

function langFromName(name) {
  for (const [re, lang] of LANG_BY_NAME) if (re.test(name || '')) return lang
  return ''
}

function itemFromRow(row) {
  const zwId = String(row?.a1 || '')
  if (!zwId) return null
  const title = decodeEntities(String(row.a2 || '')).trim()
  if (!title) return null
  return {
    id: `zoowomaniacos:${zwId}`,
    type: CONTENT_TYPES.MOVIE,
    name: title,
    title,
    poster: row.a8 ? `${HOST}wp/wp-content/uploads/${row.a8}` : null,
    year: row.a4 ? parseInt(row.a4, 10) || null : null,
    url: `${HOST}home/movie-details.php?value=${zwId}`,
    pluginId: 'plurtasko',
  }
}

// El array puede traer una primera fila agregada con `total` y sin a1 —
// itemFromRow la descarta sola.
function rowsToItems(rows) {
  const items = []
  const seen = new Set()
  for (const row of rows || []) {
    const it = itemFromRow(row)
    if (!it || seen.has(it.id)) continue
    seen.add(it.id)
    items.push(it)
  }
  return items
}

async function fetchList({ skip, top, options, signal }) {
  const items = []
  // Peticiones de 10 en 10 (tope del endpoint) hasta cubrir top.
  const wanted = skip + top
  const reqs = []
  for (let offset = skip; offset < wanted; offset += PAGE) {
    const data = {
      metodo: 'ObtenerListaTotalAlternativo',
      limit: String(offset + PAGE),
      limitant: String(offset),
      order: '1',
    }
    for (const k of Object.keys(options || {})) data[`options[${k}]`] = options[k]
    reqs.push(api(data, signal))
  }
  for (const rows of await Promise.all(reqs)) items.push(...rowsToItems(rows))
  return items.slice(0, top)
}

async function fetchDataPeli(zwId, signal) {
  const rows = await api({ metodo: 'ObtenerDataPeli', id: String(zwId) }, signal)
  return Array.isArray(rows) ? rows[0] : null
}

export const zoowomaniacos = {
  id: 'zoowomaniacos',
  name: 'ZooWomaniacos',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE],
  host: HOST,

  catalogs: [
    { id: 'zoowomaniacos-movies', name: 'ZooWomaniacos: Películas', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    if (catId !== 'zoowomaniacos-movies') return []
    return fetchList({ skip, top, signal })
  },

  async getMeta({ id: metaId, signal }) {
    const zwId = metaId.replace(/^zoowomaniacos:/, '')
    const row = await fetchDataPeli(zwId, signal)
    if (!row) return null
    const title = decodeEntities(String(row.a2 || '')).trim()
    return {
      id: metaId,
      type: CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: row.a8 ? `${HOST}wp/wp-content/uploads/${row.a8}` : null,
      backdrop: row.a8 ? `${HOST}wp/wp-content/uploads/${row.a8}` : null,
      description: decodeEntities(String(row.a100 || '')).trim(),
      year: row.a4 ? parseInt(row.a4, 10) || null : null,
      genres: String(row.a5 || '').split(',').map(g => g.trim()).filter(Boolean),
      director: decodeEntities(String(row.a3 || '')).trim() || null,
      cast: String(row.a102 || '').split(',').map(c => decodeEntities(c).trim()).filter(Boolean),
      imdbRating: parseFloat(row?.aa?.[0]?.imdb_ratingValue) || null,
      url: `${HOST}home/movie-details.php?value=${zwId}`,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id: streamId, signal }) {
    const zwId = streamId.replace(/^zoowomaniacos:/, '')
    const row = await fetchDataPeli(zwId, signal)
    const streams = []
    const seen = new Set()
    // `idioma` es un JSON-string con los embeds reales — el testplayer.php
    // que los renderiza está detrás de un reCAPTCHA visible (captcha-class),
    // pero el dato ya viene aquí.
    try {
      const links = JSON.parse(row?.idioma || '[]')
      for (const link of Array.isArray(links) ? links : []) {
        const url = String(link?.url || '')
        if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
        seen.add(url)
        const lang = langFromName(link.name)
        const server = detectServerFromUrl(url) || 'embed'
        streams.push({
          name: `${server}${lang ? ` (${lang})` : ''}`,
          lang,
          url,
          streamType: normalizeServer(server),
          quality: '',
          server,
          pluginName: 'ZooWomaniacos',
          pluginId: 'plurtasko',
        })
      }
    } catch { /* idioma corrupto → fallback */ }
    if (!streams.length) {
      // Fallback: la página del player como embed (el WebView la reproduce —
      // el reCAPTCHA es del form de reporte, no bloquea el vídeo).
      streams.push({
        name: 'zoowomaniacos',
        lang: '',
        url: `${HOST}testplayer.php?id=${encodeURIComponent(zwId)}`,
        streamType: 'embed',
        quality: '',
        server: 'embed',
        pluginName: 'ZooWomaniacos',
        pluginId: 'plurtasko',
      })
    }
    return streams
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.MOVIE) return []
    const items = await fetchList({
      skip: 0,
      top: 30,
      options: { search: b64encode(query) },
      signal,
    })
    return items.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
  },
}
