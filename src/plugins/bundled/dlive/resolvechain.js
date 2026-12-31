// Cadena de extracción multi-player para DLive/DLHD — port a JS del resolver
// de la comunidad (github.com/Lunatic16/daddylive-stream-resolver, TS).
//
// Por qué: el player clásico (dembed/premiumtv) quedó detrás de Cloudflare
// Turnstile y el minteo /api/playlist-token responde 403 siempre. Pero cada
// canal expone 7 rutas de player — /{stream,cast,watch,plus,casting,player,
// hub}/stream-N.php — y solo la familia dembed exige Turnstile. Las demás
// publican el stream cifrado con esquemas reversibles en JS puro:
//
//   tiestep     window._econfig base64 troceado/reordenado      → m3u8
//   epiembeds   arrays XOR  var _grNN=[..],_mz=a,_mz=b          → m3u8
//   hub         ENCRYPTED_CONFIG AES-CBC (cipher/key/iv)        → webm
//   livelive24  <source src="…/webm/…"> en claro                → webm
//   wideiptv    streamUrl: "…" (escapada)                       → m3u8
//   cdnlivetv   chunks base64 concatenados con decoder local    → m3u8
//   ignite      player.load({source: fn()}) array+span          → m3u8
//   daddy3      atob('…m3u8…') o regex /three/secure/           → m3u8
//   matchora    PP/CH → GET {host}/api/play/{ch}?pp=…           → m3u8 (async)
//   ehgembxe    ticketUrl → binario XOR por ticket              → m3u8 (async)
//
// Además la cadena no es plana: el iframe inicial puede llevar a otros
// iframes anidados (waterera.net en la ruta cast) o transiciones scripteadas
// (wikisport fid → igniteandship wiki.php, blogger zdec base64). Se sigue la
// cadena hasta 6 niveles como hace el resolver.

import { httpGetTextRedirectChecked, httpGetBlobWithHeadersRedirectChecked, shortSignal } from '../../../utils/httpClient.js'
import { isFetchableUrl } from '../../netguard.js'

// Pool de red del plugin: una tarjeta puede lanzar varias carreras de
// player ×6 rutas y sin backpressure se abrían ~90 fetches simultáneos por
// WARP/ISP. 12 concurrentes bastan para paralelizar sin ahogar el túnel.
const DLIVE_FETCH_CAP = 12
let dliveFetchActive = 0
const dliveFetchQueue = []

const abortLike = (signal) => {
  const err = signal?.reason instanceof Error ? signal.reason : new Error('aborted')
  if (err.name !== 'AbortError') err.name = 'AbortError'
  return err
}

function pumpDliveFetchQueue() {
  while (dliveFetchActive < DLIVE_FETCH_CAP && dliveFetchQueue.length) {
    const entry = dliveFetchQueue.shift()
    if (entry.signal?.aborted) { entry.reject(abortLike(entry.signal)); continue }
    dliveFetchActive++
    entry.cleanup()
    entry.resolve()
  }
}

