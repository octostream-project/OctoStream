// HTTP client wrapper for Plurtasko channels.
// Uses httpClient.js which works on Android (CapacitorHttp) and web/Electron.
// Fallback order for ISP-blocked/judicial-blocked sites: WARP tunnel first
// (Aether local proxy routes all app traffic), then public CORS proxies,
// then r.jina.ai. Cloudflare challenges skip WARP (its exit IP makes
// challenges worse) and go straight to proxies.

import { httpGetText, httpPostText, httpPostJson, httpGetWithHeaders, httpPostWithHeaders, shortSignal } from '../../../utils/httpClient.js'
import { isAndroidNative, isElectron } from '../../../utils/platform.js'
import { isWarpConnected, refreshWarpStatus, rotateWarpExit, ensureWarpConnected } from '../../../utils/warpStatus.js'
import { getItemSync, setItemSync } from '../../../utils/storage.js'
import { isFetchableUrl } from '../../netguard.js'

// Solo host:puerto para logs — las URLs pueden llevar tokens de sesión.
export const hostOf = (u) => { try { return new URL(u).host } catch { return 'unknown' } }

// Quitar C0/DEL de nombres y valores de cookies sin regex de caracteres de
// control literales (los headers no admiten esos bytes y eslint los veta).
const stripControlChars = (s) => [...String(s)].filter((ch) => {
  const code = ch.codePointAt(0)
  return code > 31 && code !== 127
}).join('')

// Jar de cookies por host. Los sitios Laravel (jkanime…) validan el token
// CSRF contra la cookie de sesión — sin replay el POST de episodios/search
// devuelve 419 siempre. Se alimenta de los set-cookie de cada respuesta y
// se reenvía en las peticiones siguientes al mismo host.
const hostCookies = new Map() // scheme|host → Map(nombre → valor)

function cookieJarKey(url) {
  // El jar va por esquema+host: una cookie fijada por https no se reenvía
  // al mismo host en http (downgrade de sesión).
  try { const u = new URL(url); return `${u.protocol}|${u.hostname}` } catch { return '' }
}

function splitSetCookieHeader(s) {
  // set-cookie combinado en un string: cortar por comas seguidas de
  // nombre=valor (las fechas Expires llevan comas — no cortar ahí).
  return s.split(/,(?=\s*[^\s,;=]+=[^\s,;])/)
}

function harvestCookies(url, respHeaders) {
  if (!respHeaders) return
  const raw = respHeaders['set-cookie-all'] || respHeaders['set-cookie'] || respHeaders['Set-Cookie']
  if (!raw) return
  const list = (Array.isArray(raw) ? raw : splitSetCookieHeader(String(raw))).filter(Boolean)
  if (!list.length) return // no crear jars vacíos (hostCookies crecía sin tope)
  const key = cookieJarKey(url)
  if (!key) return
  let jar = hostCookies.get(key)
  for (const c of list) {
    const segs = String(c).split(';')
    const pair = segs[0]
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    // Sanitizar: un Set-Cookie hostil con CR/LF se reinyectaba verbatim en
    // el header Cookie (header injection en la pila nativa); un nombre
    // fuera de la gramática token corrompe el header entero.
    const name = stripControlChars(pair.slice(0, eq).trim())
    const value = stripControlChars(pair.slice(eq + 1).trim())
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue
    // Max-Age=0 / Expires en pasado = borrado de la cookie, no guardarla.
    const attrs = segs.slice(1).join(';')
    const expM = /expires\s*=\s*([^;]+)/i.exec(attrs)
    const expAt = expM ? Date.parse(expM[1]) : NaN
    if (/max-age\s*=\s*-?\d*0?\b/i.test(attrs) && !/max-age\s*=\s*[1-9]/i.test(attrs) || (Number.isFinite(expAt) && expAt < Date.now())) {
      jar?.delete(name)
      continue
    }
    if (!jar) {
      // Cap de hosts: sesión larga scrapeando muchos dominios acumulaba jars.
      if (hostCookies.size >= 200) hostCookies.delete(hostCookies.keys().next().value)
      jar = new Map()
      hostCookies.set(key, jar)
    }
    // Cap por jar: un host hostil podía mandar miles de Set-Cookie → header
    // Cookie gigante en cada request posterior.
    if (!jar.has(name) && jar.size >= 50) jar.delete(jar.keys().next().value)
    jar.set(name, value)
  }
}

// UA por host aprendido del WebView scraper: cf_clearance va ligada al UA
// (y a la IP) que resolvió el challenge — reenviarlo es obligatorio o la
// clearance se rechaza y el fetch directo vuelve al challenge.
const hostUserAgents = new Map() // scheme|host → UA

// Siembra el jar con las cookies que el WebView acumuló tras pasar el
// challenge (formato header "k=v; k2=v2" — distinto del Set-Cookie de
// harvestCookies, que lleva atributos).
function seedJarFromCookieHeader(url, cookieHeader) {
  const key = cookieJarKey(url)
  if (!key || !cookieHeader) return
  let jar = hostCookies.get(key)
  for (const seg of String(cookieHeader).split(';')) {
    const eq = seg.indexOf('=')
    if (eq <= 0) continue
    const name = stripControlChars(seg.slice(0, eq).trim())
    const value = stripControlChars(seg.slice(eq + 1).trim())
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue
    if (!jar) {
      if (hostCookies.size >= 200) hostCookies.delete(hostCookies.keys().next().value)
      jar = new Map()
      hostCookies.set(key, jar)
    }
    if (!jar.has(name) && jar.size >= 50) jar.delete(jar.keys().next().value)
    jar.set(name, value)
  }
}

function withCookies(url, headers) {
  const key = cookieJarKey(url)
  const ua = hostUserAgents.get(key)
  const jar = hostCookies.get(key)
  const c = jar && jar.size ? [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') : ''
  if (!ua && !c) return headers
  const out = { ...headers }
  // Siempre sobreescribir: cf_clearance exige el UA exacto que la resolvió
  // (DEFAULT_HEADERS trae UA propio, no un caso de "ausente").
  if (ua) out['User-Agent'] = ua
  if (c && !headers.Cookie && !headers.cookie) out.Cookie = c
  return out
}

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
}

// Fallback via r.jina.ai (last resort - converts to markdown, may break parsers)
// Timeout: 8 seconds max (r.jina.ai can take 40+ seconds for some sites)
async function fetchViaJina(url, signal) {
  try {
    const proxiedUrl = `https://r.jina.ai/${url}`
    // Cap propio de 8s también cuando el caller pasa signal (jina puede tardar 40s+)
    const result = await httpGetText(proxiedUrl, {}, shortSignal(signal, 8000))
    if (result && result.length > 100 &&
        !result.includes('Just a moment') &&
        !result.includes('Attention Required! | Cloudflare') &&
        !isAnubisChallenge(result)) {
      // r.jina.ai returns markdown; convert to HTML for existing parsers
      if (result.includes('URL Source:') || result.startsWith('Title:')) {
        return markdownToHtml(result)
      }
      return result
    }
  } catch { /* ignorado */ }
  return ''
}

