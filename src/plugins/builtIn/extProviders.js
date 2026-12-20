// Catálogos temáticos externos: Trakt.
//
// - Trakt es API real pero necesita API key (ajustes → APIs):
//   octostream_trakt_key. Sus catálogos se ocultan del sidebar
//   hasta que la key está configurada (getter en manifest.catalogs).
//
// Los items usan ids `tmdb-{movie|series}-{id}` cuando se conoce el tmdb_id,
// así Details/getMeta/streams se resuelven por el pipeline TMDB habitual.
// Cuando solo hay imdb_id/slug, el id es `{plugin}-movie-{ref}` y getMeta del
// propio plugin resuelve a TMDB vía /find o búsqueda.

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../base.js'
import { getItemSync, setItemSync } from '../../utils/storage.js'
import { tmdbPlugin, findByImdb } from './tmdb.js'
import { httpGetJson, httpPostJson } from '../../utils/httpClient.js'

const TIMEOUT_MS = 15000
const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX = 60

// Pósters por imdb_id sin petición extra (metahub, mismo origen que usa el
// ecosistema Stremio). Si no hay imdb_id la tarjeta muestra título+año.
const metahubPoster = imdbId =>
  imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : null

const apiCache = new Map()

function cacheGet(key) {
  const e = apiCache.get(key)
  if (!e) return null
  if (Date.now() - e.ts > CACHE_TTL_MS) {
    apiCache.delete(key)
    return null
  }
  return e.data
}

function cacheSet(key, data) {
  if (apiCache.size >= CACHE_MAX) apiCache.delete(apiCache.keys().next().value)
  apiCache.set(key, { data, ts: Date.now() })
}

// Test helper: la caché es a nivel de módulo y sobrevive entre tests.
export function __clearExtProvidersCache() {
  apiCache.clear()
}

function withTimeout(signal) {
  const t = AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : null
  if (!signal) return t || undefined
  if (!t) return signal
  return AbortSignal.any ? AbortSignal.any([signal, t]) : signal
}

async function fetchJson(url, { signal, headers } = {}) {
  return httpGetJson(url, headers, withTimeout(signal))
}

// Items de catálogo mínimos cuando el proveedor solo da nombre/año/póster.
// Así el item se puede abrir en Details aunque falle la resolución a TMDB.
function minimalMeta(item) {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    originalName: item.originalName || item.name,
    year: item.year || null,
    poster: item.poster || null,
    backdrop: null,
    description: '',
  }
}

// Resuelve el getMeta completo de un item externo vía TMDB. Devuelve null si
// no se puede resolver (Details mostrará el fallback mínimo).
async function tmdbMetaFor(type, tmdbId, signal) {
  const id = `tmdb-${type === CONTENT_TYPES.SERIES ? 'series' : 'movie'}-${tmdbId}`
  return tmdbPlugin.getMeta({ type, id, signal })
}

// ============================================================================
// Trakt — https://api.trakt.tv (Client ID gratis en trakt.tv/oauth/applications)
// ============================================================================

function getTraktKey() {
  try { return (getItemSync('octostream_trakt_key') || '').trim() } catch { return '' }
}

const TRAKT_HEADERS = key => ({
  'trakt-api-version': '2',
  'trakt-api-key': key,
  'Content-Type': 'application/json',
})

// Catálogos fijos: endpoint Trakt → tipo. Las respuestas envuelven el objeto
// en `movie`/`show` salvo los endpoints /popular, que lo devuelven directo.
const TRAKT_LISTS = [
  ['trending-movies', 'Tendencia películas', '/movies/trending', CONTENT_TYPES.MOVIE],
  ['trending-shows', 'Tendencia series', '/shows/trending', CONTENT_TYPES.SERIES],
  ['popular-movies', 'Populares películas', '/movies/popular', CONTENT_TYPES.MOVIE],
  ['popular-shows', 'Populares series', '/shows/popular', CONTENT_TYPES.SERIES],
  ['anticipated-movies', 'Más esperadas películas', '/movies/anticipated', CONTENT_TYPES.MOVIE],
  ['anticipated-shows', 'Más esperadas series', '/shows/anticipated', CONTENT_TYPES.SERIES],
  ['boxoffice', 'Taquilla', '/movies/boxoffice', CONTENT_TYPES.MOVIE],
  ['watched-movies', 'Más vistas (semana)', '/movies/watched/weekly', CONTENT_TYPES.MOVIE],
  ['watched-shows', 'Series más vistas (semana)', '/shows/watched/weekly', CONTENT_TYPES.SERIES],
  ['played-movies', 'Más reproducidas (semana)', '/movies/played/weekly', CONTENT_TYPES.MOVIE],
  ['played-shows', 'Series más reproducidas (semana)', '/shows/played/weekly', CONTENT_TYPES.SERIES],
]