function acquireDliveFetchSlot(signal) {
  if (signal?.aborted) return Promise.reject(abortLike(signal))
  if (dliveFetchActive < DLIVE_FETCH_CAP && !dliveFetchQueue.length) {
    dliveFetchActive++
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const entry = {
      signal,
      resolve: null,
      reject: null,
      cleanup: null,
    }
    const onAbort = () => {
      const idx = dliveFetchQueue.indexOf(entry)
      if (idx >= 0) dliveFetchQueue.splice(idx, 1)
      entry.cleanup()
      reject(abortLike(signal))
    }
    entry.cleanup = () => signal?.removeEventListener('abort', onAbort)
    entry.resolve = () => { entry.cleanup(); resolve() }
    entry.reject = (err) => { entry.cleanup(); reject(err) }
    dliveFetchQueue.push(entry)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function releaseDliveFetchSlot() {
  dliveFetchActive = Math.max(0, dliveFetchActive - 1)
  pumpDliveFetchQueue()
}

async function withDliveFetchSlot(signal, fn) {
  await acquireDliveFetchSlot(signal)
  try { return await fn() } finally { releaseDliveFetchSlot() }
}

export function dliveGetTextRedirectChecked(url, headers, signal, validateUrl, maxRedirects = 5) {
  return withDliveFetchSlot(signal, () =>
    httpGetTextRedirectChecked(url, headers, signal, validateUrl, maxRedirects))
}

export function dliveGetBlobWithHeadersRedirectChecked(url, headers, signal, validateUrl, maxRedirects = 5) {
  return withDliveFetchSlot(signal, () =>
    httpGetBlobWithHeadersRedirectChecked(url, headers, signal, validateUrl, maxRedirects))
}

// UA de navegador desktop real — las páginas de player sirven markup distinto
// (o rechazan) según UA; el resolver usa exactamente este.
export const RESOLVER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 'watch' queda fuera: embebe exactamente el mismo dembed que 'stream' —
// serían dos cadenas idénticas compitiendo por lo mismo. 'stream' se mantiene
// solo como fuente del fallback dembed-via-relay.
const SERVER_ROUTES = ['cast', 'plus', 'casting', 'player', 'hub', 'stream']
// Cuando el caller ya está resolviendo la cadena dembed aparte, recorrer la
// ruta 'stream' aquí repite exactamente los mismos fetches y quema presupuesto.
export const NON_DEMBED_SERVER_ROUTES = SERVER_ROUTES.filter((s) => s !== 'stream')

function b64decode(b64) {
  try { return atob(b64) } catch { return '' }
}
function b64decodeBinary(b64) {
  // string binaria (charCode = byte) como el Buffer 'binary' de node
  try { return atob(b64) } catch { return '' }
}

// ─── Extracción del iframe en la página del player ──────────────────────────

// Parser ligero de tags iframe. Los players cambian el orden de id/src/class
// y alternan comillas simples/dobles; una regex con orden fijo dejaba de
// extraer el embed o, peor, casaba cualquier iframe como si fuera thatframe.
function parseIframes(html) {
  const out = []
  for (const tm of String(html || '').matchAll(/<iframe\b[^>]*>/gi)) {
    const attrs = {}
    for (const am of tm[0].matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/g)) {
      let v = am[2]
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      attrs[am[1].toLowerCase()] = v.replace(/&amp;/g, '&').trim()
    }
    out.push(attrs)
  }
  return out
}

export function extractIframeSrcById(html, id) {
  const wanted = String(id || '')
  if (!wanted) return null
  return parseIframes(html).find((f) => f.id === wanted)?.src || null
}

export function extractEmbedUrl(html) {
  const frames = parseIframes(html)
  const thatframe = frames.find((f) => f.id === 'thatframe')?.src
  if (thatframe) return thatframe
  const videos = frames.filter((f) => f.src && /video/i.test(f.class || ''))
  return videos.length ? videos[videos.length - 1].src : null
}

export function extractInnerFrameUrl(html, baseUrl) {
  const src = parseIframes(html)[0]?.src
  if (!src || /'|window\.|javascript:|about:|data:/i.test(src)) return null
  try {
    // La página del player es contenido hostil: el siguiente salto debe ser
    // una URL pública http(s) — sin el gate un iframe podía apuntar a
    // loopback/LAN y CapacitorHttp lo fetchearía sin CORS (SSRF).
    return isFetchableUrl(new URL(src, baseUrl).href) ? new URL(src, baseUrl).href : null
  } catch { return null }
}

// ─── Transiciones scripteadas ────────────────────────────────────────────────

function extractWikiSportLiveId(html) {
  return html.match(/fid\s*=\s*["']([^"']+)["']/)?.[1] ?? null
}
function buildWikiPhpUrl(liveId) {
  return `https://igniteandship.com/wiki.php?player=desktop&live=${encodeURIComponent(liveId)}`
}

function extractBloggerZdecUrl(html) {
  const zdec = html.match(/zdec\s*=\s*"([^"]+)"/)?.[1]
  if (!zdec) return null
  const script = b64decode(zdec)
  const inner = script.match(/atob\('([^']+)'\)/)?.[1]
  if (!inner) return null
  const url = b64decode(inner).trim()
  return isFetchableUrl(url) ? url : null
}

function nextScriptedUrl(html, pageUrl) {
  if (pageUrl.includes('wikisport.info')) {
    const liveId = extractWikiSportLiveId(html)
    if (liveId) return buildWikiPhpUrl(liveId)
  }
  if (pageUrl.includes('blogspot.com')) {
    const target = extractBloggerZdecUrl(html)
    if (target) return target
  }
  return null
}

// ─── Crypto: econfig (tiestep) ───────────────────────────────────────────────

const ECONFIG_ORDER = [2, 0, 3, 1]

export function decryptEconfig(b64) {
  if (!b64) return null
  const raw = b64decodeBinary(b64)
  if (!raw) return null
  const chunkSize = Math.ceil(raw.length / 4)
  const chunks = []
  for (let i = 0, off = 0; i < 4; i++, off += chunkSize) {
    chunks.push(raw.slice(off, off + chunkSize))
  }
  const reordered = []
  for (let i = 0; i < ECONFIG_ORDER.length; i++) {
    const piece = chunks[i].slice(0, 3) + chunks[i].slice(4)
    reordered[ECONFIG_ORDER[i]] = b64decodeBinary(piece)
  }
  try {
    const json = b64decode(reordered.join(''))
    const config = JSON.parse(json)
    if (!config.stream_url && !config.stream_url_nop2p) return null
    return config
  } catch { return null }
}

function econfigPlayableUrl(config) {
  if (config.p2p === false || config.url_nop2p) {
    return config.stream_url_nop2p || config.stream_url
  }
  return config.stream_url || config.stream_url_nop2p || ''
}

// ─── Crypto: AES-CBC (hub) — WebCrypto, disponible en WebView/Electron/web ──

async function aesCbcDecryptB64(cipherB64, keyB64, ivB64) {
  const bin = (b) => Uint8Array.from(b64decodeBinary(b), (c) => c.charCodeAt(0))
  const key = bin(keyB64)
  const iv = bin(ivB64)
  const data = bin(cipherB64)
  if (!key.length || !iv.length || !data.length) return ''
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return ''
  try {
    const ck = await subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['decrypt'])
    const plain = await subtle.decrypt({ name: 'AES-CBC', iv }, ck, data)
    return new TextDecoder().decode(plain)
  } catch { return '' }
}

