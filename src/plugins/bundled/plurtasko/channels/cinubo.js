// Cinubo (arbusto-ly.abalos.eu) — "tu televisión social" (ex-Seriesly,
// Alva Majo). Laravel+Livewire tras Cloudflare con LOGIN-WALL TOTAL:
// todo el contenido exige sesión y el login exige verificación de
// dispositivo por email (magic-link de 6 dígitos — la contraseña sola
// es rechazada en dispositivos nuevos) + Turnstile.
//
// Integración (verificada en vivo dic/2026):
//   login      openInteractiveWebView → el usuario completa el flujo
//              "Con un enlace" (o password+device) en el WebView/BrowserWindow;
//              la cookie seriesly_session (.abalos.eu, 30d) queda en el
//              almacén compartido del scraper → fetchViaWebView la siembra al
//              jar y los fetches directos van ya autenticados.
//   sesión     window.userId = 'NNN' en páginas autenticadas,
//              window.userId = null + id="login-form" en la wall.
//   búsqueda   POST /api/search/posts {query, _token:csrf, page}
//              → posts[] {title, link:"/p/x|/s/x|/a/x", type, tmdb_id,
//              poster, vote_average, item_date} — 8/pág.
//   catálogo   GET /peliculas /series /animes /novedades — cards
//              <a class="block relative" href="/p/{slug}"> (Livewire
//              loadMore para páginas 2+ — solo primera página).
//   episodios  ficha /s/{slug} o /a/{slug} → href="/{kind}/{slug}/{S}x{E}"
//   streams    ficha → <tr data-server data-quality-name data-language>
//              con <button data-link-playback='{"url":"/t/{token}"}'>
//              → GET /t/{token} → {"e":"<iframe src=REAL_EMBED>"}
//              (luplaylu/lulustream, voe, vidmoly, streamtape, firestream…)
//
// Android y Electron: ambos exponen el scraper WebView/BrowserWindow con la
// misma forma. En web sin ese scraper no hay sesión posible y el canal
// devuelve [] silencioso.

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, postHtml, postJson, decodeEntities, absoluteUrl, fetchViaWebView, openInteractiveWebView } from '../http.js'
import { getItemSync } from '../../../../utils/storage.js'
import { matchesQueryLoose } from '../scraper.js'

const HOST = 'https://arbusto-ly.abalos.eu'
const MAX_LINKS = 12

// --- Sesión ---
// window.userId = '310175' en páginas autenticadas; guest = null.
const AUTHED_RE = /window\.userId\s*=[^;]*?'\d{3,}'/
const LOGIN_FORM_RE = /id="login-form"/

function isAuthed(html) {
  return !!html && AUTHED_RE.test(html)
}

function isLoginWall(html) {
  if (!html) return true
  return LOGIN_FORM_RE.test(html) && !isAuthed(html)
}

function csrfOf(html) {
  return html.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1] || ''
}

const session = { checkedAt: 0, authed: false, csrf: '', loginDismissedAt: 0, credsFailedAt: 0, credsFailedKey: '' }
const SESSION_TTL = 15 * 60 * 1000
// Si el usuario cierra el login sin entrar, no volver a abrirlo en cada
// petición — backoff de 15 min antes de reintentar la apertura automática.
const LOGIN_BACKOFF_MS = 15 * 60 * 1000

let ensureSessionPromise = null

// --- Cuenta guardada (Ajustes → Cuentas → Cinubo) ---
// Login programático del formulario Laravel: POST / {_token,email,
// password} — las cookies de respuesta van al jar (y en Android al
// CookieManager nativo compartido con el WebView, vía CapacitorHttp). Si el
// sitio exige verificación de dispositivo (código de 6 dígitos por email),
// devuelve 'device': en Android el WebView interactivo de abajo abre ya en la
// pantalla del código. Dependencia real de plataforma: el fetch renderer de
// Electron no comparte ese almacén con persist:octo-embed ni expone todas las
// Set-Cookie, así que allí el salto al paso de verificación puede requerir
// completar el login manualmente en la ventana interactiva (misma sesión de
// scraper una vez hecho).
function storedCredentials() {
  try {
    const email = (getItemSync('octostream_cinubo_email') || '').trim()
    const pass = getItemSync('octostream_cinubo_pass') || ''
    return email && pass ? { email, pass } : null
  } catch { return null }
}