// Convert r.jina.ai markdown output back to HTML so existing regex parsers work.
function markdownToHtml(md) {
  if (!md) return ''
  const contentStart = md.indexOf('Markdown Content:')
  if (contentStart >= 0) md = md.substring(contentStart + 'Markdown Content:'.length)
  let html = md.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />')
  html = html.replace(/\[([^\]]*)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
  return html
}

// Search via Google for a specific site (used for Cloudflare-protected sites where
// the internal search is blocked). Returns array of URLs found on the site.
export async function googleSiteSearch(siteDomain, query, signal) {
  try {
    const googleUrl = `https://www.google.com/search?q=site:${encodeURIComponent(siteDomain)}+${encodeURIComponent(query)}&num=10`
    const html = await httpGetText(`https://r.jina.ai/${googleUrl}`, {}, shortSignal(signal, 8000))
    if (!html) return []
    const urls = []
    const escapedDomain = siteDomain.replace(/\./g, '\\.')
    const linkRegex = new RegExp(`https?://${escapedDomain}/[^\\s\\)\\]]+`, 'gi')
    const matches = html.match(linkRegex) || []
    const seen = new Set()
    for (const u of matches) {
      const clean = u.replace(/[.,;!?]+$/, '')
      if (!seen.has(clean) && !clean.includes('/generos/') && !clean.includes('/pagina/')) {
        seen.add(clean)
        urls.push(clean)
      }
    }
    return urls
  } catch {
    return []
  }
}

// Public CORS proxies that return raw HTML (unlike r.jina.ai which mangles it).
// Used as automatic fallback when a site is ISP-blocked or unreachable.
// Each is a URL prefix — the target URL is appended URL-encoded.
const PUBLIC_PROXIES = [
  'https://api.codetabs.com/v1/proxy?quest=',
  'https://api.allorigins.win/raw?url=',
  'https://corsproxy.io/?url=',
]

// Try fetching a URL through public CORS proxies. Returns raw HTML or ''.
// Race los proxies con Promise.any: antes eran secuenciales y un proxy caído
// bloqueaba al siguiente hasta su timeout.
async function fetchViaPublicProxies(url, signal) {
  const tryOne = async (prefix) => {
    const proxyUrl = prefix + encodeURIComponent(url)
    // Cap por proxy: allorigins median 11s en producción — sin tope individual
    // un proxy lento colgado retrasa la carrera aunque los demás respondan.
    // Signal propio: el timeout de la race sin él solo rechazaba la promesa
    // pero el socket del perdedor seguía descargando en background.
    const ctrl = new AbortController()
    const onAbort = () => ctrl.abort()
    if (signal?.aborted) ctrl.abort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    let timer
    let result
    try {
      result = await Promise.race([
        httpGetText(proxyUrl, {}, ctrl.signal),
        new Promise((_, rej) => { timer = setTimeout(() => { ctrl.abort(); rej(new Error('proxy timeout')) }, 5000); timer.unref?.() }),
      ])
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    // El proxy puede devolver la página de challenge anti-bot del sitio
    // (Anubis/Cloudflare) — clasificarla como válida impediría rotar de host.
    if (result && result.length > 200 && classifyResponse(result, null) === 'ok') {
      console.log(`[Plurtasko] ${hostOf(url)} OK via ${new URL(prefix).hostname}`)
      return result
    }
    throw new Error('proxy returned empty/short')
  }
  try {
    return await Promise.any(PUBLIC_PROXIES.map(tryOne))
  } catch {
    return ''
  }
}

// Jina y proxies públicos en carrera: los resultados vacíos se tratan como
// derrota para que el primer contenido válido gane sin esperar al lento.
async function raceJinaAndProxies(url, signal) {
  const need = async (p) => { const r = await p; if (!r) throw new Error('empty'); return r }
  try {
    return await Promise.any([
      need(fetchViaJina(url, signal)),
      need(fetchViaPublicProxies(url, signal)),
    ])
  } catch {
    return ''
  }
}

// Scraping vía WebView/BrowserWindow oculto (Android nativo y Electron): la
// pila TLS es la de un navegador real y los challenges gestionados de
// Cloudflare se resuelven solos — única vía fiable para webs como animegratis,
// cuyas páginas HTML no pasan ni directo (403/challenge) ni por proxies
// públicos (bloqueadas) ni por jina (markdown sin scripts de players). La
// cola JS se mantiene también en Electron aunque el main admita algo de
// concurrencia: cf_clearance y Turnstile rinden mejor serializados por host.
let wvScraperChain = Promise.resolve()
function enqueueWebViewScrape(task) {
  const p = wvScraperChain.then(task, task)
  wvScraperChain = p.catch(() => {})
  return p
}

// Hosts cuyo scrape terminó en challenge insalvable: cache negativo de 5 min
// para no envenenar la cola serializada con reintentos condenados.
const wvChallengedHosts = new Map()
const WV_CHALLENGE_CACHE_MS = 5 * 60 * 1000

// Shim multiplataforma del scraper WebView:
//  - Android: plugin nativo @optopus/webview-scraper (WebView + CookieManager).
//  - Electron: window.octostream.embed del preload (BrowserWindow oculta sobre
//    persist:octo-embed). Devuelve exactamente la misma forma de métodos.
//  - Web: no existe scraper; los callers conservan los fallbacks de proxies.
// Diferencia real de plataforma: en Android parte de la sesión puede llegar a
// CapacitorHttp por el CookieManager nativo. En Electron las cookies viven en
// la partición Chromium del embed; tras un scrape válido el main memoriza el
// par cookies/UA del host y lo inyecta en la capa de red solo para requests
// iniciadas por la app (sin preflights ni forbidden headers). Aun así NO es un
// CookieManager universal: una sesión creada por un POST directo fuera del
// scraper no se transfiere automáticamente a persist:octo-embed.
export async function getScraper() {
  if (isAndroidNative()) {
    try {
      const { default: WebViewScraper } = await import('@optopus/webview-scraper')
      if (typeof WebViewScraper?.fetchHtml !== 'function') return null
      return {
        fetchHtml: (arg) => WebViewScraper.fetchHtml(arg),
        openInteractive: (arg) => WebViewScraper.openInteractive(arg),
        closeInteractive: () => WebViewScraper.closeInteractive?.(),
      }
    } catch {
      return null
    }
  }
  if (isElectron() && typeof window !== 'undefined') {
    const api = window.octostream?.embed
    if (typeof api?.scrape !== 'function') return null
    return {
      fetchHtml: ({ timeoutMs = 12000, ...rest } = {}) => withIpcHardTimeout(
        api.scrape({ ...rest, timeoutMs }),
        Math.min((Number(timeoutMs) || 12000) + 5000, 95000)),
      openInteractive: typeof api.openInteractive === 'function'
        ? ({ timeoutMs = 240000, ...rest } = {}) => withIpcHardTimeout(
          api.openInteractive({ ...rest, timeoutMs }),
          Math.min((Number(timeoutMs) || 240000) + 7000, 10 * 60 * 1000 + 7000),
          () => { try { api.closeInteractive?.()?.catch?.(() => {}) } catch { /* cierre best-effort */ } })
        : undefined,
      closeInteractive: typeof api.closeInteractive === 'function'
        ? () => api.closeInteractive()
        : undefined,
    }
  }
  return null
}

// Hard timeout defensivo del canal IPC: el main ya impone deadlines propios,
// pero si el invoke se cuelga (proceso ocupado, bug de Electron) la cola JS no
// debe quedar bloqueada para siempre. No cancelamos con closeAll() porque eso
// también mataría relays/playback ajenos al scrape.
function withIpcHardTimeout(promise, timeoutMs, onTimeout = null) {
  let timer
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { onTimeout?.() } catch { /* cleanup best-effort */ }
        reject(new Error('IPC WebView scraper timeout'))
      }, timeoutMs)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

// WebView interactivo a pantalla completa para logins manuales (sitios con
// login-wall: magic-link, OAuth, captcha que no se pueden reproducir por
// HTTP). La cookie de sesión queda en el almacén del WebView/BrowserWindow y un
// fetchViaWebView posterior la siembra en el jar para fetches directos.
// `authExpr` es una expresión JS evaluada en la página cada ~1.2s — al ser
// truthy el WebView se cierra solo y resuelve {authenticated:true}.
// Single-flight: dos canales pidiendo login a la vez comparten la apertura.
let interactiveLoginPromise = null
export function openInteractiveWebView({ url, authExpr = '', timeoutMs = 240000, initScript = '' } = {}) {
  if (!url) return Promise.resolve({ authenticated: false })
  if (interactiveLoginPromise) return interactiveLoginPromise
  interactiveLoginPromise = (async () => {
    try {
      const scraper = await getScraper()
      if (typeof scraper?.openInteractive !== 'function') return { authenticated: false }
      console.warn(`[Plurtasko] WebView interactive open: ${hostOf(url)}`)
      return await scraper.openInteractive({ url, authExpr, timeoutMs, initScript })
    } catch (e) {
      console.warn(`[Plurtasko] WebView interactive fail: ${hostOf(url)} — ${e?.message || e}`)
      return { authenticated: false }
    } finally {
      interactiveLoginPromise = null
    }
  })()
  return interactiveLoginPromise
}

export async function fetchViaWebView(url, timeoutMs = 12000, state = null, signal = null) {
  let host = ''
  try { host = new URL(url).hostname } catch { return '' }
  const challengedAt = wvChallengedHosts.get(host)
  if (challengedAt && Date.now() - challengedAt < WV_CHALLENGE_CACHE_MS) return ''
  try {
    const scraper = await getScraper()
    if (typeof scraper?.fetchHtml !== 'function') return ''
    console.warn(`[Plurtasko] WebView scrape start: ${hostOf(url)}`)
    const res = await enqueueWebViewScrape(() => {
      // La carrera pudo ganarla un proxy mientras esperaba en cola — no
      // ocupar el WebView con un scrape que ya nadie necesita. Tampoco
      // un caller ya abortado (path directo sin race → scrape de 25s
      // bloqueando la cola serializada).
      if (state && !state.active) return { html: '', challenged: false, skipped: true }
      if (signal?.aborted) return { html: '', challenged: false, skipped: true }
      return scraper.fetchHtml({ url, timeoutMs })
    })
    const html = res?.html || ''
    if (res?.challenged) {
      if (wvChallengedHosts.size >= 500) wvChallengedHosts.delete(wvChallengedHosts.keys().next().value)
      wvChallengedHosts.set(host, Date.now())
    }
    // Aceptar por tamaño + flag de challenge del lado nativo: classifyResponse
    // descarta páginas REALES ya pasadas porque CF inyecta scripts con
    // strings tipo cf-chl en el HTML final (latanime 83KB daba falso thin).
    if (html.length > 2000 && !res?.challenged) {
      // Scrape pasado: sembrar cookies (cf_clearance) + UA en el jar para
      // que los fetches directos siguientes al host vayan con la sesión
      // validada — sin esto CADA página del host serializaba el WebView.
      const jarKey = cookieJarKey(res.finalUrl || url)
      if (res?.cookies) seedJarFromCookieHeader(res.finalUrl || url, res.cookies)
      if (res?.userAgent && jarKey) {
        if (hostUserAgents.size >= 200) hostUserAgents.delete(hostUserAgents.keys().next().value)
        hostUserAgents.set(jarKey, res.userAgent)
      }
      console.warn(`[Plurtasko] WebView scrape OK: ${hostOf(url)} len=${html.length}`)
      return html
    }
    if (!res?.skipped) {
      console.warn(`[Plurtasko] WebView scrape thin: ${hostOf(url)} len=${html.length} challenged=${res?.challenged}`)
    }
  } catch (err) {
    console.warn(`[Plurtasko] WebView scrape fail: ${hostOf(url)} — ${err?.message || err}`)
  }
  return ''
}

// FlareSolverr externo (opcional — URL del solver del usuario en Ajustes,
// 'octostream_flaresolverr_url'). A diferencia del WebView del móvil, corre
// un Chrome de escritorio parcheado → resuelve hasta el Turnstile
// interactivo. La cf_clearance queda ligada a la IP del solver, así que no
// se puede reusar en fetches directos: usamos `solution.response` (el HTML
// ya resuelto), que es lo que el solver devuelve tras pasar el challenge.
let flareSolverrBase = { url: '', key: '', ts: 0 }
function getFlareSolverrConfig() {
  const now = Date.now()
  if (now - flareSolverrBase.ts > 30000) {
    const u = (getItemSync('octostream_flaresolverr_url') || '').trim().replace(/\/+$/, '')
    const k = (getItemSync('octostream_flaresolverr_key') || '').trim()
    flareSolverrBase = { url: u, key: k, ts: now }
  }
  return flareSolverrBase
}

// IP privada / tailnet: el POST al solver debe saltarse el proxy WARP (una
// LAN es inalcanzable por el túnel). Solo host de la URL configurada.
function isPrivateSolverHost(host) {
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(host)
    || /\.(local|lan|internal|home|ts\.net)$/.test(host)
}

async function fetchViaFlareSolverr(url, signal) {
  const { url: base, key } = getFlareSolverrConfig()
  if (!base) return ''
  let bypass = false
  try {
    const u = new URL(base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (u.username || u.password) return ''
    bypass = isPrivateSolverHost(u.hostname)
  } catch { return '' }
  try {
    console.warn(`[Plurtasko] FlareSolverr: ${hostOf(url)}`)
    const headers = { 'Content-Type': 'application/json' }
    // Token opcional: nuestro solver en HF Spaces / proxy con auth lo exige
    // (un endpoint FlareSolverr público sin auth lo abusaría cualquiera).
    // Authorization: Bearer además cubre Spaces HF PRIVADOS, donde el
    // gateway de HF pide auth antes de llegar al solver.
    if (key) {
      headers['x-token'] = key
      headers['Authorization'] = `Bearer ${key}`
    }
    const res = await httpPostJson(`${base}/v1`, {
      cmd: 'request.get', url, maxTimeout: 60000,
    }, headers, false, shortSignal(signal, 65000), bypass)
    const html = res?.solution?.response || ''
    if (html.length > 2000 && classifyResponse(html, null) === 'ok') {
      console.warn(`[Plurtasko] FlareSolverr OK: ${hostOf(url)} len=${html.length}`)
      return html
    }
    console.warn(`[Plurtasko] FlareSolverr thin: ${hostOf(url)} len=${html.length} status=${res?.status || '?'}`)
  } catch (e) {
    if (!signal?.aborted) console.warn(`[Plurtasko] FlareSolverr fail: ${hostOf(url)} — ${e?.message || e}`)
  }
  return ''
}

// POST de formulario a través del solver (cmd request.post). Para hosts
// donde el POST directo llega pero el endpoint exige la sesión validada
// por el challenge (detodopeliculas devuelve un aviso.mp4 señuelo sin
// cookies del navegador). Devuelve el response tal cual — para endpoints
// JSON FlareSolverr envuelve el body en <pre>{…}</pre>: extraer el JSON.
export async function postViaFlareSolverr(url, postData, signal) {
  const { url: base, key } = getFlareSolverrConfig()
  if (!base) return ''
  let bypass = false
  try {
    const u = new URL(base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (u.username || u.password) return ''
    bypass = isPrivateSolverHost(u.hostname)
  } catch { return '' }
  try {
    console.warn(`[Plurtasko] FlareSolverr POST: ${hostOf(url)}`)
    const headers = { 'Content-Type': 'application/json' }
    if (key) {
      headers['x-token'] = key
      headers['Authorization'] = `Bearer ${key}`
    }
    const res = await httpPostJson(`${base}/v1`, {
      cmd: 'request.post', url, postData, maxTimeout: 60000,
    }, headers, false, shortSignal(signal, 65000), bypass)
    const html = res?.solution?.response || ''
    if (html) console.warn(`[Plurtasko] FlareSolverr POST OK: ${hostOf(url)} len=${html.length}`)
    return html
  } catch (e) {
    if (!signal?.aborted) console.warn(`[Plurtasko] FlareSolverr POST fail: ${hostOf(url)} — ${e?.message || e}`)
  }
  return ''
}

// WebView, FlareSolverr y jina+proxies en carrera: el primero con HTML
// válido gana. El state compartido desactiva la tarea encolada si los
// proxies ganan antes de que el WebView (serializado) llegue a ejecutarla.
async function raceWebViewAndProxies(url, signal) {
  const need = async (p) => { const r = await p; if (!r) throw new Error('empty'); return r }
  const state = { active: true }
  // 25s: un challenge gestionado CF en el WebView es load→JS→reload→load
  // (mundodonghua resolvió a 47KB reales con ~15-20s; 12s cortaba a mitad).
  // Los proxies corren en paralelo, así que un WebView lento no retrasa nada.
  const wvPromise = fetchViaWebView(url, 25000, state)
  try {
    return await Promise.any([
      need(wvPromise),
      need(fetchViaFlareSolverr(url, signal)),
      need(raceJinaAndProxies(url, signal)),
    ])
  } catch {
    return ''
  } finally {
    // La race ya terminó: si el WebView sigue encolado, su tarea aborta al
    // ver !active en vez de ejecutar un scrape que nadie necesita.
    state.active = false
  }
}

// When a judicial/ISP block is detected (LaLiga/Telefónica interception page,
// connection hijack, timeout), prefer the WARP tunnel over public proxies:
// once connected, the app-wide HTTP proxy routes retries through Cloudflare.
// Throttled so a burst of blocked domains doesn't spam connect attempts.
let warpConnectAttemptAt = 0

// Bring WARP up for blocked requests. Returns true only when the tunnel was
// newly connected by this call (i.e. a retry through it makes sense).
// ensureWarpConnected ya soporta Android y Electron (bridge cloudProxy del
// main); en web sin bridge devuelve false sin efectos.
async function connectWarpForBlocked() {
  if (isWarpConnected()) return false
  if (Date.now() - warpConnectAttemptAt < DOWN_TTL_MS) return false
  warpConnectAttemptAt = Date.now()
  try {
    // ensureWarpConnected: single-flight global — comparte el intento con
    // el watchdog/App y respeta "Continuar sin WARP" (antes conectaba aunque
    // el usuario hubiera elegido seguir sin túnel). Se mantiene el cap de
    // 12s para no colgar peticiones de catálogo.
    let timer
    await Promise.race([
      ensureWarpConnected(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('warp connect timeout')), 12000); timer.unref?.() }),
    ]).finally(() => clearTimeout(timer))
    await refreshWarpStatus()
    if (isWarpConnected()) {
      console.log('[Plurtasko] WARP connected — retrying blocked request through tunnel')
      clearDownDomains()
      return true
    }
  } catch { /* ignorado */ }
  return false
}