// ─── Extractores por familia ─────────────────────────────────────────────────

function extractTiestepM3u8(html) {
  const b64 = html.match(/window\._econfig\s*=\s*'([^']+)'/)?.[1]
  if (!b64) return null
  const config = decryptEconfig(b64)
  if (!config) return null
  const url = econfigPlayableUrl(config)
  return url.includes('.m3u8') ? { url, family: 'tiestep' } : null
}

function decodeXorArray(nums, xor, sub) {
  return nums.map((n) => String.fromCharCode(((n ^ xor) - sub + 256) & 255)).join('')
}

function deobfuscateXorScript(html) {
  const epi = html.match(/var\s+_gr\w+=\[([0-9,\s]+)\],_mz\d+=(\d+),_mz\d+=(\d+)/)
  if (epi) {
    return decodeXorArray(epi[1].split(',').map((n) => Number(n.trim())), Number(epi[2]), Number(epi[3]))
  }
  const plus = html.match(/var\s+_\w+=\[([0-9,\s]+)\],_\w+=(\d+),_\w+=(\d+)/)
  if (!plus) return null
  return decodeXorArray(plus[1].split(',').map((n) => Number(n.trim())), Number(plus[2]), Number(plus[3]))
}

function m3u8FromText(source) {
  const signed = source.match(/SIGNED_URL\s*=\s*"([^"]+\.m3u8[^"]*)"/)?.[1]
  if (signed) return signed
  const fromVar = source.match(/url\s*=\s*"([^"]+\.m3u8[^"]*)"/)?.[1]
  if (fromVar) return fromVar
  return source.match(/https:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/)?.[0] ?? null
}

function extractEpiembedsM3u8(html) {
  const url = m3u8FromText(deobfuscateXorScript(html) ?? html)
  return url ? { url, family: 'epiembeds' } : null
}

