// Embed resolver system - port of ResolveURL (Gujal00) to JavaScript.
// Resolves embed URLs from video hosting sites to direct playable URLs.
// Used by Plurtasko channels to avoid ads in embed players.

import { fetchHtml, postHtml, postJson, hostOf } from './http.js'
import { extractPageMeta } from './meta.js'

// ---- Captura de metadatos de las pÃ¡ginas de embed ----------------------
// Cada pÃ¡gina que se descarga durante una resoluciÃ³n guarda su {title, lang,
// quality} â€” la pÃ¡gina final del embed suele traer el nombre real del release
// ("Movie.2024.1080p.LATINO.mkv"), mucho mÃ¡s preciso que adivinar por la URL.
const MAX_PAGE_META = 80
const recentPageMetas = [] // ring buffer: { url, meta, ts }

// Guarda SSRF compartida (http.js también gatea fetchHtml/postHtml) —
// vive en netguard.js para evitar el ciclo http↔resolver.
import { isFetchableUrl } from '../../netguard.js'
export { isFetchableUrl }

// Signals derivados (timeoutSignal) → signal raíz del caller: las metas se
// etiquetan con la raíz para que resolveEmbedWithMeta las encuentre con
// `m.sig === signal` aunque el resolver fetcheara con signals derivados.
const signalParents = new WeakMap()

function rootSignal(sig) {
  let s = sig
  while (s && signalParents.has(s)) s = signalParents.get(s)
  return s
}

// Algunos CDN anti-leech sirven playlists sin extensión (.txt, redirector.php,
// endpoints opacos). Si el cuerpo descargado ya es la playlist, ese hecho debe
// sobrevivir hasta la clasificación del stream o el enlace directo se oculta.
function detectTextMediaType(text) {
  const head = String(text || '').replace(/^\uFEFF/, '').trimStart().slice(0, 4096)
  if (head.startsWith('#EXTM3U')) return 'hls'
  if (/^<\?xml[\s\S]{0,1200}<MPD[\s>]/i.test(head) || /^<MPD[\s>]/i.test(head)) return 'dash'
  return ''
}

// Varios hosters devuelven el MP4 final en endpoints firmados sin extensión
// (doodstream pass_md5, CDN de OK.ru…). La URL no informa del contenedor, pero
// el resolver sí sabe qué tipo de medio está construyendo; guardamos esa pista
// para que la política "solo directo" no oculte una resolución correcta.
const RESOLVER_FALLBACK_MEDIA_TYPE = new Map(Object.entries({
  doodstream: 'mp4',
  streamtape: 'mp4',
  okru: 'mp4',
  upstream: 'mp4',
  mp4upload: 'mp4',
  yourupload: 'mp4',
  kwik: 'mp4',
  sendvid: 'mp4',
  fastream: 'hls',
  streamasia: 'hls',
  megaplay: 'hls',
}))
const resolvedMediaTypeHints = new Map()
const resolvedMediaHeaderHints = new Map()
function rememberResolvedMediaType(url, type) {
  if (!url || !type || typeof url !== 'string') return
  resolvedMediaTypeHints.set(url, type)
  if (resolvedMediaTypeHints.size > 200) resolvedMediaTypeHints.delete(resolvedMediaTypeHints.keys().next().value)
}
function rememberResolvedMediaHeaders(url, headers) {
  if (!url || !headers || typeof url !== 'string') return
  resolvedMediaHeaderHints.set(url, { ...headers })
  if (resolvedMediaHeaderHints.size > 200) resolvedMediaHeaderHints.delete(resolvedMediaHeaderHints.keys().next().value)
}

function capturePageMeta(url, html, signal) {
  if (!url || !html) return
  const text = typeof html === 'string' ? html : (() => { try { return JSON.stringify(html) } catch { return '' } })()
  if (!text) return
  const mediaStreamType = detectTextMediaType(text)
  const meta = extractPageMeta(text, url) || (mediaStreamType ? {} : null)
  if (!meta) return
  if (mediaStreamType) meta.mediaStreamType = mediaStreamType
  // Guardar la RAÍZ: el buffer así no retiene el grafo de listeners de
  // los signals derivados y el filtro por signal funciona siempre.
  recentPageMetas.push({ url, meta, ts: Date.now(), sig: rootSignal(signal) })
  if (recentPageMetas.length > MAX_PAGE_META) recentPageMetas.splice(0, recentPageMetas.length - MAX_PAGE_META)
}

// postHtml/postJson tambiÃ©n devuelven pÃ¡ginas reales (p. ej. la respuesta al
// POST del gate ALTCHA de VOE es la pÃ¡gina del player, no un GET mÃ¡s).
async function postPage(url, body, signal, extraHeaders) {
  if (!isFetchableUrl(url)) return ''
  const html = await postHtml(url, body, signal, extraHeaders)
  capturePageMeta(url, html, signal)
  return html
}

async function postPageJson(url, body, signal, extraHeaders) {
  if (!isFetchableUrl(url)) return null
  const data = await postJson(url, body, signal, extraHeaders)
  capturePageMeta(url, data, signal)
  return data
}

const UA = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const HEADERS = {
  'User-Agent': UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
}

async function fetchPage(url, referer, extraHeaders = {}, signal) {
  if (!isFetchableUrl(url)) return ''
  const headers = { ...HEADERS, ...extraHeaders }
  if (referer) headers['Referer'] = referer
  // 15s timeout to prevent hanging on captcha pages. El clearTimeout va en
  // finally: en error el timer de 15s quedaba vivo hasta disparar.
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)
  const onOuterAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onOuterAbort, { once: true })
  try {
    const result = await fetchHtml(url, controller.signal, headers)
    capturePageMeta(url, result, signal)
    return result
  } catch {
    return ''
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onOuterAbort)
  }
}

// Helper: extract first regex match
function re1(text, pattern, flags = 'i') {
  if (!text) return ''
  try {
    const m = new RegExp(pattern, flags).exec(text)
    return m ? (m[1] || m[0] || '') : ''
  } catch {
    return ''
  }
}

function decodeBasicEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function htmlAttr(tag, name) {
  const re = new RegExp(`${name}\\s*=\\s*(["'])(.*?)\\1`, 'i')
  const m = re.exec(String(tag || ''))
  return m ? decodeBasicEntities(m[2]) : ''
}

// AbortSignal combinado: corta por el signal del caller O por timeout.
// Sustituye a los AbortController locales de los resolvers, que ignoraban
// la cancelación del padre (un resolve abortado seguía fetcheando).
function timeoutSignal(parent, ms) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(new Error(`timeout ${ms}ms`)), ms)
  t.unref?.() // no retener el proceso de vitest
  const onParent = () => ctl.abort(parent.reason)
  if (parent) signalParents.set(ctl.signal, parent)
  if (parent) {
    if (parent.aborted) ctl.abort(parent.reason)
    else parent.addEventListener('abort', onParent, { once: true })
  }
  ctl.signal.addEventListener('abort', () => {
    clearTimeout(t)
    parent?.removeEventListener('abort', onParent)
  }, { once: true })
  return ctl.signal
}

// Helper: extract all matches
function reAll(text, pattern, flags = 'gi') {
  if (!text) return []
  try {
    const re = new RegExp(pattern, flags.includes('g') ? flags : flags + 'g')
    const results = []
    let m
    while ((m = re.exec(text)) !== null) {
      results.push(m)
      // Guard against zero-width matches looping forever
      if (m.index === re.lastIndex) re.lastIndex++
    }
    return results
  } catch {
    return []
  }
}