async function retryViaWarp(url, headers, signal) {
  // Connect first if the tunnel is down; if it's already up the retry
  // goes through the app-wide proxy anyway.
  await connectWarpForBlocked()
  // WARP ya arriba y el host siguió bloqueado a través del túnel → la IP
  // de salida puede estar quemada (bloqueo por rango, CDN que veta el
  // egress CF, bloqueo LaLiga por país). Se intenta primero con la salida
  // actual (el bloqueo pudo ser transitorio — rotar quema una IP sana) y
  // luego hasta 2 salidas nuevas antes de caer a proxies públicos.
  for (let r = 0; r < 3; r++) {
    if (r > 0) {
      if (!(await rotateWarpExit())) return ''
      console.log('[Plurtasko] Exit IP rotated — retrying blocked request through new egress')
      clearDownDomains()
    }
    try {
      // El retry debe reenviar el jar (sesión XSRF/Cloudflare) — sin
      // withCookies la petición por el túnel llegaba sin sesión y el
      // host la rechazaba igual que la salida anterior.
      const result = await httpGetText(url, withCookies(url, headers), signal)
      if (classifyResponse(result, null) === 'ok') return result
    } catch { /* siguiente salida */ }
  }
  return ''
}

// Domains known to be down (403/Cloudflare) - skip entirely to speed up searches.
// These domains consistently return 403 and waste ~400ms each per search.
// NOTE: HDFull domains are NOT blocked here - they go through r.jina.ai fallback
// since they have unique content (login required, but r.jina.ai can read public pages).
const BLOCKED_DOMAINS = new Set([
  // Empty - all Cloudflare sites go through r.jina.ai fallback now
])