async function extractHubConfig(html) {
  const m = html.match(/const ENCRYPTED_CONFIG = \{[\s\S]*?cipher:\s*'([^']+)'[\s\S]*?key:\s*'([^']+)'[\s\S]*?iv:\s*'([^']+)'/)
  if (!m) return null
  const json = await aesCbcDecryptB64(m[1], m[2], m[3])
  if (!json) return null
  try {
    const config = JSON.parse(json)
    if (!config.baseUrl || !config.streamId) return null
    let url = null
    if (config.initialVideoUrl) url = config.initialVideoUrl
    else if (config.initialToken && config.initialCode) {
      url = `${config.baseUrl}/${config.initialToken}/${config.initialCode}/${config.streamId}/webm/`
    }
    return url ? { url, family: 'hub', mime: 'video/webm' } : null
  } catch { return null }
}

function extractLivelive24(html) {
  const url = html.match(/<source[^>]+src="(https:\/\/[^"]+\/webm\/[^"]*)"/i)?.[1]
  return url ? { url, family: 'livelive24', mime: 'video/webm' } : null
}

function extractWideiptvM3u8(html) {
  const raw = html.match(/streamUrl:\s*"((?:\\\/|[^"])+)"/)?.[1]
  if (!raw) return null
  const url = raw.replace(/\\\//g, '/')
  return url.includes('.m3u8') && isFetchableUrl(url) ? { url, family: 'wideiptv' } : null
}

function decodeChunkB64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  return b64decode(padded)
}

function extractCdnLiveTvM3u8(html) {
  const decoder = html.match(/function (\w+)\(s\)\{[^}]*atob/)?.[1]
  if (!decoder) return null
  const assign = html.match(
    new RegExp(`var (\\w+)=((?:${decoder}\\(\\w+\\)\\+?)+);\\s*var _p2pMode`),
  )
  if (!assign) return null
  const vars = new Map()
  for (const m of html.matchAll(/var (\w+)='([A-Za-z0-9+/=_-]+)'/g)) {
    vars.set(m[1], m[2])
  }
  const url = [...assign[2].matchAll(new RegExp(`${decoder}\\((\\w+)\\)`, 'g'))]
    .map((part) => decodeChunkB64Url(vars.get(part[1]) ?? ''))
    .join('')
  return url.includes('.m3u8') ? { url, family: 'cdnlivetv' } : null
}

function extractIgniteShipM3u8(html) {
  const fn = html.match(/player\.load\(\{source:\s*(\w+)\(\)/)?.[1]
  if (!fn) return null
  const body = html.match(new RegExp(`function ${fn}\\(\\)\\s*\\{([\\s\\S]*?)\\n\\s*\\}`))?.[1]
  if (!body) return null
  const chars = body.match(/return\(\[([^\]]+)\]/)?.[1]
  if (!chars) return null
  const base = [...chars.matchAll(/"([^"]*)"/g)].map((p) => p[1]).join('')
  const spanId = body.match(/getElementById\("([^"]+)"\)/)?.[1]
  const span = spanId
    ? html.match(new RegExp(`id=["']${spanId}["'][^>]*>([^<]*)`))?.[1] ?? ''
    : ''
  const url = (base + span).replace(/\\\//g, '/')
  return url.startsWith('http') && url.includes('.m3u8') ? { url, family: 'ignite' } : null
}

function extractDaddy3M3u8(html) {
  const b64 = html.match(/atob\('([^']+)'\)/)?.[1]
  if (b64) {
    const url = b64decode(b64)
    if (url.startsWith('http') && url.includes('.m3u8')) return { url, family: 'daddy3' }
  }
  const direct = html.match(/https:\/\/[^"'`\s]+\/three\/secure\/[0-9a-f]{32}\/\d+\/premium\d+\/index\.m3u8/)?.[0]
  return direct ? { url: direct, family: 'daddy3' } : null
}

function extractDembed(html) {
  const url = html.match(/const\s+SRC\s*=\s*"(https?:\/\/[^"\s]+\.m3u8)"/)?.[1]
  const edge = html.match(/const\s+EDGE\s*=\s*"(https?:\/\/[^"\s]+)"/)?.[1]
  const slug = html.match(/const\s+CHANNEL\s*=\s*"([^"\s]+)"/)?.[1]
  if (!url || !edge || !slug || !isFetchableUrl(url) || !isFetchableUrl(edge)) return null
  try {
    if (new URL(url).hostname !== new URL(edge).hostname) return null
  } catch { return null }
  return { url, family: 'dembed', edge, slug }
}

// ─── Extractores async (piden red) ───────────────────────────────────────────

async function extractMatchoraPlayable(html, embedUrl, signal) {
  const pp = html.match(/PP\s*=\s*"([^"]+)"/)?.[1]
  if (!pp) return null
  const ch = html.match(/CH\s*=\s*"([^"]+)"/)?.[1] ?? embedUrl.match(/\/channel\/([^/?]+)/)?.[1]
  if (!ch) return null
  for (const host of ['https://matchora.to', 'https://matchora.pro']) {
    try {
      const res = await dliveGetTextRedirectChecked(
        `${host}/api/play/${encodeURIComponent(ch)}?pp=${encodeURIComponent(pp)}`,
        { 'User-Agent': RESOLVER_UA, Referer: embedUrl, Origin: host },
        shortSignal(signal, 6000),
        isFetchableUrl,
        3,
      )
      const data = JSON.parse(res.data)
      if (data?.ready && data?.url && isFetchableUrl(data.url)) return { url: data.url, family: 'matchora' }
    } catch { /* siguiente host */ }
  }
  return null
}