async function tryCredentialsLogin(signal) {
  const creds = storedCredentials()
  if (!creds) return false
  // Backoff por credenciales: un rechazo no reintenta el POST en cada
  // llamada (rate-limit/bloqueo de cuenta). La clave incluye email+pass —
  // si el usuario corrige la contraseña en Ajustes, reintenta al instante.
  const key = creds.email + '|' + creds.pass
  if (session.credsFailedKey === key
      && Date.now() - session.credsFailedAt < LOGIN_BACKOFF_MS) return false
  try {
    const loginPage = await fetchHtml(`${HOST}/`, signal)
    const token = loginPage.match(/name="_token" value="([^"]+)"/)?.[1] || csrfOf(loginPage)
    if (!token) return false
    const body = `_token=${encodeURIComponent(token)}`
        + `&email=${encodeURIComponent(creds.email)}`
        + `&password=${encodeURIComponent(creds.pass)}&remember=1`
    const html = await postHtml(HOST + '/', body, signal)
    if (isAuthed(html)) return true
    // La página de login SIEMPRE lleva el x-data de deviceLogin (con los
    // URLs /acceso/dispositivo) — no vale como detector de pendiente.
    // Tras un password aceptado en dispositivo nuevo el sitio muestra la
    // pantalla de confirmación (poll /acceso/dispositivo/estado): ya no
    // hay #login-form. Credenciales malas → devuelve el login intacto.
    if (html && !LOGIN_FORM_RE.test(html)) {
      console.warn('[Plurtasko] cinubo: credenciales aceptadas — pendiente verificación de dispositivo')
      return 'device'
    }
    console.warn('[Plurtasko] cinubo: credenciales rechazadas por el sitio')
    session.credsFailedKey = key
    session.credsFailedAt = Date.now()
    return false
  } catch { return false }
}

async function ensureSessionInner(signal, interactive) {
  const now = Date.now()
  if (session.authed && now - session.checkedAt < SESSION_TTL) return true
  // 1. Jar con sesión previa (scrape ya siembra seriesly_session).
  let html = await fetchHtml(`${HOST}/`, signal)
  if (!isAuthed(html)) {
    // 2. El WebView puede tener la sesión aunque el jar no la tenga
    //    aún (login hecho en una sesión previa de la app).
    html = await fetchViaWebView(`${HOST}/`, 15000, null, signal)
  }
  if (!isAuthed(html)) {
    // 2b. Credenciales guardadas: login programático. 'device' = sesión
    //     creada pero pendiente del código por email — el WebView de
    //     abajo aterriza ya en esa pantalla (cookie compartida).
    const cred = await tryCredentialsLogin(signal)
    if (cred === true) html = await fetchHtml(`${HOST}/`, signal)
  }
  // 3. Login manual — SOLO en interacción directa (ficha, episodio,
  //    catálogo cinubo). Una búsqueda global de fondo no debe sacar el
  //    login a pantalla completa a un usuario que nunca pidió Cinubo.
  if (!isAuthed(html) && interactive && now - session.loginDismissedAt >= LOGIN_BACKOFF_MS) {
    const res = await openInteractiveWebView({
      url: `${HOST}/`,
      authExpr: '!!window.userId',
      timeoutMs: 5 * 60 * 1000,
    })
    if (res?.authenticated) {
      html = await fetchViaWebView(`${HOST}/`, 15000, null, signal)
    } else {
      session.loginDismissedAt = now
    }
  }
  const ok = isAuthed(html)
  session.checkedAt = now
  session.authed = ok
  if (ok) session.csrf = csrfOf(html) || session.csrf
  else console.warn('[Plurtasko] cinubo: sin sesión (login requerido)')
  return ok
}