// Cache of domains known to be down (avoid retrying them every search)
const downDomains = new Map() // host → timestamp
const DOWN_TTL_MS = 2 * 60 * 1000 // Mark as down for 2 min (short, since WARP may connect)

// Check if a domain is marked as down.
// When WARP is connected, previously "down" domains get a free retry
// (the tunnel may bypass whatever caused the failure).
function isDomainDown(url) {
  try {
    const host = new URL(url).hostname
    const ts = downDomains.get(host)
    if (!ts) return false
    if (isWarpConnected()) {
      // WARP is up — give the domain another chance through the tunnel
      downDomains.delete(host)
      return false
    }
    if (Date.now() - ts > DOWN_TTL_MS) {
      downDomains.delete(host)
      return false
    }
    return true
  } catch {
    return false
  }
}

// Mark a domain as down. Entries expire after DOWN_TTL_MS and isDomainDown
// gives a free retry once WARP connects, so caching a possibly ISP-blocked
// domain is safe — and avoids re-running the whole proxy/Jina fallback chain
// for the same dead site on every single request.
function markDomainDown(url) {
  try {
    const host = new URL(url).hostname
    if (downDomains.size >= 500) downDomains.delete(downDomains.keys().next().value)
    downDomains.set(host, Date.now())
    console.log(`[Plurtasko] Marked ${host} as DOWN for ${DOWN_TTL_MS / 1000}s`)
  } catch { /* ignorado */ }
}