async function extractEhgembxePlayable(html, embedUrl, signal) {
  const isEhg = /ehgembxe\.cfd|tims-\d+\.sytes\.net/i.test(embedUrl) ||
    (html.includes('tims-') && /var\s+\w+=\[\d+,\d+/i.test(html))
  if (!isEhg) return null
  let decoded = null
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const s = m[1]
    const arrMatch = s.match(/var\s+(\w+)=\[([0-9,]+)\]/)
    const keysMatch = s.match(/,\s*\w+=(\d+),\s*\w+=(\d+),/)
    if (arrMatch && keysMatch) {
      const nums = arrMatch[2].split(',').map(Number)
      if (nums.length > 500) {
        decoded = nums.map((n) => String.fromCharCode(((n ^ Number(keysMatch[1])) - Number(keysMatch[2]) + 256) % 256)).join('')
        break
      }
    }
  }
  if (!decoded) return null
  const ticketUrl = decoded.match(/"ticketUrl"\s*:\s*"([^"]+)"/)?.[1]
  if (!ticketUrl || !isFetchableUrl(ticketUrl)) return null
  try {
    const { data } = await dliveGetBlobWithHeadersRedirectChecked(ticketUrl,
      { 'User-Agent': RESOLVER_UA, Referer: embedUrl || 'https://ehgembxe.cfd/' },
      shortSignal(signal, 6000), isFetchableUrl, 3)
    // CapacitorHttp devuelve el blob como base64; en web/Electron es un Blob.
    let b
    if (typeof data === 'string') {
      const bin = atob(data)
      b = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i)
    } else {
      b = new Uint8Array(await data.arrayBuffer())
    }
    if (b.length < 2) return null
    const tk = ticketUrl.substring(ticketUrl.lastIndexOf('/') + 1)
    const seed = b[0]
    let streamUrl = ''
    for (let i = 1; i < b.length; i++) {
      streamUrl += String.fromCharCode(b[i] ^ tk.charCodeAt((i - 1) % tk.length) ^ ((seed + i - 1) & 255))
    }
    if (!isFetchableUrl(streamUrl)) return null
    return { url: streamUrl, family: 'ehgembxe' }
  } catch { return null }
}

// ─── Detección y extracción ──────────────────────────────────────────────────

const MAY_PLAYABLE_RE =
  /#EXTM3U|SIGNED_URL|ENCRYPTED_CONFIG|window\._econfig|streamUrl:|var _\w+=\[|var\s+_gr\w+=\[|function \w+\(s\)\{[^}]*atob|<source[^>]+\/webm\/|player\.load\(\{source:|https:\/\/[^"'`\s]+\.m3u8|\/premium\d+\/index\.m3u8|api\/playlist-token\?slug=|matchora|PP\s*=\s*"|tims-\d+\.sytes\.net|ehgembxe/