// Single-flight: search+streams+meta concurrentes comparten el ensure.
// `interactive` = la petición viene de interacción directa del usuario
// (puede abrir el login); false = trabajo de fondo (nunca abrir).
function ensureSession(signal, interactive = false) {
  if (session.authed && Date.now() - session.checkedAt < SESSION_TTL) return Promise.resolve(true)
  if (!ensureSessionPromise) {
    ensureSessionPromise = ensureSessionInner(signal, interactive).finally(() => { ensureSessionPromise = null })
  }
  return ensureSessionPromise.then(ok => {
    // Si el ensure en curso era de fondo (sin login) y falló, un caller
    // interactivo reintenta directamente con derecho a abrir el login.
    if (!ok && interactive) return ensureSessionInner(signal, true)
    return ok
  })
}

// --- Parsers (puros, testables) ---

const KIND_TYPE = { p: CONTENT_TYPES.MOVIE, s: CONTENT_TYPES.SERIES, a: CONTENT_TYPES.ANIME }
const API_TYPE = { movie: CONTENT_TYPES.MOVIE, serie: CONTENT_TYPES.SERIES, anime: CONTENT_TYPES.ANIME }

// posts[] de /api/search/posts → items de canal.
function parsePosts(posts) {
  const items = []
  for (const p of posts || []) {
    const m = /^\/(p|s|a)\/([a-z0-9]+)$/i.exec(p.link || '')
    if (!m) continue
    const [, letter, slug] = m
    const type = API_TYPE[p.type] || KIND_TYPE[letter.toLowerCase()]
    if (!type) continue
    items.push({
      id: `cinubo:${letter.toLowerCase()}:${slug}`,
      type,
      name: p.title,
      title: p.title,
      // #tmdb= lo lee extractId para la validación estricta por id.
      url: `${HOST}${m[0]}${p.tmdb_id ? `#tmdb=${p.tmdb_id}` : ''}`,
      poster: p.poster || null,
      year: p.item_date ? Number(String(p.item_date).slice(0, 4)) || null : null,
      rating: p.vote_average || null,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Cards de catálogo: <a class="…block relative…" href="/p/{slug}">…rating…<img src alt>
function parseCards(html, fallbackType) {
  const items = []
  const seen = new Set()
  const re = /<a\s+href="\/(p|s|a)\/([a-z0-9]+)"[^>]*class="[^"]*block relative[^"]*"[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(html))) {
    const [, letter, slug, inner] = m
    const id = `${letter.toLowerCase()}:${slug}`
    if (seen.has(id)) continue
    seen.add(id)
    const title = inner.match(/<img[^>]*alt="([^"]+)"/)?.[1]
      || inner.match(/<img[^>]*title="([^"]+)"/)?.[1]
      || ''
    if (!title) continue
    const imgTag = inner.match(/<img\b[^>]*>/i)?.[0] || ''
    const poster = imgTag.match(/\bdata-src="([^"]+)"/i)?.[1]
      || imgTag.match(/\bsrc="([^"]+)"/i)?.[1]
      || null
    const rating = inner.match(/text-2xs[^>]*>\s*([\d.]+)/)?.[1]
    items.push({
      id: `cinubo:${id}`,
      type: KIND_TYPE[letter.toLowerCase()] || fallbackType,
      name: decodeEntities(title),
      title: decodeEntities(title),
      url: `${HOST}/${letter.toLowerCase()}/${slug}`,
      poster,
      rating: rating ? Number(rating) : null,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Episodios de una ficha /s/{slug} o /a/{slug}: href="/{kind}/{slug}/{S}x{E}".
function parseEpisodes(html, kind, slug) {
  const episodes = []
  const seen = new Set()
  const re = new RegExp(`href="/${kind}/${slug}/(\\d+)x(\\d+)"`, 'gi')
  let m
  while ((m = re.exec(html))) {
    const season = Number(m[1])
    const episode = Number(m[2])
    const key = `${season}x${episode}`
    if (seen.has(key)) continue
    seen.add(key)
    episodes.push({
      id: `cinubo:${kind}:${slug}:${key}`,
      name: `T${season} E${episode}`,
      season,
      episode,
    })
  }
  return episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
}

// Filas de enlaces: <tr data-server data-quality-name data-language …>
// con el <button data-link-playback='{"url":"…/t/{token}"}'> dentro.
function parseLinkRows(html) {
  const rows = []
  const re = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi
  let m
  while ((m = re.exec(html))) {
    const attrs = m[1]
    const server = attrs.match(/data-server="([^"]+)"/)?.[1]
    if (!server) continue
    const inner = m[2]
    const qualityName = attrs.match(/data-quality-name="([^"]*)"/)?.[1] || ''
    const language = attrs.match(/data-language="([^"]*)"/)?.[1] || ''
    const pbRaw = inner.match(/data-link-playback=["']([^"']+)["']/)?.[1]
    if (!pbRaw) continue
    let tUrl = ''
    try { tUrl = JSON.parse(decodeEntities(pbRaw)).url || '' } catch { continue }
    if (!tUrl) continue
    rows.push({ server, qualityName, language, tUrl })
  }
  return rows
}