// Clear all down-domain entries — called when WARP connects, so previously
// "down" (actually ISP-blocked) domains get retried through the tunnel.
function clearDownDomains() {
  if (downDomains.size > 0) {
    console.log(`[Plurtasko] WARP connected — clearing ${downDomains.size} down-domain entries`)
    downDomains.clear()
  }
}

// Classify the error type from an HTTP response or exception
// Returns: 'blocked' | 'cloudflare' | 'down' | 'ratelimit' | 'notfound' | 'ok' | 'unknown'
// Anubis PoW anti-bot: asset path propio + títulos localizados del challenge.
function isAnubisChallenge(html) {
  return !!html && (
    html.includes('x/cmd/anubis') ||
    html.includes('no eres un robot') ||
    html.includes('not a bot')
  )
}

function classifyResponse(result, error) {
  if (error) {
    const msg = String(error?.message || error)
    // Rate limit
    if (/HTTP 429/i.test(msg)) return 'ratelimit'
    // HTTP 5xx = server error = site is down/overloaded
    if (/HTTP 5\d\d/i.test(msg)) return 'down'
    // HTTP 403/451 = blocked or geo-restricted
    if (/HTTP 403|HTTP 451/i.test(msg)) return 'cloudflare'
    // HTTP 404 = page doesn't exist (NOT site down - don't mark domain as down)
    if (/HTTP 404/i.test(msg)) return 'notfound'
    // ISP blocking: connection refused, DNS hijack to 127.0.0.1
    if (/127\.0\.0\.1|connection.*refused|ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(msg)) return 'blocked'
    // DNS failure / server not found = site is down
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED/i.test(msg)) return 'down'
    // Timeout = could be blocked or slow, treat as blocked to try proxy
    if (/timeout|ETIMEDOUT|ERR_TIMED_OUT/i.test(msg)) return 'blocked'
    return 'unknown'
  }
  if (!result) return 'down'
  // CapacitorHttp auto-parsea JSON a objeto — una respuesta ya parseada es
  // válida, no una página de bloqueo. Sin esto, `result.includes` lanzaba
  // "e.includes is not a function" en Android (postHtml a APIs JSON).
  if (typeof result !== 'string') return 'ok'
  // Bloqueo judicial / Sentencia LaLiga / Telefónica
  if (result.includes('ha sido bloqueado en cumplimiento de lo dispuesto en la Sentencia') || result.includes('Juzgado de lo Mercantil') || result.includes('la-liga.es') || result.includes('laliga.com/noticias')) {
    return 'blocked'
  }
  // Cloudflare challenge
  if (result.includes('Just a moment') || result.includes('cf-challenge') || result.includes('Attention Required! | Cloudflare')) return 'cloudflare'
  // Challenge CF localizado ("Un momento…"): spinner+reload sin 'Just a
  // moment' ni cf-chl — lo sirve CF a egress de datacenter (verificado con
  // mundodonghua vía WARP). class="throbber" es el markup propio de esa
  // página. Sin esto pasaba por 'ok' (12KB) y el parser devolvía 0 items.
  if (result.includes('location.reload') && result.length < 50000 && (result.includes('class="throbber"') || /Un momento|Moment bitte|Un instant|Attendere/i.test(result))) return 'cloudflare'
  // Muro anti-VPN propio del sitio (animegratis "VPN no permitida" — página
  // de ~1.7KB que sirve a IPs de datacenter/egress CF). No es 'ok': el
  // parser extraería 0 items sin que nadie reintentara por otra vía.
  if (/VPN no permitida|VPN detected|proxy detected/i.test(result)) return 'cloudflare'
  // Shell JS-bootstrap (streamwish/hglink): "Page is loading" + /main.js —
  // la página real la monta el script; CapacitorHttp solo ve el cascarón.
  // Clasificarla 'cloudflare' lleva al WebView scrape, que sí la ejecuta.
  if (result.includes('Page is loading, please wait') && result.includes('/main.js')) return 'cloudflare'
  // Anubis PoW anti-bot challenge (dontorrent.supply y otros)
  if (isAnubisChallenge(result)) return 'cloudflare'
  // Cloudflare JWT redirect (window.location.replace with JWT token)
  if (result.includes('window.location.replace') && result.includes('eyJ') && result.length < 1000) return 'cloudflare'
  // Captcha por-enlace (powvideo, streamplay…): form + reCAPTCHA/hCaptcha y
  // sin fuentes de vídeo — sin usuario no se resuelve, y los proxies
  // recibirían el mismo captcha (no es bloqueo de IP). Bailar rápido.
  if (/g-recaptcha|h-captcha|cf-turnstile|grecaptcha\.render|google\.com\/recaptcha|hcaptcha\.com/i.test(result)
    && !/sources?\s*:|jwplayer|\.m3u8|\.mp4/i.test(result)
    // Un intersticial de captcha es una página pequeña sin contenido; una
    // página real puede incrustar un widget Turnstile (modal de reporte de
    // estrenosanime) con 50KB+ de cards — no es un captcha gate.
    && result.length < 25000) {
    return 'captcha'
  }
  // JSON de APIs internas (búsquedas wp-json, players): una respuesta corta
  // vacía (`{"results":[]}`) es válida — no es un dominio caído.
  if (/^\s*[[{]/.test(result)) return 'ok'
  // Empty/too short = not a real page — salvo respuestas cortas legítimas:
  // el pass_md5 de doodstream devuelve una URL de texto plano (~60-120
  // chars). Sin esto se clasificaba 'down', marcaba el dominio caído y
  // envenenaba el resto de peticiones del host.
  // Playlist m3u8 corta pero válida (variantes mínimas / playlist de 1 stream)
  if (result.trimStart().startsWith('#EXTM3U')) return 'ok'
  if (result.length < 200) {
    return /^https?:\/\/\S+$/i.test(result.trim()) ? 'ok' : 'down'
  }
  return 'ok'
}

// Caché de páginas HTML en memoria (TTL 60s): absorbe back-navigation,
// búsquedas repetidas y getMeta→_getEpisodes que piden la misma URL.
const pageCache = new Map()
const PAGE_CACHE_TTL = 60 * 1000
const PAGE_CACHE_MAX = 100 // evita crecimiento ilimitado en sesiones largas
const PAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024 // 100×8MB = ~800MB → OOM en TV
let pageCacheBytes = 0
// Coalescing: dos llamadas concurrentes a la misma URL comparten el fetch.
const inflightFetches = new Map()

export async function fetchHtml(url, signal, extraHeaders) {
  // Gate SSRF también aquí — los canales fetchean URLs extraídas del HTML
  // (episodios, redirectores) sin pasar por resolver.js.
  if (!isFetchableUrl(url)) return ''
  const cacheKey = extraHeaders ? `${url}\n${JSON.stringify(extraHeaders)}` : url
  const hit = pageCache.get(cacheKey)
  if (hit) {
    if (Date.now() - hit.ts < PAGE_CACHE_TTL) return hit.html
    // Entrada expirada: eliminarla ya — quedaba contando bytes en
    // pageCacheBytes y un re-set sobre la misma clave sumaba sin restar
    // (drift → evicción prematura de páginas útiles).
    pageCache.delete(cacheKey)
    pageCacheBytes -= hit.html.length
  }
  const attach = (entry, sig) => {
    entry.waiters++
    // Cuando el ÚLTIMO waiter aborta, el fetch interno muere con él —
    // antes usaba el signal del primer caller: su aborto mataba la
    // página para todos los que la compartían (zap rápido = HTML vacío).
    const leave = () => { if (--entry.waiters === 0) entry.ctrl.abort() }
    return new Promise((resolve, reject) => {
      // `settled` evita doble-decremento: un waiter abortado y luego
      // resuelto bajaba waiters dos veces → fetches compartidos huérfanos.
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        leave()
        reject(new DOMException('Aborted', 'AbortError'))
      }
      const done = (fn, v) => {
        if (settled) return
        settled = true
        sig?.removeEventListener('abort', onAbort)
        leave()
        fn(v)
      }
      if (sig?.aborted) return onAbort()
      sig?.addEventListener('abort', onAbort, { once: true })
      entry.promise.then(html => done(resolve, html), err => done(reject, err))
    })
  }
  const inflight = inflightFetches.get(cacheKey)
  if (inflight) return attach(inflight, signal)
  const ctrl = new AbortController()
  const entry = { ctrl, waiters: 0, promise: null }
  entry.promise = fetchHtmlInner(url, ctrl.signal, extraHeaders)
    .then(html => {
      if (html) {
        if (pageCache.size >= PAGE_CACHE_MAX) {
          // Evict oldest entry (Map preserves insertion order)
          const oldest = pageCache.keys().next().value
          pageCacheBytes -= pageCache.get(oldest)?.html.length || 0
          pageCache.delete(oldest)
        }
        // Cap por bytes: una página hostil de decenas de MB persistía
        // 60s en la caché (PAGE_CACHE_MAX solo limita por cantidad) y el
        // total llegaba a ~800MB. Evicción LRU hasta bajar del cap.
        if (html.length < 8 * 1024 * 1024) {
          while (pageCacheBytes + html.length > PAGE_CACHE_MAX_BYTES && pageCache.size) {
            const oldest = pageCache.keys().next().value
            pageCacheBytes -= pageCache.get(oldest)?.html.length || 0
            pageCache.delete(oldest)
          }
          const prev = pageCache.get(cacheKey)
          if (prev) pageCacheBytes -= prev.html.length
          pageCache.set(cacheKey, { html, ts: Date.now() })
          pageCacheBytes += html.length
        }
      }
      return html
    })
    .finally(() => inflightFetches.delete(cacheKey))
  inflightFetches.set(cacheKey, entry)
  return attach(entry, signal)
}

