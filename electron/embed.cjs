// Equivalente Electron del kit de embeds del plugin Android:
//  - resolve(): BrowserWindow OCULTA carga la página del embed, ejecuta el
//    challenge JS (WAF/anti-bot), auto-reproduce y captura la URL de vídeo
//    que la propia página pide por red — como el headless resolver Android.
//  - relay(): ventana oculta mantiene el documento del embed vivo y el proxy
//    local sirve /embed-relay haciendo ses.fetch() con la SESIÓN del embed
//    (TLS Chromium + cookies propias de la página) — los CDNs ligados al
//    origen del documento (DLive/tiestep) solo sirven así; es el playRelay.
//  No existe play() ni reproducción visible del proveedor: la política sigue
//  siendo resolución/relay/scrape ocultos. La ÚNICA ventana visible permitida
//  es openInteractive() para login/verificación explícita del usuario (modal,
//  titulada como tal; nunca un embed de reproducción).

const { BrowserWindow, session } = require('electron')
const { Readable } = require('stream')
const dns = require('dns')

// Misma lista que main.cjs validProxyTarget/lookup (+ ::ffff: mapeado):
// los redirects de ses.fetch no pasan por el gate de main.cjs — se
// revalidan por hop en fetchRelayChecked.
const PRIVATE_IP_RE = /^(?:127\.|0\.|::1|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd]|fe[89ab][0-9a-f]?:|::ffff:(?:127\.|0\.|10\.|192\.168\.|169\.254\.|172\.|100\.))/i

function isPrivateAddress(address) {
  const a = String(address || '').toLowerCase()
  if (a === '::' || PRIVATE_IP_RE.test(a)) return true
  // dns.lookup preserva a veces la forma hex comprimida de IPv4-mapeado
  // (::ffff:7f00:1) en vez de la dotted (::ffff:127.0.0.1): normalizarla
  // antes de clasificar o loopback/LAN pasaban el gate SSRF.
  const privateParts = (p) => p[0] === 127 || p[0] === 10 || p[0] === 0
    || (p[0] === 192 && p[1] === 168)
    || (p[0] === 169 && p[1] === 254)
    || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
    || (p[0] === 100 && p[1] >= 64 && p[1] <= 127)
  const hexPair = (m) => {
    const hi = parseInt(m[1], 16)
    const lo = parseInt(m[2], 16)
    return [hi >> 8, hi & 255, lo >> 8, lo & 255]
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a)
  if (hex) return privateParts(hexPair(hex))
  // NAT64 64:ff9b::/96: DNS puede devolver la IPv4 embebida en dotted o en
  // los dos últimos hextetos hex; sin desenvolverla un resolvedor rebinding
  // alcanzaba loopback/LAN a través del relay.
  const nat64Hex = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a)
  if (nat64Hex) return privateParts(hexPair(nat64Hex))
  const nat64Dot = /^64:ff9b::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a)
  if (nat64Dot) return privateParts(nat64Dot[1].split('.').map(Number))
  return false
}

async function isPrivateHost(hostname) {
  try {
    const addrs = await dns.promises.lookup(hostname, { all: true })
    return addrs.some(a => isPrivateAddress(a.address))
  } catch {
    return true // DNS fallido → tratar como privado (fail-closed)
  }
}