// JSON de /t/{token}: {"e":"<iframe src='…'>"} → src del embed real.
function parseEmbedSrc(tJson) {
  const src = tJson?.e?.match(/src="([^"]+)"/)?.[1] || tJson?.e?.match(/src=([^\s>]+)/)?.[1] || ''
  return /^https?:\/\//.test(src) ? src : ''
}

function mapLang(language) {
  const l = (language || '').toLowerCase()
  if (/latino|latam|latinoam|mexic/.test(l)) return 'LAT'
  if (/españa|castellano|español/.test(l)) return 'ESP'
  if (/subtitul|vose|sub\b/.test(l)) return 'VOSE'
  if (/ingl|english|v\.?o\.?/.test(l)) return 'ENG'
  return 'ESP'
}

function mapQuality(qualityName) {
  const q = (qualityName || '').toLowerCase()
  if (/4k|2160|uhd/.test(q)) return '4K'
  if (/1080/.test(q)) return '1080p'
  if (/720/.test(q)) return '720p'
  if (/cam|hdcam|screener|ts\b/.test(q)) return 'CAM'
  if (/480|sd\b/.test(q)) return 'SD'
  return 'HD'
}

// Prioridad de enlaces: idioma español primero, luego calidad.
function rowScore(row) {
  const lang = mapLang(row.language)
  const langScore = lang === 'ESP' ? 0 : lang === 'LAT' ? 1 : lang === 'VOSE' ? 2 : 3
  const qScore = { '4K': 0, '1080p': 1, '720p': 2, HD: 3, SD: 4, CAM: 5 }[mapQuality(row.qualityName)] ?? 3
  return langScore * 10 + qScore
}

const CATALOGS = [
  { id: 'cinubo-peliculas', name: 'Cinubo: Películas', path: '/peliculas', type: CONTENT_TYPES.MOVIE },
  { id: 'cinubo-series', name: 'Cinubo: Series', path: '/series', type: CONTENT_TYPES.SERIES },
  { id: 'cinubo-animes', name: 'Cinubo: Animes', path: '/animes', type: CONTENT_TYPES.ANIME },
]

// --- API para Ajustes → Cuentas ---

/**
 * Verifica unas credenciales contra el sitio sin guardar nada.
 * Devuelve:
 *   'ok'          — login aceptado y sesión autenticada al instante
 *   'device'      — credenciales válidas pero el sitio pide el código
 *                   de 6 dígitos enviado al email (dispositivo nuevo)
 *   'invalid'     — email o contraseña rechazados
 *   'unreachable' — el sitio no respondió (red/WARP caído, CF, timeout)
 * No toca el backoff por credenciales de tryCredentialsLogin: la
 * verificación es explícita del usuario y debe dar feedback real.
 */
export async function testCinuboCredentials(email, pass, signal) {
  try {
    const loginPage = await fetchHtml(`${HOST}/`, signal)
    if (!loginPage) return 'unreachable'
    const token = loginPage.match(/name="_token" value="([^"]+)"/)?.[1] || csrfOf(loginPage)
    if (!token) return 'unreachable'
    const body = `_token=${encodeURIComponent(token)}`
        + `&email=${encodeURIComponent(email)}`
        + `&password=${encodeURIComponent(pass)}&remember=1`
    const html = await postHtml(HOST + '/', body, signal)
    if (!html) return 'unreachable'
    if (isAuthed(html)) return 'ok'
    // Sin #login-form tras el POST = pantalla de verificación de
    // dispositivo (misma heurística que tryCredentialsLogin).
    if (!LOGIN_FORM_RE.test(html)) return 'device'
    return 'invalid'
  } catch {
    return 'unreachable'
  }
}