// Hosts que van WebView-first: su Cloudflare rechaza al cliente nativo de
// TODAS las formas observadas (403, body-challenge con 200, timeouts) y los
// proxies públicos/jina también fallan o devuelven markdown inútil — el
// fetch directo solo malgasta segundos del presupuesto del canal. En el
// WebView el challenge se resuelve una vez y la cookie cf_clearance queda
// en el jar del WebView, así que las páginas siguientes del mismo host
// cargan ya sin challenge (~1-2s).
const WEBVIEW_FIRST_HOSTS = new Set([])

// Hosts índice cuyo Cloudflare vetó el egress de Cloudflare/WARP: por el
// túnel sirven el challenge "Un momento…" y directo (IP residencial) cargan
// bien — verificado en vivo: mundodonghua 310KB directo vs challenge por
// WARP, latanime 113KB directo vs challenge por WARP. Direct-first con
// caída al flujo normal si el ISP bloquea la salida directa (entonces da
// igual: WARP/proxies/WebView es lo mismo que antes).
const DIRECT_FIRST_HOSTS = new Set(['latanime.org', 'www.mundodonghua.xyz', 'doramaexpress.com', 'animegratis.net', 'cinemitas.org'])

// Hosters de vídeo (embeds). NO están bloqueados por los ISP españoles — el
// bloqueo LaLiga cae sobre las webs índice — pero sí devuelven muro de
// captcha/granito a las IPs de salida de Cloudflare/WARP (verificado:
// doodstream sirve el player real 138KB directo y un captcha-player de
// 4.5KB vía WARP). Para estos dominios el fetch va direct-first: si la
// salida directa funciona nos ahorramos el captcha; si el ISP los bloquea
// (TCP timeout/TLS reset), se cae al flujo normal vía WARP.
const EMBED_HOSTER_RE = /(?:^|\.)(?:dood[a-z0-9]*\.|doo\.lat|my3cloud|voe|voex|allison[a-z]+|streamtape|streamwish|swdyu|swhoi|jodwish|hanerix|audinifer|vibuxer|masukestin|hgplaycdn|embedwish|wishonly|flastwish|wishembed|hgbazooka|jwplayerhls|uqload|mp4upload|mixdrop|mxdrop|upstream|waaw|netu|filelions|vidhide|vidmoly|lulustream|luluvdo|fastream|turbovid|supervideo|vidoza|ok\.ru|okru|fembed|sendvid|fivemanage|filemoon|streamvid|d-s\.io|dooodster|embed69|player4u|vidora|vidara|vidxen|hdmoli|ruanwen|movearnpre|smoothpre|kinoger|strmup|strm8|byse|dsvplay|ds2play|ds2video|do7go|vidply|all3do|myvidplay|dooood|doply|vvide0|vide0|playmogo|savefiles|streamhls|bigwings|youdbox|youdboox|vidsonic|streamplay|powvideo|vudeo|wolfstream|vidguard|yourupload|maxstream|embedgram|vidfast|streamoupload|embedrise|anonstream|highstream|streamruby|gostream|morencius|hglink|vgembed|vgfplay|vidnest|premilkyway|centaurus|brandnarrative)/i

function isEmbedHoster(url) {
  try { return EMBED_HOSTER_RE.test(new URL(url).hostname) } catch { return false }
}

// Fetch directo (sin túnel) con presupuesto corto. Devuelve el HTML solo
// si la respuesta es 'ok' — cualquier challenge/404/captcha cae al flujo
// normal, que decide (WebView scrape, proxies, captcha solver visible).
async function tryDirectFetch(url, headers, signal) {
  try {
    const result = await httpGetText(url, headers, shortSignal(signal, 6000), true)
    if (!result) return null
    const status = classifyResponse(result, null)
    // Solo 'ok' es aprovechable: un challenge CF/429/404/captcha devuelto
    // como "contenido" cortocircuitaba TODA la cadena de fallback (el
    // WebView podía resolver el challenge; los parsers veían el shell).
    if (status !== 'ok') return null
    return result
  } catch { return null }
}

