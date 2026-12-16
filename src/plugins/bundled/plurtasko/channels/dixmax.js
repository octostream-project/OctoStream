// DixMax channel - API oficial de la app DixMax (dixmaxapp.top).
// Requiere cuenta DixMax (usuario/email + contraseña) configurada en Settings.
// Los streams son HLS propios servidos por su CDN (sNN.odistream.com) en HTTP
// plano — el link se obtiene firmado desde /api/v1/get/tv_hash_link_v7 con un
// "auth" estático extraído de la APK de TV (base64 de {"skk": cert-signature,
// "auth": null}), por eso no hace falta Play Integrity como en la app móvil.
//
// Todas las peticiones van por el túnel WARP (httpClient normal, sin
// bypassVpn): el login lleva credenciales del usuario — sacarlo por la red
// física exponía IP real + credenciales a dixmaxapp.top.

import { CONTENT_TYPES } from '../../../base.js'
import { httpGetJson, httpPostJson } from '../../../../utils/httpClient.js'
import { getItemSync, setItemSync, removeItemSync } from '../../../../utils/storage.js'
import { matchesQueryLoose } from '../scraper.js'

const API_BASE = 'https://dixmaxapp.top'
const API_KEY = 'a24ff7acd3804c205ff06d45'
const LINK_PATH = 'tv_hash_link_v7'

// auth del body del videoLink: base64 de un JSON {"skk":..., "auth":null}
// donde skk es el SHA-1 base64 del certificado de la APK de TV pasado por
// decryptVideoAuth (sustitución 2→. 3→: 4→- 6→? M→! N→_). Valor estático —
// se publica dentro de la propia APK. Precalculado:
//   cert: XEe7V7CKPGHbiYPik7cVLA+1r4I=  →  skk: XEe7V7CKPGHbiYPik7cVLA+1r-I=
const VIDEO_AUTH = 'eyJza2siOiJYRWU3VjdDS1BHSGJpWVBpazdjVkxBKzFyLUk9IiwiYXV0aCI6bnVsbH0='

const TMDB_POSTER = 'https://image.tmdb.org/t/p/w342'
const TMDB_BACKDROP = 'https://image.tmdb.org/t/p/w1280'
const FORBIDDEN_MARK = 'forbidden.mp4'

const DEVICE_HEADERS = {
  'x-device-name': 'OctoStream',
  'x-device-source': '1',
}

// Sid de sesión horneado en build (VITE_DIXMAX_SID en .env — nunca en git).
// Permite que la app arranque con DixMax operativo sin que el usuario meta
// credenciales. Si caduca, el re-login cae a las credenciales de Ajustes
// (si las hay) — la contraseña NO está en el APK.
const BAKED_SID = import.meta.env?.VITE_DIXMAX_SID || ''

function getDixmaxCredentials() {
  const lsUser = getItemSync('octostream_dixmax_username') || ''
  const lsPass = getItemSync('octostream_dixmax_password') || ''
  return {
    username: lsUser || import.meta.env?.VITE_DIXMAX_USERNAME || '',
    password: lsPass || import.meta.env?.VITE_DIXMAX_PASSWORD || '',
  }
}

export const hasDixmaxCredentials = () => {
  if (BAKED_SID) return true
  const c = getDixmaxCredentials()
  return !!(c.username && c.password)
}