const TRAKT_BY_ID = new Map(TRAKT_LISTS.map(l => [l[0], l]))

// Listas de usuario configurables en ajustes: octostream_trakt_lists =
// "usuario/slug, usuario/slug2:Nombre bonito" (separadas por coma).
export function getTraktUserLists() {
  try {
    const raw = getItemSync('octostream_trakt_lists') || ''
    return raw.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean).map(entry => {
      const [ref, label] = entry.split(/:(.+)/)
      const slug = ref?.trim()
      if (!slug || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(slug)) return null
      return { ref: slug, name: (label || slug.split('/')[1]).trim() }
    }).filter(Boolean)
  } catch { return [] }
}

// --- OAuth device auth (PIN en trakt.tv/activate) ---
// Da acceso a los endpoints personales: watchlist, recomendaciones y las
// listas propias del usuario. Requiere Client ID + Client Secret (misma app
// de trakt.tv/oauth/applications). Tokens en octostream_trakt_token/_refresh.

const TRAKT_API = 'https://api.trakt.tv'

function getTraktSecret() {
  try { return (getItemSync('octostream_trakt_secret') || '').trim() } catch { return '' }
}
export function getTraktToken() {
  try { return (getItemSync('octostream_trakt_token') || '').trim() } catch { return '' }
}

function saveTraktTokens(d) {
  try {
    setItemSync('octostream_trakt_token', d.access_token || '')
    setItemSync('octostream_trakt_refresh', d.refresh_token || '')
    const created = d.created_at || Math.floor(Date.now() / 1000)
    setItemSync('octostream_trakt_token_exp', String((created + (d.expires_in || 7776000)) * 1000))
  } catch { /* almacenamiento lleno/deshabilitado */ }
}

export function clearTraktTokens() {
  try {
    for (const k of ['octostream_trakt_token', 'octostream_trakt_refresh',
      'octostream_trakt_token_exp', 'octostream_trakt_user', 'octostream_trakt_mylists']) {
      setItemSync(k, '')
    }
  } catch { /* ignore */ }
}

// Paso 1: pedir el código que el usuario introduce en trakt.tv/activate.
export async function traktDeviceCode(clientId) {
  const d = await httpPostJson(`${TRAKT_API}/oauth/device/code`,
    { client_id: clientId },
    { 'Content-Type': 'application/json' },
    false,
    AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined)
  return {
    deviceCode: d.device_code,
    userCode: d.user_code,
    verificationUrl: d.verification_url || 'https://trakt.tv/activate',
    expiresIn: d.expires_in || 600,
    interval: Math.max(2, d.interval || 5),
  }
}

// Paso 2 (polling): null = pendiente; lanza error en fallo definitivo.
export async function traktDeviceToken(deviceCode, clientId, clientSecret) {
  try {
    const d = await httpPostJson(`${TRAKT_API}/oauth/device/token`,
      { code: deviceCode, client_id: clientId, client_secret: clientSecret },
      { 'Content-Type': 'application/json' },
      false,
      AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined)
    saveTraktTokens(d)
    return d
  } catch (e) {
    if (e?.httpStatus === 400) return null // aún no autorizado
    throw e
  }
}