async function postDirectFirst(url, body, headers, signal) {
  try {
    const result = await httpPostText(url, body, headers, shortSignal(signal, 6000), true)
    if (!result) return null
    const status = classifyResponse(result, null)
    if (status !== 'ok') return null
    return result
  } catch { return null }
}

async function fetchHtmlInner(url, signal, extraHeaders) {
  // Skip domains known to be permanently blocked (403)
  try {
    const host = new URL(url).hostname
    if (BLOCKED_DOMAINS.has(host)) {
      console.log(`[Plurtasko] Skipping ${hostOf(url)} (permanently blocked)`)
      return ''
    }
    if (WEBVIEW_FIRST_HOSTS.has(host)) {
      // fetchViaWebView decide disponibilidad (Android nativo o Electron);
      // en web devuelve '' y se sigue el flujo normal.
      const wv = await fetchViaWebView(url, 12000, null, signal)
      if (wv) return wv
      // Si el scrape no produjo, seguir el flujo normal como último recurso
    }
    if (DIRECT_FIRST_HOSTS.has(host) && (isAndroidNative() || isElectron()) && isWarpConnected()) {
      const h0 = extraHeaders ? { ...DEFAULT_HEADERS, ...extraHeaders } : DEFAULT_HEADERS
      const direct = await tryDirectFetch(url, h0, signal)
      if (direct && classifyResponse(direct, null) === 'ok') return direct
    }
  } catch { /* ignorado */ }

  // Skip domains known to be down
  if (isDomainDown(url)) {
    console.log(`[Plurtasko] Skipping ${hostOf(url)} (marked as DOWN)`)
    return ''
  }

  const headers = extraHeaders ? { ...DEFAULT_HEADERS, ...extraHeaders } : DEFAULT_HEADERS
  try {
    // Hosters de embed: direct-first en las plataformas con túnel que
    // saltarse (Android y Electron); en web el bypass no existe.
    if ((isAndroidNative() || isElectron()) && isEmbedHoster(url)) {
      const direct = await tryDirectFetch(url, headers, signal)
      if (direct) return direct
    }
    const { data: raw, headers: respH } = await httpGetWithHeaders(url, withCookies(url, headers), signal)
    harvestCookies(url, respH)
    // CapacitorHttp auto-parsea JSON a objeto — los callers esperan texto.
    const result = raw != null && typeof raw !== 'string' ? JSON.stringify(raw) : raw
    const status = classifyResponse(result, null)

    if (status === 'ok') return result

    // 404 = page doesn't exist, but domain is fine - don't mark as down
    if (status === 'notfound') {
      console.log(`[Plurtasko] ${hostOf(url)} → 404 (page not found)`)
      return ''
    }

    // Captcha por-enlace: no probar proxies (recibirían el mismo captcha —
    // es el contenido del enlace, no un bloqueo de IP). Devolver vacío ya:
    // la fuente se descartará si el resolver oculto no puede resolverla.
    if (status === 'captcha') {
      console.log(`[Plurtasko] ${hostOf(url)} → captcha, skipping proxies`)
      return ''
    }

    // Judicial/ISP block → WARP tunnel first, then public proxies, then r.jina.ai
    if (status === 'blocked') {
      console.log(`[Plurtasko] ${hostOf(url)} → blocked, trying WARP tunnel...`)
      const viaWarp = await retryViaWarp(url, headers, signal)
      if (viaWarp) return viaWarp
      const proxied = await fetchViaPublicProxies(url, signal) || await fetchViaJina(url, signal)
      if (proxied) return proxied
      markDomainDown(url)
      return ''
    }

    // Cloudflare or rate limit → try public proxies (raw HTML), then r.jina.ai.
    // Don't mark as down: Cloudflare challenges are intermittent, not downtime.
    if (status === 'cloudflare' || status === 'ratelimit') {
      console.log(`[Plurtasko] ${hostOf(url)} → ${status}, trying WebView scrape...`)
      // WebView oculto primero: TLS de navegador real y HTML íntegro (jina lo
      // devuelve en markdown y los proxies públicos suelen caer en el mismo
      // challenge). Si no está disponible o falla, carrera jina+proxies.
      const raced = await raceWebViewAndProxies(url, signal)
      if (raced) return raced
      // Proxy also failed — return empty but DON'T mark as down
      // (Cloudflare may let the next request through)
      return ''
    }

    // Site is down (empty response) - try proxies once (could be ISP DNS poisoning).
    if (status === 'down') {
      const proxied = await fetchViaPublicProxies(url, signal)
      if (proxied) return proxied
      markDomainDown(url)
      return ''
    }

    return result || ''
  } catch (e) {
    // Aborto del caller: no disparar WARP connect/rotación ni reintentos.
    if (signal?.aborted || e?.name === 'AbortError') return ''
    // Sitios que sirven página válida con HTTP 5xx (homecine.to ficha y
    // ?s= devuelven 500 con el contenido dentro) — si el body parece un
    // documento completo, clasificarlo como respuesta normal.
    if (e?.httpStatus >= 500 && typeof e?.data === 'string'
      && e.data.length > 5000 && /<html|<head|<body/i.test(e.data)
      // Página de error 500 "bonita" (nginx/CF/custom) — no es contenido.
      && !/internal server error|error 5\d\d|something went wrong|temporarily unavailable|service unavailable/i.test(e.data)) {
      const rescued = e.data
      if (classifyResponse(rescued, null) === 'ok') {
        console.log(`[Plurtasko] ${hostOf(url)} → HTTP ${e.httpStatus} con body válido — rescatado`)
        return rescued
      }
    }
    const status = classifyResponse(null, e)

    if (status === 'down') {
      // DNS failure / server error - could be real downtime or ISP DNS poisoning.
      // Try public proxies once, then cache the failure so later requests
      // skip the slow fallback chain (WARP connect still gets a free retry).
      console.log(`[Plurtasko] ${hostOf(url)} is DOWN: ${e?.message || e}, trying public proxies...`)
      const proxied = await fetchViaPublicProxies(url, signal)
      if (proxied) return proxied
      markDomainDown(url)
      return ''
    }

    if (status === 'cloudflare' || status === 'ratelimit') {
      console.log(`[Plurtasko] ${hostOf(url)} → ${status} (${e?.message || e}), trying WebView scrape...`)
      // Igual que en el success-path: el 403 de Cloudflare llega aquí como
      // excepción ("HTTP 403"), así que el WebView oculto va primero también.
      const raced = await raceWebViewAndProxies(url, signal)
      if (raced) return raced
      return ''
    }

    if (status === 'blocked' || status === 'unknown') {
      // Could be ISP blocking - try WARP tunnel, then public proxies, then r.jina.ai
      console.log(`[Plurtasko] ${hostOf(url)} → ${status} (${e?.message || e}), trying WARP tunnel...`)
      const viaWarp = await retryViaWarp(url, headers, signal)
      if (viaWarp) return viaWarp
      const proxied = await fetchViaPublicProxies(url, signal) || await fetchViaJina(url, signal)
      if (proxied) return proxied
      // Proxy also failed — don't mark as down (could be transient)
      return ''
    }

    console.warn(`[Plurtasko] fetchHtml failed: ${hostOf(url)}`, e?.message || e)
    return ''
  }
}