/**
 * Abre el registro de Cinubo en el WebView interactivo a pantalla
 * completa (/?tab=register — multi-paso con verificación por email,
 * imposible de automatizar). La cookie de sesión resultante queda en
 * el CookieManager compartido igual que con el login.
 */
export async function openCinuboRegister() {
  return openInteractiveWebView({
    url: `${HOST}/?tab=register`,
    authExpr: '!!window.userId',
    timeoutMs: 8 * 60 * 1000,
  })
}

/**
 * Cambio de contraseña: la landing expone el flujo de recuperación con
 * deep-link `/?forgot=1` (verificado en auth-guest.js — foca el campo de
 * email y dispara el envío a /recuperacion-password). El sitio no separa
 * "cambiar" de "recuperar": en ambos casos llega un email con enlace para
 * fijar la nueva contraseña, así que este flujo cubre también al usuario
 * que recuerda la actual. Se abre en el WebView interactivo; el enlace del
 * email se completa en cualquier navegador.
 */
export async function openCinuboPasswordReset(email = '') {
  // Automatización legítima, SIN bypass: la página sigue visible y
  // Turnstile se mintea en el WebView real como siempre — el script solo
  // ahorra el tecleo que el usuario ya pidió (rellena el email guardado y
  // clicka "¿Olvidaste tu contraseña?"). El click dispara el mint de
  // Turnstile + submit del flujo de recuperación tal cual lo haría el dedo.
  // Sin email guardado no hay script: flujo manual como antes.
  const initScript = email
    ? `(function(){try{`
      + `var u=document.getElementById('username');`
      + `if(!u)return 'nofield';`
      + `u.value=${JSON.stringify(email)};`
      + `u.dispatchEvent(new Event('input',{bubbles:true}));`
      + `u.dispatchEvent(new Event('change',{bubbles:true}));`
      + `var l=document.getElementById('forgot-password-link');`
      + `if(l){setTimeout(function(){l.click()},700);return 'clicked'}`
      + `return 'nolink'`
      + `}catch(e){return 'err'}})()`
    : ''
  return openInteractiveWebView({
    url: `${HOST}/?forgot=1`,
    authExpr: '!!window.userId',
    timeoutMs: 8 * 60 * 1000,
    initScript,
  })
}

