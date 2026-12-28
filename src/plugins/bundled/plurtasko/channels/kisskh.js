// kisskh.co — el grande de doramas asiaticos subtitulados en ingles
// (kdrama/jdrama/cdrama + anime + peliculas). SPA Angular pero con API
// JSON abierta — verificado live dic/2026:
//
//   catalogo  GET /api/DramaList/MostView?ispc=true&c=N  (20/pagina)
//             tambien /LastUpdate /TopRating /Upcoming (mismo shape)
//   busqueda  GET /api/DramaList/Search?q={q}  (type=1 series / 2 pelis)
//   ficha     GET /api/DramaList/Drama/{id} — description, country,
//             status, type ("TVSeries"/"Movie"), episodes[] {id,number,sub}
//   streams   el endpoint /api/DramaList/Episode/{epId}.png exige un kkey
//             de fingerprint de navegador (AES client-side — ni kisskh-dl
//             lo revirtio, usa playwright). Se emite la watch page como
//             embed WebView: la propia pagina computa el kkey y el
//             resolver sniffa el {"Video": m3u8/mp4} final (CDN
//             videodelivery, mp4/m3u8 directo reproducible en ExoPlayer).
//   watch url /Drama/{slug}/Episode-{N}?id={dramaId}&ep={epId}&page=0&pageSize=100
//             — el slug es cosmetico, los params id/ep son los que valen.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { matchesQueryLoose, normTitleLoose } from '../scraper.js'

const HOST = 'https://kisskh.co'
const API = `${HOST}/api/DramaList`

const slugify = (title) => String(title || '')
  .replace(/[^\w\s-]/g, '')
  .trim()
  .replace(/[\s_]+/g, '-')
  .replace(/-+/g, '-')
  .replace(/^-|-$/g, '') || 'Item'

// fetchHtml devuelve texto crudo: una página de error HTML rompe JSON.parse
// y tiraba todo el método. Parse seguro → null.
async function apiJson(url, signal) {
  const raw = await fetchHtml(url, signal)
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

const typeOf = (t) => /movie/i.test(String(t || '')) || t === 2
  ? CONTENT_TYPES.MOVIE : CONTENT_TYPES.DORAMA

function toItem(entry) {
  const title = (entry.title || '').trim()
  return {
    id: `kisskh:${entry.id}`,
    url: `${HOST}/Drama/${slugify(title)}?id=${entry.id}`,
    type: typeOf(entry.type),
    name: title,
    title,
    poster: entry.thumbnail || null,
    pluginId: 'plurtasko',
  }
}

export const kisskh = {
  id: 'kisskh',
  name: 'KissKH',
  defaultLang: 'ENG',
  types: [CONTENT_TYPES.DORAMA, CONTENT_TYPES.SERIES, CONTENT_TYPES.MOVIE],
  host: HOST,
  catalogs: [
    { id: 'kisskh-popular', name: 'KissKH: Populares', type: CONTENT_TYPES.DORAMA },
    { id: 'kisskh-recent', name: 'KissKH: Actualizados', type: CONTENT_TYPES.DORAMA },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const perPage = 20
    const page = Math.floor(skip / perPage) + 1
    const url = catId === 'kisskh-recent'
      ? `${API}/LastUpdate?ispc=true&c=${page}`
      : `${API}/MostView?ispc=true&c=${page}`
    const data = await apiJson(url, signal)
    if (!Array.isArray(data)) return []
    const items = data.filter(e => e && e.id && e.title).map(toItem)
    return items.slice(skip % perPage, skip % perPage + top)
  },

  async search({ query, type, signal }) {
    if (type && type !== CONTENT_TYPES.DORAMA && type !== CONTENT_TYPES.SERIES && type !== CONTENT_TYPES.MOVIE) return []
    if (type === CONTENT_TYPES.MOVIE) return [] // kisskh no tiene películas — sin este gate los doramas se colaban en búsquedas movie
    const data = await apiJson(`${API}/Search?q=${encodeURIComponent(query)}`, signal)
    if (!Array.isArray(data)) return []
    // typeOf() puede devolver MOVIE en entradas sueltas — una búsqueda
    // explícita de series/doramas admitía esos resultados.
    // La API devuelve ~48 entradas sin filtrar (relleno sin relación) ni
    // ordenar — podar por relevancia y poner primero los que empiezan por
    // la query ("bleach" antes que "bleach: thousand-year…" del montón).
    const q = normTitleLoose(query)
    return data.filter(e => e && e.id && e.title)
      .map(toItem)
      .filter(it => !type || it.type === type)
      .filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
      .sort((a, b) => {
        const ap = normTitleLoose(a.name).startsWith(q) ? 0 : 1
        const bp = normTitleLoose(b.name).startsWith(q) ? 0 : 1
        return ap - bp
      })
  },

  async getMeta({ id, signal }) {
    const dramaId = String(id).replace(/^kisskh:/, '').split(':')[0]
    const d = await apiJson(`${API}/Drama/${dramaId}`, signal)
    if (!d || !d.title) return null
    const episodes = (Array.isArray(d.episodes) ? d.episodes : [])
      .filter(e => e && e.id)
      .sort((a, b) => (a.number || 0) - (b.number || 0))
      .map(e => ({
        id: `kisskh:${dramaId}:ep${e.id}`,
        name: `Episodio ${e.number}`,
        season: 1,
        episode: e.number,
      }))
    return {
      id,
      type: typeOf(d.type),
      name: d.title,
      title: d.title,
      poster: d.thumbnail || null,
      backdrop: d.thumbnail || null,
      description: (d.description || '').trim(),
      year: d.releaseDate ? parseInt(String(d.releaseDate).slice(0, 4), 10) : null,
      pluginId: 'plurtasko',
      episodes,
      // el slug titulo se conserva para componer la watch url en streams
      _slug: slugify(d.title),
    }
  },

  async getStreams({ id, season, episode, signal }) {
    const raw = String(id).replace(/^kisskh:/, '')
    let m = raw.match(/^(\d+):ep(\d+)$/)
    let dramaId, episodeId, d = null
    if (m) {
      [, dramaId, episodeId] = m
    } else if (/^\d+$/.test(raw)) {
      // Id de ficha: película → ep1; serie → el episodio pedido (antes
      // siempre el primero — SxE equivocado en la ruta de reserva).
      dramaId = raw
      d = await apiJson(`${API}/Drama/${dramaId}`, signal)
      const eps = d?.episodes || []
      const ep0 = episode != null
        ? eps.find(e => Number(e.number) === Number(episode))
        : eps[0]
      if (!ep0?.id) return []
      episodeId = String(ep0.id)
    } else return []
    // numero de episodio: la watch page lo lleva en el path — lo sacamos
    // de la ficha (episodes[].number por id). Sin el, el SPA carga el 1.
    let epNum = '1'
    let slug = 'Item'
    if (!d) d = await apiJson(`${API}/Drama/${dramaId}`, signal)
    if (d && d.title) {
      slug = slugify(d.title)
      const ep = (d.episodes || []).find(e => String(e.id) === episodeId)
      if (ep && ep.number != null) epNum = String(ep.number)
    }
    const watchUrl = `${HOST}/Drama/${slug}/Episode-${epNum}?id=${dramaId}&ep=${episodeId}&page=0&pageSize=100`
    return [{
      name: 'KissKH (ENG sub)',
      url: watchUrl,
      streamType: 'embed',
      server: 'kisskh',
      lang: 'ENG',
      pluginName: 'KissKH',
      pluginId: 'plurtasko',
    }]
  },
}