// base64 UTF-8 safe (btoa revienta con ñ/tildes en contraseñas)
function toB64(str) {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

// Alta de cuenta desde la app: POST /register/{key} con reg_data = base64
// de {"username","pass","email"}. El email debe ser de dominio autorizado
// (gmail, hotmail, yahoo… — dominios genéricos devuelven "Host de correo
// no autorizado"). El login posterior acepta usuario o email.
export async function dixmaxRegister({ username, email, password }) {
  if (!username || !email || !password) {
    return { ok: false, error: 'Faltan datos' }
  }
  const regData = toB64(JSON.stringify({ username, pass: password, email }))
  try {
    const data = await httpPostJson(
      `${API_BASE}/api/v1/get/register/${API_KEY}`,
      `reg_data=${encodeURIComponent(regData)}`,
      { 'Content-Type': 'application/x-www-form-urlencoded' },
      true,
    )
    if (data?.code === 0) return { ok: true }
    return { ok: false, error: data?.error || `Error ${data?.code}` }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

// Cambio de contraseña: POST /password/change/{key}/{sid} con ch_data =
// base64 de {"password": actual, "newpassword": nueva}. Si se pasa
// `username`, la sesión se abre al vuelo con ese usuario + la contraseña
// actual (no hace falta tener credenciales guardadas); si no, reutiliza
// la sesión de las credenciales almacenadas.
export async function dixmaxChangePassword({ username, currentPassword, newPassword }) {
  const s = username
    ? await login({ username, password: currentPassword, keepSession: false })
    : await ensureSession()
  if (!s) return { ok: false, error: 'Sin sesión' }
  const chData = toB64(JSON.stringify({ password: currentPassword, newpassword: newPassword }))
  try {
    const data = await httpPostJson(
      `${API_BASE}/api/v1/get/password/change/${API_KEY}/${s.sid}`,
      `ch_data=${encodeURIComponent(chData)}`,
      { 'Content-Type': 'application/x-www-form-urlencoded', 'x-device-id': deviceId(), ...DEVICE_HEADERS },
      true,
    )
    if (data?.code === 0) return { ok: true }
    return { ok: false, error: data?.error || `Error ${data?.code}` }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

// Recuperación de contraseña SIN sesión ("olvidé mi contraseña"):
// POST /password/rescue/{key} con email = base64(email). El servidor
// envía un correo con las instrucciones de recuperación. code 15 =
// "El correo no existe".
export async function dixmaxRescuePassword({ email }) {
  if (!email) return { ok: false, error: 'Falta el email' }
  try {
    const data = await httpPostJson(
      `${API_BASE}/api/v1/get/password/rescue/${API_KEY}`,
      `email=${encodeURIComponent(toB64(email))}`,
      { 'Content-Type': 'application/x-www-form-urlencoded' },
      true,
    )
    if (data?.code === 0) return { ok: true, username: data?.result?.username }
    return { ok: false, error: data?.error || `Error ${data?.code}` }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

// Sesión: sid + perfil. El sid caduca — se re-logea cuando el server
// responde error de auth (code 401) o devuelve el sentinel forbidden.
// Se persiste en storage (12h) para que cada resolución sea 1 sola
// request en vez de login+perfiles+búsqueda (3 requests que reventaban
// el timeout de 10s del canal).
const SESSION_KEY = 'octostream_dixmax_session'
const SESSION_TTL_MS = 12 * 3600e3
let session = null // { sid, profileId }
let loginPromise = null

function restoreSession() {
  try {
    const s = JSON.parse(getItemSync(SESSION_KEY) || 'null')
    if (s?.sid && Date.now() - (s.at || 0) < SESSION_TTL_MS) return s
  } catch { /* noop */ }
  return null
}

function saveSession(s) {
  try { setItemSync(SESSION_KEY, JSON.stringify({ ...s, at: Date.now() })) } catch { /* noop */ }
}

function dropSession() {
  if (session?.baked) bakedDead = true
  session = null
  try { removeItemSync(SESSION_KEY) } catch { /* noop */ }
}

function deviceId() {
  let id = getItemSync('octostream_dixmax_device_id')
  if (!id) {
    id = (globalThis.crypto?.randomUUID?.() || `dx-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    try { setItemSync('octostream_dixmax_device_id', id) } catch { /* noop */ }
  }
  return id
}

// Descubre el perfil seleccionado (el campo pr es obligatorio en search/links).
// loginData es la respuesta del login cuando existe — su id suele coincidir
// con el perfil por defecto y sirve de fallback.
async function fetchProfileId(sid, loginData = null) {
  let profileId = 0
  try {
    const profiles = await httpGetJson(`${API_BASE}/api/v1/get/user_profiles/${API_KEY}/${sid}`, {
      'x-device-id': deviceId(), ...DEVICE_HEADERS,
    })
    const list = profiles?.result || profiles
    const arr = Array.isArray(list) ? list : (list?.profiles || [])
    const selected = arr.find(p => p.selected || p.main_profile || p.main || p.default) || arr[0]
    profileId = selected?.id || 0
  } catch (e) {
    console.warn('[DixMax] no se pudieron leer perfiles:', e?.message || e)
  }
  if (!profileId && loginData) profileId = loginData?.result?.id || loginData?.id || 0
  return profileId
}

// Sesión con el sid horneado en build: se valida descubriendo el perfil.
// No se persiste ni lleva TTL — si el servidor la rechaza, apiCall reintenta
// y bakedDead evita martillear con un sid muerto.
let bakedDead = false
async function bakedSession() {
  if (!BAKED_SID || bakedDead) return null
  const profileId = await fetchProfileId(BAKED_SID)
  if (!profileId) {
    bakedDead = true
    console.warn('[DixMax] sid horneado rechazado o sin perfiles — cae a credenciales')
    return null
  }
  console.log('[DixMax] usando sid horneado de build')
  return { sid: BAKED_SID, profileId, baked: true }
}

// keepSession=false → login puntual (cambio de contraseña sin sesión
// guardada): devuelve {sid, profileId} sin pisar el caché global.
async function login({ username, password, keepSession = true } = {}) {
  const creds = getDixmaxCredentials()
  username = username || creds.username
  password = password || creds.password
  if (!username || !password) return null
  const body = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
  const data = await httpPostJson(`${API_BASE}/api/v1/get/login/${API_KEY}`, body, {
    'Content-Type': 'application/x-www-form-urlencoded',
  }, true)
  const sid = data?.sid || data?.result?.sid
  if (!sid) {
    console.warn('[DixMax] login rechazado:', data?.error || `code ${data?.code}`)
    return null
  }

  const profileId = await fetchProfileId(sid, data)

  const s = { sid, profileId }
  if (keepSession) {
    session = s
    saveSession(s)
  }
  console.log(`[DixMax] login ok (sid ${sid.slice(0, 8)}…, perfil ${profileId})`)
  return s
}

async function ensureSession() {
  if (!session) session = restoreSession()
  if (session?.sid) return session
  if (!loginPromise) {
    loginPromise = (async () => {
      const baked = await bakedSession()
      if (baked) { session = baked; return baked }
      return login()
    })().finally(() => { loginPromise = null })
  }
  return loginPromise
}

// Llamada autenticada con un re-login automático si el sid caducó.
async function apiCall(fn) {
  const s = await ensureSession()
  if (!s) return null
  try {
    return await fn(s)
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    dropSession()
    const s2 = await ensureSession()
    if (!s2) return null
    try {
      return await fn(s2)
    } catch (e2) {
      console.warn('[DixMax] apiCall falló tras re-login:', e2?.message || e2)
      return null
    }
  }
}

function isAuthError(data) {
  const code = data?.code
  return code === 401 || code === 402 || /autorizad|unauthoriz|sesi[oó]n/i.test(data?.error || '')
}

// GET autenticado: {error, code, result}. Reintenta una vez con sid nuevo.
async function apiGet(path, s, signal) {
  const data = await httpGetJson(`${API_BASE}/api/v1/get/${path}`, {
    'x-device-id': deviceId(), ...DEVICE_HEADERS,
  }, signal)
  if (isAuthError(data)) throw Object.assign(new Error(data.error || 'auth'), { auth: true })
  return data
}

function posterOf(item) {
  return item?.poster ? `${TMDB_POSTER}${item.poster}` : ''
}

function itemType(item) {
  return item?.isSerie === 1 || item?.type === 'Serie' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
}

function mapItem(item) {
  const type = itemType(item)
  return {
    id: `dixmax:${item.id}`,
    type,
    name: item.title || item.originalTitle || '',
    title: item.originalTitle || item.title || '',
    // url requerida por el pipeline de plurtasko (rechaza matches sin url).
    // Es una ficha inexistente en la API: si el year-check la pide, 404 rápido.
    url: `${API_BASE}/title/${item.id}`,
    year: item.year || null,
    poster: posterOf(item),
    backdrop: item.cover ? `${TMDB_BACKDROP}${item.cover}` : '',
    pluginId: 'plurtasko',
  }
}

// id de ficha DixMax: "dixmax:<fid>" o episodio "dixmax:<fid>:<season>:<episode>"
function parseId(id) {
  const parts = String(id || '').split(':')
  return {
    fichaId: parts[1],
    season: parts.length > 2 ? parseInt(parts[2], 10) : null,
    episode: parts.length > 3 ? parseInt(parts[3], 10) : null,
  }
}

// Secciones de la home de DixMax expuestas como catálogos del canal.
const CATALOG_SECTIONS = {
  'dixmax-top-movies': { key: 'top_today_movies', type: CONTENT_TYPES.MOVIE },
  'dixmax-top-series': { key: 'top_today_series', type: CONTENT_TYPES.SERIES },
  'dixmax-recent-movies': { key: 'recent_pelis', type: CONTENT_TYPES.MOVIE },
  'dixmax-recent-series': { key: 'recent_series', type: CONTENT_TYPES.SERIES },
  'dixmax-trending': { key: 'popular_mix', type: CONTENT_TYPES.MOVIE, mixed: true },
}

export const dixmax = {
  id: 'dixmax',
  name: 'DixMax',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: API_BASE,
  defaultLang: 'Esp',

  catalogs: [
    { id: 'dixmax-top-movies', name: 'DixMax: Top películas', type: CONTENT_TYPES.MOVIE },
    { id: 'dixmax-top-series', name: 'DixMax: Top series', type: CONTENT_TYPES.SERIES },
    { id: 'dixmax-recent-movies', name: 'DixMax: Películas recientes', type: CONTENT_TYPES.MOVIE },
    { id: 'dixmax-recent-series', name: 'DixMax: Series recientes', type: CONTENT_TYPES.SERIES },
    { id: 'dixmax-trending', name: 'DixMax: Tendencias', type: CONTENT_TYPES.MOVIE },
  ],

  async getCatalog({ id, skip = 0, top = 20 }) {
    const section = CATALOG_SECTIONS[id]
    if (!section || !hasDixmaxCredentials()) return []
    const data = await apiCall(s =>
      apiGet(`tab/${API_KEY}/${s.sid}?pr=${s.profileId}`, s))
    const items = (data?.result || []).find(sec => sec.section_key === section.key)?.items || []
    return items
      .filter(it => section.mixed || itemType(it) === section.type)
      .slice(skip, skip + top)
      .map(mapItem)
  },

  async search({ query, type, signal }) {
    if (!hasDixmaxCredentials() || !query) return []
    const data = await apiCall(s =>
      apiGet(`search/${API_KEY}/${s.sid}?query=${encodeURIComponent(query)}&pr=${s.profileId}`, s, signal))
    const fichas = data?.result?.fichas || []
    const items = fichas
      .filter(it => !type || itemType(it) === type)
      .map(mapItem)
    // La API devuelve coincidencias laxas (ruido 7/8 en auditoría móvil) —
    // filtrar por título; si el filtro vacía (título en otro idioma), todo.
    const filtered = items.filter(it => matchesQueryLoose(query, it.title || it.name))
    return (filtered.length ? filtered : items).slice(0, 20)
  },

  async getMeta({ id }) {
    if (!hasDixmaxCredentials()) return null
    const { fichaId } = parseId(id)
    if (!fichaId) return null
    const data = await apiCall(s =>
      apiGet(`episodes/${API_KEY}/${s.sid}/${fichaId}/1?pr=${s.profileId}`, s))
    const info = data?.result?.info
    if (!info) return null

    const meta = {
      id,
      type: itemType(info),
      name: info.title || info.originalTitle || '',
      title: info.originalTitle || info.title || '',
      poster: posterOf(info),
      backdrop: info.cover ? `${TMDB_BACKDROP}${info.cover}` : null,
      description: info.sinopsis || '',
      year: info.year || null,
      pluginId: 'plurtasko',
    }

    if (meta.type === CONTENT_TYPES.SERIES) {
      const episodes = []
      for (const seasonBlock of data.result.episodes || []) {
        for (const entry of seasonBlock.episodesList || []) {
          // Cada entrada es {viewed, episode: {season, episode, name, ...}}
          const ep = entry.episode || entry
          const s = Number(ep.season ?? seasonBlock.season)
          const e = Number(ep.episode ?? ep.number)
          if (!s || !e) continue
          episodes.push({
            id: `dixmax:${fichaId}:${s}:${e}`,
            name: ep.title || ep.name || `Episodio ${e}`,
            season: s,
            episode: e,
          })
        }
      }
      meta.episodes = episodes
    }
    return meta
  },

  async getStreams({ id, type, season, episode, name, signal }) {
    if (!hasDixmaxCredentials()) return []
    let parsed = parseId(id)
    if (!parsed.fichaId) return []

    const requestLink = (sess, fichaId, isSerie, s, e) =>
      httpPostJson(
        `${API_BASE}/api/v1/get/${LINK_PATH}/${API_KEY}/${sess.sid}/${isSerie}/${fichaId}`,
        { auth: VIDEO_AUTH, season: s, episode: e, pr: sess.profileId },
        { 'Content-Type': 'application/json', 'x-device-id': deviceId(), ...DEVICE_HEADERS },
        false, signal,
      )

    const resolve = async (fichaId, isSerie, s, e) => {
      let data = await apiCall(sess => requestLink(sess, fichaId, isSerie, s, e))
      let url = data?.data || data?.url
      // Sentinel del servidor: sesión vieja o petición rechazada — reintenta
      // una vez con un sid recién logeado por si era la sesión caducada.
      if (typeof url === 'string' && url.includes(FORBIDDEN_MARK)) {
        dropSession()
        data = await apiCall(sess => requestLink(sess, fichaId, isSerie, s, e))
        url = data?.data || data?.url
      }
      return url
    }

    const isSerie = parsed.season != null ? 1
      : (type === CONTENT_TYPES.SERIES ? 1 : 0)
    const s = parsed.season != null ? parsed.season : (isSerie ? (season ?? 1) : 0)
    const e = parsed.episode != null ? parsed.episode : (isSerie ? (episode ?? 1) : 0)

    let url = await resolve(parsed.fichaId, isSerie, s, e)

    // Ficha muerta: el índice de búsqueda/catálogo puede devolver ids que la
    // API ya no conoce (episodes → 404, tv_hash → code -1). Si el caller pasa
    // el título, buscar la ficha viva y reintentar una vez con su id.
    if ((!url || typeof url !== 'string' || url.includes(FORBIDDEN_MARK)) && name) {
      const items = await this.search({ query: name, type, signal }).catch(() => [])
      const alt = items.find(it => it.id !== `dixmax:${parsed.fichaId}`) || items[0]
      if (alt) {
        const altId = parseId(alt.id)
        console.warn(`[DixMax] ficha ${parsed.fichaId} muerta — reintentando con ${altId.fichaId} ("${alt.name}")`)
        url = await resolve(altId.fichaId, alt.type === CONTENT_TYPES.SERIES ? 1 : 0, s, e)
      }
    }

    if (!url || typeof url !== 'string' || url.includes(FORBIDDEN_MARK)) {
      console.warn('[DixMax] link rechazado por el servidor (forbidden)')
      return []
    }

    return [{
      name: 'DixMax',
      url,
      streamType: 'hls',
      quality: 'HD',
      server: 'dixmax',
      lang: 'Esp',
      pluginName: 'DixMax',
      pluginId: 'plurtasko',
    }]
  },
}