export const cinubo = {
  id: 'cinubo',
  name: 'Cinubo',
  defaultLang: 'ESP',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME],
  host: HOST,
  catalogs: CATALOGS.map(({ id, name, type }) => ({ id, name, type })),

  // Validación estricta: la búsqueda devuelve tmdb_id — va en la URL del
  // item como #tmdb=N para que extractId lo lea sin petición extra.
  extractId(url) {
    const m = /#tmdb=(\d+)/.exec(String(url || ''))
    return m ? Number(m[1]) : null
  },

  async getCatalog({ id: catalogId, skip = 0, top = 40, signal }) {
    if (!(await ensureSession(signal, true))) return []
    const cat = CATALOGS.find(c => c.id === catalogId) || CATALOGS[0]
    const html = await fetchHtml(`${HOST}${cat.path}`, signal)
    if (!html || isLoginWall(html)) { session.authed = false; return [] }
    const items = parseCards(html, cat.type)
    if (cat.type) return items.filter(it => it.type === cat.type).slice(skip, skip + top)
    return items.slice(skip, skip + top)
  },

  async search({ query, type, signal }) {
    if (!query || !(await ensureSession(signal))) return []
    const results = []
    for (let page = 1; page <= 2; page++) {
      const res = await postJson(`${HOST}/api/search/posts`,
        { query, page, _token: session.csrf },
        signal, session.csrf ? { 'X-CSRF-TOKEN': session.csrf } : undefined)
      const posts = res?.posts
      if (!Array.isArray(posts) || !posts.length) break
      results.push(...parsePosts(posts))
      if (!res.pagination?.has_more) break
    }
    const matching = results.filter(it => matchesQueryLoose(query, it.name) || matchesQueryLoose(query, it.title))
    if (!type) return matching
    const t = type === CONTENT_TYPES.DORAMA ? CONTENT_TYPES.SERIES : type
    return matching.filter(it => it.type === t)
  },

  async getMeta({ id, signal }) {
    const m = /^cinubo:(p|s|a):([a-z0-9]+)$/i.exec(String(id || ''))
    if (!m || !(await ensureSession(signal, true))) return null
    const [, kind, slug] = m
    const html = await fetchHtml(`${HOST}/${kind.toLowerCase()}/${slug}`, signal)
    if (!html || isLoginWall(html)) { session.authed = false; return null }
    const type = KIND_TYPE[kind.toLowerCase()]
    const meta = { id, type, pluginId: 'plurtasko' }
    meta.name = meta.title = decodeEntities(
      html.match(/property="og:title"[^>]*content="([^"]+)"/)?.[1]
      || html.match(/<h1[^>]*class="[^"]*detail-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/)?.[1]
      || '').replace(/\s*[-–|].*cinubo.*$/i, '').trim()
    meta.poster = html.match(/property="og:image"[^>]*content="([^"]+)"/)?.[1]
      || html.match(/<img[^>]*class="[^"]*media-img[^"]*"[^>]*src="([^"]+)"/)?.[1] || null
    meta.description = decodeEntities(
      html.match(/property="og:description"[^>]*content="([^"]+)"/)?.[1] || '')
    if (type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.ANIME) {
      meta.episodes = parseEpisodes(html, kind.toLowerCase(), slug)
    }
    return meta
  },

  async getStreams({ id, signal }) {
    const m = /^cinubo:(p|s|a):([a-z0-9]+)(?::(\d+)x(\d+))?$/i.exec(String(id || ''))
    if (!m || !(await ensureSession(signal, true))) return []
    const [, kind, slug, season, episode] = m
    const page = season ? `${HOST}/${kind.toLowerCase()}/${slug}/${season}x${episode}`
      : `${HOST}/${kind.toLowerCase()}/${slug}`
    const html = await fetchHtml(page, signal)
    if (!html || isLoginWall(html)) { session.authed = false; return [] }

    const rows = parseLinkRows(html)
      .sort((a, b) => rowScore(a) - rowScore(b))
      .slice(0, MAX_LINKS)
    if (!rows.length) return []

    // Resolver los /t/ en tandas de 4 — cada uno devuelve el iframe real.
    const streams = []
    const seen = new Set()
    for (let i = 0; i < rows.length; i += 4) {
      const batch = rows.slice(i, i + 4)
      const embeds = await Promise.all(batch.map(row =>
        fetchHtml(absoluteUrl(row.tUrl, HOST), signal)
          .then(text => { try { return { row, src: parseEmbedSrc(JSON.parse(text)) } } catch { return { row, src: '' } } })
          .catch(() => ({ row, src: '' }))
      ))
      for (const { row, src } of embeds) {
        if (!src || seen.has(src)) continue
        seen.add(src)
        const lang = mapLang(row.language)
        const server = row.server.toLowerCase()
        streams.push({
          name: `Cinubo ${row.server}`,
          title: `${row.server} ${row.qualityName || 'HD'} ${lang}`,
          url: src,
          streamType: 'embed',
          server,
          lang,
          quality: mapQuality(row.qualityName),
          referer: `${HOST}/`,
          pluginName: 'Cinubo',
          pluginId: 'plurtasko',
        })
      }
      if (signal?.aborted) break
    }
    return streams
  },

  // Solo tests: el estado de sesión es de módulo (cookies caducan solas).
  _resetSession() {
    session.checkedAt = 0
    session.authed = false
    session.csrf = ''
    session.loginDismissedAt = 0
    session.credsFailedAt = 0
    session.credsFailedKey = ''
  },
}