export function htmlMayContainPlayable(html) {
  return MAY_PLAYABLE_RE.test(html)
}

export async function extractPlayableFromHtml(html, embedUrl, signal) {
  // Sync primero, en el orden del resolver
  const sync = extractDembed(html)
    || extractTiestepM3u8(html)
    || extractEpiembedsM3u8(html)
    || extractLivelive24(html)
    || extractWideiptvM3u8(html)
    || extractCdnLiveTvM3u8(html)
    || extractIgniteShipM3u8(html)
    || extractDaddy3M3u8(html)
  if (sync) return sync
  const hub = await extractHubConfig(html)
  if (hub) return hub
  // Async: los que piden red. Son familias mutuamente excluyentes en la
  // práctica y ambos salen en O(1) si su firma no está en el HTML; se corren
  // en paralelo (cada petición sigue capada a 6s), pero la preferencia sigue
  // siendo matchora > ehgembxe: un ticket ehgembxe rápido no puede adelantar
  // a una respuesta matchora válida que llegue un poco después.
  const ctl = new AbortController()
  const abortJobs = () => ctl.abort(signal?.reason || new Error('aborted'))
  if (signal?.aborted) abortJobs()
  else signal?.addEventListener('abort', abortJobs, { once: true })
  try {
    const [matchora, ehgembxe] = await Promise.all([
      extractMatchoraPlayable(html, embedUrl, ctl.signal).catch(() => null),
      extractEhgembxePlayable(html, embedUrl, ctl.signal).catch(() => null),
    ])
    return matchora || ehgembxe || null
  } finally {
    signal?.removeEventListener('abort', abortJobs)
    if (!ctl.signal.aborted) ctl.abort()
  }
}

// ─── Chain follower: iframes anidados + transiciones scripteadas ─────────────

// Devuelve `{ data, finalUrl }`: el documento puede venir tras una cadena de
// 30x y los iframes relativos/Referer siguientes deben anclarse a la URL
// final, no a la primera. El helper valida cada hop con isFetchableUrl antes
// de pedirlo; en Android CapacitorHttp se usa con disableRedirects.
async function fetchWithReferer(url, referer, signal, timeoutMs = 7000) {
  const headers = { 'User-Agent': RESOLVER_UA, Accept: 'text/html,application/xhtml+xml' }
  if (referer) headers.Referer = referer
  return dliveGetTextRedirectChecked(url, headers, shortSignal(signal, timeoutMs), isFetchableUrl, 5)
}

export async function fetchEmbedHtmlChain(embedUrl, firstHtml, signal, firstFinalUrl = embedUrl) {
  let html = firstHtml
  let referer = firstFinalUrl
  for (let depth = 0; depth < 6; depth++) {
    if (signal?.aborted) throw new Error('aborted')
    if (htmlMayContainPlayable(html)) return { html, referer }
    const frame = extractInnerFrameUrl(html, referer)
    if (frame) {
      // Iframe auto-referente: consumiría los 6 niveles re-fetcheando lo mismo.
      if (frame === referer) break
      const page = await fetchWithReferer(frame, referer, signal)
      if (!page.data) return { html: '', referer }
      html = page.data
      referer = page.finalUrl || frame
      continue
    }
    const scripted = nextScriptedUrl(html, referer)
    if (!scripted || scripted === referer) break
    const page = await fetchWithReferer(scripted, referer, signal)
    if (!page.data) return { html: '', referer }
    html = page.data
    referer = page.finalUrl || scripted
  }
  return { html, referer }
}

// ─── Resolución por canal y ruta de servidor ─────────────────────────────────

export function playerPageUrl(base, server, channelId) {
  return `${base}/${server}/stream-${channelId}.php`
}