// Headers con Bearer; refresca el token si quedan <7 días (duran ~3 meses).
let traktRefreshing = null
async function getTraktAuthHeaders() {
  const key = getTraktKey()
  let token = getTraktToken()
  if (!key || !token) return null
  const exp = parseInt(getItemSync('octostream_trakt_token_exp') || '0', 10)
  const refresh = (getItemSync('octostream_trakt_refresh') || '').trim()
  if (exp && Date.now() > exp - 7 * 86400000 && refresh) {
    traktRefreshing = traktRefreshing || (async () => {
      try {
        const d = await httpPostJson(`${TRAKT_API}/oauth/token`, {
          refresh_token: refresh,
          client_id: key,
          client_secret: getTraktSecret(),
          redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
          grant_type: 'refresh_token',
        },
        { 'Content-Type': 'application/json' },
        false,
        AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined)
        if (d.access_token) saveTraktTokens(d)
      } catch { /* conservar el token actual */ } finally { traktRefreshing = null }
    })()
    await traktRefreshing
    token = getTraktToken()
  }
  return { ...TRAKT_HEADERS(key), Authorization: `Bearer ${token}` }
}

// Perfil del usuario conectado (para mostrar en ajustes). Se cachea en
// localStorage para no pedirlo en cada arranque.
export async function traktMe(signal) {
  const headers = await getTraktAuthHeaders()
  if (!headers) return null
  try {
    const d = await fetchJson(`${TRAKT_API}/users/settings`, { signal, headers })
    const user = d?.user || null
    if (user?.username) setItemSync('octostream_trakt_user', user.username)
    return user
  } catch { return null }
}

// Catálogos personales disponibles cuando hay token OAuth.
const TRAKT_PERSONAL = [
  ['my-watchlist-movies', 'Mi watchlist · Películas', '/users/me/watchlist/movies', 'movie', CONTENT_TYPES.MOVIE],
  ['my-watchlist-shows', 'Mi watchlist · Series', '/users/me/watchlist/shows', 'show', CONTENT_TYPES.SERIES],
  ['my-rec-movies', 'Recomendadas · Películas', '/recommendations/movies', 'movie', CONTENT_TYPES.MOVIE],
  ['my-rec-shows', 'Recomendadas · Series', '/recommendations/shows', 'show', CONTENT_TYPES.SERIES],
]
const TRAKT_PERSONAL_BY_ID = new Map(TRAKT_PERSONAL.map(l => [l[0], l]))

// Las listas propias del usuario no se pueden descubrir síncronamente desde
// el getter de catalogs: se piden en segundo plano y se cachean en
// octostream_trakt_mylists — aparecen en la siguiente lectura del sidebar.
export function getTraktMyLists() {
  try {
    const raw = getItemSync('octostream_trakt_mylists') || ''
    return raw ? (JSON.parse(raw).lists || []) : []
  } catch { return [] }
}

let myListsFetchedAt = 0
async function refreshTraktMyLists() {
  if (!getTraktToken() || Date.now() - myListsFetchedAt < CACHE_TTL_MS) return
  myListsFetchedAt = Date.now()
  try {
    const headers = await getTraktAuthHeaders()
    const data = await fetchJson(`${TRAKT_API}/users/me/lists`, { headers })
    const lists = (data || []).map(l => ({
      slug: l?.ids?.slug || '', name: l?.name || l?.ids?.slug || '',
      items: l?.item_count || 0,
    })).filter(l => l.slug)
    setItemSync('octostream_trakt_mylists', JSON.stringify({ lists, ts: Date.now() }))
  } catch { /* mantener la caché anterior */ }
}

function mapTraktItem(raw, kind) {
  const obj = raw?.[kind] || raw?.movie || raw?.show || raw
  if (!obj) return null
  const name = obj.title || ''
  const tmdbId = obj.ids?.tmdb
  const imdbId = obj.ids?.imdb
  const type = kind === 'show' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
  const tkind = type === CONTENT_TYPES.SERIES ? 'series' : 'movie'
  if (!name || (!tmdbId && !imdbId)) return null
  return {
    id: tmdbId ? `tmdb-${tkind}-${tmdbId}` : `trakt-${tkind}-${imdbId}`,
    type,
    name,
    originalName: name,
    year: obj.year || null,
    poster: metahubPoster(imdbId),
    rating: obj.rating || null,
    imdbId,
  }
}