// ses.fetch sigue redirects a ciegas (Chromium interno, sin gate de
// main.cjs) — un 302 a 127.0.0.1/LAN era SSRF a través de la sesión del
// embed. Loop manual de ≤5 hops revalidando cada Location.
async function fetchRelayChecked(ses, target, headers) {
  let url = target
  // También la URL inicial: una playlist hostil puede apuntar segmentos o
  // claves a 127.0.0.1/LAN y el relay las serviría con la sesión Chromium.
  try {
    const first = new URL(url)
    if (!/^https?:$/.test(first.protocol) || await isPrivateHost(first.hostname)) {
      throw new Error('target inicial no permitido')
    }
  } catch (e) {
    if (/target inicial/.test(String(e?.message || ''))) throw e
    throw new Error('URL de relay inválida')
  }
  for (let hop = 0; hop <= 5; hop++) {
    const resp = await ses.fetch(url, { headers, credentials: 'include', redirect: 'manual' })
    if (resp.status < 300 || resp.status >= 400) return resp
    const loc = resp.headers.get('location')
    if (!loc) return resp
    let next
    try { next = new URL(loc, url).href } catch { return resp }
    if (!/^https?:\/\//i.test(next)) throw new Error('redirect a esquema no-http')
    if (await isPrivateHost(new URL(next).hostname)) throw new Error('redirect a IP privada')
    resp.body?.cancel?.().catch(() => {})
    url = next
  }
  throw new Error('demasiados redirects')
}

const PARTITION = 'persist:octo-embed'
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'
const MAX_PLAYLIST_BYTES = 8 * 1024 * 1024
const MAX_WAIT_MS = 2 * 60 * 60 * 1000 // tope absoluto para waitUntil (pre-partido)

// Estado inyectado por main.cjs (evita dependencias circulares).
let getProxyBase = null // () => 'http://127.0.0.1:PORT'
let getProxyToken = null
let getRouting = null  // () => ({proxyRules, proxyBypassRules} | null)
let getMainWindow = null

let embedSession = null
let requestSeq = 0
// webContentsId → { onMedia, sendHeaders }
const watchers = new Map()
// Últimos requestHeaders vistos por URL (para replicarlos en el relay).
const sentHeaders = new Map()
// id → { win, ses, url, referer, headers, mode, createdAt }
const relaySessions = new Map()
let relaySeq = 0
// Ventanas vivas de resolve/play/scrape/interactive — closeAll() las destruye.
const liveWindows = new Set()

// Scraper WebView-equivalente (paridad con @optopus/webview-scraper).
const MAX_HTML_CHARS = 8 * 1024 * 1024
const MAX_SCRAPE_TIMEOUT_MS = 90 * 1000
const MAX_ACTIVE_SCRAPES = 3
const SCRAPE_POLL_MS = 700
const INTERACTIVE_POLL_MS = 1200
const MAX_INTERACTIVE_TIMEOUT_MS = 10 * 60 * 1000
const MAX_AUTH_EXPR_CHARS = 2000
const MAX_INIT_SCRIPT_CHARS = 20000
let activeScrapes = 0
let interactiveEntry = null
let closeAllGeneration = 0
// Sesiones validadas por scrape (scheme|host → cookies/UA). main.cjs las
// inyecta solo en requests iniciadas por la app para que los fetches JS de
// Electron puedan reusar cf_clearance/sesión igual que CapacitorHttp reusa
// CookieManager en Android, sin exponerlas a iframes de terceros.
const scrapedSessions = new Map()

// ─── Session compartida de embeds ────────────────────────────────────────────
// Una sola partición persistente: las cookies/clearance anti-bot que gana un
// resolve sirven al siguiente (y al relay), igual que el cookie jar del
// WebView Android.

function embedSes() {
  if (embedSession) return embedSession
  embedSession = session.fromPartition(PARTITION)
  embedSession.setUserAgent(CHROME_UA)
  // Esta partición carga páginas de terceros NO confiables y sin handler el
  // default de Electron es CONCEDER (cámara/mic/geolocalización). Denegar
  // todo — los embeds solo necesitan video playback.
  embedSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  embedSession.setPermissionCheckHandler(() => false)
  // Un solo listener por evento (límite de webRequest): fan-out a los
  // watchers registrados por webContentsId.
  embedSession.webRequest.onBeforeSendHeaders((details, cb) => {
    if (details.webContentsId && watchers.has(details.webContentsId)) {
      // Clave por ventana+URL: dos ventanas a la misma URL (resolve + relay)
      // se pisaban los headers y el relay salía con los ajenos → 403.
      sentHeaders.set(details.webContentsId + '\n' + details.url, { ...details.requestHeaders })
      if (sentHeaders.size > 500) {
        const first = sentHeaders.keys().next().value
        sentHeaders.delete(first)
      }
    }
    cb({ cancel: false, requestHeaders: details.requestHeaders })
  })
  embedSession.webRequest.onBeforeRequest((details, cb) => {
    const w = details.webContentsId && watchers.get(details.webContentsId)
    if (w && isTorrentUrl(details.url)) {
      w.onTorrent?.(details.url)
    } else if (w && isMediaUrl(details.url, details.resourceType)) {
      w.onMedia(details.url)
    }
    cb({ cancel: false })
  })
  // .torrent servido como attachment: no llega como navegación sino como
  // descarga — cancelarla y entregar la URL al flujo de torrent.
  embedSession.on('will-download', (event, item, webContents) => {
    const w = webContents && watchers.get(webContents.id)
    const u = item.getURL()
    if (w && (isTorrentUrl(u)
      || (item.getMimeType() || '').toLowerCase() === 'application/x-bittorrent'
      || (item.getFilename() || '').toLowerCase().endsWith('.torrent'))) {
      event.preventDefault()
      w.onTorrent?.(u)
    }
  })
  return embedSession
}

function applySessionRouting() {
  const ses = embedSession
  if (!ses || !getRouting) return
  const r = getRouting()
  ses.setProxy(r ? { proxyRules: r.proxyRules, proxyBypassRules: r.proxyBypassRules } : { mode: 'direct' })
    .catch(() => {})
}

// Enlace a .torrent o magnet — el embed lo produce al final del flujo de
// descarga (wolfmax4k: captcha → redirect al .torrent). No es media: el
// renderer arranca el engine P2P con esa URL (status 'torrent').
function isTorrentUrl(url) {
  if (!url) return false
  if (/^magnet:/i.test(url)) return true
  if (!/^https?:\/\//i.test(url)) return false
  return /\.torrent([?#]|$)/i.test(url)
}

// URL de vídeo "real": manifest HLS/DASH o archivo progresivo que la página
// pide por <video>/XHR — excluye publicidad rastreando por tipo de recurso.
function isMediaUrl(url, resourceType) {
  if (!/^https?:\/\//i.test(url)) return false
  if (/\.m3u8|\.mpd([?/#]|$)/i.test(url)) return true
  if (resourceType === 'media' && /\.(mp4|webm|mkv|mov)([?/#]|$)/i.test(url)) return true
  if ((resourceType === 'xhr' || resourceType === 'fetch') && /\.m3u8|\.mpd/i.test(url)) return true
  return false
}

function streamTypeFor(url) {
  if (/\.m3u8([?/#]|$)/i.test(url)) return 'hls'
  if (/\.mpd([?/#]|$)/i.test(url)) return 'dash'
  return 'file'
}

// Auto-play en el documento del embed: click en overlays de play + play() de
// los <video> (muteado para saltar la política de autoplay de Chromium).
const AUTOPLAY_JS = `(() => {
  try {
    for (const v of document.querySelectorAll('video')) {
      try { v.muted = true; const p = v.play(); if (p && p.catch) p.catch(() => {}) } catch {}
    }
    const sel = '.vjs-big-play-button,.jw-icon-play,.play-button,#play,.play,[class*="play-btn"],[id*="play"]';
    for (const el of document.querySelectorAll(sel)) {
      try { el.click() } catch {}
    }
  } catch {}
  return true
})()`

function makeWindow({ visible, title, extraOptions = {} }) {
  embedSes()
  applySessionRouting()
  // webPreferences NO es ampliable desde extraOptions: nodeIntegration/
  // sandbox/contextIsolation/webSecurity son invariantes de seguridad de
  // cualquier ventana de terceros creada por este módulo.
  const windowOptions = { ...extraOptions }
  delete windowOptions.webPreferences
  const win = new BrowserWindow({
    show: visible === true,
    width: visible ? 1120 : 1280,
    height: visible ? 630 : 720,
    title: title || 'OctoStream',
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    ...windowOptions,
    webPreferences: {
      partition: PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false, // el relay/resolver/scraper debe seguir vivo oculto
    },
  })
  // Una página hostil con beforeunload no debe poder retener una ventana de
  // scraping/login ni impedir closeAll(): ignoramos su bloqueo de unload.
  win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
  // Los embeds intentan abrir popups de publicidad — se bloquean todos.
  // Excepción de captura: un enlace magnet: llega como window.open al
  // protocolo externo — se reporta como torrent antes de denegarlo.
  win.webContents.setWindowOpenHandler((details) => {
    if (isTorrentUrl(details.url)) {
      const w = watchers.get(win.webContents.id)
      w?.onTorrent?.(details.url)
    }
    return { action: 'deny' }
  })
  // Navegación a protocolo externo (magnet:): Chromium intenta abrir el
  // gestor del SO — se intercepta como torrent y se queda en la ventana.
  win.webContents.on('will-navigate', (event, navUrl) => {
    if (isTorrentUrl(navUrl)) {
      event.preventDefault()
      const w = watchers.get(win.webContents.id)
      w?.onTorrent?.(navUrl)
    }
  })
  return win
}

async function cookiesFor(urls) {
  try {
    const seen = new Map()
    for (const u of urls) {
      const list = await embedSes().cookies.get({ url: u }).catch(() => [])
      for (const c of list) if (!seen.has(c.name)) seen.set(c.name, c.value)
    }
    return [...seen.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  } catch {
    return ''
  }
}

// watchId: registra los callbacks de detección (media y torrent) de una
// webContentsId.
function watchWindow(win, onMedia, onTorrent) {
  watchers.set(win.webContents.id, { onMedia, onTorrent })
}

function unwatchWindow(win) {
  try { watchers.delete(win.webContents.id) } catch {}
}

// ─── API ─────────────────────────────────────────────────────────────────────

function init(opts) {
  getProxyBase = opts.getProxyBase
  getProxyToken = opts.getProxyToken
  getRouting = opts.getRouting
  getMainWindow = opts.getMainWindow || null
}

// ─── Scraper HTML (paridad con @optopus/webview-scraper de Android) ─────────

async function validatePublicHttpUrl(url) {
  let parsed
  try { parsed = new URL(String(url || '')) } catch { return null }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  // Credenciales embebidas normalizan hosts de forms/logs y son superficie de
  // confusión; el scraper no las necesita.
  if (parsed.username || parsed.password) return null
  if (await isPrivateHost(parsed.hostname)) return null
  return parsed
}

function scrapedSessionKey(url) {
  try {
    const u = new URL(String(url || ''))
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return `${u.protocol}|${u.hostname.toLowerCase()}`
  } catch { return '' }
}

function rememberScrapedSession(url, cookies, userAgent) {
  const key = scrapedSessionKey(url)
  if (!key) return
  // El cookie store es la fuente de verdad: un scrape válido sin cookies
  // (logout/expiración) invalida la sesión inyectada anterior del host.
  if (!cookies) {
    scrapedSessions.delete(key)
    return
  }
  if (scrapedSessions.size >= 200) scrapedSessions.delete(scrapedSessions.keys().next().value)
  scrapedSessions.set(key, {
    cookies: String(cookies).slice(0, 16000),
    userAgent: String(userAgent || '').slice(0, 500),
    ts: Date.now(),
  })
}

// Consulta síncrona para el webRequest de main. No lee el cookie store en el
// callback (es async); el scrape ya devolvió exactamente el header aplicable.
function sessionHeadersForUrl(url) {
  const entry = scrapedSessions.get(scrapedSessionKey(url))
  return entry ? { cookies: entry.cookies, userAgent: entry.userAgent } : null
}

// Mismas señales que el plugin Android: solo challenge ACTIVO. No usar
// cf-turnstile/challenge-platform como señal genérica — aparecen en páginas
// reales ya superadas (widgets o scripts inyectados por CF).
function looksLikeChallenge(html) {
  if (!html) return false
  const lower = (html.length > 60000 ? html.slice(0, 60000) : html).toLowerCase()
  return lower.includes('window._cf_chl_opt')
    || lower.includes('<title>just a moment')
    || lower.includes('<title>attention required')
    || lower.includes('cf-challenge-running')
}

function execJs(win, js, timeoutMs = 4000) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve(undefined)
  let timer
  return Promise.race([
    win.webContents.executeJavaScript(js, true).catch(() => undefined),
    new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); timer.unref?.() }),
  ]).finally(() => clearTimeout(timer))
}

function scrapeSnapshotJs(token) {
  return `(() => { try {
    const de = document.documentElement
    let h = de ? de.outerHTML : ''
    if (h.length > ${MAX_HTML_CHARS}) h = h.slice(0, ${MAX_HTML_CHARS})
    return { stale: !!window.${token}, html: h, url: location.href }
  } catch (e) { return { stale: false, html: '', url: location.href } } })()`
}

// Una BrowserWindow nunca mostrada puede no procesar input sintético en
// Chromium. Cuando aparece el challenge la hacemos técnicamente visible pero
// opacity:0, fuera de pantalla, skipTaskbar e ignoreMouseEvents: el usuario no
// la ve ni puede interactuar con ella, mientras sendInputEvent llega al
// webContents como input trusted. No se usa para reproducción ni para engañar
// al usuario; solo emula el MotionEvent real del WebView Android.
function ensureScrapeInputSurface(win) {
  if (win.isDestroyed() || win.isVisible()) return
  // Cada ajuste es best-effort independiente: un WM que rechace coordenadas
  // muy negativas no debe impedir showInactive/opacity.
  try { win.setSkipTaskbar(true) } catch {}
  try { win.setOpacity(0) } catch {}
  try { win.setPosition(-32000, -32000) } catch {}
  try { win.setIgnoreMouseEvents(true) } catch {}
  try { win.showInactive() } catch {}
}

async function tryTurnstileTap(win, tapState) {
  const now = Date.now()
  if (!win || win.isDestroyed() || tapState.count >= 8 || now - tapState.lastAt < 1600) return
  tapState.lastAt = now // reservar el hueco antes del await: nada de ráfagas
  const rect = await execJs(win, `(() => { try {
    const f = document.querySelector('iframe[src*="challenges.cloudflare.com"],iframe[src*="turnstile"],div.cf-turnstile iframe')
    if (!f) return null
    const r = f.getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height }
  } catch (e) { return null } })()`, 1500)
  if (!rect || rect.width < 10 || rect.height < 10) return
  let zoom = 1
  try { zoom = win.webContents.getZoomFactor() || 1 } catch {}
  const x = Math.round((rect.left + 28) * zoom)
  const y = Math.round((rect.top + rect.height / 2) * zoom)
  const [cw, ch] = (() => { try { return win.getContentSize() } catch { return [0, 0] } })()
  if (x < 0 || y < 0 || (cw && x >= cw) || (ch && y >= ch)) return
  ensureScrapeInputSurface(win)
  tapState.count++
  try {
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    setTimeout(() => {
      try {
        if (!win.isDestroyed()) win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      } catch {}
    }, 70).unref?.()
  } catch {}
}

// Bloqueo post-navegación razonable: la redirección ya pudo empezar en
// Chromium, pero no devolvemos HTML/cookies ni dejamos viva una ventana cuyo
// documento final es loopback/LAN o un esquema no-http. El DNS de Chromium es
// independiente del de Node, así que queda un TOCTOU residual documentado.
function armNavigationGuard(win, onBad) {
  const check = (navUrl) => {
    if (!navUrl || /^about:blank/i.test(navUrl)) return
    if (!/^https?:\/\//i.test(navUrl)) { onBad(); return }
    let host = ''
    try { host = new URL(navUrl).hostname } catch { onBad(); return }
    isPrivateHost(host).then((bad) => { if (bad) onBad() }).catch(() => onBad())
  }
  win.webContents.on('did-navigate', (_e, navUrl) => check(navUrl))
  win.webContents.on('did-navigate-in-page', (_e, navUrl) => check(navUrl))
  win.webContents.on('did-redirect-navigation', (_e, navUrl) => check(navUrl))
}

// Scrape oculto: carga la URL en la partición persistente de embeds, espera a
// que el challenge gestionado se resuelva y devuelve outerHTML + cookies/UA.
// Devuelve la misma forma que WebViewScraper.fetchHtml de Android. Las URLs
// no-http o DNS-privadas se rechazan (excepción) antes de crear la ventana.
async function scrape({ url, timeoutMs = 12000 } = {}) {
  const generation = closeAllGeneration
  const parsed = await validatePublicHttpUrl(url)
  if (!parsed) throw new Error('url http(s) pública requerida')
  if (generation !== closeAllGeneration) throw new Error('scrape cancelado')
  if (activeScrapes >= MAX_ACTIVE_SCRAPES) throw new Error('busy')
  const timeout = Math.min(Math.max(Number(timeoutMs) || 12000, 1000), MAX_SCRAPE_TIMEOUT_MS)
  activeScrapes++
  let win
  try {
    win = makeWindow({ visible: false, title: 'OctoStream — verificación web' })
  } catch (e) {
    activeScrapes--
    throw e
  }
  liveWindows.add(win)
  try {
    return await new Promise((resolvePromise) => {
      let done = false
      let finishing = false
      let pollTimer = null
      let hardTimer = null
      let deadline = Date.now() + timeout
      let grace = 0
      let lastHtml = ''
      let lastUrl = parsed.href
      let lastChallenge = false
      const tapState = { count: 0, lastAt: 0 }
      const finish = (result) => {
        if (done) return
        done = true
        clearTimeout(pollTimer)
        clearTimeout(hardTimer)
        try { if (!win.isDestroyed()) win.destroy() } catch {}
        resolvePromise(result)
      }
      const finishPayload = (html, challenged, finalUrl) => {
        if (done || finishing) return
        finishing = true
        ;(async () => {
          let cleanFinal = finalUrl || lastUrl || parsed.href
          // Nunca devolver cookies/HTML atribuidos a una navegación final
          // privada/no-http; si el guard asíncrono aún no cerró, falla cerrado.
          const finalParsed = await validatePublicHttpUrl(cleanFinal).catch(() => null)
          if (!finalParsed) {
            html = ''
            challenged = false
            cleanFinal = parsed.href
          }
          let cookies = ''
          let userAgent = CHROME_UA
          try { userAgent = win.webContents.getUserAgent() || CHROME_UA } catch {}
          // Solo las cookies aplicables a la URL final (como CookieManager.
          // getCookie(finalUrl) en Android): mezclar también las del origen
          // de la redirección filtraría cookies de un host a otro.
          try { cookies = await cookiesFor([cleanFinal]) } catch {}
          if (html && html.length > 1000 && !challenged) {
            rememberScrapedSession(cleanFinal, cookies, userAgent)
          }
          finish({
            html: html || '',
            finalUrl: cleanFinal,
            challenged: !!challenged,
            userAgent,
            cookies: cookies || '',
          })
        })().catch(() => finish({ html: '', finalUrl: parsed.href, challenged: false, userAgent: CHROME_UA, cookies: '' }))
      }
      // Token stale antes de loadURL: hasta que la nueva navegación hace
      // commit, document sigue siendo la página anterior (o about:blank tras
      // una sesión reutilizada); un poll temprano devolvía HTML viejo.
      const token = `__octoStale${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
      hardTimer = setTimeout(() => finishPayload(lastHtml, lastChallenge, lastUrl), timeout + 6500)
      hardTimer.unref?.()
      armNavigationGuard(win, () => finishPayload('', false, parsed.href))
      win.webContents.on('did-fail-load', (_e, errorCode, errorDesc, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return // -3 = abort por destroy()
        finishPayload('', false, validatedURL || parsed.href)
      })
      win.on('closed', () => finish({ html: '', finalUrl: parsed.href, challenged: false, userAgent: CHROME_UA, cookies: '' }))
      const poll = async () => {
        if (done || finishing) return
        if (win.isDestroyed() || win.webContents.isDestroyed()) {
          finish({ html: '', finalUrl: parsed.href, challenged: false, userAgent: CHROME_UA, cookies: '' })
          return
        }
        const snap = await execJs(win, scrapeSnapshotJs(token), 3000)
        if (done || finishing) return
        const html = typeof snap?.html === 'string' ? snap.html : ''
        const stale = !!snap?.stale
        const snapUrl = typeof snap?.url === 'string' && /^https?:\/\//i.test(snap.url) ? snap.url : lastUrl
        const challenge = !stale && looksLikeChallenge(html)
        if (!stale) {
          lastHtml = html
          lastUrl = snapUrl
          lastChallenge = challenge
        }
        if (challenge) tryTurnstileTap(win, tapState).catch(() => {})
        const enough = html.length > 1000 && !challenge && !stale
        const timeUp = Date.now() >= deadline
        if (enough || timeUp) {
          if (!enough && timeUp && grace < 2 && html.length === 0) {
            grace++
            deadline = Date.now() + 2000
          } else {
            finishPayload(stale ? '' : html, stale ? false : challenge, snapUrl)
            return
          }
        }
        pollTimer = setTimeout(poll, SCRAPE_POLL_MS)
        pollTimer.unref?.()
      }
      ;(async () => {
        await execJs(win, `try{window.${token}=1}catch(e){}`, 1000)
        win.loadURL(parsed.href).catch(() => finishPayload('', false, parsed.href))
        poll()
      })()
    })
  } finally {
    activeScrapes--
    liveWindows.delete(win)
    if (!win.isDestroyed()) try { win.destroy() } catch {}
  }
}

// Ventana visible EXCLUSIVA para login/verificación explícita del usuario
// (Cinubo y login-walls equivalentes). No es reproducción ni embed visible:
// el título queda fijado, la ventana es modal sobre la app y cualquier cierre
// resuelve authenticated:false. authExpr se evalúa cada ~1.2s.
async function openInteractiveInner({ url, authExpr = '', timeoutMs = 240000, initScript = '' } = {}, entry) {
  const generation = closeAllGeneration
  const parsed = await validatePublicHttpUrl(url)
  if (!parsed || entry.closeRequested || generation !== closeAllGeneration) return { authenticated: false }
  if (typeof authExpr !== 'string' || authExpr.length > MAX_AUTH_EXPR_CHARS) return { authenticated: false }
  if (typeof initScript !== 'string' || initScript.length > MAX_INIT_SCRIPT_CHARS) return { authenticated: false }
  const timeout = Math.min(Math.max(Number(timeoutMs) || 240000, 5000), MAX_INTERACTIVE_TIMEOUT_MS)
  const parent = (() => { try { return getMainWindow?.() } catch { return null } })()
  const title = 'Inicio de sesión / verificación — OctoStream'
  const win = makeWindow({
    visible: true,
    title,
    extraOptions: {
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      modal: !!(parent && !parent.isDestroyed()),
      center: true,
      minimizable: false,
      width: 1100,
      height: 760,
    },
  })
  entry.win = win
  if (entry.closeRequested) {
    try { win.destroy() } catch {}
    return { authenticated: false }
  }
  liveWindows.add(win)
  try {
    return await new Promise((resolvePromise) => {
      let done = false
      let initRan = false
      let pollTimer = null
      const finish = (authenticated) => {
        if (done) return
        done = true
        clearTimeout(pollTimer)
        clearTimeout(timeoutTimer)
        try { if (!win.isDestroyed()) win.destroy() } catch {}
        resolvePromise({ authenticated: !!authenticated })
      }
      const timeoutTimer = setTimeout(() => finish(false), timeout)
      timeoutTimer.unref?.()
      // Título fijo: la página del proveedor no debe convertir esta ventana en
      // algo que parezca reproducción/contenido. Siempre es login/verificación.
      win.webContents.on('page-title-updated', (event) => {
        event.preventDefault()
        try { win.setTitle(title) } catch {}
      })
      win.webContents.on('will-navigate', (event, navUrl) => {
        if (!/^https?:\/\//i.test(navUrl)) event.preventDefault()
      })
      armNavigationGuard(win, () => finish(false))
      win.webContents.on('did-finish-load', () => {
        // El BrowserWindow nace en about:blank y ese finish puede llegar tras
        // registrar el listener: no quemar initScript allí. Ejecutarlo una
        // sola vez en el primer documento http(s) real de la sesión.
        const current = (() => { try { return win.webContents.getURL() } catch { return '' } })()
        if (!initRan && initScript && /^https?:\/\//i.test(current)) {
          initRan = true
          execJs(win, initScript, 3000).catch(() => {})
        }
      })
      win.on('closed', () => finish(false))
      const pollAuth = async () => {
        if (done || !authExpr) return
        if (win.isDestroyed() || win.webContents.isDestroyed()) return finish(false)
        const js = `(function(){try{return (${authExpr})?'1':'0'}catch(e){return '0'}})()`
        const v = await execJs(win, js, 2500)
        if (done) return
        if (v === '1') return finish(true)
        pollTimer = setTimeout(pollAuth, INTERACTIVE_POLL_MS)
        pollTimer.unref?.()
      }
      win.loadURL(parsed.href).catch(() => finish(false))
      pollTimer = setTimeout(pollAuth, INTERACTIVE_POLL_MS)
      pollTimer.unref?.()
    })
  } finally {
    liveWindows.delete(win)
    if (!win.isDestroyed()) try { win.destroy() } catch {}
  }
}

function openInteractive(arg = {}) {
  if (interactiveEntry) return interactiveEntry.promise
  const entry = { win: null, closeRequested: false, promise: null }
  entry.promise = openInteractiveInner(arg, entry)
  interactiveEntry = entry
  const clearEntry = () => {
    if (interactiveEntry === entry) interactiveEntry = null
  }
  // then(clear,clear) en vez de finally(): no crea una promesa derivada
  // rechazada sin consumidor si BrowserWindow/DNS fallan antes de resolver.
  entry.promise.then(clearEntry, clearEntry)
  return entry.promise
}

function closeInteractive() {
  const entry = interactiveEntry
  if (!entry) return { closed: false }
  entry.closeRequested = true
  try { if (entry.win && !entry.win.isDestroyed()) entry.win.destroy() } catch {}
  return { closed: true }
}

// Resolución headless: devuelve {status:'resolved', url, referer,
// requestHeaders, cookies, streamType} | {status:'timeout'|'failed'}.
async function resolve({ url, referer = '', timeout = 20000, waitUntil = 0 } = {}) {
  const parsed = await validatePublicHttpUrl(url)
  if (!parsed) return { status: 'failed', message: 'invalid url' }
  let safeReferer = ''
  if (referer) {
    const parsedReferer = await validatePublicHttpUrl(referer)
    if (!parsedReferer) return { status: 'failed', message: 'invalid referer' }
    safeReferer = parsedReferer.href
  }
  const safeUrl = parsed.href
  // Cap de ventanas vivas — llamadas en bucle agotaban memoria/handles.
  if (liveWindows.size >= 8) return { status: 'failed', message: 'demasiadas ventanas' }
  const deadline = Math.min(
    Math.max(timeout || 20000, waitUntil > Date.now() ? waitUntil - Date.now() : 0),
    MAX_WAIT_MS)
  const win = makeWindow({ visible: false })
  liveWindows.add(win)
  const id = ++requestSeq
  try {
    return await new Promise((resolvePromise) => {
      let done = false
      let autoplayTimer = null
      const finish = (result) => {
        if (done) return
        done = true
        clearInterval(autoplayTimer)
        clearTimeout(timer)
        unwatchWindow(win)
        try { win.destroy() } catch {}
        resolvePromise(result)
      }
      const timer = setTimeout(() => finish({ status: 'timeout' }), deadline)
      const onMedia = async (mediaUrl) => {
        // Un iframe/ads no debe convertir el resolver en un proxy de lectura
        // de loopback/LAN. Se ignora ese candidato y se sigue esperando uno público.
        try {
          if (await isPrivateHost(new URL(mediaUrl).hostname)) return
        } catch { return }
        // onBeforeRequest corre antes que onBeforeSendHeaders: deferir un
        // tick para que los headers de ESTA petición ya estén capturados.
        await new Promise(r => setTimeout(r, 0))
        const headers = sentHeaders.get(win.webContents.id + '\n' + mediaUrl) || {}
        const cookies = await cookiesFor([mediaUrl])
        finish({
          status: 'resolved',
          url: mediaUrl,
          referer: safeUrl,
          requestHeaders: headers,
          cookies,
          streamType: streamTypeFor(mediaUrl),
        })
      }
      watchWindow(win,
        (u) => { onMedia(u).catch(() => finish({ status: 'failed', message: 'media validation failed' })) },
        (u) => finish({ status: 'torrent', url: u, referer: safeUrl }))
      armNavigationGuard(win, () => finish({ status: 'failed', message: 'navigation blocked' }))
      win.webContents.on('did-finish-load', () => {
        win.webContents.executeJavaScript(AUTOPLAY_JS).catch(() => {})
      })
      win.on('closed', () => finish({ status: 'closed' }))
      // Autoplay periódico: el botón puede aparecer tras anuncios/cuenta atrás.
      autoplayTimer = setInterval(() => {
        if (!win.isDestroyed()) win.webContents.executeJavaScript(AUTOPLAY_JS).catch(() => {})
      }, 2500)
      console.log('[Embed] resolve #' + id + ':', (() => { try { return new URL(safeUrl).host } catch { return '?' } })())
      win.loadURL(safeUrl, safeReferer ? { httpReferrer: safeReferer } : {}).catch((e) => {
        finish({ status: 'failed', message: String(e?.message || e) })
      })
    })
  } finally {
    unwatchWindow(win)
    liveWindows.delete(win)
    if (!win.isDestroyed()) try { win.destroy() } catch {}
  }
}

// Relay de origen: ventana oculta en el documento del embed; /embed-relay
// sirve las peticiones con la sesión del embed (cookies + TLS Chromium +
// mismos headers que usó la página). Devuelve la URL loopback a reproducir.
async function relay({ url, referer = '', mode = 'live', waitUntil = 0 } = {}) {
  const parsedTarget = await validatePublicHttpUrl(url)
  if (!parsedTarget) return { status: 'failed', message: 'invalid url' }
  let parsedDoc = parsedTarget
  if (referer) {
    parsedDoc = await validatePublicHttpUrl(referer)
    if (!parsedDoc) return { status: 'failed', message: 'invalid referer' }
  }
  const target = parsedTarget.href
  const doc = parsedDoc.href
  if (relaySessions.size >= 8) return { status: 'failed', message: 'demasiados relays' }
  const ses = embedSes()
  const win = makeWindow({ visible: false })
  const id = `r${++relaySeq}`
  const entry = { win, ses, url: target, referer: doc, headers: null, mode, createdAt: Date.now(), ttlMs: 0 }
  if (waitUntil > Date.now()) entry.ttlMs = Math.min(waitUntil - Date.now() + 5 * 60 * 1000, MAX_WAIT_MS)
  // Los headers exactos que la página usa para el propio medio (Referer,
  // Origin, UA) son los que replicamos en cada fetch del relay.
  watchWindow(win, (mediaUrl) => {
    // Deferir: los headers de esta request llegan en onBeforeSendHeaders.
    setTimeout(() => {
      const h = sentHeaders.get(win.webContents.id + '\n' + mediaUrl)
      if (h && !entry.headers) entry.headers = pickRelayHeaders(h)
    }, 0)
  })
  relaySessions.set(id, entry)
  armNavigationGuard(win, () => stopRelay(id))
  const cleanup = () => stopRelay(id)
  win.on('closed', cleanup)
  try {
    await Promise.race([
      win.loadURL(doc),
      new Promise((r) => setTimeout(r, 10000)),
    ])
  } catch { /* doc colgado/WAF: la sesión ya tiene cookies parciales */ }
  // Carrera: si durante el load llegó closeAll()/stopRelay o la ventana
  // murió, la entry ya no existe — devolver 'playing' con una URL muerta
  // dejaba a mpv en errores 404 sin fallback.
  if (!relaySessions.has(id) || win.isDestroyed()) return { status: 'failed', message: 'relay cerrado durante carga' }
  // Autoplay como en resolve()/play(): sin él la página no pedía el medio
  // por red y entry.headers quedaba null → relay con headers sintéticos
  // que los CDNs ligados a sesión rechazan (403 opaco).
  win.webContents.executeJavaScript(AUTOPLAY_JS).catch(() => {})
  const autoplayTimer = setInterval(() => {
    if (win.isDestroyed()) { clearInterval(autoplayTimer); return }
    win.webContents.executeJavaScript(AUTOPLAY_JS).catch(() => {})
  }, 3000)
  win.on('closed', () => clearInterval(autoplayTimer))
  // TTL por defecto: 3 h desde la última petición servida (se renueva en
  // cada fetch). El VOD necesita tanto como el live: una pausa larga de
  // mpv no genera tráfico y con 45 min el relay expiraba en pausa → 410
  // eterno al reanudar, sin path de recuperación.
  entry.ttlMs = entry.ttlMs || (3 * 60 * 60 * 1000)
  entry.expiresAt = Date.now() + entry.ttlMs
  const base = getProxyBase()
  const token = getProxyToken()
  const relayUrl = `${base}/embed-relay?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}&u=${encodeURIComponent(target)}`
  console.log('[Embed] relay', id, '→', (() => { try { return new URL(target).host } catch { return '?' } })())
  return { status: 'playing', id, url: relayUrl }
}

// Headers que el CDN del medio exige: se copian de la petición real que hizo
// la página, restringidos a los seguros de replay.
function pickRelayHeaders(requestHeaders) {
  const out = {}
  for (const [k, v] of Object.entries(requestHeaders || {})) {
    if (/^(referer|origin|user-agent|accept|accept-language|sec-[a-z-]+)$/i.test(k) && typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

function stopRelay(id) {
  const entry = relaySessions.get(id)
  if (!entry) return { stopped: false }
  relaySessions.delete(id)
  unwatchWindow(entry.win)
  try { if (!entry.win.isDestroyed()) entry.win.destroy() } catch {}
  console.log('[Embed] relay', id, 'stopped')
  return { stopped: true }
}

function closeAll() {
  closeAllGeneration++
  for (const id of [...relaySessions.keys()]) stopRelay(id)
  for (const win of liveWindows) {
    unwatchWindow(win)
    try { if (!win.isDestroyed()) win.destroy() } catch {}
  }
  liveWindows.clear()
  return { closed: true }
}

// Sirve GET /embed-relay?id=&u= — fetch con la sesión del embed y reescritura
// de playlists para que segmentos/subplaylists/claves sigan por el relay.
// req es la petición entrante del player: su Range se reenvía al CDN (el
// Range original de la página se excluye en pickRelayHeaders — los offsets
// del player no coinciden con los de la página).
async function handleRelayRequest(parsed, req, res) {
  const id = parsed.searchParams.get('id')
  const u = parsed.searchParams.get('u')
  const entry = id && relaySessions.get(id)
  const target = u && /^https?:\/\//i.test(u) ? u : null
  if (!entry || !target || entry.win.isDestroyed()) {
    res.writeHead(entry ? 410 : 404)
    res.end(entry ? 'Relay closed' : 'Unknown relay')
    return
  }
  entry.expiresAt = Date.now() + entry.ttlMs // renueva el TTL por actividad
  const headers = { ...(entry.headers || {}) }
  if (!headers['Referer'] && !headers['referer']) {
    try {
      const ref = new URL(entry.referer)
      headers['Referer'] = entry.referer
      headers['Origin'] = ref.origin
    } catch {}
  }
  if (!headers['User-Agent'] && !headers['user-agent']) headers['User-Agent'] = CHROME_UA
  // Range del player (mpv/ExoPlayer) — sin él el mp4 progresivo bajaba el
  // archivo entero por cada seek.
  const range = req?.headers?.range
  if (range && /^bytes=\d*-\d*$/i.test(range)) headers['Range'] = range
  let resp
  try {
    resp = await fetchRelayChecked(entry.ses, target, headers)
  } catch (e) {
    res.writeHead(502)
    res.end('Relay fetch failed: ' + String(e?.message || e))
    return
  }
  const ct = String(resp.headers.get('content-type') || '')
  const isPlaylist = /mpegurl|vnd\.apple|dash\+xml/i.test(ct) || /\.m3u8|\.mpd([?/#]|$)/i.test(target)
  if (isPlaylist) {
    let text = ''
    try {
      const buf = Buffer.from(await resp.arrayBuffer())
      if (buf.length > MAX_PLAYLIST_BYTES) {
        res.writeHead(413)
        res.end('Playlist too large')
        return
      }
      text = buf.toString('utf8')
    } catch (e) {
      res.writeHead(502)
      res.end('Playlist read failed')
      return
    }
    const base = getProxyBase()
    const token = getProxyToken()
    const wrap = (uri) => {
      try {
        const abs = new URL(uri, target).href
        return `${base}/embed-relay?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}&u=${encodeURIComponent(abs)}`
      } catch { return uri }
    }
    const rewritten = text.split('\n').map((line) => {
      const t = line.trim()
      if (!t) return line
      if (t.startsWith('#')) {
        // URI="..." en #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA.
        return line.replace(/URI="([^"]+)"/g, (m, uri) => `URI="${wrap(uri)}"`)
      }
      return wrap(t)
    }).join('\n')
    const isDash = /\.mpd([?/#]|$)/i.test(target) || /dash\+xml/i.test(ct)
    res.writeHead(resp.status, {
      'Content-Type': isDash ? 'application/dash+xml' : 'application/vnd.apple.mpegurl',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    })
    res.end(rewritten)
    return
  }
  const outHeaders = {
    'Content-Type': ct || 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  }
  const cl = resp.headers.get('content-length')
  if (cl) outHeaders['Content-Length'] = cl
  const cr = resp.headers.get('content-range')
  if (cr) outHeaders['Content-Range'] = cr
  res.writeHead(resp.status, outHeaders)
  if (!resp.body) { res.end(); return }
  Readable.fromWeb(resp.body).pipe(res)
}

// GC periódico de relays expirados (TTL renovado por actividad).
setInterval(() => {
  const now = Date.now()
  for (const [id, entry] of relaySessions) {
    if (entry.expiresAt && now > entry.expiresAt) stopRelay(id)
  }
}, 60 * 1000).unref?.()

module.exports = {
  init,
  resolve,
  relay,
  stopRelay,
  closeAll,
  handleRelayRequest,
  applySessionRouting,
  scrape,
  openInteractive,
  closeInteractive,
  sessionHeadersForUrl,
  // Exportadas para tests unitarios ligeros (sin BrowserWindow real).
  _test: { looksLikeChallenge, validatePublicHttpUrl, rememberScrapedSession, sessionHeadersForUrl },
}