export function channelIdFromUrl(url) {
  // Los ids modernos de watchlivelive son hex alfanuméricos; limitarlo a \d+
  // hacía caer esos enlaces al embed genérico sin la cadena multi-player.
  const m = String(url).match(/stream-([a-z0-9]+)\.php/i) || String(url).match(/[?&]id=([a-z0-9]+)\b/i)
  if (!m) return null
  return /^\d+$/.test(m[1]) ? Number(m[1]) : m[1].toLowerCase()
}

// Resuelve UNA ruta de servidor para un canal. Devuelve
// { url, mime, family, referer } o null.
export async function resolveServerRoute(base, server, channelId, signal) {
  const pageUrl = playerPageUrl(base, server, channelId)
  const referer = `${base}/watch.php?id=${channelId}`
  const page = await fetchWithReferer(pageUrl, referer, signal)
  if (!page.data) return null
  const finalPageUrl = page.finalUrl || pageUrl
  const embedUrlRaw = extractEmbedUrl(page.data)
  if (!embedUrlRaw) return null
  let embedUrl
  try { embedUrl = new URL(embedUrlRaw, finalPageUrl).href } catch { return null }
  // El src del iframe es contenido remoto: sin resolver contra la página y
  // sin gate, un player hostil podía apuntar la cadena a loopback/LAN (SSRF)
  // o morir silenciosamente con src protocol-relative/relativo.
  if (!isFetchableUrl(embedUrl)) return null
  const firstEmbed = await fetchWithReferer(embedUrl, finalPageUrl, signal)
  if (!firstEmbed.data) return null
  const finalEmbedUrl = firstEmbed.finalUrl || embedUrl
  const { html, referer: finalReferer } = await fetchEmbedHtmlChain(
    embedUrl, firstEmbed.data, signal, finalEmbedUrl)
  if (!html) return null
  const playable = await extractPlayableFromHtml(html, finalReferer, signal)
  // Red de seguridad: ningún extractor emite URL sin pasar el gate SSRF.
  if (!playable || !isFetchableUrl(playable.url)) return null
  return {
    url: playable.url,
    mime: playable.mime || 'application/x-mpegURL',
    family: playable.family,
    edge: playable.edge,
    slug: playable.slug,
    referer: finalReferer,
    server,
  }
}

// Carrera paralela de rutas no-dembed: dembed (stream/watch) está muerto por
// Turnstile pero se dejan al final por si el proveedor lo revierte. El primer
// resultado útil gana; si ninguna resuelve, null.
export async function resolveChannelStream(base, channelId, signal, routes = SERVER_ROUTES) {
  // Cancelación solidaria: cuando una ruta gana, las perdedoras dejan de
  // encadenar fetches hasta su propio timeout (antes seguían ~20s en segundo
  // plano quemando túnel y tokens).
  const ctl = new AbortController()
  const abortJobs = () => ctl.abort(signal?.reason || new Error('aborted'))
  if (signal?.aborted) abortJobs()
  else signal?.addEventListener('abort', abortJobs, { once: true })
  const jobs = routes.map((server) =>
    resolveServerRoute(base, server, channelId, ctl.signal).catch(() => null),
  )
  // Primer éxito NO-dembed gana — una ruta caída agota sus timeouts (decenas
  // de segundos en cadena) y no debe retener a las demás. Los resultados de
  // familia dembed se guardan pero NO ganan la carrera: el minteo de tokens
  // está tras Cloudflare Turnstile y en la práctica son streams muertos —
  // solo se usan si ninguna familia viva resuelve. null cuando TODAS fallan.
  return new Promise((resolve) => {
    let pending = jobs.length
    let done = false
    let dembedFallback = null
    if (!pending) {
      signal?.removeEventListener('abort', abortJobs)
      return resolve(null)
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', abortJobs)
      if (!ctl.signal.aborted) ctl.abort()
    }
    const finish = () => {
      if (done) return
      done = true
      cleanup()
      resolve(dembedFallback)
    }
    for (const j of jobs) {
      j.then((r) => {
        if (done) return
        if (r && r.family !== 'dembed') {
          done = true
          cleanup()
          resolve(r)
          return
        }
        if (r && !dembedFallback) dembedFallback = r
        if (--pending === 0) finish()
      })
    }
  })
}