async function traktGetCatalog({ id, skip = 0, top = 50, signal }) {
  const apiKey = getTraktKey()
  if (!apiKey) return []
  const page = Math.floor(skip / top) + 1
  const headers = TRAKT_HEADERS(apiKey)

  // Listas de usuario: id "user-list-{user}/{slug}" — el ref va literal
  // (codificar '/' como '-' rompía usuarios/slugs que ya contienen '-').
  const userList = id.match(/^user-list-(.+)$/)
  if (userList) {
    const ref = userList[1] // user/slug
    const data = await fetchJson(
      `https://api.trakt.tv/users/${ref.replace('/', '/lists/')}/items?page=${page}&limit=${top}`, { signal, headers })
    return (data || []).map(it => mapTraktItem(it, it.type === 'show' ? 'show' : 'movie')).filter(Boolean)
  }

  // Catálogos personales (requieren token OAuth): watchlist, recomendadas
  // y listas propias — endpoints /users/me/* con Authorization: Bearer.
  const myList = id.match(/^my-list-(.+)$/)
  const personal = myList
    ? [null, null, `/users/me/lists/${myList[1]}/items`, null]
    : TRAKT_PERSONAL_BY_ID.get(id)
  if (personal) {
    const authHeaders = await getTraktAuthHeaders()
    if (!authHeaders) return []
    const [, , endpoint, kind] = personal
    const data = await fetchJson(
      `https://api.trakt.tv${endpoint}?page=${page}&limit=${top}`, { signal, headers: authHeaders })
    return (data || []).map(it =>
      mapTraktItem(it, kind || (it.type === 'show' ? 'show' : 'movie'))).filter(Boolean)
  }

  const list = TRAKT_BY_ID.get(id)
  if (!list) return []
  const [, , endpoint, type] = list
  const ck = `trakt:${endpoint}:${page}:${top}`
  let items = cacheGet(ck)
  if (!items) {
    const data = await fetchJson(`https://api.trakt.tv${endpoint}?page=${page}&limit=${top}`,
      { signal, headers })
    const kind = type === CONTENT_TYPES.SERIES ? 'show' : 'movie'
    items = (data || []).map(it => mapTraktItem(it, kind)).filter(Boolean)
    cacheSet(ck, items)
  }
  return items
}

const traktManifest = new PluginManifest({
  id: 'trakt',
  name: 'Trakt',
  version: '1.0.0',
  description: 'Tendencias y listas de Trakt.tv (requiere Client ID en Ajustes → APIs)',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  catalogs: [],
  icon: 'trending-up',
})

export const traktPlugin = createPlugin(traktManifest, {
  getCatalog: traktGetCatalog,

  getMeta: async ({ id, signal }) => {
    const m = id.match(/^trakt-(movie|series)-(.+)$/)
    if (!m) return null
    try {
      const found = await findByImdb(m[2], signal)
      if (found) return tmdbMetaFor(found.type, found.tmdbId, signal)
    } catch { /* fallback mínimo */ }
    return minimalMeta({ id, type: m[1] === 'series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE, name: m[2], poster: metahubPoster(m[2]) })
  },

  getStreams: async () => [],
  search: async () => [],
})

Object.defineProperty(traktManifest, 'catalogs', {
  configurable: true,
  get: () => {
    if (!getTraktKey()) return []
    const fixed = TRAKT_LISTS.map(([id, name, , type]) => ({ id, name: `Trakt · ${name}`, type }))
    const custom = getTraktUserLists().map(l => ({
      id: `user-list-${l.ref}`,
      name: `Trakt · ${l.name}`,
      type: CONTENT_TYPES.MOVIE,
    }))
    // Cuenta conectada por PIN: watchlist, recomendadas y listas propias.
    let personal = []
    if (getTraktToken()) {
      personal = TRAKT_PERSONAL.map(([id, name, , , type]) => ({ id, name: `Trakt · ${name}`, type }))
      refreshTraktMyLists() // refresco en segundo plano de las listas propias
      for (const l of getTraktMyLists()) {
        personal.push({ id: `my-list-${l.slug}`, name: `Trakt · ${l.name}`, type: CONTENT_TYPES.MOVIE })
      }
    }
    return [...fixed, ...personal, ...custom]
  },
})