// POST form data and return text response. Used for HDFull login and the
// animeflv.one /flv player-list endpoint. Judicial/ISP interception of POSTs
// also goes through the WARP tunnel (connects it first if needed).
export async function postHtml(url, body, signal, extraHeaders) {
  if (!isFetchableUrl(url)) return ''
  const headers = { ...DEFAULT_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded', ...(extraHeaders || {}) }
  try {
    if ((isAndroidNative() || isElectron()) && isEmbedHoster(url)) {
      const direct = await postDirectFirst(url, body, headers, signal)
      if (direct) return direct
    }
    const { data: result, headers: respH } = await httpPostWithHeaders(url, body, withCookies(url, headers), signal)
    harvestCookies(url, respH)
    // Android: CapacitorHttp auto-parsea application/json a objeto — los
    // callers esperan texto (regex sobre HTML o JSON.parse propio).
    const text = typeof result === 'string' ? result : (result == null ? '' : JSON.stringify(result))
    const st = classifyResponse(text, null)
    if (st === 'blocked' && await connectWarpForBlocked()) {
      try {
        const r2 = await httpPostWithHeaders(url, body, withCookies(url, headers), signal)
        harvestCookies(url, r2.headers)
        return typeof r2.data === 'string' ? r2.data : (r2.data == null ? '' : JSON.stringify(r2.data))
      } catch { return '' }
    }
    // La página de bloqueo/challenge no es contenido del canal — mismo
    // criterio que fetchHtml (''), no el HTML de la intercepción.
    if (st === 'blocked' || st === 'cloudflare' || st === 'ratelimit') return ''
    return text
  } catch (e) {
    if (signal?.aborted || e?.name === 'AbortError') return ''
    // Solo errores que el túnel puede arreglar (bloqueo/caída/CF): un 404
    // o un parseo roto disparaba connect+rotación de WARP para nada.
    const st = classifyResponse(null, e)
    if (st !== 'notfound' && st !== 'captcha' && await connectWarpForBlocked()) {
      try {
        const r3 = await httpPostWithHeaders(url, body, withCookies(url, headers), signal)
        harvestCookies(url, r3.headers)
        return typeof r3.data === 'string' ? r3.data : (r3.data == null ? '' : JSON.stringify(r3.data))
      } catch { /* ignorado */ }
    }
    console.warn(`[Plurtasko] postHtml failed: ${hostOf(url)}`, e?.message || e)
    return ''
  }
}

// POST JSON and return parsed JSON response. Used for GraphQL APIs.
// Adjunta las cookies del jar (p.ej. sesiones Laravel/XSRF) igual que postHtml.
export async function postJson(url, body, signal, extraHeaders) {
  if (!isFetchableUrl(url)) return null
  try {
    const headers = withCookies(url, extraHeaders
      ? { ...DEFAULT_HEADERS, 'Content-Type': 'application/json', ...extraHeaders }
      : { ...DEFAULT_HEADERS, 'Content-Type': 'application/json' })
    // httpPostWithHeaders (no httpPostJson): hace falta la respuesta con
    // headers para harvest — las APIs Laravel/Byse renuevan la sesión con
    // Set-Cookie en el POST y postJson las tiraba (419/sesión perdida).
    const { data, headers: respH } = await httpPostWithHeaders(url,
      typeof body === 'string' ? body : JSON.stringify(body), headers, signal)
    harvestCookies(url, respH)
    return typeof data === 'string' ? JSON.parse(data) : data
  } catch (e) {
    console.warn(`[Plurtasko] postJson failed: ${hostOf(url)}`, e?.message || e)
    return null
  }
}

// Clean HTML for easier regex scraping: remove whitespace, newlines, tabs.
export function cleanHtml(html) {
  // Colapsar whitespace a UN espacio (no a ''): antes "Naruto  Shippuden"
  // quedaba "NarutoShippuden" y </td> <td> se pegaban.
  return html.replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ')
}

// Convert a possibly-relative URL to absolute using a base host.
export function absoluteUrl(url, baseHost) {
  if (!url) return ''
  if (/^https?:\/\//i.test(url) || /^magnet:/i.test(url)) return url
  if (url.startsWith('//')) return 'https:' + url
  const host = baseHost.replace(/\/$/, '')
  if (url.startsWith('/')) return host + url
  return host + '/' + url
}

// Decode HTML entities: named common/Spanish ones plus generic numeric forms.
// &amp; y &#38; van AL FINAL — decodificarlos antes produce double-decode
// ("&amp;ntilde;" → "&ntilde;" → "ñ" en vez de quedarse "&ntilde;").
export function decodeEntities(text) {
  if (!text) return ''
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&#821[67];|&[lr]squo;/g, '’')
    .replace(/&#822[01];|&[lr]dquo;/g, '”')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&')
}

// Rotación de hosts con memoria para webs con dominios que rotan o caen
// (dontorrent, grantorrent, subtorrents…): prueba primero el último host que
// funcionó y, si falla, itera el resto en orden. `fn(host)` debe devolver el
// resultado crudo; `valid(res)` decide si el host sirvió (por defecto truthy).
// Devuelve { res, host } — res=null si ningún host respondió válido.
export function makeHostRotator(hosts, persistKey = null) {
  let working = hosts[0]
  // persistKey: recuerda el último host vivo entre sesiones — si no, cada
  // arranque en frío reprobaba primero los dominios muertos de la lista.
  if (persistKey) {
    try {
      const saved = typeof localStorage !== 'undefined' && getItemSync(persistKey)
      if (saved && hosts.some(h => h.replace(/\/+$/, '') === saved.replace(/\/+$/, ''))) {
        working = saved
      }
    } catch { /* ignorado */ }
  }
  const setWorking = (h) => {
    working = h
    if (persistKey) {
      try { typeof localStorage !== 'undefined' && setItemSync(persistKey, h) } catch { /* ignorado */ }
    }
  }
  return {
    get working() { return working },
    set working(h) { setWorking(h) },
    async rotate(fn, valid = r => !!r) {
      const tried = new Set()
      let host = working
      for (let i = 0; i < hosts.length; i++) {
        tried.add(host)
        // fn(host) lanzando abortaba la rotación entera — un mirror caído
        // con excepción impedía probar los siguientes hosts.
        let res = null
        try { res = await fn(host) } catch {
          // La excepción también rota al siguiente host — el `continue`
          // sin avanzar reintentaba el host muerto N veces.
          host = hosts.find(h => !tried.has(h)) || host
          continue
        }
        if (valid(res)) { setWorking(host); return { res, host } }
        host = hosts.find(h => !tried.has(h)) || host
      }
      return { res: null, host: working }
    },
  }
}

// GET con fallback de host: prueba el host cacheado y, si la respuesta no
// parece una página válida (>minLen), rota al siguiente. Devuelve { html, host }.
// `htmlFetch` se inyecta para que los tests puedan mockear fetchHtml.
export function makeHtmlFetcher(rotator, htmlFetch, minLen = 1000) {
  return async function fetchHost(path, signal) {
    const { res, host } = await rotator.rotate(h => htmlFetch(h + path, signal), r => !!r && r.length > minLen)
    return { html: res || '', host }
  }
}