// Unpack Dean Edwards p.a.c.k.e.r eval blocks.
// Los mirrors actuales de VOE/vidhide ya no traen JSON ofuscado en el HTML:
// entregan la pÃ¡gina del player con las fuentes dentro de
// eval(function(p,a,c,k,e,d)('...',N,M,'k1|k2|...'.split('|'))).
// Devuelve el cÃ³digo desempaquetado de cada bloque.
export function unpackPackedScripts(html) {
  if (!html || !/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d/.test(html)) return []
  const outputs = []
  // Un <script> puede encadenar varios evals packer: separamos por cada
  // posiciÃ³n 'eval(function' y dentro de cada slice buscamos el boundary
  // de args con payload GREEDY (los evals internos del payload quedan
  // dentro del grupo 1 al ser su '.split('|')' anterior al del outer).
  const starts = []
  const re = /eval\(function\(p,a,c,k,e,d\)/g
  let m
  while ((m = re.exec(html))) starts.push(m.index)
  for (let i = 0; i < starts.length; i++) {
    const scriptEnd = html.indexOf('</script>', starts[i])
    const endIdx = i + 1 < starts.length ? starts[i + 1]
      : scriptEnd > 0 ? scriptEnd : html.length
    const block = html.slice(starts[i], endIdx)
    const args = block.match(/\}\('([\s\S]*)',\s*(\d+|\[\]),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/)
    if (!args) continue
    const [, payload, radixStr, countStr, keysStr] = args
    const radix = radixStr === '[]' ? 62 : parseInt(radixStr)
    const count = parseInt(countStr)
    const keys = keysStr.split('|')
    // Un '|' final en keys produce un elemento vacÃ­o extra â€” artefacto
    // habitual del packer; tolerarlo.
    while (keys.length > count) keys.pop()
    if (radix < 2 || radix > 62 || count > keys.length) continue
    const dict = {}
    for (let k = count - 1; k >= 0; k--) {
      if (keys[k]) dict[encodeSym(k, radix)] = keys[k]
    }
    outputs.push(payload.replace(/\b\w+\b/g, w => dict[w] ?? w))
  }
  return outputs
}

// Ãndice de sÃ­mbolo en base `radix`: para >36 (p.ej. 62) el alfabeto
// del packer es 0-9a-zA-Z; para <=36 equivale a i.toString(radix).
function encodeSym(i, radix) {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let s = ''
  do { s = chars[i % radix] + s; i = Math.floor(i / radix) } while (i)
  return s
}

// Helper: build absolute URL
function absUrl(url, base) {
  if (!url) return ''
  if (/^https?:\/\//i.test(url) || /^magnet:/i.test(url)) return url
  if (url.startsWith('//')) return 'https:' + url
  try {
    return new URL(url, base).href
  } catch {
    return url
  }
}

// Helper: decode base64 safely (with padding fix for unpadded inputs)
function b64decode(str) {
  try {
    let s = str.replace(/-/g, '+').replace(/_/g, '/')
    while (s.length % 4) s += '='
    return atob(s)
  } catch {
    return ''
  }
}

// Helper: decode packer-style obfuscated JS (eval(function(p,a,c,k,e,d)...))
// Used by Fastream, Streamwish, Vidhide and similar video hosts.
// Returns the decoded JavaScript string, or '' if no packed JS found.
// Decode Dean Edward's p.a.c.k.e.r obfuscated JS.
// Based on Alfa's jsunpack.py (https://github.com/einars/js-beautify unpackers/packer)
function decodePackedJs(html) {
  if (!html) return ''

  // Delegar en unpackPackedScripts: maneja radix â‰¤62 (toString solo llega a
  // 36 y rompÃ­a el decode) y varios bloques eval por pÃ¡gina.
  const blocks = unpackPackedScripts(html)
  if (!blocks.length) return ''

  // Alfa's _replacestrings: replace var _xxx=["...","..."] arrays per block
  const clean = (result) => {
    const varMatch = result.match(/var\s+(_\w+)\s*=\s*\["([\s\S]*?)"\];/)
    if (varMatch) {
      const varname = varMatch[1]
      const strings = varMatch[2].split('","')
      for (let i = 0; i < strings.length; i++) {
        result = result.replace(new RegExp(varname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\[' + i + '\\]', 'g'), '"' + strings[i] + '"')
      }
      result = result.substring(varMatch.index + varMatch[0].length)
    }
    return result
  }
  return blocks.map(clean).join('\n')
}

// Helper: extract m3u8 from sources:[{file:"..."}] block (Fastream style).
// Pass baseUrl to resolve relative URLs.
function extractFromUnpacked(unpacked, baseUrl) {
  if (!unpacked) return ''
  // Fastream: sources:[{file:"https://...m3u8"}]
  const sourcesBlockMatch = unpacked.match(/sources\s*:\s*\[([\s\S]*?)\]/)
  if (sourcesBlockMatch) {
    const fileMatch = sourcesBlockMatch[1].match(/file:\s*"([^"]+\.m3u8[^"]*)"/)
    if (fileMatch) return absUrl(fileMatch[1], baseUrl)
    const fileMatch2 = sourcesBlockMatch[1].match(/file:\s*'([^']+\.m3u8[^']*)'/)
    if (fileMatch2) return absUrl(fileMatch2[1], baseUrl)
    const fileMatch3 = sourcesBlockMatch[1].match(/"file"\s*:\s*"([^"]+\.m3u8[^"]*)"/)
    if (fileMatch3) return absUrl(fileMatch3[1], baseUrl)
  }
  return ''
}

// Helper: extract HLS URL from decoded packed JS.
// Many hosts (Streamwish, Vidhide) use a `var links = {hls2: "...", hls4: "..."}` pattern.
// The hls2 key usually has a clean m3u8 URL; hls4 often has a '.split(' decoy.
// Pass baseUrl to resolve relative URLs.
function extractHlsFromLinks(decoded, baseUrl) {
  if (!decoded) return ''
  // Try links object: var links = {"hls2":"https://...master.m3u8?t=..."}
  const linksMatch = decoded.match(/var\s+links\s*=\s*\{([^}]+)\}/)
  if (linksMatch) {
    // Prefer hls2 (usually clean absolute URL), then hls3, then hls4
    for (const key of ['hls2', 'hls3', 'hls4']) {
      const m = linksMatch[1].match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`))
      if (m && m[1] && !m[1].includes("'.split(") && /\.m3u8/i.test(m[1])) {
        const url = m[1]
        // Prefer absolute URLs
        if (/^https?:\/\//i.test(url)) return url
        // Make relative URL absolute
        if (baseUrl) return absUrl(url, baseUrl)
      }
    }
  }
  // Fallback: find any clean m3u8 URL in decoded JS
  const m3u8 = decoded.match(/https?:\/\/[^\s"']+\.(?:m3u8|mp4)[^\s"']*/i)
  if (m3u8 && !m3u8[0].includes("'.split(")) return m3u8[0]
  return ''
}

// Helper: pick best source from list of {url, label}
function pickSource(sources) {
  if (!sources || !sources.length) return ''
  // Prefer m3u8 (HLS) for compatibility, then highest quality mp4
  const hls = sources.find(s => /\.m3u8/i.test(s.url))
  if (hls) return hls.url
  const mp4s = sources.filter(s => /\.mp4/i.test(s.url))
  if (mp4s.length) return mp4s[0].url
  return sources[0].url
}

// Extrae la mejor variante de un master playlist ya descargado
// (#EXT-X-STREAM-INF + RESOLUTION). '' si no hay variantes.
function bestVariantFromPlaylist(content, m3u8Url) {
  if (!content || !content.includes('#EXT-X-STREAM-INF')) return ''
  const lines = content.split('\n')
  let bestUrl = ''
  let bestHeight = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const resMatch = line.match(/RESOLUTION=\d+x(\d+)/)
      const height = resMatch ? parseInt(resMatch[1]) : 0
      // Next non-empty line is the URL
      for (let j = i + 1; j < lines.length; j++) {
        const urlLine = lines[j].trim()
        if (urlLine && !urlLine.startsWith('#')) {
          if (height > bestHeight) {
            bestHeight = height
            bestUrl = absUrl(urlLine, m3u8Url)
          }
          break
        }
      }
    }
  }
  return bestUrl
}

// Helper: fetch a master m3u8 playlist and return the highest-quality variant URL.
// Parses #EXT-X-STREAM-INF.*?RESOLUTION=WIDTHxHEIGHT to pick the best stream.
// Falls back to the original URL if parsing fails or it's not a master playlist.
async function pickBestFromMasterM3u8(m3u8Url, referer, signal) {
  if (!m3u8Url) return ''
  try {
    const content = await fetchPage(m3u8Url, referer, {}, signal)
    if (!content || !content.includes('#EXT-X-STREAM-INF')) return m3u8Url
    return bestVariantFromPlaylist(content, m3u8Url) || m3u8Url
  } catch {
    return m3u8Url
  }
}

// Todos los candidatos HLS del decoded packed-JS (hls2→hls3→hls4 + m3u8
// sueltos), absolutizados y deduplicados. Cada clave apunta a un CDN distinto
// (premilkyway, brandnarrative, /stream/ del propio host) — cuando el CDN de
// hls2 está caído hay que probar el siguiente en vez de devolver un 404.
function extractHlsCandidates(decoded, baseUrl) {
  const out = []
  const seen = new Set()
  const push = (u) => {
    // hls3 a veces es master.txt (playlist disfrazado de texto anti-leech)
    if (!u || u.includes("'.split(") || !/\.m3u8|master\.txt/i.test(u)) return
    const abs = /^https?:\/\//i.test(u) ? u : (baseUrl ? absUrl(u, baseUrl) : '')
    if (abs && !seen.has(abs)) { seen.add(abs); out.push(abs) }
  }
  for (const key of ['hls2', 'hls3', 'hls4']) {
    for (const m of decoded.matchAll(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`, 'g'))) push(m[1])
  }
  for (const m of decoded.matchAll(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/gi)) push(m[0])
  return out
}

// Devuelve la URL reproducible si el candidato responde con un playlist
// válido (#EXTM3U); si es master elige la mejor variante. '' si el CDN está
// caído o no sirve playlist — el caller prueba el siguiente candidato.
async function liveM3u8(url, referer, signal) {
  let content = ''
  try { content = await fetchPage(url, referer, {}, signal) } catch { return '' }
  if (!content || !content.includes('#EXTM3U')) return ''
  if (!content.includes('#EXT-X-STREAM-INF')) return url
  return bestVariantFromPlaylist(content, url) || url
}

const MEDIA_URL_EXT_RE = /\.(?:m3u8?|mp4|mkv|mpd|webm|m4v)(?=[?#]|$)/i
const MEDIA_URL_ANYWHERE_RE = /(https?:\/\/[^"'\s<>]+\.(?:m3u8?|mp4|mkv|mpd|webm|m4v)[^"'\s<>]*)/i

function samePageUrl(candidate, pageUrl) {
  try {
    const a = new URL(candidate, pageUrl)
    const b = new URL(pageUrl)
    return a.origin === b.origin && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
  } catch { return false }
}

// Helper: scrape sources from common patterns
function scrapeSources(html) {
  const sources = []
  const patterns = [
    /sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+)/gi,
    /sources\s*:\s*\[\s*\{\s*["']?file["']?\s*:\s*["']([^"']+)/gi,
    /file\s*:\s*["']([^"']+\.(?:m3u8|mp4|mkv|mpd|webm|m4v)[^"']*)["']/gi,
    /source\s+src=["']([^"']+)/gi,
    /<source[^>]+src=["']([^"']+)/gi,
    /\bfile["']?\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4|mkv|mpd|webm|m4v)[^"']*)["']/gi,
  ]
  for (const p of patterns) {
    const matches = reAll(html, p.source, p.flags)
    for (const m of matches) {
      if (m[1]) sources.push({ url: m[1], label: '' })
    }
    if (sources.length) break
  }
  return sources
}

// ===================== RESOLVERS =====================

const resolvers = []

// Sentinel: the page explicitly reports the video as deleted/404.
// resolveEmbed propagates it so the caller can drop the stream entirely
// instead of showing a dead embed in the list.
export const DEAD_LINK = Symbol('dead-link')

// True when the page itself says the file is gone (not just unresolvable).
function isDeadPage(html) {
  if (!html) return false
  // "404 Not Found" suelto daba falsos positivos (una página que solo
  // menciona la frase); exigir contexto de título/heading o página mini.
  return /<title>[^<]*\b404\b|404 Not Found<\/(?:title|h1|h2)|video you are looking for is not found|file (?:not found|was deleted|is no longer available|has been deleted)|video not found<\/|>WE ARE SORRY<|domain is for sale|video has been removed/i.test(html)
    || (/404 Not Found/i.test(html) && html.length < 20000)
}

function addResolver(name, domains, resolve) {
  resolvers.push({ name, domains: domains.map(d => d.toLowerCase()), resolve })
}

// Página parked (dominio expirado → Bodis/Sedo/parkingcrew, host wwN.) o
// "file deleted" del hoster — no es un player, no vale ni como mirror ni
// como página para el WebView (la landing de parking solo sirve ads porno).
const DEAD_PAGE_RE = /gdprAppliesGlobally|cmp_id|sedoparking|parkingcrew|bodisparking|cashparking|hugedomains|afternic|File is no longer available|expired or has been deleted|Domain (?:for sale|parking)/i
const isDeadEmbedPage = (html, url) =>
  (url && /^https?:\/\/ww\d+\./i.test(url)) || (html && DEAD_PAGE_RE.test(html))

// --- VOE ---
// Ported faithfully from ResolveURL's voesx.py (GPL-3.0)
// Includes voe_decode for the obfuscated JSON+LUT encoding
addResolver('voe', [
  'voe.sx', 'voe-unblock.com', 'voeunblock.com', 'voe-unblock.net',
  // Catch-all: "voe" matches any URL containing voe (voe.sx, voex, voe-unblock, etc.)
  'voe',
  // Mirror domains detected by channels (eugenemakedraw, etc.)
  'eugenemakedraw',
  'reputationsheriffkennethsand.com', 'prefulfilloverdoor.com',
  'edwardarriveoften.com', 'nathanfromsubject.com', 'audaciousdefaulthouse.com',
  'launchreliantcleaverriver.com', 'kennethofficialitem.com', 'housecardsummerbutton.com',
  'fittingcentermondaysunday.com', 'lukecomparetwo.com', 'realfinanceblogcenter.com',
  'tinycat-voe-fashion.com', '35volitantplimsoles5.com', '20demidistance9elongations.com',
  'telyn610zoanthropy.com', 'toxitabellaeatrebates306.com', 'greaseball6eventual20.com',
  '745mingiestblissfully.com', '19turanosephantasia.com', '30sensualizeexpression.com',
  '321naturelikefurfuroid.com', '449unceremoniousnasoseptal.com', 'guidon40hyporadius9.com',
  'cyamidpulverulence530.com', 'boonlessbestselling244.com', 'antecoxalbobbing1010.com',
  'matriculant401merited.com', 'scatch176duplicities.com', 'availedsmallest.com',
  'counterclockwisejacky.com', 'simpulumlamerop.com', 'paulkitchendark.com',
  'metagnathtuggers.com', 'gamoneinterrupted.com', 'chromotypic.com',
  'crownmakermacaronicism.com', 'generatesnitrosate.com', 'yodelswartlike.com',
  'figeterpiazine.com', 'strawberriesporail.com', 'valeronevijao.com',
  'timberwoodanotia.com', 'apinchcaseation.com', 'nectareousoverelate.com',
  'nonesnanking.com', 'kathleenmemberhistory.com', 'stevenimaginelittle.com',
  'jamiesamewalk.com', 'bradleyviewdoctor.com', 'sandrataxeight.com',
  'graceaddresscommunity.com', 'shannonpersonalcost.com', 'cindyeyefinal.com',
  'michaelapplysome.com', 'sethniceletter.com', 'brucevotewithin.com',
  'rebeccaneverbase.com', 'loriwithinfamily.com', 'roberteachfinal.com',
  'erikcoldperson.com', 'jasminetesttry.com', 'heatherdiscussionwhen.com',
  'robertplacespace.com', 'alleneconomicmatter.com', 'josephseveralconcern.com',
  'donaldlineelse.com', 'lisatrialidea.com', 'toddpartneranimal.com',
  'jamessoundcost.com', 'brittneystandardwestern.com', 'sandratableother.com',
  'robertordercharacter.com', 'maxfinishseveral.com', 'chuckle-tube.com',
  'kristiesoundsimply.com', 'adrianmissionminute.com', 'richardsignfish.com',
  'jennifercertaindevelopment.com', 'diananatureforeign.com', 'goofy-banana.com',
  'mariatheserepublican.com', 'johnalwayssame.com', 'kellywhatcould.com',
  'jilliandescribecompany.com', 'lukesitturn.com', 'mikaylaarealike.com',
  'christopheruntilpoint.com', 'walterprettytheir.com', 'crystaltreatmenteast.com',
  'lauradaydo.com', 'smoki.cc', 'lancewhosedifficult.com', 'ogladaj.me',
  'dianaavoidthey.com', 'jefferycontrolmodel.com', 'marissasharecareer.com',
  'charlestoughrace.com', 'ianrequireadult.com', 'timmaybealready.com',
  'jessicayeahcatch.com', 'kinoger.ru', 'johnbeyondnation.com',
  'jeanprofessorcentral.com', 'juliewomanwish.com', 'garylargeavailable.com',
  'jennifereconomicgive.com', 'pamelachangemission.com', 'ellenpoliticalfollow.com',
  'caseyimpactstation.com', 'matthewhotelscience.com', 'jessicachoosemake.com',
  'stevenfamilyedge.com', 'tracylocalschool.com', 'eugenemakedraw.com',
  'morencius.com', 'jennifercertaindevelopment.com', 'dramiyos-cdn.com',
], async (url, signal) => {
  console.log('[Voe] Resolving:', url)
  const VOE_HEADERS = {
    'User-Agent': UA_DESKTOP,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.5',
    // NO Accept-Encoding manual: CapacitorHttp no descomprime gzip cuando el
    // header se fija a mano â€” la respuesta llegaba como binario ilegible.
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
  }
  let webUrl = url
  let html = await fetchPage(webUrl, undefined, VOE_HEADERS, signal)
  console.log('[Voe] HTML length:', html?.length || 0)

  // If page is empty/404, try mirrors â€” voe.sx ya no sirve /e/ directamente,
  // pero los mirrors (morencius, etc.) aceptan los mismos video IDs.
  if (!html || /<title>404/i.test(html) || /Not Found/i.test(html.slice(0, 500))) {
    const videoIdMatch = url.match(/\/(?:e|embed)\/([^\/?]+)/i)
    if (videoIdMatch) {
      const vid = videoIdMatch[1]
      // Mirrors VIVOS (sonda dic/2026 + dominios activos de Alfa): los IDs
      // de video son compartidos entre todos los mirrors voe.
      const MIRRORS = [
        `https://jilliandescribecompany.com/embed/${vid}`,
        `https://caseyimpactstation.com/embed/${vid}`,
        `https://matthewhotelscience.com/embed/${vid}`,
        `https://dianaavoidthey.com/embed/${vid}`,
        `https://reputationsheriffkennethsand.com/embed/${vid}`,
        `https://prefulfilloverdoor.com/embed/${vid}`,
        `https://voe.sx/e/${vid}`,
      ]
      for (const mirror of MIRRORS) {
        if (mirror === url) continue
        console.log('[Voe] Page empty/404, trying mirror:', mirror)
        webUrl = mirror
        html = await fetchPage(webUrl, undefined, VOE_HEADERS, signal)
        if (html && !/<title>404/i.test(html) && html.length > 1000 && !isDeadEmbedPage(html, webUrl)) {
          console.log('[Voe] Mirror OK, HTML length:', html.length)
          break
        }
        html = ''
      }
    }
  }

  // Follow JS redirects (Alfa: window.location.href = '...' or permanentToken redirect)
  let redirectCount = 0
  while (redirectCount < 5) {
    let redirect = re1(html, /(?:window\.)?(?:location(?:\.href)?)\s*=\s*['"]([^'"]+)['"]/)
    if (!redirect) redirect = re1(html, /(?:window\.)?location\.replace\(['"]([^'"]+)['"]\)/)
    if (redirect && absUrl(redirect, webUrl) !== webUrl) {
      console.log('[Voe] Following redirect:', redirect)
      webUrl = absUrl(redirect, webUrl)
      html = await fetchPage(webUrl, undefined, VOE_HEADERS, signal)
      redirectCount++
    } else break
  }

  // Página parked/"file deleted" tras redirects: no hay player que sacar.
  if (isDeadEmbedPage(html, webUrl)) {
    console.log('[Voe] Página parked/muerta tras redirects — sin fuente')
    return null
  }

  // ALTCHA gate ("Confirm you're human to start the video"): proof-of-work
  // PBKDF2 â€” solvable in JS without user interaction. CapacitorHttp shares the
  // WebView cookie jar on Android, so the session cookie set by the GET is
  // sent on the POST automatically.
  if (html && /altcha-widget/i.test(html)) {
    const gated = await solveAltchaGate(webUrl, html, VOE_HEADERS, signal)
    if (gated) html = gated
  }

  // Method 0: AniWorld VOE extractor (encoded JSON / var a168c / plain hls)
  const aniworldSource = extractVoeSourceFromHtml(html)
  if (aniworldSource) {
    console.log('[Voe] AniWorld source found:', aniworldSource.substring(0, 80))
    return absUrl(aniworldSource, webUrl)
  }

  // Method 1: JSON + LUT encoding (voe_decode)
  // Alfa: r = re.search(r'json">\["([^"]+)"]</script>\s*<script\s*src="([^"]+)', data)
  const jsonMatch = html.match(/json">\["([^"]+)"]<\/script>\s*<script\s*src="([^"]+)"/)
  if (jsonMatch) {
    const ct = jsonMatch[1]
    const scriptUrl = absUrl(jsonMatch[2], webUrl)
    const html2 = await fetchPage(scriptUrl, webUrl, VOE_HEADERS, signal)
    // Extract LUT: ['xx','yy',...] (tolerate spaces between elements)
    const lutsMatch = html2.match(/(\[(?:\s*'\W{2}'\s*,?\s*){1,9}\s*\])/)
    if (lutsMatch) {
      const decoded = voeDecode(ct, lutsMatch[1])
      if (decoded) {
        // Extract sources from decoded JSON
        const sources = []
        for (const key of ['file', 'source', 'direct_access_url']) {
          if (decoded[key]) sources.push(decoded[key])
        }
        if (sources.length) {
          // Prefer HLS, then MP4
          const hls = sources.find(s => /\.m3u8/i.test(s))
          if (hls) return hls
          return sources[0]
        }
      }
    }
  }

  // Method 2: Direct source patterns (Alfa: mp4/hls': '...')
  // Alfa: video_srcs = scrapertools.find_multiple_matches(data, r"(?:mp4|hls)': '([^']+)'")
  console.log('[Voe] Has json pattern:', /json">\["/.test(html))
  console.log('[Voe] Has mp4:', /mp4/.test(html))
  console.log('[Voe] Has hls:', /hls/.test(html))
  console.log('[Voe] Has sources:', /sources/.test(html))
  console.log('[Voe] Has file:', /file/.test(html))
  console.log('[Voe] Has let hex:', /let\s+[0-9a-f]+\s*=\s*'/i.test(html))
  console.log('[Voe] HTML snippet:', html.substring(0, 300))
  const directSrcs = reAll(html, /(?:mp4|hls)['"]?\s*:\s*['"]([^'"]+)/)
  if (directSrcs.length) {
    for (const s of directSrcs) {
      const v = s[1]
      if (v && /^https?:\/\//.test(v)) {
        return v
      }
      if (v && v.startsWith('aHR0')) {
        // Alfa: base64 decode if starts with aHR0
        try {
          const decoded = b64decode(v)
          if (decoded && /^https?:\/\//.test(decoded)) return decoded
        } catch { /* ignorado */ }
      }
    }
  }

  // Alfa: bloque = scrapertools.find_single_match(data, "sources.*?\}")
  //        video_srcs = scrapertools.find_multiple_matches(bloque, ": '([^']+)")
  const sourcesBlock = re1(html, /sources\s*[\s\S]*?\}/)
  if (sourcesBlock) {
    const blockSrcs = reAll(sourcesBlock, /:\s*['"]([^'"]+)/)
    for (const s of blockSrcs) {
      const v = s[1]
      if (v && /^https?:\/\//.test(v) && /\.m3u8|\.mp4/i.test(v)) {
        return v
      }
    }
  }

  // Method 3: base64 + reversed JSON (Alfa fallback)
  // Pattern: let <hex> = '<base64>'; decode, reverse, parse JSON for 'file'
  const revMatch = html.match(/let\s+[0-9a-f]+\s*=\s*'(.*?)'/i)
  if (revMatch) {
    try {
      const dec = b64decode(revMatch[1])
      const reversed = dec.split('').reverse().join('')
      const jsonData = JSON.parse(reversed)
      if (jsonData.file) return absUrl(jsonData.file, webUrl)
      if (jsonData.source) return absUrl(jsonData.source, webUrl)
    } catch { /* ignorado */ }
  }

  // Method 3b: packed player JS â€” los mirrors actuales de VOE/vidhide
  // entregan las fuentes dentro de eval(p,a,c,k,e,d) en vez de JSON.
  for (const js of unpackPackedScripts(html)) {
    const hls = js.match(/https?:\/\/[^\s"'\\]+?\.m3u8[^\s"'\\]*/i)
    if (hls) {
      console.log('[Voe] packed-JS hls:', hls[0].substring(0, 80))
      return hls[0]
    }
    const mp4 = js.match(/https?:\/\/[^\s"'\\]+?\.mp4[^\s"'\\]*/i)
    if (mp4) return mp4[0]
    // vidhide sirve la playlist como master.txt (contenido m3u8)
    const txt = js.match(/https?:\/\/[^\s"'\\]+?master\.txt[^\s"'\\]*/i)
    if (txt) return txt[0]
  }

  // Method 4: Generic scrape
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)

  return ''
})

// --- WAAW removed ---
// waaw.to resolves to 127.0.0.1, waaw.tv redirects to waaw.to.
// Domain is dead. Provider 45 removed from HDFull PROVIDERS.
// If the domain comes back, re-add provider 45 in hdfull.js and a resolver here.

// Port of voe_decode from ResolveURL's voesx.py
function voeDecode(ct, luts) {
  try {
    // Extract LUT entries of two chars inside single quotes, tolerant of spaces
    const lutMatches = [...luts.matchAll(/'([^']{2})'/g)]
    const lutStr = lutMatches.map(m => m[1])
    // Escape regex special chars in each LUT entry
    const lut = lutStr.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

    // Apply ROT13-like cipher to ct
    let txt = ''
    for (const ch of ct) {
      let x = ch.charCodeAt(0)
      if (x > 64 && x < 91) {
        x = (x - 52) % 26 + 65
      } else if (x > 96 && x < 123) {
        x = (x - 84) % 26 + 97
      }
      txt += String.fromCharCode(x)
    }

    // Remove LUT patterns from txt
    for (const pattern of lut) {
      txt = txt.replace(new RegExp(pattern, 'g'), '')
    }

    // Base64 decode
    let decoded = b64decode(txt)

    // Subtract 3 from each char code
    let shifted = ''
    for (const ch of decoded) {
      shifted += String.fromCharCode(ch.charCodeAt(0) - 3)
    }

    // Reverse and base64 decode again
    const reversed = shifted.split('').reverse().join('')
    const final = b64decode(reversed)

    return JSON.parse(final)
  } catch (e) {
    console.warn('[VoeDecode] Error:', e?.message)
    return null
  }
}

// Port of decode_voe_string from AniWorld-Downloader's voe.py
const VOE_JUNK_PARTS = ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]

function voeRot13(input) {
  let out = ''
  for (const c of input) {
    let x = c.charCodeAt(0)
    if (x >= 65 && x <= 90) x = (x - 65 + 13) % 26 + 65
    else if (x >= 97 && x <= 122) x = (x - 97 + 13) % 26 + 97
    out += String.fromCharCode(x)
  }
  return out
}

function voeReplaceJunk(input) {
  let s = input
  for (const part of VOE_JUNK_PARTS) {
    s = s.replaceAll(part, '_')
  }
  return s.replace(/_/g, '')
}

function voeShiftBack(s, n) {
  return [...s].map(c => String.fromCharCode(c.charCodeAt(0) - n)).join('')
}

function decodeVoeString(encoded) {
  const step1 = voeRot13(encoded)
  const step2 = voeReplaceJunk(step1)
  const step3 = b64decode(step2)
  const step4 = voeShiftBack(step3, 3)
  const step5 = b64decode(step4.split('').reverse().join(''))
  return JSON.parse(step5)
}

// --- ALTCHA gate solver (VOE "Confirm you're human") ---
// PBKDF2 proof-of-work: password = nonce_bytes + counter(uint32 BE),
// derivedKey = PBKDF2(password, salt, cost, keyLength). Find counter where
// derivedKey starts with keyPrefix bytes. Then POST the gate form with the
// base64 JSON payload. Session cookies are handled by the shared cookie jar.
async function solveAltchaGate(pageUrl, gateHtml, headers, signal) {
  try {
    const challengeUrl = re1(gateHtml, /challenge="([^"]+)"/)
    const token = re1(gateHtml, /name="_token"[^>]*value="([^"]+)"/)
    if (!challengeUrl || !token || !globalThis.crypto?.subtle) return null
    const chalAbs = absUrl(challengeUrl, pageUrl)

    const chalText = await fetchPage(chalAbs, pageUrl, { ...headers, 'Accept': 'application/json' }, signal)
    const chal = JSON.parse(chalText)
    const p = chal.parameters
    if (!p?.nonce || !p?.salt || !p?.keyPrefix) return null
    // Parámetros del challenge = entrada hostil: acotarlos. Un coste o
    // keyPrefix disparatados convertían el PoW en horas de CPU; el nonce/
    // salt con longitud absurda rompen los buffers.
    if (String(p.nonce).length > 256 || String(p.salt).length > 256) return null
    if (String(p.keyPrefix).length > 64) return null // >32 bytes ≈ insoluble
    const cost = Math.min(Math.max(parseInt(p.cost, 10) || 10000, 1), 100000)
    const keyLen = Math.min(Math.max(parseInt(p.keyLength, 10) || 32, 8), 64)

    const h2b = h => { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a }
    const b2h = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
    const nonce = h2b(p.nonce), salt = h2b(p.salt)
    const prefixBytes = p.keyPrefix.length % 2 === 0 ? h2b(p.keyPrefix) : null
    const hashName = (p.algorithm || 'PBKDF2/SHA-256').replace('PBKDF2/', '')
    const t0 = Date.now()

    let counter = 0, derivedHex = ''
    while (counter < 500000) {
      // Abort + wall-clock: un resolve cancelado seguía quemando CPU en
      // PBKDF2 (el race de 30s del caller no detiene el bucle).
      if ((counter & 15) === 0 && (signal?.aborted || Date.now() - t0 > 45000)) return null
      const pw = new Uint8Array(nonce.length + 4)
      pw.set(nonce)
      new DataView(pw.buffer).setUint32(nonce.length, counter, false)
      const key = await crypto.subtle.importKey('raw', pw, { name: 'PBKDF2' }, false, ['deriveBits'])
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: hashName, salt, iterations: cost },
        key, keyLen * 8)
      const dk = new Uint8Array(bits)
      const ok = prefixBytes
        ? prefixBytes.every((b, i) => dk[i] === b)
        : b2h(dk).startsWith(p.keyPrefix)
      if (ok) { derivedHex = b2h(dk); break }
      counter++
    }
    if (!derivedHex) return null
    const took = Date.now() - t0
    console.log('[Voe] ALTCHA solved in', took, 'ms (counter', counter + ')')

    const payload = btoa(JSON.stringify({
      challenge: { parameters: p, signature: chal.signature },
      solution: { counter, derivedKey: derivedHex, time: took },
    }))
    const body = `_token=${encodeURIComponent(token)}&access=0&altcha=${encodeURIComponent(payload)}`
    const realHtml = await postPage(pageUrl, body, signal, { ...headers, 'Referer': pageUrl })
    if (realHtml && !/altcha-widget/i.test(realHtml)) return realHtml
    return null
  } catch (e) {
    console.warn('[Voe] ALTCHA gate failed:', e?.message)
    return null
  }
}

export function extractVoeSourceFromHtml(html) {
  if (!html) return null
  // Variant 1: <script type="application/json"> with encoded payload
  const jsonBlocks = reAll(html, /<script\s+type=["']application\/json["']>([\s\S]*?)<\/script>/, 's')
  for (const m of jsonBlocks) {
    const raw = m[1].trim()
    try {
      const parsed = JSON.parse(raw)
      const encoded = Array.isArray(parsed) ? parsed[0] : parsed
      if (typeof encoded !== 'string') continue
      const decoded = decodeVoeString(encoded)
      const src = decoded?.source || decoded?.file || decoded?.direct_access_url
      if (src && /^https?:/i.test(src)) return src
    } catch { /* ignorado */ }
  }

  // Variant 2: var a168c='<encoded>'
  const a168c = re1(html, /var a168c=["']([^'"]+)["']/, 'i')
  if (a168c) {
    try {
      const decoded = decodeVoeString(a168c)
      if (decoded?.source) return decoded.source
    } catch { /* ignorado */ }
  }

  // Variant 3: plain 'hls': '<url>'
  const hls = re1(html, /['"]hls['"]\s*:\s*['"]([^'"]+)['"]/, 'i')
  if (hls) return hls

  return null
}

// --- DOODSTREAM ---
// Ported from AniWorld-Downloader's doodstream.py
// Token-based handshake: extract pass_md5 URL + token, GET pass_md5 to get base URL,
// then assemble: {base_url}{random_10_chars}?token={token}&expiry={unix_timestamp}
addResolver('doodstream', [
  'dood.so', 'dood.pm', 'dood.ws', 'dood.cx', 'dood.la', 'dood.li', 'dood.to',
  'dood.watch', 'dood.yt', 'dood.re', 'dood.wf', 'dood.sh', 'dood.site',
  'doodstream.com', 'doodstream.co', 'doodstream.net', 'doodstream.org',
  'dood.stream', 'doodsearch.site', 'dooodster.com', 'doods.pro',
  'd0000d.com', 'd0o0d.com', 'do0od.com', 'dsvplay.com', 'doply.net',
  'vide0.net', 'vvide0.com', 'dood.video', 'd-s.io', 'playmogo.com',
  'ds2play.com', 'ds2video.com', 'do7go.com', 'vidply.com', 'all3do.com', 'myvidplay.com', 'dooood.com',
  'my3cloud.com',
], async (url, signal) => {
  console.log('[Doodstream] Resolving:', url)
  const headers = {
    'User-Agent': UA_DESKTOP,
    'Referer': url,
  }
  let html = await fetchPage(url, undefined, headers, signal)
  if (!html) return ''
  if (isDeadPage(html)) return DEAD_LINK

  // Follow redirect
  const redirect = re1(html, /window\.location\.href\s*=\s*['"]([^'"]+)['"]/)
  if (redirect) {
    const newUrl = absUrl(redirect, url)
    html = await fetchPage(newUrl, undefined, headers, signal)
    url = newUrl
    if (isDeadPage(html)) return DEAD_LINK
  }

  // Extract pass_md5 URL: $.get('/pass_md5/...', cb) â€” la pÃ¡gina real usa
  // path relativo y el callback va tras una coma, no un ')'.
  let passMd5Url = re1(html, /\$\.get\(['"]([^'"]*\/pass_md5\/[^'"]*)['"]/)
    || re1(html, /(https?:\/\/[^'"]*\/pass_md5\/[^'"]+)/)
    || re1(html, /['"]((?:\/)?pass_md5\/[^'"]+)['"]/)
  if (!passMd5Url) {
    // Fallback: look for video source directly
    const sources = scrapeSources(html)
    if (sources.length) return pickSource(sources)
    return ''
  }
  if (!passMd5Url.startsWith('http')) {
    passMd5Url = absUrl(passMd5Url, url)
  }

  // Extract token: la pï¿½gina actual lo lleva en window.dcplaytoken = {"token":"..."};
  // las viejas lo traï¿½an como ?token=xxx en el JS.
  // Preferir el JSON (dcplaytoken): un `token=` page-global puede ser de
  // analytics u otro player — generaba URLs firmadas muertas.
  // Token con charset amplio: [a-zA-Z0-9]+ casaba un PREFIJO si el token
  // llevaba -/_ (base64url) → URL firmada truncada y muerta sin diagnóstico.
  const token = re1(html, /["']token["']\s*:\s*["']([a-zA-Z0-9_-]+)["']/)
    || re1(html, /token=([a-zA-Z0-9_-]+)/)
  if (!token) {
    const sources = scrapeSources(html)
    if (sources.length) return pickSource(sources)
    return ''
  }

  // GET pass_md5 URL to get video base URL
  let md5Html = await fetchPage(passMd5Url, url, headers, signal)
  if (!md5Html) {
    // AniWorld forces the canonical host: pass_md5 on dood.li is less guarded
    // than rotated domains (dood.to, dooodster.com, ...). Retry there.
    try {
      const p = new URL(passMd5Url)
      if (p.hostname !== 'dood.li') {
        p.hostname = 'dood.li'
        md5Html = await fetchPage(p.toString(), 'https://dood.li/', { 'User-Agent': UA_DESKTOP, 'Referer': 'https://dood.li/' }, signal)
      }
    } catch { /* keep empty */ }
  }
  if (!md5Html) return ''
  const videoBaseUrl = md5Html.replace(/\s+/g, '')
  if (!videoBaseUrl) return ''

  // Alfa: si la respuesta de pass_md5 ya es la URL firmada (X-Amz), va tal cual.
  if (/X-Amz-/i.test(videoBaseUrl)) {
    console.log('[Doodstream] Resolved (X-Amz signed):', videoBaseUrl.substring(0, 80))
    return videoBaseUrl
  }

  // Generate 10-char random string
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let randomStr = ''
  for (let i = 0; i < 10; i++) {
    randomStr += chars.charAt(Math.floor(Math.random() * chars.length))
  }

  // Assemble direct link: {base}{random10}?token={token}&expiry={Date.now()}.
  // OJO: expiry va en MILISEGUNDOS ï¿½ lo genera el propio Date.now() del JS de
  // makePlay (Alfa: js() + str(int(time.time()*1000))). En segundos el enlace
  // nace ya caducado y doodstream parece "servidor caido".
  const directLink = `${videoBaseUrl}${randomStr}?token=${token}&expiry=${Date.now()}`
  console.log('[Doodstream] Resolved:', directLink.substring(0, 80))
  return directLink
})

// --- STREAMTAPE ---
// Ported from Plurtasko/Alfa streamtape.py
// Uses obfuscated innerHTML with substring() calls to build the video URL
addResolver('streamtape', [
  'streamtape.com', 'streamtape.to', 'streamtape.net', 'streamtape.cc',
  'stpserver.com', 'streamta.pe', 'streamtape.xyz',
  'strtape.com', 'tapepops.com', 'streamtapeadblock.com', 'streamtapeadblockuser.com',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''

  // Pattern from Alfa: innerHTML = "//streamtape.com/get_vide" + ''+ ('...').substring(3).substring(1)
  // The last innerHTML match has the full URL construction
  // Streamtape sirve varias lÃ­neas innerHTML decoy + la real (la Ãºltima):
  //   innerHTML = '//streamtape.'+ ('xcdcom/get_video?id=...').substring(2).substring(1)
  //   innerHTML = '/streamtape.com/ge'+ ('xcdet_video?id=...').substring(3).substring(1)
  // El corte puede partir "get_video" a mitad de palabra â€” el dominio va en
  // literales FUERA del parÃ©ntesis y el resto en el literal ofuscado dentro.
  // De Ãºltima a primera, construir dominio+path y validar host+path real.
  const innerHTMLMatches = html.match(/innerHTML\s*=\s*([^;]+)/g) || []
  for (let i = innerHTMLMatches.length - 1; i >= 0; i--) {
    const block = innerHTMLMatches[i]
    const lits = [...block.matchAll(/(['"])([^'"]*)\1/g)].map(m => m[2]).filter(Boolean)
    if (!lits.length) continue
    const qm = block.match(/\((['"])([^'"]*)\1\)\.substring\((\d+)\)(?:\.substring\((\d+)\))?/)
    if (!qm) continue
    let path = qm[2]
    if (+qm[3]) path = path.substring(+qm[3])
    if (+qm[4]) path = path.substring(+qm[4])
    // La ruta ofuscada puede traer dominio completo (xcdcom/... â†’ com/...)
    const pathHost = path.match(/^([\w-]+\.[\w-]+\/)/)
    let full
    if (pathHost) {
      full = 'https://' + path
    } else {
      const domain = lits.filter(s => s !== qm[2]).join('')
      full = (domain.startsWith('//') ? 'https:' + domain
        : domain.startsWith('/') ? 'https:/' + domain
          : 'https://' + domain) + path
    }
    try {
      const u = new URL(full)
      if (!/get_video\?/.test(u.pathname + u.search)) continue
      // Solo dominios streamtape conocidos â€” los decoys producen hosts
      // basura (streamtape.cbom, streamtape.tbom) que hay que descartar.
      if (!/^(?:www\.)?(?:streamtape|streamta|stpserver|strtape)\.(?:com|to|net|cc|pe|xyz|io)$/i.test(u.hostname)) continue
      return u.href
    } catch { continue }
  }

  // Fallback: get_video?id= pattern
  const getVideo = re1(html, /get_video\?id=([^&"'\s]+)/)
  if (getVideo) {
    const fullUrl = `https://${new URL(url).host}/get_video?id=${getVideo}`
    return fullUrl
  }

  // Fallback: direct link pattern â€” la URL del propio embed (/e/â€¦/xxx.mp4)
  // tambiÃ©n contiene "streamtape" y ".mp4"; excluir pÃ¡ginas /e//v//embed.
  const link = re1(html, /["']([^"']*streamtape[^"']*\.mp4[^"']*)["']/i)
  if (link && !/\/(e|v|embed)\//i.test(link)) return absUrl(link, url)

  // Try robot link
  const robotLink = re1(html, /robot\s*link.*?href=["']([^"']+)/)
  if (robotLink) return absUrl(robotLink, url)

  return ''
})

// --- FILEMOON / FILELIONS ---
// --- FILEMOON (plataforma "Byse") ---
// Port de Alfa filemoon.py (medido dic/2026): la web ya NO es el filemoon de
// antes ï¿½ es el panel "Byse" y el video NO sale scrapeando el embed. Es una
// API REST con captcha proof-of-work y playback cifrado AES-256-GCM:
//   GET  {base}/api/videos/<id>/settings             -> captcha_required?
//   POST {base}/api/videos/<id>/embed/captcha        -> {pow_nonce,pow_difficulty,pow_token}
//   POST {base}/api/videos/<id>/embed/captcha/verify -> {status:"ok",token} (~1800 s)
//   POST {base}/api/videos/<id>/playback             -> playback cifrado. Exige
//        cabecera X-Captcha-Token Y body {"fingerprint":{...}} (sin token: 428).
// El PoW busca s tal que hash(nonce+":"+s) tenga pow_difficulty bits a cero por
// delante ï¿½ el hash es PROPIO del reproductor (con SHA-256 responde pow_failed).
// El token resultante sirve para cualquier dominio de Byse ~30 min: se cachea.
// Dominios que sirven la API (medido Alfa 07/12/2026): filemoon.sx, filemoon.to
// y bysewihe.com. byse.sx contesta 403 "access blocked on this domain";
// filemooon.link, filemoon.in, moonembed.sx, abyssplayer.to, x08.online: NXDOMAIN.
const FM_API_BASES = ['https://filemoon.sx', 'https://filemoon.to', 'https://bysewihe.com']

// Token del captcha: ~30 min y vï¿½lido entre dominios (va por IP, no por host).
const FM_TOKEN_KEY = 'plurtasko:filemoon:token'
let fmTokenMem = null
function fmTokenGet() {
  if (fmTokenMem?.token && fmTokenMem.exp > Date.now()) return fmTokenMem.token
  try {
    const d = JSON.parse(localStorage.getItem(FM_TOKEN_KEY) || 'null')
    if (d?.token && d.exp > Date.now()) { fmTokenMem = d; return d.token }
  } catch { /* ignorado */ }
  return ''
}
function fmTokenSave(host, token, secs) {
  const d = { token, host, exp: Date.now() + Math.max(60, (secs || 1800) - 60) * 1000 }
  fmTokenMem = d
  try { localStorage.setItem(FM_TOKEN_KEY, JSON.stringify(d)) } catch { /* ignorado */ }
}
function fmTokenClear() {
  fmTokenMem = null
  try { localStorage.removeItem(FM_TOKEN_KEY) } catch { /* ignorado */ }
}

// Hash propio del reproductor Byse ï¿½ port literal de _hash_pow/_JS_HASH de Alfa.
// Devuelve `words` enteros de 32 bits; se calculan en orden y cada palabra
// solo depende de las anteriores, asï¿½ que para 16-17 bits basta la primera.
function fmHashPow(bytes, words = 8) {
  const rotl = (x, k) => (((x << k) | (x >>> (32 - k))) >>> 0)
  let e0 = 1779033703, e1 = 3144134277, e2 = 1013904242, e3 = 2773480762, t
  const mix = () => {
    e0 = (e0 + e1) >>> 0
    t = (e3 ^ e0) >>> 0; e3 = rotl(t, 16)
    e2 = (e2 + e3) >>> 0
    t = (e1 ^ e2) >>> 0; e1 = rotl(t, 12)
    e0 = (e0 + e1) >>> 0
    t = (e3 ^ e0) >>> 0; e3 = rotl(t, 8)
    e2 = (e2 + e3) >>> 0
    t = (e1 ^ e2) >>> 0; e1 = rotl(t, 7)
  }
  for (let i = 0; i < bytes.length; i++) {
    e0 = (e0 + bytes[i]) >>> 0; e0 = rotl(e0, 7)
    mix()
  }
  for (let k = 0; k < 8; k++) mix()
  const r = new Uint32Array(512)
  for (let i = 0; i < 512; i++) { mix(); r[i] = (e0 ^ e2) >>> 0 }
  for (let p = 0; p < 2; p++) {
    for (let s = 0; s < 512; s++) {
      let c2 = (r[s] + r[r[s] & 511]) >>> 0
      c2 = rotl(c2, 13)
      c2 = (c2 ^ Math.imul(r[(s + 1) & 511], 2654435761)) >>> 0
      r[s] = c2
      e0 = (e0 ^ c2) >>> 0
      mix()
    }
  }
  const out = new Uint32Array(words)
  const porcion = 64 // 512/8
  for (let i = 0; i < words; i++) {
    mix()
    let v = e0
    const off = i * porcion
    for (let c2 = 0; c2 < porcion; c2++) {
      const d = r[off + c2]
      v = (v + d) >>> 0; v = rotl(v, 5); v = (v ^ Math.imul(d, 2246822519)) >>> 0
    }
    out[i] = (v ^ e2) >>> 0
  }
  return out
}

function fmSolvePow(nonce, difficulty) {
  if (!(difficulty > 0)) return '0'
  // Dificultad disparatada del servidor => 2^d*4 intentos síncronos.
  // Por encima de 20 el bucle bloquearía el hilo minutos: rechazar.
  if (difficulty > 20) return null
  const enc = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b }
  // Nonce hostil multi-KB → cada intento reservaría MBs en el bucle.
  const prefix = String(nonce || '').slice(0, 256) + ':'
  // Tope: 4x los intentos esperados (2^dif) ï¿½ no hallarlo en 4x la media es ~2%.
  const cap = Math.floor(2 ** difficulty * 4)
  const needWords = Math.min(8, Math.floor(difficulty / 32) + 1)
  const t0 = Date.now()
  for (let s = 0; s <= cap; s++) {
    // Wall-clock: el bucle es síncrono (no puede mirar signal) — sin corte
    // temporal un reto hostil congelaba el hilo del WebView para siempre.
    if ((s & 0x1fff) === 0x1fff && Date.now() - t0 > 30000) return null
    const words = fmHashPow(enc(prefix + s), needWords)
    let zeros = 0
    for (const w of words) {
      if (w === 0) { zeros += 32; continue }
      zeros += Math.clz32(w); break
    }
    if (zeros >= difficulty) return String(s)
  }
  return null
}

addResolver('filemoon', [
  'filemoon.sx', 'filemoon.to', 'filemoon.nl', 'filemooon.link', 'filemooon.to',
  'bf0skv.com', 'klcams.com', 'g9r6.com', 'abyssplayer.com', 'abyss.to', 'moonembed.com', 'moonembed.to',
  'moonstream.pro', 'moonplayer.pro', '9n8o.com', 'bysefujedu.com',
  'byseweb.com', 'bysexo.com', 'byses.org', 'kerapoxy.co', 'bysewihe.com',
  // Prefijo: los mirrors Byse rotan (bysebuho, byseqekaho...) ï¿½ misma API.
  'byse',
], async (url, signal) => {
  const code = re1(url, /\/(?:e|d)\/([A-Za-z0-9]+)/)
    || re1(url, /\/(?:es|v)\/([A-Za-z0-9]{8,16})(?:$|[/?])/)
    || re1(url, /\/([A-Za-z0-9]{8,16})\/embed(?:$|[/?])/)
  const linkBase = (() => { try { return new URL(url).origin } catch { return '' } })()
  if (!code || !linkBase) return ''

  const headers = { 'Accept': 'application/json, text/plain, */*', 'Referer': url, 'Origin': linkBase }
  const getJson = async (u) => {
    const t = await fetchPage(u, url, headers, signal)
    try { return JSON.parse(t) } catch { return null }
  }
  const postApi = (u, body, extra) => postJson(u, body, signal, { ...headers, ...(extra || {}) })

  // El dominio del enlace puede haber caducado (filemooon.link ya es NXDOMAIN):
  // se prueba el suyo y detrï¿½s los conocidos que sirven la misma API.
  let apiBase = '', settings = null
  for (const cand of [linkBase, ...FM_API_BASES]) {
    if (cand === apiBase) continue
    const s = await getJson(cand + '/api/videos/' + code + '/settings')
    if (s && typeof s === 'object' && !/blocked/i.test(String(s.error || ''))) {
      apiBase = cand; settings = s; break
    }
  }
  if (!apiBase) { console.warn('[filemoon] ningï¿½n dominio Byse contesta:', hostOf(url)); return '' }

  const needsCaptcha = settings.captcha_required !== false
  let token = needsCaptcha ? fmTokenGet() : ''
  if (needsCaptcha && !token) {
    token = await fmSolveCaptcha(apiBase, code, url, signal)
    if (!token) return ''
  }
  // Origin/Referer contra apiBase, no linkBase (puede ser un mirror caÃ­do).
  const playbackHeaders = apiBase !== linkBase
    ? { ...headers, 'Origin': apiBase, 'Referer': apiBase + '/' }
    : headers
  const playback = (tok) => postJson(apiBase + '/api/videos/' + code + '/playback',
    { fingerprint: { token: (tok || '').slice(0, 32), viewer_id: 'octostream', device_id: 'app', confidence: 1.0 } },
    signal, { ...playbackHeaders, 'X-Captcha-Token': tok || '' })

  let pb = (await playback(token))?.playback || null
  if (!pb && needsCaptcha) {
    // 428: el token caducï¿½ o fue rechazado ï¿½ borrarlo y resolver el captcha otra vez (una sola vez).
    fmTokenClear()
    token = await fmSolveCaptcha(apiBase, code, url, signal)
    if (!token) return ''
    pb = (await playback(token))?.playback || null
  }
  if (!pb) { console.warn('[filemoon] sin playback para', hostOf(url)); return '' }

  const decrypted = await fmDecryptPlayback(pb)
  const sources = decrypted?.sources || []
  for (const s of sources) {
    const u = (s?.url || '').trim()
    if (u && /^https?:/i.test(u)) return u
  }
  return ''
})

async function fmSolveCaptcha(apiBase, code, pageUrl, signal) {
  const headers = { 'Accept': 'application/json, text/plain, */*', 'Referer': pageUrl, 'Origin': apiBase }
  const chal = await postJson(apiBase + '/api/videos/' + code + '/embed/captcha', {}, signal, headers)
  const nonce = chal?.pow_nonce
  if (!nonce) { console.warn('[filemoon] el reto del captcha no llegï¿½'); return '' }
  const difficulty = parseInt(chal.pow_difficulty || 0, 10) || 0
  console.log('[filemoon] reto captcha: dificultad=' + difficulty + ' nonce=' + nonce)
  const t0 = Date.now()
  const solution = fmSolvePow(nonce, difficulty)
  if (solution == null) { console.warn('[filemoon] el captcha no saliï¿½ en el tope'); return '' }
  console.log('[filemoon] PoW resuelto en', Date.now() - t0, 'ms (soluciï¿½n', solution + ')')
  const ver = await postJson(apiBase + '/api/videos/' + code + '/embed/captcha/verify',
    { pow_token: chal.pow_token, solution }, signal, headers)
  if (ver?.status !== 'ok' || !ver.token) { console.warn('[filemoon] captcha sin resolver'); return '' }
  fmTokenSave(apiBase, ver.token, ver.expires_in || 1800)
  console.log('[filemoon] captcha resuelto; token vï¿½lido', ver.expires_in || 1800, 's')
  return ver.token
}

// AES-256-GCM: solo DOS de las ~30 key_parts son la clave real ï¿½ las que indica
// 'version' ([v, 31-v], ï¿½ndices 1-based). Las demï¿½s son seï¿½uelos.
async function fmDecryptPlayback(pb) {
  if (pb?.algorithm !== 'AES-256-GCM' || !globalThis.crypto?.subtle) return null
  const parts = Array.isArray(pb.key_parts) ? pb.key_parts : []
  const version = parseInt(String(pb.version ?? '').trim(), 10) || 0
  let chosen = []
  if (version >= 1 && version <= 30) {
    const a = version, b = 31 - version
    if (a <= parts.length && b <= parts.length)
      chosen = [parts[a - 1], parts[b - 1]].filter(p => typeof p === 'string' && p)
  }
  if (!chosen.length) chosen = parts.filter(p => typeof p === 'string' && p)
  const concat = (arrs) => {
    const n = arrs.reduce((s, a) => s + a.length, 0)
    const o = new Uint8Array(n)
    let off = 0
    for (const a of arrs) { o.set(a, off); off += a.length }
    return o
  }
  // Charset base64(url) antes de atob — un key_parts con basura ("!!!")
  // lanzaba fuera del try y mataba el descifrado entero.
  const b64ok = p => typeof p === 'string' && /^[A-Za-z0-9_\-+/]+={0,2}$/.test(p)
  let key = concat(chosen.filter(b64ok).map(b64uDecode))
  if (![16, 24, 32].includes(key.length)) {
    // Filtrar a strings ANTES de decodificar — un key_parts con elementos
    // no-string hacía throw en b64uDecode fuera del try y abortaba el
    // descifrado entero.
    const cand = concat(parts.filter(p => typeof p === 'string' && p).map(b64uDecode).filter(p => p.length === 16))
    if ([16, 24, 32].includes(cand.length)) key = cand
    else { console.warn('[filemoon] clave sin tamaï¿½o AES vï¿½lido:', key.length); return null }
  }
  try {
    const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['decrypt'])
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uDecode(pb.iv) }, cryptoKey, b64uDecode(pb.payload))
    return JSON.parse(new TextDecoder().decode(plain))
  } catch (e) {
    console.warn('[filemoon] AES-GCM fallï¿½:', e?.message)
    return null
  }
}

// Base64URL decode helper for filemoon
function b64uDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/')
  const pad = s.length % 4
  if (pad) s += '='.repeat(4 - pad)
  return Uint8Array.from(atob(s), c => c.charCodeAt(0))
}

addResolver('filelions', [
  'filelions.com', 'filelions.to', 'filelions.net', 'filelions.org',
  'ajmidyadfihayh.com', 'alhayabambi.com', 'moflix-stream.com',
  'azipcdn.com', 'guccihideout.com',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // FileLions uses var links = {...}
  const linksMatch = re1(html, /var\s+links\s*=\s*({[^;]+})/)
  if (linksMatch) {
    try {
      const links = JSON.parse(linksMatch.replace(/'/g, '"'))
      const keys = Object.keys(links).sort((a, b) => parseInt(b) - parseInt(a))
      for (const k of keys) {
        if (links[k] && /\.m3u8|\.mp4/i.test(links[k])) return absUrl(links[k], url)
      }
    } catch { /* ignorado */ }
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- MIXDROP ---
// Based on Alfa connector + mixdrop-direct-resolver (sharoon7171):
// the canonical domain is now miixdrop.net; the packed eval exposes
// MDCore.wurl = "//a-deliveryNN.mxcontent.net/v2/{id}.mp4?s=â€¦" (signed,
// protocol-relative). The CDN 403s without Referer https://miixdrop.net/.
addResolver('mixdrop', [
  'mixdrop', 'mixdrp', 'miixdrop', 'mxdrop', 'mixdrop.ag', 'mixdrop.co', 'mixdropjmk.com', 'm1xdrop.com', 'miiixdrop.com', 'md3b0j6hj.com', 'mdbekjwqa.com', 'mdbekjwqa.pw',
], async (url, signal) => {
  // Alfa: /f/ â†’ /e/ (embed page has the player)
  if (/\/f\//.test(url)) url = url.replace('/f/', '/e/')

  let html = await fetchPage(url, undefined, {}, signal)

  // Old mirrors redirect to miixdrop.net â€” follow either HTTP or JS redirect
  if (!html || html.length < 500) {
    const idMatch = url.match(/\/e\/([^\/?#]+)/i)
    if (idMatch && !/miixdrop\.net/i.test(url)) {
      url = `https://miixdrop.net/e/${idMatch[1]}`
      html = await fetchPage(url, undefined, {}, signal)
    }
  }
  const redirect = re1(html, /location\s*=\s*["']([^"']+)/)
  if (redirect) {
    url = absUrl(redirect, url)
    html = await fetchPage(url, undefined, {}, signal)
  }

  if (isDeadPage(html)) {
    console.warn('[Mixdrop] File not found')
    return DEAD_LINK
  }

  // Alfa approach: unpack packed JS and extract MDCore.xxx = "..."
  const decoded = decodePackedJs(html)
  if (decoded) {
    // Alfa: MDCore.\w+\s*=\s*"([^"]+)" â€” wurl is the canonical key
    const mdcoreMatches = reAll(decoded, /MDCore\.(\w+)\s*=\s*"([^"]+)"/)
    for (const m of mdcoreMatches) {
      const [, key, val] = m
      // Solo wurl o URLs de vÃ­deo â€” MDCore.poster guarda el thumbnail en el
      // mismo CDN (mxcontent .jpg) y lo devolvÃ­a como si fuera el stream.
      const isVideo = /\.(mp4|m3u8|mkv|webm)(?:[?#]|$)/i.test(val)
      if (key === 'wurl' || isVideo || (/mxcontent/i.test(val) && !/\.(jpe?g|png|webp|gif)(?:[?#]|$)/i.test(val))) {
        let mediaUrl = val
        if (mediaUrl.startsWith('//')) mediaUrl = 'https:' + mediaUrl
        else if (!/^https?:/.test(mediaUrl)) mediaUrl = absUrl(mediaUrl, url)
        console.log('[Mixdrop] Found via MDcore.' + key + ':', mediaUrl.substring(0, 80))
        return mediaUrl
      }
    }
    // Any direct media URL in the unpacked code
    const media = decoded.match(/(?:https?:)?\/\/[^\s"']*mxcontent[^\s"']*\.mp4[^\s"']*/i)
      || decoded.match(/https?:\/\/[^\s"']+\.(?:m3u8|mp4)[^\s"']*/i)
    if (media) {
      const u = media[0].startsWith('//') ? 'https:' + media[0] : media[0]
      return u
    }
  }

  // Fallback: vsr/wurl/surl variables (old Mixdrop)
  const videoUrl = re1(html, /(?:vsr|wurl|surl)[^=]*=\s*["']([^"']+)/)
  if (videoUrl) {
    const decoded2 = b64decode(videoUrl.split('').reverse().join(''))
    if (decoded2 && /^https?:\/\//.test(decoded2)) return decoded2
    if (videoUrl.startsWith('http')) return videoUrl
  }

  // Fallback: generic scrape
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- UPSTREAM ---
addResolver('upstream', [
  'upstream.to', 'upstreamvideo.co',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Upstream uses redirect_vid function
  const redirectMatch = re1(html, /redirect_vid\('([^']+)','([^']+)','([^']+)'/)
  if (redirectMatch) {
    // Need to fetch the direct link page
    const directPage = re1(html, /href="([^"]+)">Direct/)
    if (directPage) {
      const dhtml = await fetchPage(absUrl(directPage, url), url, {}, signal)
      // El primer <a href> del documento puede ser navegación/logo — filtrar
      // por extensión de vídeo o host de media conocido.
      for (const m of dhtml.matchAll(/<a\s+href="([^"]+)"/g)) {
        const href = m[1]
        if (/\.(mp4|mkv|m3u8|webm|avi|mov)([?#]|$)/i.test(href)) return href
      }
    }
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- UQLOAD ---
addResolver('uqload', [
  'uqload.com', 'uqload.io', 'uqload.co', 'uqload.is', 'uqload.ws',
  'uqload.net', 'uqload.cx', 'uqload.bz', 'uqload.org', 'uqload.vc',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''
  const sourceUrl = re1(html, /sources\s*:\s*\[\s*\{\s*file\s*:\s*['"]([^'"]+)/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  // uqload packs the jwplayer setup with p.a.c.k.e.r
  const decoded = decodePackedJs(html)
  if (decoded) {
    const packedFile = re1(decoded, /file\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i)
    if (packedFile) return absUrl(packedFile, url)
    const fromUnpacked = extractFromUnpacked(decoded, url)
    if (fromUnpacked) return fromUnpacked
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- MP4UPLOAD ---
// Ported from Plurtasko/Alfa mp4upload.py
// Uses packed JS (jsunpack) or direct src: pattern
addResolver('mp4upload', ['mp4upload.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''

  // Try packed JS first (like Plurtasko)
  if (html.includes('p.a.c.k.e.r') || html.includes('eval(function')) {
    const decoded = decodePackedJs(html)
    if (decoded) {
      const src = re1(decoded, /src\s*:\s*"([^"]+)"/)
      if (src) return absUrl(src, url)
      const file = re1(decoded, /"file"\s*:\s*"([^"]+)"/)
      if (file) return absUrl(file, url)
    }
  }

  // Direct src: "..." pattern (common in mp4upload embeds)
  const sourceUrl = re1(html, /src\s*:\s*"([^"]+\.mp4[^"]*)"/)
  if (sourceUrl) return absUrl(sourceUrl, url)

  // Fallback: src("...")
  const srcParen = re1(html, /src\("([^"]+\.mp4[^"]*)"/)
  if (srcParen) return absUrl(srcParen, url)

  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- YOURUPLOAD ---
// Ported from Plurtasko/Alfa yourupload.py
// Extracts og:video meta tag or file: '...' pattern â†’ direct MP4
addResolver('yourupload', ['yourupload.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''

  // Pattern 1: og:video meta tag
  const ogVideo = re1(html, /<meta\s+property="og:video"\s+content="([^"]+)"/)
  if (ogVideo) return ogVideo

  // Pattern 2: file: '...' (single quotes)
  const fileMatch = re1(html, /file\s*:\s*'([^']+)'/)
  if (fileMatch) {
    const fullUrl = fileMatch.startsWith('http') ? fileMatch : `https://www.yourupload.com${fileMatch}`
    return fullUrl
  }

  // Pattern 3: file: "..." (double quotes)
  const fileMatch2 = re1(html, /file\s*:\s*"([^"]+)"/)
  if (fileMatch2) {
    const fullUrl = fileMatch2.startsWith('http') ? fileMatch2 : `https://www.yourupload.com${fileMatch2}`
    return fullUrl
  }

  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- STREAMWISH ---
// Ported from ResolveURL's streamwish.py
// Uses packer-style obfuscated JS with a `links` object containing hls2/hls3/hls4 URLs.
addResolver('streamwish', [
  'streamwish.to', 'streamwish.com', 'streamwish.site', 'streamwish.xyz',
  'flaswish.com', 'obeywish.com', 'sfastwish.com', 'strwish.com',
  'embedwish.com', 'mwish.com', 'awish.com', 'dwish.com', 'swish.to',
  'cdnwish.com', 'asnwish.com', 'playerwish.com', 'hlswish.com',
  'streamwishonly.com', 'streamwishsrv.com',
  // DMCA redirect hosts
  'hgplaycdn.com', 'hglamioz.com', 'niramirus.com', 'playnixes.com', 'medixiru.com',
  // Main hosts
  'hanerix.com', 'audinifer.com', 'vibuxer.com', 'masukestin.com',
  // Rules hosts (redirect to main)
  'dhcplay.com', 'hglink.to', 'hgcloud.to',
  // Rotating mirrors
  'swdyu.com', 'swhoi.com', 'jodwish.com', 'wishonly.site', 'swadyou.com',
  'wishfast.com', 'wishembed.com', 'flastwish.com', 'jwplayerhls.com', 'cdnstream.com', 'cybervynx.com', 'swishsrv.com', 'swiftplayers.com', '74k.tv', 'ghbrisk.com', 'hgbazooka.com', 'dumbalag.com', 'haxloppd.com', 'sauceplayer.com', 'hicherri.com', 'iplayerhls.com', 'doodporn.xyz',
  'eliota',
], async (url, signal) => {
  // If using a "rules" host, try each main host until one works
  const urlObj = (() => { try { return new URL(url) } catch { return null } })()
  if (urlObj && /dhcplay\.com|hglink\.to|hgcloud\.to/.test(urlObj.host)) {
    const mainHosts = ['hanerix.com', 'audinifer.com', 'vibuxer.com', 'masukestin.com']
    for (const host of mainHosts) {
      urlObj.host = host
      const tryUrl = urlObj.href
      const html = await fetchPage(tryUrl, undefined, {}, signal)
      if (!html || html.length < 1000) continue

      // Pattern 1: sources: [{file: "..."}]
      const sourceMatch = html.match(/sources:\s*\[{file:\s*["']([^"']+)/)
      if (sourceMatch) return absUrl(sourceMatch[1], tryUrl)

      // Pattern 2: decode packed JS and extract links.hls2
      const decoded = decodePackedJs(html)
      if (decoded) {
        const hls = extractHlsFromLinks(decoded, tryUrl)
        if (hls) return hls
        const m3u8 = decoded.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/i)
        if (m3u8) return m3u8[0]
      }

      // Generic fallback
      const sources = scrapeSources(html)
      if (sources.length) return pickSource(sources)
    }
    return ''
  }

  let html = await fetchPage(url, undefined, {}, signal)
  if (!html) {
    console.log('[streamwish] Empty page from', url)
    return ''
  }
  // Shell anti-bot ("Page is loading…" + /main.js, ~450 bytes): el player
  // real vive en los mirrors del mismo /e/{id} — streamwish.to lo sirve así
  // desde algunas IPs mientras swdyu/swhoi/… devuelven la página packed.
  let webUrl = url
  if (html.length < 2000 && !/eval\(function\(p,a,c|sources:\s*\[|"hls[234]"/i.test(html)) {
    const vid = url.match(/\/(?:e|embed)\/([^\/?#]+)/i)?.[1]
    if (vid) {
      const MIRRORS = ['swdyu.com', 'swhoi.com', 'jodwish.com', 'hanerix.com',
        'audinifer.com', 'vibuxer.com', 'hgplaycdn.com', 'embedwish.com',
        'wishonly.site', 'flastwish.com', 'wishembed.com', 'hgbazooka.com']
      const urlObj = (() => { try { return new URL(url) } catch { return null } })()
      let mirrorFound = false
      for (const host of MIRRORS) {
        if (!urlObj || urlObj.host === host) continue
        urlObj.host = host
        console.log('[streamwish] Shell anti-bot, mirror:', host)
        const h = await fetchPage(urlObj.href, undefined, {}, signal)
        if (h && isDeadPage(h)) return DEAD_LINK // "file deleted" explícito
        if (h && h.length > 2000 && !/Page is loading/i.test(h)) {
          html = h; webUrl = urlObj.href; mirrorFound = true; break
        }
      }
      // Shell en el origen y ningún mirror sirvió el player: el vídeo ya no
      // existe en el hoster — el embed solo abriría una página colgada.
      if (!mirrorFound) {
        console.log('[streamwish] Shell en todos los hosts — dead link')
        return DEAD_LINK
      }
    }
  }
  console.log('[streamwish] Page from', webUrl, 'len=' + html.length)

  // Pattern 1: sources: [{file: "..."}]
  const sourceMatch = html.match(/sources:\s*\[{file:\s*["']([^"']+)/)
  if (sourceMatch) {
    console.log('[streamwish] Found sources pattern:', sourceMatch[1].substring(0, 80))
    let result = absUrl(sourceMatch[1], webUrl)
    // If it's a master m3u8, pick the best quality variant
    if (/master\.m3u8/i.test(result)) {
      result = await pickBestFromMasterM3u8(result, webUrl, signal)
    }
    return result
  }

  // Pattern 2: links with hls ï¿½ Alfa evita "hls4" (es otra cosa):
  // hls2 primero, luego hls3, hls4 como ultimo recurso.
  const hlsMatch = html.match(/links\s*=\s*\{[^}]*?"hls2"\s*:\s*"([^"]+)/)
    || html.match(/links\s*=\s*\{[^}]*?"hls3"\s*:\s*"([^"]+)/)
    || html.match(/links\s*=.+?hls[24]":\s*"([^"]+)/)
  if (hlsMatch) {
    console.log('[streamwish] Found hls links pattern:', hlsMatch[1].substring(0, 80))
    let result = absUrl(hlsMatch[1], webUrl)
    if (/master\.m3u8/i.test(result)) {
      result = await pickBestFromMasterM3u8(result, webUrl, signal)
    }
    return result
  }

  // Pattern 3: decode packed JS and extract links.hlsN — cada clave apunta a
  // un CDN distinto y mueren por separado: devolver el primero VIVO (sonda
  // #EXTM3U). hls4 (el /stream/ del propio host) es la única vía cuando los
  // CDN externos (premilkyway, brandnarrative) están caídos.
  const decoded = decodePackedJs(html)
  if (decoded) {
    console.log('[streamwish] Decoded packed JS, len=' + decoded.length)
    for (const cand of extractHlsCandidates(decoded, webUrl)) {
      const live = await liveM3u8(cand, webUrl, signal)
      if (live) {
        console.log('[streamwish] Found HLS from packed JS:', live.substring(0, 80))
        return live
      }
      console.log('[streamwish] CDN candidato caído:', hostOf(cand))
    }
  } else {
    console.log('[streamwish] No packed JS found')
  }

  // Generic fallback
  const sources = scrapeSources(html)
  if (sources.length) {
    console.log('[streamwish] Generic sources found:', sources.length)
    return pickSource(sources)
  }
  console.log('[streamwish] All patterns failed for', url)
  return ''
})

// --- VIDHIDE ---
// Vidhide uses packer-style obfuscated JS
// with a `links` object containing hls2/hls4 URLs (same pattern as Streamwish).
addResolver('vidhide', [
  'vidhide.com', 'vidhide.to', 'vidhide.org', 'morencius.com',
  'acek-cdn.com', 'pixibay.cc', 'vidhidepro.com', 'vidhidefast.com',
  'vidhidevip.com', 'vidhideplus.com', 'vidhidehub.com', 'vidhide.fun',
  'vidhide.biz', 'vidhide.live', 'vidhide.fit', 'filelions.live',
  'mivalyo.com', 'fapsharing.com', 'fviplions.com', 'dhtpre.com', 'nikaplayerr.com',
  'ryderjet.com', 'peytonepre.com', 'movearnpre.com', 'seraphinapl.com', 'bingezove.com',
  'dinisglows.com', 'dingtezuni.com', 'cdnvids.com', 'minochinos.com', 'callistanise.com',
  'smoothpre.com', 'dintezuvio.com', 'stblion.xyz',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''

  // Pattern 1: sources: [{file: "..."}]
  const sourceMatch = html.match(/sources:\s*\[{file:\s*["']([^"']+)/)
  if (sourceMatch) {
    // Keep the master URL intact; ExoPlayer selects the variant and the
    // signed Vidhide token must not be consumed by an extra fetch.
    return absUrl(sourceMatch[1], url)
  }

  // Pattern 2: decode packed JS and extract links.hlsN — mismo patrón que
  // streamwish: cada clave es un CDN distinto, devolver el primero vivo.
  const decoded = decodePackedJs(html)
  if (decoded) {
    for (const cand of extractHlsCandidates(decoded, url)) {
      const live = await liveM3u8(cand, url, signal)
      if (live) return live
      console.log('[vidhide] CDN candidato caído:', hostOf(cand))
    }
    // Fallback: find m3u8 directly
    const m3u8 = decoded.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/i)
    if (m3u8) return m3u8[0]
  }

  // Generic fallback
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- OK.RU ---
addResolver('okru', ['ok.ru', 'odnoklassniki.ru', 'okru.link'], async (url, signal) => {
  // Method 1: POST to decoding API for okru.link/v2 URLs (like Alfa)
  if (/okru\.link\/v2/.test(url)) {
    try {
      const v = re1(url, /t=([\w.]+)/)
      if (v) {
        const apiUrl = 'https://apizz.okru.link/decoding'
        const body = `video=${encodeURIComponent(v)}`
        const apiHtml = await fetchPage(`${apiUrl}?${body}`, url, {}, signal)
        if (apiHtml) {
          const videoUrl = re1(apiHtml, /"url":"([^"]+)"/)
          if (videoUrl) return videoUrl.replace(/\\\//g, '/').replace(/\\u0026/g, '&')
        }
      }
    } catch { /* ignorado */ }
  }
  // Method 2: GET details.php for okru.link/embed URLs
  if (/okru\.link\/embed/.test(url)) {
    try {
      const v = re1(url, /t=(\w+)/)
      if (v) {
        const detailsHtml = await fetchPage(`https://okru.link/details.php?v=${v}`, url, {}, signal)
        if (detailsHtml) {
          try {
            const data = JSON.parse(detailsHtml)
            if (data.file) return data.file.replace(/\\\//g, '/').replace(/\\u0026/g, '&')
          } catch { /* ignorado */ }
        }
      }
    } catch { /* ignorado */ }
  }
  // Method 3: Standard OK.ru embed parsing
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html || html.length > 500000) return '' // Evita OOM con pÃ¡ginas enormes
  const unescapeHtml = s => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
  const clean = s => s.replace(/\\u0026/g, '&').replace(/\\\//g, '/')
  // OK.ru stores data in data-options attribute
  const dataOptions = re1(html, /data-options="([^"]+)"/)
  if (dataOptions && dataOptions.length < 200000) {
    try {
      const decoded = JSON.parse(unescapeHtml(dataOptions))
      // metadata is a JSON-encoded *string* inside flashvars â€” parse twice
      let meta = decoded?.flashvars?.metadata
      if (typeof meta === 'string') { try { meta = JSON.parse(meta) } catch { meta = null } }
      const videos = meta?.videos || []
      if (videos.length) {
        const sorted = videos.sort((a, b) => (b.height || 0) - (a.height || 0))
        const v = sorted[0].url || sorted[0].urlMobile
        if (v) return clean(v)
      }
      // st.vk embedding style: flashvars.movie / flashvars.metadataEmbed
      const hls = meta?.hlsManifestUrl || meta?.hlsMasterPlaylistUrl || meta?.m3u8
      if (hls) return clean(hls)
    } catch { /* ignorado */ }
  }
  // Fallback: direct URL patterns (hls first â€” ok.ru sirve master.m3u8)
  const hls = re1(html, /"(?:hlsManifestUrl|hlsMasterPlaylistUrl|m3u8)":"([^"]+)"/)
  if (hls) return clean(hls)
  const mp4 = re1(html, /"url":"([^"]+\.mp4[^"]*)"/)
  if (mp4) return clean(mp4)
  return ''
})

// --- KWIK ---
addResolver('kwik', ['kwik.cx', 'kwik.si'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sourceUrl = re1(html, /const\s+source\s*=\s*'([^']+)/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- VIDMOLY ---
// Vidmoly uses Cloudflare Turnstile (captcha). Strategy based on Alfa & Balandro:
// 1. Normalize URL: /embed-{id}.html â†’ /{id}.html (direct page has fewer restrictions)
// 2. Send cf_turnstile_demo_pass_{id}=1 cookie to bypass Turnstile
// 3. If captcha detected (>Security Check<), try alternate domain vidmoly.biz
// 4. Extract sources with multiple patterns (double/single quotes, packed JS)
addResolver('vidmoly', ['vidmoly.me', 'vidmoly.to', 'vidmoly.net', 'vidmoly.biz'], async (url, signal) => {
  // Extract video ID from URL (handles /embed-{id}.html, /w/{id}, /d/{id}, /v/{id})
  const idMatch = url.match(/\/(?:embed-|w\/|d\/|v\/)([^\/?\.]+)/i)
  const videoId = idMatch ? idMatch[1] : ''

  // Build headers with Cloudflare Turnstile bypass cookie
  const buildHeaders = (id) => {
    const h = {
      ...HEADERS,
      'Sec-Fetch-Dest': 'iframe',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'cross-site',
    }
    if (id) h['Cookie'] = `cf_turnstile_demo_pass_${id}=1`
    return h
  }

  // Try to extract stream URL from HTML
  const extractFromHtml = async (html, pageUrl) => {
    if (!html) return ''

    // Detect captcha/security check
    if (/>Security Check</i.test(html) || /challenges\.cloudflare\.com/i.test(html)) {
      console.warn('[Vidmoly] Security check detected in response')
      return ''
    }

    // Pattern 1: {file:"..."...label:"..."} or {file:'...'...label:"..."} (Alfa style)
    const directMatch = html.match(/\{\s*file:\s*["']([^"']+)["'][\s\S]*?label:\s*["']([^"']+)["']/)
    if (directMatch) {
      let result = absUrl(directMatch[1], pageUrl)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, pageUrl, signal)
      }
      return result
    }

    // Pattern 2: sources: [{file: "..."}] - flexible whitespace and quotes
    const sourceUrl = re1(html, /sources\s*:\s*\[\s*\{\s*file\s*:\s*['"]([^'"]+)/)
    if (sourceUrl) {
      let result = absUrl(sourceUrl, pageUrl)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, pageUrl, signal)
      }
      return result
    }

    // Pattern 2b: sources:.*?file:.*?'...' (Balandro style, single quotes)
    const singleQuoteSource = re1(html, /sources[\s\S]*?file[\s\S]*?'([^']+)'/)
    if (singleQuoteSource && /m3u8|mp4/i.test(singleQuoteSource)) {
      let result = absUrl(singleQuoteSource, pageUrl)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, pageUrl, signal)
      }
      return result
    }

    // Pattern 2c: sources:.*?file:.*?"..." (Balandro style, double quotes)
    const doubleQuoteSource = re1(html, /sources[\s\S]*?file[\s\S]*?"([^"]+)"/)
    if (doubleQuoteSource && /m3u8|mp4/i.test(doubleQuoteSource)) {
      let result = absUrl(doubleQuoteSource, pageUrl)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, pageUrl, signal)
      }
      return result
    }

    // Pattern 3: unpack packed JS (like Alfa/Balandro)
    const decoded = decodePackedJs(html)
    if (decoded) {
      const blockMatch = decoded.match(/sources\s*:\s*\[(.*?)\]/)
      if (blockMatch) {
        const fileMatch = blockMatch[1].match(/file:\s*["']([^"']+)["']/)
        if (fileMatch) {
          let result = absUrl(fileMatch[1], pageUrl)
          if (/master\.m3u8/i.test(result)) {
            result = await pickBestFromMasterM3u8(result, pageUrl, signal)
          }
          return result
        }
      }
    }

    // Pattern 4: master.m3u8 directly in HTML
    const masterMatch = html.match(/(https?:\/\/[^"'\s]+master\.m3u8[^"'\s]*)/i)
    if (masterMatch) {
      return await pickBestFromMasterM3u8(masterMatch[1], pageUrl, signal)
    }

    const sources = scrapeSources(html)
    if (sources.length) return pickSource(sources)

    return ''
  }

  // Strategy 1: Try normalized direct page (Balandro approach)
  // /embed-{id}.html â†’ /{id}.html (direct page has fewer restrictions)
  const directUrl = videoId
    ? url.replace(/\/embed-[^\/?\.]+\.html/i, `/${videoId}.html`)
        .replace(/\/(w|d|v)\//i, `/${videoId}.html`)
        .replace(/vidmoly\.(me|to|net)/i, 'vidmoly.me')
    : url

  const headers1 = buildHeaders(videoId)
  try {
    const html1 = await fetchHtml(directUrl, timeoutSignal(signal, 15000), headers1)
    const result1 = await extractFromHtml(html1, directUrl)
    if (result1) {
      console.log('[Vidmoly] Resolved via direct page:', directUrl.substring(0, 80))
      return result1
    }
  } catch (e) {
    console.warn('[Vidmoly] Direct page failed:', e?.message)
  }

  // Strategy 1b: /w/{id} ï¿½ endpoint documentado por Alfa que NO pide
  // captcha ("vidmoly.me/embed-XXX.html >>> vidmoly.me/w/XXX"). La pï¿½gina
  // /w/ trae las fuentes en {file:"..."...label:"..."} directamente.
  if (videoId && !/\/w\//i.test(url)) {
    const wUrl = `https://vidmoly.me/w/${videoId}`
    try {
      const htmlW = await fetchHtml(wUrl, timeoutSignal(signal, 15000), buildHeaders(videoId))
      const resultW = await extractFromHtml(htmlW, wUrl)
      if (resultW) {
        console.log('[Vidmoly] Resolved via /w/ endpoint:', wUrl.substring(0, 80))
        return resultW
      }
    } catch (e) {
      console.warn('[Vidmoly] /w/ endpoint failed:', e?.message)
    }
  }

  // Strategy 2: Try original embed URL with cookie
  const headers2 = buildHeaders(videoId)
  try {
    const html2 = await fetchHtml(url, timeoutSignal(signal, 15000), headers2)
    const result2 = await extractFromHtml(html2, url)
    if (result2) {
      console.log('[Vidmoly] Resolved via embed URL:', hostOf(url))
      return result2
    }
  } catch (e) {
    console.warn('[Vidmoly] Embed URL failed:', e?.message)
  }

  // Strategy 3: Try alternate domain vidmoly.biz (Alfa/Balandro approach)
  if (videoId && !/vidmoly\.biz/i.test(url)) {
    const altUrl = `https://vidmoly.biz/embed-${videoId}.html`
    const headers3 = buildHeaders(videoId)
    try {
      const html3 = await fetchHtml(altUrl, timeoutSignal(signal, 15000), headers3)
      const result3 = await extractFromHtml(html3, altUrl)
      if (result3) {
        console.log('[Vidmoly] Resolved via alternate domain vidmoly.biz')
        return result3
      }
    } catch (e) {
      console.warn('[Vidmoly] Alternate domain failed:', e?.message)
    }
  }

  return ''
})

// --- SAVEFILES ---
// Port de Alfa savefiles.py (conector "streamhide"): sources:[{file:"..."}]
addResolver('savefiles', [
  'savefiles', 'streamhls', 'bigwings',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''
  const src = re1(html, /sources\s*:\s*\[\s*\{file\s*:\s*"([^"]+)"/)
  if (src) return absUrl(src, url)
  const decoded = decodePackedJs(html)
  if (decoded) {
    const f = re1(decoded, /file\s*:\s*"([^"]+\.(?:m3u8|mp4)[^"]*)"/)
    if (f) return absUrl(f, url)
    const m = decoded.match(/https?:\/\/[^\s"']+\.(?:m3u8|mp4)[^\s"']*/i)
    if (m) return m[0]
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- YOUDBOX ---
// Port de Alfa youdbox.py: var urK4Ta4 = ["hex",...] unido en orden inverso
// y hex-decodificado da el HTML del player con <source src>.
addResolver('youdbox', [
  'youdbox', 'youdboox',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  if (!html) return ''
  const hexBlock = re1(html, /var\s+urK4Ta4\s*=\s*([^\]]+)/)
  if (hexBlock) {
    const parts = hexBlock.replace(/[\[\]"]/g, '').replace(/\\x/gi, '')
      .split(/[\s,]+/).filter(Boolean).reverse()
    let bytes = []
    for (const h of parts) {
      if (!/^[0-9a-f]+$/i.test(h) || h.length % 2) continue
      for (let i = 0; i < h.length; i += 2) bytes.push(parseInt(h.substr(i, 2), 16))
    }
    const decoded = new TextDecoder().decode(new Uint8Array(bytes))
    const src = re1(decoded, /<source\s+src="([^"]+)"/)
    if (src) return absUrl(src, url)
  }
  const src = re1(html, /<source\s+src="([^"]+)"/)
  if (src) return absUrl(src, url)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- LULUSTREAM ---
addResolver('lulustream', [
  'lulustream.com', 'lulustream.to', 'luluvid.com', 'luluvdo.com',
  'luluvide.com', '732eg54de642sa.com', 'cdn1.lulustream.com',
  'lulu0.com', 'luluvdoo.com', 'luluvido.com', 'lulucdn.com', 'hrnyvid.com',
  'luluvids.com', 'xxvideoss.com', 'lplaygo.com',
  'streamhihi.com', 'd00ds.com',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Pattern 1: direct sources: [{file/src: "..."}]
  const sourceUrl = re1(html, /sources\s*:\s*\[\s*\{\s*(?:file|src)\s*:\s*["']([^"']+)/)
  if (sourceUrl) {
    let result = absUrl(sourceUrl, url)
    if (/master\.m3u8/i.test(result)) {
      result = await pickBestFromMasterM3u8(result, url, signal)
    }
    return result
  }
  // Pattern 2: unpack packed JS (like Alfa)
  const decoded = decodePackedJs(html)
  if (decoded) {
    const matches = decoded.match(/sources\s*:\s*\[\s*\{(?:file|src)\s*:\s*"([^"]+)"/)
    if (matches) {
      let result = absUrl(matches[1], url)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, url, signal)
      }
      return result
    }
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- MAXSTREAM ---
addResolver('maxstream', ['maxstream.org'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sourceUrl = re1(html, /file\s*:\s*"([^"]+)"/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- VIDOZA ---
addResolver('vidoza', ['vidoza.net', 'vidoza.co', 'videoza.net'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Pattern 1: sourcesCode JSON-like array (like Alfa/Plurtasko)
  const sourcesCodeMatch = html.match(/sourcesCode\s*:\s*(\[\{.*?\}\])/)
  if (sourcesCodeMatch) {
    try {
      // Normalize JS object to JSON (src: â†’ "src":, file: â†’ "file":, etc.)
      const normalized = sourcesCodeMatch[1]
        .replace(/src:/g, '"src":')
        .replace(/file:/g, '"file":')
        .replace(/type:/g, '"type":')
        .replace(/label:/g, '"label":')
        .replace(/res:/g, '"res":')
      const data = JSON.parse(normalized)
      if (data && data.length) {
        // Prefer highest resolution
        const num = (x) => parseInt(x?.res ?? x?.label, 10) || 0
        const sorted = data.sort((a, b) => num(b) - num(a))
        const src = sorted[0].src || sorted[0].file
        if (src) return absUrl(src, url)
      }
    } catch { /* ignorado */ }
  }
  // Pattern 2: <source src="..." (like Plurtasko)
  const sourceTag = re1(html, /<source\s+src="([^"]+)"/)
  if (sourceTag) return absUrl(sourceTag, url)
  // Pattern 3: generic scrape
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  const sourceUrl = re1(html, /["']?\s*(?:file|src)\s*["']?\s*[:=,]?\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  return ''
})

// --- SUPERVIDEO ---
addResolver('supervideo', ['supervideo.tv', 'supervideo.cc'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Try unpacking packed JS first (like Alfa)
  const decoded = decodePackedJs(html)
  if (decoded) {
    const sourceMatch = decoded.match(/\{(?:file|"hls\d+"|src):"([^"]+)"/)
    if (sourceMatch) {
      let result = absUrl(sourceMatch[1], url)
      if (/master\.m3u8/i.test(result)) {
        result = await pickBestFromMasterM3u8(result, url, signal)
      }
      return result
    }
  }
  // Fallback: generic scrape
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  const sourceUrl = re1(html, /\{\s*file\s*:\s*"([^"]+)"/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  return ''
})

// --- FASTPLAY ---
addResolver('fastplay', ['fastplay.sx', 'fastplay.cc', 'fastplay.to'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Unpack packed JS if present (like Plurtasko)
  let data = html
  if (html.includes('p,a,c,k,e,d')) {
    const decoded = decodePackedJs(html)
    if (decoded) data = decoded.replace(/\\/g, '')
  }
  // Extract file:"...",label:"..." pairs (like Plurtasko)
  const matches = reAll(data, /file\s*:\s*"([^"]+)"\s*,\s*label\s*:\s*"([^"]+)"/)
  if (matches.length) {
    // Pick highest quality
    const sorted = matches.sort((a, b) => (parseInt(b[2]) || 0) - (parseInt(a[2]) || 0))
    let result = absUrl(sorted[0][1], url)
    if (/master\.m3u8/i.test(result)) {
      result = await pickBestFromMasterM3u8(result, url, signal)
    }
    return result
  }
  const sources = scrapeSources(data)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- FASTREAM ---
// Ported from Alfa/Balandro: unpack eval(...) and extract sources: [{file:"..."}]
// Return the master.m3u8 URL without consuming it (no pickBestFromMasterM3u8).
addResolver('fastream', ['fastream.to'], async (url, signal) => {
  console.log('[Fastream] Resolving:', url)

  // emb.html?id= format uses a POST to /dl (CloudStream approach)
  const embMatch = url.match(/emb\.html\?([^=]+)=/)
  if (embMatch) {
    const fileId = embMatch[1]
    try {
      const body = `op=embed&file_code=${fileId}&auto=1`
      const dlResult = await postPage(`https://fastream.to/dl`, body, timeoutSignal(signal, 15000))
      if (dlResult) {
        if (/File is no longer available/i.test(dlResult)) return ''
        const decoded = decodePackedJs(dlResult)
        const hls = extractFromUnpacked(decoded, url)
        if (hls) {
          console.log('[Fastream] Found m3u8 via POST:', hls.substring(0, 80))
          return hls
        }
      }
    } catch (e) {
      console.warn('[Fastream] POST /dl failed:', e?.message)
    }
  }

  const html = await fetchPage(url, url, {
    'User-Agent': UA_DESKTOP,
    'Origin': 'https://fastream.to',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.5,en;q=0.3',
  }, signal)
  if (!html) {
    console.warn('[Fastream] No HTML returned for', hostOf(url))
    return ''
  }

  if (/File is no longer available/i.test(html)) {
    console.warn('[Fastream] File no longer available')
    return ''
  }

  const sources = scrapeSources(html)
  if (sources.length) {
    console.log('[Fastream] Found sources via scrapeSources:', sources.length)
    return pickSource(sources)
  }

  const decoded = decodePackedJs(html)
  if (!decoded) {
    console.warn('[Fastream] Failed to decode packed JS')
    return ''
  }
  console.log('[Fastream] Decoded JS length:', decoded.length)

  const hls = extractFromUnpacked(decoded, url)
  if (hls) {
    console.log('[Fastream] Found m3u8:', hls.substring(0, 80))
    return hls
  }

  const linksHls = extractHlsFromLinks(decoded, url)
  if (linksHls) {
    console.log('[Fastream] Found HLS via links object:', linksHls.substring(0, 80))
    return linksHls
  }

  const m3u8Match = decoded.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/i)
  if (m3u8Match) {
    console.log('[Fastream] Found m3u8 via regex:', m3u8Match[0].substring(0, 80))
    return m3u8Match[0]
  }

  const fileMatch = decoded.match(/file\s*:\s*["']([^"']+)/)
  if (fileMatch && /m3u8|mp4|http/i.test(fileMatch[1])) {
    console.log('[Fastream] Found file via file: pattern:', fileMatch[1].substring(0, 80))
    return absUrl(fileMatch[1], url)
  }

  console.warn('[Fastream] No stream URL found')
  return ''
})

// --- TURBOVID ---
addResolver('turbovid', [
  'turbovid.eu', 'turbovid.to', 'turbovid.me', 'turbovid.co', 'turbovid.xyz',
  'emturbovid.com', 'turboVIplay.com', 'turboavi.com', 'turbovid.net',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const apkey = re1(html, /const\s+apkey\s*=\s*"([^"]+)/)
  const xxid = re1(html, /const\s+xxid\s*=\s*"([^"]+)/)
  const origin = (() => { try { return new URL(url).origin } catch { return '' } })()
  if (apkey && xxid) {
    const apiUrl = `${origin}/api?apkey=${apkey}&xxid=${xxid}`
    const apiHtml = await fetchPage(apiUrl, url, {}, signal)
    const juice = re1(apiHtml, /juice":"([^"]+)"/)
    if (juice) {
      const dataUrl = `${origin}/${juice}`
      const dataHtml = await fetchPage(dataUrl, url, {}, signal)
      const videoUrl = re1(dataHtml, /data":"([^"]+)"/)
      if (videoUrl) return b64decode(videoUrl)
    }
  }
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- SENDVID ---
addResolver('sendvid', ['sendvid.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  // Pattern 1: var video_source = "..." (like Alfa)
  const videoSource = re1(html, /var\s+video_source\s*=\s*"([^"]+)"/)
  if (videoSource) {
    // Alfa cache-1/cache-2 fallback: try both CDN caches
    if (/cache-1/.test(videoSource)) {
      return videoSource
    }
    if (/cache-2/.test(videoSource)) {
      return videoSource
    }
    return videoSource
  }
  // Pattern 2: source src="..."
  const sourceUrl = re1(html, /source\s+src="([^"]+)"/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- GOOGLEVIDEO (direct) ---
addResolver('gvideo', ['googleusercontent.com', 'google.com', 'docs.google.com'], async (url, signal) => {
  // Google video URLs are usually already direct
  if (/videoplayback/.test(url)) return url
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = reAll(html, /"([^"]*videoplayback[^"]+)"/g)
  if (sources.length) return sources[0][1].replace(/\\u0026/g, '&').replace(/\\\//g, '/')
  return ''
})

// --- MEGA ---
addResolver('mega', ['mega.nz', 'mega.co.nz'], async (url, signal) => {
  // Mega requires API calls - not resolvable server-side, stays embed/WebView
  return ''
})

// --- VIMEO ---
addResolver('vimeo', ['vimeo.com', 'player.vimeo.com'], async (url, signal) => {
  // Vimeo embed - stays embed/WebView (a player.vimeo.com URL typed as hls breaks)
  return ''
})

// --- DAILYMOTION ---
// IDs vienen en ?video= (player geo.dailymotion.com/x.html), /embed/video/,
// /video/ y dai.ly. La metadata API del player devuelve qualities con mp4/m3u8.
addResolver('dailymotion', ['dailymotion.com', 'dai.ly'], async (url, signal) => {
  const videoId = re1(url, /[?&]video=([a-zA-Z0-9]+)/)
    || re1(url, /(?:dailymotion\.com\/(?:video|embed\/video)\/|dai\.ly\/)([a-zA-Z0-9]+)/)
    || re1(url, /\/(?:video|embed)\/([a-zA-Z0-9]{6,})(?:[/?#]|$)/)
  if (!videoId) return ''
  try {
    const metaJson = await fetchPage(
      `https://www.dailymotion.com/player/metadata/video/${videoId}`, url, {}, signal)
    const meta = JSON.parse(metaJson)
    const qualities = meta?.qualities || {}
    // Preferir HLS (auto) si existe; si no el mp4 de mayor resoluciÃ³n
    const auto = qualities.auto || qualities.hls || []
    for (const q of auto) {
      if (q?.url && /\.m3u8/i.test(q.url)) return q.url
      if (q?.url) return q.url
    }
    for (const key of Object.keys(qualities).sort((a, b) => parseInt(b) - parseInt(a))) {
      for (const q of qualities[key] || []) {
        if (q?.url && /\.mp4/i.test(q.url)) return q.url
      }
    }
  } catch { /* ignorado */ }
  return ''
})

// --- RUMBLE ---
// El embed mete las fuentes en JSON escapado ("u":{"tar":{"url":"https:\/\/..."}}):
// preferir el mp4 progresivo (.Faa.mp4/aa.mp4), luego el playlist hls-vod.
addResolver('rumble', ['rumble.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const unesc = s => s.replace(/\\\//g, '/').replace(/\\u0026/g, '&')
  // mp4 progresivo (el .Faa.mp4 es el archivo completo, no un chunk .tar)
  const mp4 = re1(html, /"url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+\.mp4[^"]*)"/)
    || re1(html, /"src":"([^"]+\.mp4[^"]*)"/)
  if (mp4) return unesc(mp4)
  const hls = re1(html, /(https?:\\?\/\\?\/[^"'\s]*hls-vod[^"'\s]*\.m3u8[^"'\s]*)/)
    || re1(html, /"url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+\.m3u8[^"]*)"/)
  if (hls) return unesc(hls)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- VK ---
addResolver('vk', ['vk.com', 'vkontakte.ru', 'vk.ru'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  // VK stores video URL in data-attributes or JSON
  const cacheData = re1(html, /"cache(\d{3,4})":"([^"]+)"/g)
  if (cacheData) {
    const url2 = re1(html, /"cache\d{3,4}":"([^"]+)"/)
    if (url2) return url2.replace(/\\\//g, '/').replace(/\\u0026/g, '&')
  }
  return ''
})

// --- EMBEDGRAM ---
addResolver('embedgram', ['embedgram.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  const sourceUrl = re1(html, /file\s*:\s*["']([^"']+)/)
  if (sourceUrl) return absUrl(sourceUrl, url)
  return ''
})

// --- STREAMABLE ---
addResolver('streamable', ['streamable.com'], async (url, signal) => {
  const videoId = re1(url, /streamable\.com\/(\w+)/)
  if (videoId) {
    const apiUrl = `https://api.streamable.com/videos/${videoId}`
    try {
      const html = await fetchPage(apiUrl, undefined, {}, signal)
      const data = JSON.parse(html)
      const mp4 = data?.files?.mp4?.url || data?.files?.mp4_mobile?.url
      if (mp4) return mp4
    } catch { /* ignorado */ }
  }
  return ''
})

// --- VIDFAST ---
addResolver('vidfast', ['vidfast.co'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- STREAMOUPLOAD ---
addResolver('streamoupload', ['streamoupload.org', 'streamoupload.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- EMBEDRISE ---
addResolver('embedrise', ['embedrise.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- ANONSTREAM ---
addResolver('anonstream', ['anonstream.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- HIGHSTREAM ---
addResolver('highstream', ['highstream.tv', 'highstream.co'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- STREAMRUBY ---
addResolver('streamruby', ['streamruby.com'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- GOOSTREAM ---
addResolver('gostream', ['gostream.to', 'gostream.site'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- VIDARA ---
// La pÃ¡gina /e/{filecode} monta JWPlayer tras un POST same-origin a
// /api/stream con {filecode, device}; la respuesta JSON trae streaming_url.
addResolver('vidara', [
  'vidara.to', 'vidara.so', 'vidara.su', 'vidara.io', 'vidara.net',
  'vidara',
], async (url, signal) => {
  const filecode = re1(url, /\/e\/([^\/?#]+)/i) || re1(url, /\/([A-Za-z0-9]+)(?:[?#]|$)/)
  if (!filecode) return ''
  let apiBase
  try { apiBase = new URL(url).origin } catch { return '' }

  try {
    const headers = { ...HEADERS, 'User-Agent': UA_DESKTOP, 'Referer': url }
    const data = await postPageJson(`${apiBase}/api/stream`, { filecode, device: 'web' }, timeoutSignal(signal, 15000), headers)
    if (data?.streaming_url) {
      console.log('[Vidara] Resolved:', hostOf(data.streaming_url))
      return data.streaming_url
    }
  } catch (e) {
    console.warn('[Vidara] API failed:', e?.message || e)
  }

  // Fallback: scrape the embed page
  const html = await fetchPage(url, undefined, { 'User-Agent': UA_DESKTOP }, signal)
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- VIDSONIC ---
// El embed ofusca la URL como hex separado por '|', decodificado por pares
// y luego invertido (const _0x1 = '34|70|6d|...' â†’ decode â†’ reverse).
addResolver('vidsonic', [
  'vidsonic.net', 'vidsonic.to', 'vidsonic.co', 'vidsonic.cc',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, { 'User-Agent': UA_DESKTOP }, signal)
  if (!html) return ''

  // PatrÃ³n: const _0x1 = 'hex|hex|hex...'; _decode() â†’ pares hex â†’ reverse
  // Los grupos NO son de un byte fijo (la página actual usa bloques de 10-20
  // hex chars) y la URL puede ser root-relative (/uploads/id.mp4).
  const hexMatch = re1(html, /(?:const|let|var)\s+\w+\s*=\s*'([0-9a-fA-F]+(?:\|[0-9a-fA-F]+){2,})'/)
  if (hexMatch) {
    const clean = hexMatch.split('|').join('')
    let out = ''
    for (let i = 0; i + 1 < clean.length; i += 2) {
      out += String.fromCharCode(parseInt(clean.substr(i, 2), 16))
    }
    const decoded = out.split('').reverse().join('')
    if ((/^https?:\/\//i.test(decoded) || decoded.startsWith('/')) && /\.(m3u8?|mp4)([?#]|$)/i.test(decoded)) {
      const direct = absUrl(decoded, url)
      console.log('[Vidsonic] Resolved:', direct.substring(0, 80))
      return direct
    }
  }

  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  const m3u8 = re1(html, /(https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i)
  if (m3u8) return m3u8
  return ''
})

// --- VIMEOS ---
// La primera respuesta es un gate anti-bot trivial: un formulario oculto
// con pg_challenge/pg_credential que la página auto-envía por POST. No hay
// cómputo que emular: basta reenviar esos campos y la respuesta ya es el
// player real, donde XVSPlaybackGuard.create({url:…master.m3u8…}) expone
// el master HLS firmado.
addResolver('vimeos', ['vimeos.net', 'vimeos.zip', 'vimeus.com'], async (url, signal) => {
  const embedUrl = /embed-/.test(url) ? url : url.replace(/vimeos\.net\//, 'vimeos.net/embed-')
  const first = await fetchPage(embedUrl, undefined, { 'User-Agent': UA_DESKTOP }, signal)
  if (!first) return ''

  const extractPlaybackUrl = (html) => {
    const unpacked = `${html}\n${unpackPackedScripts(html)}`
    return decodeBasicEntities(
      re1(unpacked, /XVSPlaybackGuard\.create\(\{\\?["']url\\?["']\s*:\s*\\?["']([^\\"']+)/i)
      || re1(unpacked, /file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i)
      || re1(unpacked, /["'](https?:\/\/[^"'\s]+\.m3u8[^"'\s]*)["']/i)
    )
  }

  const extractPlaybackCredential = (html) => re1(html, /\\?["']credential\\?["']\s*:\s*\\?["']([0-9a-f]{64})\\?["']/i)
  let direct = extractPlaybackUrl(first)
  let credential = extractPlaybackCredential(first)
  if (!direct && /pg_challenge/.test(first) && /<form[^>]+id=["']playback["']/i.test(first)) {
    const formTag = re1(first, /<form[^>]+id=["']playback["'][^>]*>/i)
    const action = htmlAttr(formTag, 'action') || embedUrl
    const fields = []
    for (const m of first.matchAll(/<input\b[^>]*>/gi)) {
      const tag = m[0]
      const name = htmlAttr(tag, 'name')
      if (!name) continue
      fields.push([name, htmlAttr(tag, 'value')])
    }
    if (fields.length) {
      const body = new URLSearchParams(fields).toString()
      const postUrl = absUrl(decodeBasicEntities(action), embedUrl)
      const posted = await postHtml(postUrl, body, signal, {
        Referer: embedUrl,
        Origin: `${new URL(embedUrl).origin}`,
        'User-Agent': UA_DESKTOP,
      })
      if (posted) {
        direct = extractPlaybackUrl(posted)
        credential = extractPlaybackCredential(posted) || credential
      }
    }
  }

  if (!direct) return ''
  direct = absUrl(direct, embedUrl)
  if (!/^https?:\/\//i.test(direct)) return ''
  const playbackHeaders = {
    'User-Agent': UA_DESKTOP,
    Referer: embedUrl,
    Origin: new URL(embedUrl).origin,
  }
  if (credential) playbackHeaders['X-XVS-Playback'] = credential
  rememberResolvedMediaHeaders(direct, playbackHeaders)
  console.log('[Vimeos] Resolved:', direct.substring(0, 90))
  return direct
})

// --- STREAMASIA ---
// /e/ es solo un wrapper con un iframe /player/?src=%2Fapi%2Ftg-stream%3F…
// Ese endpoint api/tg-stream devuelve directamente el master HLS (con URIs
// relativas de variantes/audio), así que la URL API es el stream reproducible.
addResolver('streamasia', ['streamasia.live'], async (url, signal) => {
  const html = await fetchPage(url, undefined, { 'User-Agent': UA_DESKTOP }, signal)
  if (!html) return ''
  const iframe = re1(html, /<iframe[^>]+src=["']([^"']+)["']/i).replace(/&amp;/g, '&')
  if (!iframe) return ''
  const playerUrl = absUrl(iframe, url)
  let apiPath = ''
  try { apiPath = new URL(playerUrl).searchParams.get('src') || '' } catch { /* ignorado */ }
  if (!apiPath) return ''
  const apiUrl = absUrl(apiPath, playerUrl)
  if (!/^https?:\/\//i.test(apiUrl)) return ''
  const playlist = await fetchPage(apiUrl, playerUrl, { 'User-Agent': UA_DESKTOP }, signal)
  if (detectTextMediaType(playlist) === 'hls') {
    console.log('[Streamasia] Resolved:', apiUrl.substring(0, 90))
    return apiUrl
  }
  return ''
})

// --- STREAMPLAY / POWVIDEO / VUDEO / WOLFSTREAM ---
// Hosts clÃ³nicos con el player dentro de eval(function(p,a,c,k,e,d)...)
// o con sources:[{file:"..."}] plano. Comparten el flujo genÃ©rico.
async function resolvePackedJsHost(url, signal) {
  const html = await fetchPage(url, url, { 'User-Agent': UA_DESKTOP }, signal)
  if (!html) return ''
  if (isDeadPage(html)) return DEAD_LINK

  // 1. sources plano
  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)

  // 2. JS empaquetado
  const decoded = decodePackedJs(html)
  if (decoded) {
    const hls = extractFromUnpacked(decoded, url) || extractHlsFromLinks(decoded, url)
    if (hls) return hls
    const m = decoded.match(/https?:\/\/[^\s"']+\.(?:m3u8|mp4|mpd|webm|m4v)[^\s"']*/i)
    if (m) return m[0]
  }

  // 3. unpackPackedScripts (multi-bloque eval)
  for (const block of unpackPackedScripts(html)) {
    const m = block.match(/(https?:\/\/[^\s"']+\.(?:m3u8|mp4|mpd|webm|m4v)[^\s"']*)/i)
    if (m) return absUrl(m[1], url)
  }

  // 4. m3u8/mp4 suelto en la pÃ¡gina
  const direct = re1(html, MEDIA_URL_ANYWHERE_RE)
  if (direct && !samePageUrl(direct, url)) return direct
  return ''
}

addResolver('streamplay', [
  'streamplay.to', 'streamplay.me', 'streamplay.cc', 'streamplay.top',
  'streamplay.lol', 'stape.fun', 'watchadsontape.com',
], resolvePackedJsHost)

addResolver('powvideo', [
  'powvideo.org', 'powwideo.org', 'powvideo.net', 'powvideo.cc',
  'powvldeo.me', 'povwideo.cc',
], resolvePackedJsHost)

addResolver('vudeo', [
  'vudeo.io', 'vudeo.ws', 'vudeo.net', 'vudeo.co', 'vudeo.cc',
], resolvePackedJsHost)

addResolver('wolfstream', [
  'wolfstream.tv', 'wolfstream.se', 'wolf-stream.tv', 'aparat.cam', 'leakslove.net', 'tenstream.net', 'tube279.com',
], resolvePackedJsHost)

// --- VIDGUARD / VGEMBED ---
// VidGuard sirve un blob hex en una etiqueta SVG/objet o un eval con
// `window.__` que la pÃ¡gina decodifica en JS. Intentamos la ruta estÃ¡tica:
// decodePackedJs + sources; si no hay nada Ãºtil queda como embed.
addResolver('vidguard', [
  'vgembed.com', 'vid-guard.com', 'vembed.net', 'vgfplay.com',
  'bembed.net', 'listeamed.net', 'vidguard.to', 'embedv.net', 'v6embed.net', 'bigbuttshub2.com',
], async (url, signal) => {
  const html = await fetchPage(url, undefined, { 'User-Agent': UA_DESKTOP }, signal)
  if (!html) return ''
  if (isDeadPage(html) || /Not Found/i.test(html.slice(0, 800))) return DEAD_LINK

  // decodePackedJs cubre la variante eval(function(p,a,c,k,e,d)...)
  const decoded = decodePackedJs(html)
  if (decoded) {
    const hls = extractHlsFromLinks(decoded, url) || extractFromUnpacked(decoded, url)
    if (hls) return hls
    const m = decoded.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/i)
    if (m) return m[0]
  }

  const sources = scrapeSources(html)
  if (sources.length) return pickSource(sources)
  return ''
})

// --- EMBED69 / CUEVANA EMBED ---
addResolver('embed69', ['embed69.org', 'cuevanapro.org'], async (url, signal) => {
  const html = await fetchPage(url, undefined, {}, signal)

  // Extract PoW parameters
  const challenge = re1(html, /POW_CHALLENGE\s*=\s*'([^']+)'/)
  const difficulty = parseInt(re1(html, /POW_DIFFICULTY\s*=\s*(\d+)/) || '3', 10)
  const salt = re1(html, /POW_SALT\s*=\s*'([^']+)'/)

  if (difficulty > 5) return ''

  if (!challenge || !salt) {
    // Fallback: try direct source extraction
    const sources = scrapeSources(html)
    if (sources.length) return pickSource(sources)
    return ''
  }

  // Extract dataLink JSON
  const dataLinkMatch = re1(html, /let\s+dataLink\s*=\s*(\[[\s\S]*?\]);/)
  if (!dataLinkMatch) return ''

  let dataLink
  try {
    dataLink = JSON.parse(dataLinkMatch)
  } catch {
    return ''
  }
  if (!Array.isArray(dataLink)) return ''

  // Solve PoW: find nonce such that SHA-256(challenge + nonce) starts with `difficulty` zeros
  // Then derive AES key from SHA-256(challenge + nonce + salt)
  const prefix = '0'.repeat(difficulty)
  let nonce = 0
  let aesKey = null
  const t0 = Date.now()

  for (let n = 0; n < 10000000; n++) {
    const powData = challenge + n
    const powHash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(powData))
      )
    ).map(b => b.toString(16).padStart(2, '0')).join('')

    if (powHash.startsWith(prefix)) {
      nonce = n
      // AES key = SHA-256(challenge + nonce + salt)
      aesKey = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + n + salt))
      )
      break
    }
    // Yield to event loop every 1000 iterations
    if (n % 1000 === 0) {
      // Wall-clock cap: el Promise.race del caller devuelve '' a los 30s
      // pero el bucle seguía hasheando minutos en background.
      if (signal?.aborted || Date.now() - t0 > 30000) return ''
      await new Promise(r => setTimeout(r, 0))
    }
  }

  if (!aesKey) return ''

  // Decrypt AES-CBC
  async function decryptAES(encryptedBase64) {
    try {
      const raw = Uint8Array.from(atob(encryptedBase64), c => c.charCodeAt(0))
      const iv = raw.slice(0, 16)
      const ciphertext = raw.slice(16)
      const key = await crypto.subtle.importKey('raw', aesKey.slice(0, 32), { name: 'AES-CBC' }, false, ['decrypt'])
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, ciphertext)
      return new TextDecoder().decode(decrypted)
    } catch {
      return ''
    }
  }

  // Decrypt all links and collect resolved URLs
  // Cap + chequeo de abort: un dataLink hostil con miles de sortedEmbeds
  // encadenaba miles de crypto.subtle.decrypt en background aunque el
  // caller ya hubiera abandonado por timeout (mismo cap que resolveEmbed69All).
  const resolved = []
  for (const file of dataLink) {
    if (!file.sortedEmbeds) continue
    for (const embed of file.sortedEmbeds) {
      if (resolved.length >= 40 || signal?.aborted) break
      if (embed.link && typeof embed.link === 'string') {
        const decrypted = await decryptAES(embed.link)
        if (decrypted) {
          resolved.push({
            server: embed.servername,
            url: decrypted,
            lang: file.video_language,
          })
        }
      }
    }
  }

  // Return the first resolved URL (prefer voe > streamwish > others)
  const priority = ['voe', 'streamwish', 'filemoon', 'vidhide', 'doodstream']
  for (const p of priority) {
    const found = resolved.find(r => r.server === p)
    if (found) return found.url
  }
  if (resolved.length) return resolved[0].url
  return ''
})

// Export the full list of decrypted embed69 servers
export async function resolveEmbed69All(url, signal, depth = 0) {
  if (depth >= 3) {
    console.log('[embed69] Max redirect depth reached for', url?.substring(0, 80))
    return []
  }
  const html = await fetchPage(url, undefined, {}, signal)

  if (!html) {
    console.log('[embed69] Empty page from', url)
    return []
  }

  // If the page has an iframe to embed69.org, follow it
  const iframeMatch = re1(html, /<iframe[^>]+src=["']([^"']*embed69\.org[^"']+)["']/i)
  if (iframeMatch) {
    const next = absUrl(iframeMatch, url)
    if (next !== url) {
      console.log('[embed69] Found iframe to embed69.org, following:', iframeMatch.substring(0, 80))
      return resolveEmbed69All(next, signal, depth + 1)
    }
  }

  // Check for JS redirect to embed69.org
  const jsRedirect = re1(html, /(?:window\.location|location\.href|document\.location)\s*=\s*["']([^"']*embed69\.org[^"']+)["']/i)
  if (jsRedirect) {
    const next = absUrl(jsRedirect, url)
    if (next !== url) {
      console.log('[embed69] Found JS redirect to embed69.org, following:', jsRedirect.substring(0, 80))
      return resolveEmbed69All(next, signal, depth + 1)
    }
  }

  // Check for meta refresh redirect
  const metaRefresh = re1(html, /<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>]+)/i)
  if (metaRefresh && /embed69\.org/i.test(metaRefresh)) {
    const next = absUrl(metaRefresh, url)
    if (next !== url) {
      console.log('[embed69] Found meta refresh to embed69.org, following:', metaRefresh.substring(0, 80))
      return resolveEmbed69All(next, signal, depth + 1)
    }
  }

  const challenge = re1(html, /POW_CHALLENGE\s*=\s*'([^']+)'/)
  const difficulty = parseInt(re1(html, /POW_DIFFICULTY\s*=\s*(\d+)/) || '3', 10)
  const salt = re1(html, /POW_SALT\s*=\s*'([^']+)'/)

  // Esquema sin PoW (repelis28/embed69 nuevo): LINK_CHALLENGE y LINK_SALT
  // fijos en la pÃ¡gina; la clave AES-CBC es SHA-256(challenge + salt).
  const linkChallenge = re1(html, /LINK_CHALLENGE\s*=\s*'([^']+)'/)
  const linkSalt = re1(html, /LINK_SALT\s*=\s*'([^']+)'/)

  const dataLinkMatch = re1(html, /dataLink\s*=\s*(\[[\s\S]*?\]);/)
  let dataLink = null
  try { dataLink = dataLinkMatch ? JSON.parse(dataLinkMatch) : null } catch { dataLink = null }
  if (dataLink !== null && !Array.isArray(dataLink)) dataLink = null

  let aesKey = null
  if (challenge && salt && difficulty <= 5) {
    console.log('[embed69] POW challenge found, difficulty=' + difficulty + ', solving...')
    const prefix = '0'.repeat(difficulty)
    const powStart = Date.now()
    for (let n = 0; n < 10000000; n++) {
      const powData = challenge + n
      const powHash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(powData)))
      ).map(b => b.toString(16).padStart(2, '0')).join('')

      if (powHash.startsWith(prefix)) {
        aesKey = new Uint8Array(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + n + salt))
        )
        break
      }
      if (n % 1000 === 0) {
        if (signal?.aborted) return []
        if (Date.now() - powStart > 30000) break // wall-clock cap (hostias PoW lentos)
        await new Promise(r => setTimeout(r, 0))
      }
    }
  } else if (linkChallenge && linkSalt && dataLink) {
    aesKey = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(linkChallenge + linkSalt))
    )
  }

  if (!aesKey || !dataLink) {
    console.log('[embed69] No POW challenge found in', url, '(len=' + html.length + ')')
    // Fallback: try to extract direct video URLs from the page
    const sources = scrapeSources(html)
    if (sources.length) {
      console.log('[embed69] Found direct sources:', sources.length)
      return sources.map(s => ({ server: 'direct', url: s.url, lang: '' }))
    }
    return []
  }

  async function decryptAES(encryptedBase64) {
    try {
      const raw = Uint8Array.from(atob(encryptedBase64), c => c.charCodeAt(0))
      const iv = raw.slice(0, 16)
      const ciphertext = raw.slice(16)
      const key = await crypto.subtle.importKey('raw', aesKey.slice(0, 32), { name: 'AES-CBC' }, false, ['decrypt'])
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, ciphertext)
      return new TextDecoder().decode(decrypted)
    } catch { return '' }
  }

  const resolved = []
  const seenUrl = new Set()
  for (const file of dataLink) {
    if (!file.sortedEmbeds) continue
    for (const embed of file.sortedEmbeds) {
      // Cap + abort: una página hostil con miles de embeds pinaba la CPU
      // (cada decryptAES es un await crypto.subtle).
      if (resolved.length >= 40 || signal?.aborted) break
      if (embed.link && typeof embed.link === 'string') {
        const decrypted = await decryptAES(embed.link)
        // Solo http(s): un payload descifrado javascript:/data: pasaba
        // isBlockedStream y salía como stream 'embed' ejecutable.
        if (decrypted && /^https?:\/\//i.test(decrypted) && !seenUrl.has(decrypted)) {
          seenUrl.add(decrypted)
          resolved.push({ server: embed.servername, url: decrypted, lang: file.video_language })
        }
      }
    }
    if (resolved.length >= 40 || signal?.aborted) break
  }
  console.log('[embed69] Resolved', resolved.length, 'servers from', url)
  return resolved
}


// --- MEGAPLAY ---
const MEGAPLAY_KEY_STR = 'i?LMTAx0Q6,:}50U'
const MEGAPLAY_IV_STR = "W0;27ToaUpl_P%'c"

function megaplayBytes(text) {
  return Uint8Array.from(String(text), c => c.charCodeAt(0) & 0xff)
}

async function megaplayDecrypt(encB64Url) {
  const b64 = String(encB64Url || '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
  const cipher = Uint8Array.from(atob(padded), c => c.charCodeAt(0))
  const keyBytes = new Uint8Array(32)
  keyBytes.set(megaplayBytes(MEGAPLAY_KEY_STR).slice(0, 16), 0)
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: megaplayBytes(MEGAPLAY_IV_STR) }, key, cipher)
  return new TextDecoder().decode(plain)
}

function megaplayFileOf(sources) {
  return (typeof sources?.file === 'string' && sources.file)
    || (Array.isArray(sources) && typeof sources[0]?.file === 'string' && sources[0].file)
    || ''
}

async function megaplaySourceFromResponse(data) {
  if (!data || typeof data !== 'object') return ''
  if (typeof data.enc === 'string' && data.enc) {
    let plain = ''
    try { plain = await megaplayDecrypt(data.enc) } catch { plain = '' }
    if (plain) {
      let parsed = null
      try { parsed = JSON.parse(plain) } catch { parsed = null }
      const url = megaplayFileOf(parsed?.sources) || (typeof parsed?.file === 'string' ? parsed.file : '')
      if (url) return url.replace(/\\/g, '').trim()
      if (/^https?:\/\//i.test(plain) || plain.includes('.m3u8')) return plain.replace(/\\/g, '').trim()
    }
  }
  return megaplayFileOf(data.sources).replace(/\\/g, '').trim()
}

addResolver('megaplay', ['megaplay.buzz'], async (url, signal) => {
  let embed
  try { embed = new URL(url) } catch { return '' }
  const page = await fetchPage(embed.toString(), embed.toString(), {
    'User-Agent': UA_DESKTOP,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  }, signal)
  if (!page || isDeadPage(page)) return isDeadPage(page) ? DEAD_LINK : ''
  const playerTag = page.match(/<div\b[^>]*id=["']megaplay-player["'][^>]*>/i)?.[0]
    || page.match(/<div\b[^>]*data-id=["'][^"']+["'][^>]*id=["']megaplay-player["'][^>]*>/i)?.[0]
    || ''
  const mediaId = htmlAttr(playerTag, 'data-id') || page.match(/id=["']megaplay-player["'][^>]*data-id=["']([^"']+)/i)?.[1] || ''
  if (!mediaId) return ''
  const sParam = embed.searchParams.get('s')
  const sQuery = sParam ? `&s=${encodeURIComponent(sParam)}` : ''
  const apiHeaders = {
    'User-Agent': UA_DESKTOP,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    'Referer': `${embed.origin}/`,
    'Origin': embed.origin,
  }
  const fetchSources = async (endpoint) => {
    const raw = await fetchPage(`${embed.origin}/stream/${endpoint}?id=${encodeURIComponent(mediaId)}${sQuery}`, `${embed.origin}/`, apiHeaders, signal)
    if (!raw) return null
    try { return JSON.parse(raw) } catch { return null }
  }
  const [defSources, newSources] = await Promise.all([fetchSources('getSources'), fetchSources('getSourcesNew')])
  const streamUrl = (await megaplaySourceFromResponse(defSources)) || (await megaplaySourceFromResponse(newSources))
  if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) return ''
  rememberResolvedMediaHeaders(streamUrl, {
    'User-Agent': UA_DESKTOP,
    'Referer': `${embed.origin}/`,
    'Origin': embed.origin,
  })
  if (!/\.m3u8(?:[?#]|$)/i.test(streamUrl)) rememberResolvedMediaType(streamUrl, 'hls')
  return streamUrl
})

// --- KISSKH ---
function kisskhStringToWords(str) {
  const words = []
  for (let i = 0; i < str.length; i++) {
    words[i >>> 2] |= (0xff & str.charCodeAt(i)) << (24 - (i % 4) * 8)
  }
  return [words, str.length]
}

function kisskhWordsToHex(words, byteLength) {
  let out = ''
  for (let i = 0; i < byteLength; i++) {
    const b = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff
    out += b.toString(16).padStart(2, '0')
  }
  return out
}

const kisskhCrypto = (() => {
  const keySchedule = [
    0x4f6bdaa3, -0x61d07350, 0x7f5e722d, -0x61210cec,
    0x536620a8, -0x32b653e8, -0x4de821cb, 0x2cc92d21,
    -0x73412227, 0x41f771c1, -0xc1f500c, -0x20d67d2b,
    0x2dadde47, 0x6c5aaf86, -0x6045ff8e, 0x409382a7,
    -0x6417db2, -0x6a1bd238, 0xa5e2dba, 0x4acdaf1d,
    0x54c72698, -0x3edcf4b0, -0x3482d916, -0x7e4f7609,
    -0x6c9fb16c, 0x524345c4, -0x66c19cd2, 0x188eead9,
    -0x351884c7, -0x675bc103, 0x19a5dd3, 0x1914b70a,
    -0x4fb1e313, 0x28ea2210, 0x29707fc3, 0x3064c8c9,
    -0x17593e17, -0x3fb31c07, -0x16c363c6, -0x26a7ab0d,
    -0x4b793324, 0x74ca2f25, -0x62094ce1, 0x44aee7ec,
  ]
  const T0 = [], T1 = [], T2 = [], T3 = [], SBox = [], d = []
  for (let i = 0; i < 256; i++) d[i] = i < 128 ? i << 1 : (i << 1) ^ 0x11b
  let p = 0, q = 0
  for (let i = 0; i < 256; i++) {
    let x = q ^ (q << 1) ^ (q << 2) ^ (q << 3) ^ (q << 4)
    x = (x >>> 8) ^ (0xff & x) ^ 0x63
    SBox[p] = x
    const xtime = d[p], y = d[d[xtime]], z = 0x101 * d[x] ^ 0x1010100 * x
    T0[p] = (z << 24) | (z >>> 8)
    T1[p] = (z << 16) | (z >>> 16)
    T2[p] = (z << 8) | (z >>> 24)
    T3[p] = z
    p ? (p = xtime ^ d[d[d[y ^ xtime]]], q ^= d[d[q]]) : (p = q = 1)
  }
  function encryptBlock(words, offset) {
    const iv = offset === 0
      ? [0x1504af3, 0x56e619cf, 0x2e42bba6, -0x73c08f07]
      : words.slice(offset - 4, offset)
    for (let i = 0; i < 4; i++) words[offset + i] ^= iv[i]
    let s0 = words[offset] ^ keySchedule[0]
    let s1 = words[offset + 1] ^ keySchedule[1]
    let s2 = words[offset + 2] ^ keySchedule[2]
    let s3 = words[offset + 3] ^ keySchedule[3]
    let k = 4
    for (let round = 1; round < 10; round++) {
      const t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 0xff] ^ T2[(s2 >>> 8) & 0xff] ^ T3[s3 & 0xff] ^ keySchedule[k++]
      const t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 0xff] ^ T2[(s3 >>> 8) & 0xff] ^ T3[s0 & 0xff] ^ keySchedule[k++]
      const t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 0xff] ^ T2[(s0 >>> 8) & 0xff] ^ T3[s1 & 0xff] ^ keySchedule[k++]
      s3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 0xff] ^ T2[(s1 >>> 8) & 0xff] ^ T3[s2 & 0xff] ^ keySchedule[k++]
      s0 = t0; s1 = t1; s2 = t2
    }
    const t0 = ((SBox[s0 >>> 24] << 24) | (SBox[(s1 >>> 16) & 0xff] << 16) | (SBox[(s2 >>> 8) & 0xff] << 8) | SBox[s3 & 0xff]) ^ keySchedule[k++]
    const t1 = ((SBox[s1 >>> 24] << 24) | (SBox[(s2 >>> 16) & 0xff] << 16) | (SBox[(s3 >>> 8) & 0xff] << 8) | SBox[s0 & 0xff]) ^ keySchedule[k++]
    const t2 = ((SBox[s2 >>> 24] << 24) | (SBox[(s3 >>> 16) & 0xff] << 16) | (SBox[(s0 >>> 8) & 0xff] << 8) | SBox[s1 & 0xff]) ^ keySchedule[k++]
    s3 = ((SBox[s3 >>> 24] << 24) | (SBox[(s0 >>> 16) & 0xff] << 16) | (SBox[(s1 >>> 8) & 0xff] << 8) | SBox[s2 & 0xff]) ^ keySchedule[k++]
    words[offset] = t0
    words[offset + 1] = t1
    words[offset + 2] = t2
    words[offset + 3] = s3
  }
  return { encryptBlock }
})()

function kisskhHashString(str) {
  let hash = 0
  for (let i = 0; i < str.length; i++) hash = (hash << 5) - hash + str.charCodeAt(i)
  return hash
}

function kisskhPadString(str) {
  const padLen = 16 - (str.length % 16)
  return str + String.fromCharCode(padLen).repeat(padLen)
}

function kisskhGetKey(episodeId, isSub = false) {
  const guid = isSub ? 'VgV52sWhwvBSf8BsM3BRY9weWiiCbtGp' : '62f176f3bb1b5b8e70e39932ad34a0c7'
  const appName = 'kisskh'
  const trim48 = v => String(v || '').substring(0, 48)
  const parts = [
    '', String(episodeId), null, 'mg3c3b04ba', '2.8.10', guid, 4830201,
    trim48(appName), trim48(appName.toLowerCase()), trim48(appName),
    appName, appName, appName, '00', '',
  ]
  const hash = kisskhHashString(parts.join('|'))
  parts.splice(1, 0, hash)
  const padded = kisskhPadString(parts.join('|'))
  const [words, byteLen] = kisskhStringToWords(padded)
  for (let i = 0; i < words.length; i += 4) kisskhCrypto.encryptBlock(words, i)
  return kisskhWordsToHex(words, byteLen).toUpperCase()
}

addResolver('kisskh', ['kisskh.co', 'kisskh.do', 'kisskh.is'], async (url, signal) => {
  let watch
  try { watch = new URL(url) } catch { return '' }
  const episodeId = watch.searchParams.get('ep') || watch.searchParams.get('episode') || ''
  if (!/^\d+$/.test(episodeId)) return ''
  const kkey = kisskhGetKey(episodeId, false)
  const api = `${watch.origin}/api/DramaList/Episode/${episodeId}.png?err=false&ts=&time=&kkey=${kkey}`
  const raw = await fetchPage(api, `${watch.origin}/`, {
    'User-Agent': UA_DESKTOP,
    'Accept': 'application/json, text/plain, */*',
    'Referer': `${watch.origin}/`,
  }, signal)
  if (!raw) return ''
  let data
  try { data = JSON.parse(raw) } catch { return '' }
  let video = data?.Video || data?.Video_tmp || ''
  if (video.startsWith('//')) video = 'https:' + video
  if (video && /^https?:\/\//i.test(video)) {
    rememberResolvedMediaHeaders(video, {
      'User-Agent': UA_DESKTOP,
      'Referer': `${watch.origin}/`,
      'Origin': watch.origin,
    })
    return video
  }
  const thirdParty = data?.ThirdParty || ''
  return /^https?:\/\//i.test(thirdParty) ? thirdParty : ''
})

// --- VIDNEST ---
const VIDNEST_ALPHABET = 'RB0fpH8ZEyVLkv7c2i6MAJ5u3IKFDxlS1NTsnGaqmXYdUrtzjwObCgQP94hoeW+/='
const VIDNEST_REVERSE = (() => {
  const map = new Map()
  for (let i = 0; i < VIDNEST_ALPHABET.length; i++) map.set(VIDNEST_ALPHABET[i], i)
  return map
})()

function decodeVidnestBase64(input) {
  let padded = String(input || '')
  const mod = padded.length % 4
  if (mod) padded += '='.repeat(4 - mod)
  const bytes = []
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = VIDNEST_REVERSE.get(padded[i]) ?? 64
    const c1 = VIDNEST_REVERSE.get(padded[i + 1]) ?? 64
    const c2 = padded[i + 2] === '=' ? 64 : (VIDNEST_REVERSE.get(padded[i + 2]) ?? 64)
    const c3 = padded[i + 3] === '=' ? 64 : (VIDNEST_REVERSE.get(padded[i + 3]) ?? 64)
    bytes.push(((c0 << 2) | (c1 >> 4)) & 0xff)
    if (c2 !== 64) bytes.push((((c1 & 0x0f) << 4) | (c2 >> 2)) & 0xff)
    if (c3 !== 64) bytes.push((((c2 & 0x03) << 6) | c3) & 0xff)
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function decryptVidnestPayload(payload) {
  try { return JSON.parse(decodeVidnestBase64(payload)) } catch { return null }
}

const VIDNEST_V2_SECRET = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2'

function vidnestNonce() {
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function vidnestBytesFromB64Url(input) {
  let s = String(input || '').replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const raw = atob(s)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

async function decryptVidnestV2(payload, nonce) {
  try {
    if (!payload || payload.v !== 2 || !payload.d) return payload?.data || payload
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return null
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`${nonce}|${VIDNEST_V2_SECRET}`))
    const key = await subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt'])
    const bytes = vidnestBytesFromB64Url(payload.d)
    if (bytes.length < 29) return null
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12) },
      key,
      bytes.slice(12),
    )
    const text = new TextDecoder().decode(plain)
    try { return JSON.parse(text) } catch { return text }
  } catch { return null }
}

function vidnestPushCandidate(out, value, inheritedHeaders, depth = 0) {
  if (!value || depth > 5) return
  if (Array.isArray(value)) {
    for (const item of value) vidnestPushCandidate(out, item, inheritedHeaders, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  const headers = value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers)
    ? { ...(inheritedHeaders || {}), ...value.headers }
    : inheritedHeaders
  const type = value.type || value.format || value.mimeType || ''
  const quality = value.quality || value.label || value.resolution || ''
  const lang = value.language || value.lang || ''
  for (const field of ['url', 'file', 'playlist', 'link', 'src']) {
    const v = value[field]
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
      out.push({ url: v, headers, type, quality, lang })
    } else if (Array.isArray(v) || (v && typeof v === 'object')) {
      vidnestPushCandidate(out, v, headers, depth + 1)
    }
  }
  for (const key of ['streams', 'sources', 'data', 'stream', 'result']) {
    if (value[key]) vidnestPushCandidate(out, value[key], headers, depth + 1)
  }
}

function vidnestCandidates(server, root) {
  void server
  const out = []
  vidnestPushCandidate(out, root, root?.headers)
  const seen = new Set()
  return out.filter(c => {
    if (!c.url || seen.has(c.url)) return false
    seen.add(c.url)
    return true
  })
}

function vidnestTypeScore(candidate) {
  const type = String(candidate.type || '').toLowerCase()
  const url = String(candidate.url || '').toLowerCase()
  if (type.includes('hls') || type.includes('mpegurl') || /\.m3u8(?:[?#]|$)/.test(url)) return 0
  if (type.includes('mp4') || /\.mp4(?:[?#]|$)/.test(url)) return 1
  if (type.includes('dash') || /\.mpd(?:[?#]|$)/.test(url)) return 2
  return 3
}

function vidnestMediaType(candidate) {
  const score = vidnestTypeScore(candidate)
  return score === 0 ? 'hls' : score === 1 ? 'mp4' : score === 2 ? 'dash' : ''
}

addResolver('vidnest', ['vidnest.fun'], async (url, signal) => {
  let embed
  try { embed = new URL(url) } catch { return '' }
  const parts = embed.pathname.split('/').filter(Boolean)
  const kind = parts[0]
  const tmdbId = parts[1]
  if (!/^\d+$/.test(tmdbId || '')) return ''
  const tail = kind === 'tv' ? `tv/${tmdbId}/${parts[2] || 1}/${parts[3] || 1}`
    : kind === 'movie' ? `movie/${tmdbId}` : ''
  if (!tail) return ''
  const apiBase = 'https://promox.vidnest.fun'
  const baseHeaders = {
    'User-Agent': UA_DESKTOP,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://vidnest.fun/',
    'Origin': 'https://vidnest.fun',
  }
  const servers = ['primesrc', 'flixhq', 'vidlink', 'allmovies', 'hollymoviehd', 'vidzee']
  for (const server of servers) {
    if (signal?.aborted) return ''
    const nonce = vidnestNonce()
    const api = `${apiBase}/${server}/${tail}?_n=${encodeURIComponent(nonce)}`
    const raw = await fetchPage(api, 'https://vidnest.fun/', baseHeaders, signal)
    if (!raw) continue
    let payload
    try { payload = JSON.parse(raw) } catch { continue }
    const root = payload?.encrypted
      ? decryptVidnestPayload(payload.data)
      : await decryptVidnestV2(payload, nonce)
    if (!root || typeof root !== 'object') continue
    const candidates = vidnestCandidates(server, root)
    candidates.sort((a, b) => vidnestTypeScore(a) - vidnestTypeScore(b))
    const picked = candidates.find(c => c.url && /^https?:\/\//i.test(c.url) && vidnestTypeScore(c) < 3)
    if (!picked) continue
    const mediaHeaders = { ...baseHeaders, ...(picked.headers || {}) }
    delete mediaHeaders.Origin
    rememberResolvedMediaHeaders(picked.url, mediaHeaders)
    const type = vidnestMediaType(picked)
    if (type) rememberResolvedMediaType(picked.url, type)
    return picked.url
  }
  return ''
})

// --- GENERIC FALLBACK ---
async function genericResolve(url, signal) {
  const html = await fetchPage(url, undefined, {}, signal)
  // Página muerta confirmada (404, "file deleted", parking): el embed no
  // debe llegar a la lista — el WebView solo enseñaría la página muerta.
  if (isDeadPage(html) || isDeadEmbedPage(html, url)) return DEAD_LINK
  // Endpoints tipo redirector.php/master.txt: la propia respuesta ya es el
  // playlist HLS/DASH. Devolver la URL permite reproducirla directamente en
  // vez de descartarla por no llevar extensión .m3u8/.mpd.
  const textMediaType = detectTextMediaType(html)
  if (textMediaType) return { url, mediaStreamType: textMediaType }
  const sources = scrapeSources(html)
  if (sources.length) {
    const picked = pickSource(sources)
    if (picked && !samePageUrl(picked, url)) return picked
  }
  // Try video/source tags
  const videoSrc = re1(html, /<video[^>]+src=["']([^"']+)/) || re1(html, /<source[^>]+src=["']([^"']+)/)
  if (videoSrc && !samePageUrl(videoSrc, url)) return absUrl(videoSrc, url)
  // Try m3u8/mp4 anywhere
  const directUrl = re1(html, MEDIA_URL_ANYWHERE_RE)
  if (directUrl && !samePageUrl(directUrl, url)) return directUrl
  // Eval-packed player configs (ghbrisk/premilkyway, vidhide-style hls2/â€¦):
  // el HTML crudo no expone la URL â€” desempaquetar cada bloque eval.
  for (const block of unpackPackedScripts(html)) {
    const m3u8 = block.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i)
    if (m3u8) return m3u8[0]
    const file = block.match(/file\s*:\s*["']([^"']+\.(?:m3u8|mp4|mkv|mpd|webm|m4v)[^"']*)["']/i)
    if (file && !samePageUrl(file[1], url)) return absUrl(file[1], url)
    // protocol-relative tambiÃ©n (//cdn.host/...mp4 â€” MDCore.wurl style)
    const mp4 = block.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:m3u8|mp4|mkv|mpd|webm|m4v)[^"'\s<>]*/i)
    if (mp4) return mp4[0].startsWith('//') ? 'https:' + mp4[0] : mp4[0]
  }
  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
    const src = m[1].trim()
    if (!src || /^about:|^javascript:|^data:/i.test(src)) continue
    const abs = absUrl(src, url)
    if (!abs || samePageUrl(abs, url) || !/^https?:\/\//i.test(abs)) continue
    if (findResolver(abs)) return abs
  }
  return ''
}

// ===================== PUBLIC API =====================

// Find resolver for a URL
function findResolver(url) {
  if (!url) return null
  let host
  try { host = new URL(url).hostname.toLowerCase() } catch { return null }
  const labels = host.split('.')
  for (const r of resolvers) {
    if (r.domains.some(d => d.includes('.')
      ? host === d || host.endsWith(`.${d}`)
      // Umbral 3 (antes 4): 'voe' es catch-all intencionado — rota mirrors
      // cortos constantemente y con el cap de 4 un mirror nuevo tipo
      // 'voexyz.com' no casaba ni como label exacto ni como prefijo.
      : labels.some(label => label === d || (d.length >= 3 && label.startsWith(d))))) return r
  }
  return null
}

// Resolve an embed URL to a direct playable URL.
// Returns the direct URL string, or '' if resolution failed.
// Recursively resolves if the result is still an embed URL (up to 3 levels).
// Dominio canonico VIVO por servicio (sonda DNS/HTTP dic/2026 + los
// canonicals que usa Alfa en sus .json). Los hosts de video rotan mirrors
// sin parar: cuando el dominio del embed esta muerto (NXDOMAIN) los resolvers
// fallaban sin remedio aunque el video existiera. Los video IDs son
// compartidos entre mirrors del mismo servicio â€” reintentar en el canonical
// rescata el stream (Alfa hace lo mismo reescribiendo a su canonical).
const CANONICAL_HOST = {
  voe: 'voe.sx',
  doodstream: 'doodstream.com',
  streamtape: 'streamtape.com',
  filemoon: 'filemoon.sx',
  filelions: 'filelions.to',
  mixdrop: 'mixdrop.ag',
  upstream: 'upstream.to',
  uqload: 'uqload.com',
  mp4upload: 'mp4upload.com',
  yourupload: 'yourupload.com',
  streamwish: 'streamwish.com',
  vidhide: 'vidhidevip.com',
  okru: 'ok.ru',
  kwik: 'kwik.cx',
  vidmoly: 'vidmoly.me',
  lulustream: 'lulustream.com',
  maxstream: 'maxstream.org',
  vidoza: 'vidoza.net',
  supervideo: 'supervideo.cc',
  fastplay: 'fastplay.cc',
  fastream: 'fastream.to',
  turbovid: 'turbovid.me',
  sendvid: 'sendvid.com',
  embedgram: 'embedgram.com',
  vidfast: 'vidfast.co',
  streamoupload: 'streamoupload.com',
  embedrise: 'embedrise.com',
  anonstream: 'anonstream.com',
  highstream: 'highstream.co',
  streamruby: 'streamruby.com',
  gostream: 'gostream.site',
  vidara: 'vidara.to',
  vidsonic: 'vidsonic.net',
  streamplay: 'streamplay.to',
  powvideo: 'powvideo.org',
  vudeo: 'vudeo.co',
  wolfstream: 'wolfstream.se',
  vidguard: 'vidguard.to',
  savefiles: 'savefiles.com',
  youdbox: 'youdbox.com',
}

// Reintenta el MISMO resolver con el host cambiado al canonical vivo.
// Devuelve la URL reescrita o null si no aplica.
function toCanonicalUrl(url, resolverName) {
  const canonical = CANONICAL_HOST[resolverName]
  if (!canonical) return null
  try {
    const u = new URL(url)
    if (u.hostname.toLowerCase() === canonical) return null
    u.hostname = canonical
    return u.toString()
  } catch { return null }
}

export async function resolveEmbed(url, depth = 0, signal) {
  if (!url || signal?.aborted) return ''
  // Solo http(s)/magnet: un "embed" javascript:/data: colado desde el
  // scrape devolvía la URL tal cual (el match .mp4 la dejaba pasar).
  if (!/^https?:\/\//i.test(url) && !/^magnet:/i.test(url)) return ''
  // Gate de entrada: un "embed" http://127.0.0.1/… llegaba al player por
  // los early-returns de abajo sin pasar por isFetchableUrl.
  if (/^https?:/i.test(url) && !isFetchableUrl(url)) return ''
  // Already direct
  if (MEDIA_URL_EXT_RE.test(url)) return url
  if (/^magnet:/i.test(url)) return url
  if (/videoplayback/.test(url)) return url
  // Prevent infinite recursion
  if (depth >= 3) return ''

  const resolver = findResolver(url)
  if (resolver) {
    try {
      // 30s timeout per resolver â€” the VOE ALTCHA gate legitimately needs
      // ~25s when the host has to be fetched through slow proxy fallbacks.
      let timer
      // Signal con timeout propio: la race de 30s sin él solo dejaba de
      // esperar — el resolver seguía quemando PoW/fetches en background.
      const raceSig = timeoutSignal(signal, 30000)
      let result = await Promise.race([
        resolver.resolve(url, raceSig),
        new Promise(resolve => { timer = setTimeout(() => resolve(''), 30000); timer.unref?.() }),
      ]).finally(() => clearTimeout(timer))
      // Host del embed muerto â†’ mismo resolver en el canonical vivo.
      // Solo cuando devolvio '' (fetch fallo): DEAD_LINK es 404 real del
      // servicio y el video esta borrado en todos los mirrors.
      if (!result) {
        const canonUrl = toCanonicalUrl(url, resolver.name)
        if (canonUrl && !signal?.aborted) {
          console.log(`[Resolver] ${resolver.name}: host caido, reintentando en canonical`)
          try {
            let timer2
            const raceSig2 = timeoutSignal(signal, 30000)
            result = await Promise.race([
              resolver.resolve(canonUrl, raceSig2),
              new Promise(resolve => { timer2 = setTimeout(() => resolve(''), 30000); timer2.unref?.() }),
            ]).finally(() => clearTimeout(timer2))
            if (result === DEAD_LINK) return DEAD_LINK
          } catch (e) {
            console.warn(`[Resolver] ${resolver.name} canonical failed:`, e?.message || e)
          }
        }
      }
      if (result === DEAD_LINK) return DEAD_LINK
      // Esquema del resultado: solo http(s)/magnet llegan a la UI/player —
      // javascript:/data:/file: extraídos del HTML hostil no salen de aquí.
      if (result && /^\/\//.test(result)) result = 'https:' + result
      if (result && !/^https?:\/\//i.test(result) && !/^magnet:/i.test(result)) result = ''
      // La URL final llega al player (ExoPlayer/mpv): sin este gate un
      // embed hostil devuelve http://127.0.0.1/:8765 → SSRF vía playback.
      if (result && /^https?:/i.test(result) && !isFetchableUrl(result)) result = ''
      if (result) {
        // Resolver que se devuelve a sÃ­ mismo (mega, vimeoâ€¦): el embed es la
        // respuesta â€” re-resolverlo quema el depth y devuelve ''.
        if (result === url) return result
        // If the result is still an embed URL, resolve recursively.
        // /get_video? (streamtape) ya es el stream final â€” sirve el vÃ­deo
        // con redirect 302; re-resolverlo lo fetchÃ©a como pÃ¡gina y muere.
        // Los endpoints declarados como medio por su resolver (streamasia
        // api/tg-stream, pass_md5 de doodstream…) tampoco se re-resuelven:
        // muchos viven en el mismo host del embed y la recursión los trataba
        // como una página HTML nueva.
        const fallbackType = RESOLVER_FALLBACK_MEDIA_TYPE.get(resolver.name)
        if (findResolver(result) && !fallbackType && !MEDIA_URL_EXT_RE.test(result) && !/^magnet:/i.test(result) && !/\/get_video\?/i.test(result)) {
          return await resolveEmbed(result, depth + 1, signal)
        }
        if (fallbackType && !MEDIA_URL_EXT_RE.test(result) && !/^magnet:/i.test(result) && !/videoplayback/i.test(result)) {
          rememberResolvedMediaType(result, fallbackType)
        }
        return result
      }
    } catch (e) {
      console.warn(`[Resolver] ${resolver.name} failed:`, e?.message || e)
    }
  }

  // Generic fallback
  try {
    const genericResult = await genericResolve(url, signal)
    const selfMedia = !!(genericResult && typeof genericResult === 'object' && genericResult.url)
    let result = selfMedia ? genericResult.url : genericResult
    if (result === DEAD_LINK) return DEAD_LINK
    if (result && /^\/\//.test(result)) result = 'https:' + result
    if (result && !/^https?:\/\//i.test(result) && !/^magnet:/i.test(result)) result = ''
    if (result && /^https?:/i.test(result) && !isFetchableUrl(result)) result = ''
    if (result) {
      if (samePageUrl(result, url) && !selfMedia) return ''
      if (findResolver(result) && !MEDIA_URL_EXT_RE.test(result) && !/^magnet:/i.test(result) && !/\/get_video\?/i.test(result)) {
        return await resolveEmbed(result, depth + 1, signal)
      }
      return result
    }
  } catch (e) {
    console.warn('[Resolver] Generic fallback failed:', e?.message || e)
  }

  return ''
}

// resolveEmbed + metadatos de la pÃ¡gina del embed: { url, meta:{title,lang,quality} }
// La pÃ¡gina final de la cadena (tras redirects/gates) es la mÃ¡s fiable.
export async function resolveEmbedWithMeta(url, signal) {
  // Señal hija propia: con la señal compartida del canal, las metas de
  // las N resoluciones paralelas del mismo batch se etiquetaban con la
  // MISMA raíz y el merge ponía el title/lang de un server hermano.
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort()
  if (signal?.aborted) ctrl.abort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  const start = recentPageMetas.length
  let direct
  try {
    direct = await resolveEmbed(url, 0, ctrl.signal)
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
  const metas = recentPageMetas.filter(m => m.sig === ctrl.signal)
  if (!signal) metas.push(...recentPageMetas.slice(start).filter(m => !m.sig))
  const meta = {}
  const directUrl = typeof direct === 'string' ? direct : ''
  // Recorrer de la Ãºltima pÃ¡gina a la primera: la Ãºltima es la pÃ¡gina real
  // del player (los primeros hops suelen ser redirectores o gates).
  for (let i = metas.length - 1; i >= 0; i--) {
    const entry = metas[i]
    const m = entry.meta
    if (!meta.title && m.title) meta.title = m.title
    if (!meta.lang && m.lang) meta.lang = m.lang
    if (!meta.quality && m.quality) meta.quality = m.quality
    if (!meta.mediaStreamType && m.mediaStreamType && directUrl && samePageUrl(entry.url, directUrl)) {
      meta.mediaStreamType = m.mediaStreamType
    }
  }
  const hintedType = directUrl ? resolvedMediaTypeHints.get(directUrl) : ''
  if (!meta.mediaStreamType && hintedType) meta.mediaStreamType = hintedType
  const hintedHeaders = directUrl ? resolvedMediaHeaderHints.get(directUrl) : null
  if (hintedHeaders) meta.mediaHeaders = { ...hintedHeaders }
  return { url: direct, meta }
}

// Lee la playlist m3u8 para sacar la calidad real (RESOLUTION mÃ¡xima del
// master) en vez de adivinar por la URL. Timeout corto: es solo una etiqueta.
export async function probeM3u8Quality(m3u8Url, referer, signal, extraHeaders = {}) {
  try {
    let timer
    const body = await Promise.race([
      fetchPage(m3u8Url, referer, extraHeaders, signal),
      new Promise(r => { timer = setTimeout(() => r(''), 6000); timer.unref?.() }),
    ]).finally(() => clearTimeout(timer))
    if (!body || !body.includes('#EXTM3U')) return ''
    let maxH = 0
    for (const m of body.matchAll(/RESOLUTION=\d+x(\d+)/g)) {
      const h = +m[1]
      if (h > maxH) maxH = h
    }
    if (!maxH) {
      // Playlist sin RESOLUTION: contar variantes â†’ master multi-calidad
      const variants = body.match(/#EXT-X-STREAM-INF/g)
      if (variants && variants.length > 1) return 'HD'
      return ''
    }
    if (maxH >= 2000) return '4K'
    if (maxH >= 1000) return '1080P'
    if (maxH >= 700) return '720P'
    if (maxH >= 450) return '480P'
    return 'SD'
  } catch {
    return ''
  }
}

// Check if a URL is resolvable (has a known resolver or looks like embed)
export function isResolvable(url) {
  if (!url) return false
  if (MEDIA_URL_EXT_RE.test(url)) return true
  if (/^magnet:/i.test(url)) return true
  return findResolver(url) !== null
}

// ¿Hay resolver dedicado para este host? Los embeds sin resolver (páginas de
// canal tipo kisskh/vidnest, pensadas para abrirse en el WebView) no deben
// descartarse cuando la resolución headless no saca URL — su player vive ahí.
export function hasResolver(url) {
  return findResolver(url) !== null
}

// List all resolver names (for debugging)
export function listResolvers() {
  return resolvers.map(r => r.name)
}

