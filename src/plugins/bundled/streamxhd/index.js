// StreamXHD (streamxhd1.com) sports plugin — agenda JSON propia + extracción
// ligera del player. GET /eventos.json → { sports: [{ id, name, icon,
// leagues: [{ name, logo, events: [{ title, league, time, timezone,
// homeTeam, awayTeam, homeLogo, awayLogo, duration, extraTime, status,
// servers: [{ name, url, type, active }] }] }] }] }. Los servers son
// iframes a streamxhd1.com/liveN.php?stream=X — página con player Clappr
// (playbackURL ofuscada + swarmcloud P2P). Se descifra esa URL sin ejecutar
// el documento (lleva adware/secuencias de clicks) y se emite como medio
// directo (HLS/DASH/progresivo según validación); si el descifrado falla, el
// embed original queda como fallback para el resolver headless/WebView.
//
// La hora llega en dos formatos mezclados: ISO con offset propio
// ("2026-12-21T15:00:00-05:00") o "YYYY-MM-DD HH:mm" naive acompañada del
// campo timezone ("America/Lima") — se convierte a ms UTC via Intl.

import { createPlugin } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetTextRedirectChecked, shortSignal } from '../../../utils/httpClient.js'
import { isFetchableUrl } from '../../netguard.js'

// Verificador oficial (streamveri.xyz, dic/2026): streamxhd1.com es el
// dominio principal; .st/.click son los alternativos publicados. NO usar
// streamxhd.com como canonical — sigue sirviendo el mismo JSON pero no está
// en la lista oficial y podría quedar desconectado/cambiado de manos.
const HOSTS = ['https://streamxhd1.com', 'https://streamxhd.click', 'https://streamxhd.st']
const HOST = HOSTS[0] // canonical para Referer de los embeds/player
const EVENTS_TTL = 3 * 60 * 1000
const LIVE_GRACE_MIN = 20 // margen tras duration+extraTime para seguir "live"

let eventsCache = null // { ts, events }
let eventsInflight = null
let eventsHost = null // último mirror oficial que respondió

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'application/json' }

const HLS_URL_RE = /\.m3u8?([?#]|$)/i
const DASH_URL_RE = /\.mpd([?#]|$)/i
const FILE_URL_RE = /\.(mp4|m4v|webm|mkv|mov|ts|m2ts|mpg|mpeg)([?#]|$)/i
const STATIC_OR_TRACKING_RE = /\.(?:js|css|png|jpe?g|gif|webp|svg|ico|woff2?|txt|json|html?)([?#]|$)|(?:^|\/)(?:pixel|beacon|analytics|impression|tracking?)(?:[/?.#]|$)/i
const headerValue = (headers, name) => {
  const wanted = String(name).toLowerCase()
  for (const [k, v] of Object.entries(headers || {})) {
    if (String(k).toLowerCase() === wanted) return Array.isArray(v) ? v[0] : v
  }
  return ''
}

// Tipo de medio reconocible por la extensión del path real. La query no se
// inspecciona: tokens/parámetros de embeds (`stream`, `src`, `next`…) pueden
// contener nombres de archivo ajenos y no convierten una página en directo.
export function mediaTypeFromUrl(url) {
  const u = String(url || '')
  if (!u) return null
  try {
    const path = new URL(u).pathname
    if (HLS_URL_RE.test(path)) return 'hls'
    if (DASH_URL_RE.test(path)) return 'dash'
    if (FILE_URL_RE.test(path)) return 'mp4'
    return null
  } catch {
    if (HLS_URL_RE.test(u)) return 'hls'
    if (DASH_URL_RE.test(u)) return 'dash'
    if (FILE_URL_RE.test(u)) return 'mp4'
    return null
  }
}

// servers[].type del feed. Los tipos directos razonables no deben entrar en
// el flujo de página embed/liveN.php. `direct`/`stream` sin extensión quedan
// como "unknown" y se validan con un sniff ligero antes de emitirse.
export function directTypeForServer(url, srvType = '') {
  const byUrl = mediaTypeFromUrl(url)
  if (byUrl) return byUrl
  const t = String(srvType || '').toLowerCase().trim()
  if (['hls', 'm3u8', 'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'application/mpegurl'].includes(t)) return 'hls'
  if (['dash', 'mpd', 'application/dash+xml'].includes(t)) return 'dash'
  if (['mp4', 'file', 'video', 'mpegts', 'ts', 'm2ts'].includes(t) || /^video\//.test(t)) return 'mp4'
  if (['direct', 'stream'].includes(t)) return 'unknown'
  return null
}

export const isDefinitelyNonMediaUrl = (url) => STATIC_OR_TRACKING_RE.test(String(url || ''))

// GET con redirects revalidados por hop mediante el cliente compartido ya
// existente (Android/CapacitorHttp incluido: usa disableRedirects allí). El
// recorte se aplica al texto devuelto; el sniff además pide Range y usa un
// deadline corto para no convertir un progresivo extensionless en descarga.
async function fetchTextValidated(url, headers = {}, signal, { maxBytes = 400000 } = {}) {
  const response = await httpGetTextRedirectChecked(url, headers, signal, isFetchableUrl, 5)
  return {
    ...response,
    data: String(response.data || '').slice(0, maxBytes),
  }
}

// Sniff acotado para medios extensionless. Range ayuda en servidores que lo
// honran y el deadline corto acota los que no; el texto inspeccionado queda
// capado a 8 KiB tras el fetch validado.
export async function sniffMediaType(url, headers, signal) {
  const { data, headers: rh } = await fetchTextValidated(url, {
    ...headers,
    Accept: 'application/vnd.apple.mpegurl,application/x-mpegURL,application/dash+xml,video/mp4,*/*',
    Range: 'bytes=0-8191',
  }, shortSignal(signal, 2500), { maxBytes: 8192 })
  const text = String(data || '')
  const body = text.replace(/^\uFEFF/, '').trimStart()
  const ct = String(headerValue(rh, 'content-type') || '').toLowerCase()
  if (body.startsWith('#EXTM3U')) return 'hls'
  if (/^(?:<\?xml[^>]*>\s*)?<MPD[\s>]/i.test(body)) return 'dash'
  if (text.slice(4, 8) === 'ftyp') return 'mp4'
  if (/^</.test(body) || /text\/html|javascript|css|image\//.test(ct)) return null
  if (/mpegurl|x-mpegurl|vnd\.apple/.test(ct)) return 'hls'
  if (/dash\+xml/.test(ct)) return 'dash'
  if (/^video\/(?:mp4|webm|x-matroska|quicktime|mp2t)/.test(ct)) return 'mp4'
  return null
}

export async function mapLimit(items, limit, worker) {
  const out = new Array(items.length)
  let next = 0
  const width = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await worker(items[i], i)
    }
  }))
  return out
}

const SPORT_LABEL = {
  football: 'Fútbol', basketball: 'Baloncesto', nfl: 'Fútbol americano',
  tennis: 'Tenis', motorsport: 'Motor', motor: 'Motor', mma: 'MMA',
  boxing: 'Boxeo', baseball: 'Béisbol', hockey: 'Hockey', rugby: 'Rugby',
}

const sportLabel = (id) => SPORT_LABEL[id] || 'Otros'

// El verificador/espejos han servido variantes del JSON con ids en español
// (futbol/tenis/beisbol/automovilismo). Se canonicalizan antes de mapear a
// catálogo/Sofascore — si no, todos esos eventos caían en "Otros".
const SPORT_ALIASES = {
  futbol: 'football', soccer: 'football', baloncesto: 'basketball',
  basquet: 'basketball', tenis: 'tennis', automovilismo: 'motorsport',
  beisbol: 'baseball', boxeo: 'boxing',
}
const canonicalSportId = (id) => {
  const x = String(id || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return SPORT_ALIASES[x] || x
}

// sport id → catalogo. Solo futbol/basketball/tennis/motor tienen pestaña
// propia en Deportes (casadas con los catalogos fctv-*); el resto — NFL y
// cualquier deporte nuevo del JSON— aterriza en sxhd-others.
const SPORT_CAT = { football: 'sxhd-football', basketball: 'sxhd-basketball', tennis: 'sxhd-tennis', motorsport: 'sxhd-motor', motor: 'sxhd-motor' }

// sport id → slug de Sofascore: sin _sofaSport los items quedaban fuera de
// enrichLogos (escudos/liga por Sofascore) y sportIconFor caia al Trophy
// generico — todas las tarjetas y ligas SXHD salian sin icono.
const SOFA_SLUG = {
  football: 'football', basketball: 'basketball', tennis: 'tennis',
  nfl: 'american-football', motorsport: 'motorsport', motor: 'motorsport',
  mma: 'mma', boxing: 'boxing', baseball: 'baseball', hockey: 'ice-hockey',
  rugby: 'rugby',
}

// "2026-12-21 15:00" naive + "America/Lima" → ms UTC. Intl nos dice qué
// wall-time muestra esa zona para un instante; la diferencia con el guess
// UTC es el offset que hay que deshacer.
function zonedToUtc(dateStr, tz) {
  const m = String(dateStr || '').match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!m) return null
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(guess))
    const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, +x.value]))
    return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess)
  } catch {
    return guess // zona desconocida → se toma como UTC
  }
}

// time puede venir ISO ("…T15:00:00-05:00" — Date.parse directo) o naive
// ("2026-12-21 15:00" — se interpreta en event.timezone).
const eventKickoff = (e) =>
  /[+-]\d{2}:?\d{2}$|Z$/.test(String(e.time || ''))
    ? Date.parse(e.time) || null
    : zonedToUtc(e.time, e.timezone)

const eventEnd = (e, kickoff) =>
  kickoff ? kickoff + ((e.duration || 120) + (e.extraTime || 0) + LIVE_GRACE_MIN) * 60000 : null

// La agenda conserva eventos del día anterior; sus servers reusan slugs vivos
// (stream=nbaN), así que abrir el partido viejo reproducía el de hoy. Todo lo
// pasado de su ventana (o marcado terminado por el feed) queda fuera.
const FINISHED_STATUS_RE = /final|finished|ended|complete|full.?time|\bft\b/i
const eventFinished = (e, kickoff = eventKickoff(e)) =>
  FINISHED_STATUS_RE.test(String(e.status || '')) ||
  !!(kickoff && eventEnd(e, kickoff) && Date.now() > eventEnd(e, kickoff))

const slugify = (s) => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'

const eventId = (e) => `sxhd:${e._sport}:${slugify(e._leagueName)}:${slugify(e.title)}`

// La fuente a veces cuela una liga en el deporte equivocado (dic/2026:
// "Liga Nacional de Básquet" viene dentro del contenedor football). Solo se
// corrigen firmas inequívocas — la clasificación por liga manda sobre el
// contenedor porque decide la pestaña de Deportes donde aterriza el evento.
function effectiveSportId(sportId, leagueName) {
  const l = String(leagueName || '')
  if (/\bb[áa]squet(?:bol)?\b|\bbasketball\b|\bnba\b/i.test(l)) return 'basketball'
  return sportId
}

// Aplana sports→leagues→events preservando el deporte y la liga de cada
// evento en _sport/_leagueName (el JSON los repite por evento pero vacíos
// a veces; la liga del contenedor es la autoritativa).
function flattenEvents(json) {
  const out = []
  const seen = new Set()
  for (const sport of json?.sports || []) {
    const rawSportId = canonicalSportId(sport.id || slugify(sport.name))
    for (const league of sport.leagues || []) {
      for (const ev of league.events || []) {
        const leagueName = ev.league || league.name
        const sportId = effectiveSportId(rawSportId, leagueName)
        const e = { ...ev, _sport: sportId, _sportName: sportId === rawSportId ? sport.name : sportLabel(sportId), _leagueName: leagueName, _leagueLogo: league.logo || ev.logo || null }
        const id = eventId(e)
        if (seen.has(id)) continue
        seen.add(id)
        out.push(e)
      }
    }
  }
  return out
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// liveN.php no deja el m3u8 en claro: monta playbackURL char a char desde
// fragmentos base64 desordenados. Formato real (dic/2026):
//   var playbackURL="",JG=[],_s="…"; JG=[[37,"…"],…];
//   var k=hvKsF()+Txkth();
//   JG.forEach(e=>playbackURL+=String.fromCharCode(parseInt(atob(v).replace(/\D/g,''))-k))
//   function hvKsF(){return 52802;} function Txkth(){return 780370;}
// Se parsea sin evaluar nada — el HTML también carga adware/popunders.
function decodePackedPayload(html, varName) {
  const src = String(html || '')
  const startM = new RegExp('\\bvar\\s+' + escapeRe(varName) + '\\s*=\\s*""').exec(src)
  if (!startM) return null
  const seg = src.slice(startM.index, startM.index + 30000)
  const vm = seg.match(new RegExp('var\\s+' + escapeRe(varName) + '\\s*=\\s*"",\\s*([A-Za-z_$][\\w$]*)\\s*=\\s*\\[\\s*\\]'))
  if (!vm) return null
  const am = seg.match(new RegExp(escapeRe(vm[1]) + '\\s*=\\s*(\\[\\[[\\s\\S]*?\\]\\])\\s*;'))
  if (!am) return null
  let rows
  try { rows = JSON.parse(am[1]) } catch { return null }
  const km = seg.match(/var\s+k\s*=\s*([A-Za-z_$][\w$]*)\(\s*\)\s*\+\s*([A-Za-z_$][\w$]*)\(\s*\)/)
  if (!km) return null
  let key = 0
  for (const fn of [km[1], km[2]]) {
    const fm = seg.match(new RegExp('function\\s+' + escapeRe(fn) + '\\s*\\(\\s*\\)\\s*\\{\\s*return\\s+(\\d+)\\s*;?\\s*\\}'))
    if (!fm) return null
    key += +fm[1]
  }
  if (!Array.isArray(rows) || rows.some(row => !Array.isArray(row) || !Number.isFinite(row[0]) || typeof row[1] !== 'string')) return null
  rows.sort((a, b) => a[0] - b[0])
  let out = ''
  for (const row of rows) {
    let decodedRow
    try { decodedRow = atob(row[1]) } catch { return null }
    const digits = decodedRow.replace(/\D/g, '')
    if (!digits) return null
    const code = parseInt(digits, 10) - key
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return null
    out += String.fromCharCode(code)
  }
  return out
}

// Formato legacy: playbackURL era la URL final. Formato actual (dic/2026):
// cdnpeerPayload es un JSON de configuración de Clappr/cdnpeer cuyo campo
// `src` lleva el m3u8 firmado. Se parsean ambos sin evaluar nada — el HTML
// también carga adware/popunders.
export function decodePlaybackUrl(html) {
  const legacy = decodePackedPayload(html, 'playbackURL')
  if (/^https?:\/\//i.test(legacy || '')) return legacy
  const packed = decodePackedPayload(html, 'cdnpeerPayload')
  if (!packed) return null
  try {
    const cfg = JSON.parse(packed)
    return /^https?:\/\//i.test(cfg?.src || '') ? cfg.src : null
  } catch {
    return null
  }
}

let decodeFormatWarned = false
function warnDecodeFormatOnce() {
  if (decodeFormatWarned) return
  decodeFormatWarned = true
  logWarn('[StreamXHD] no se pudo extraer playbackURL/cdnpeerPayload del player oficial; se usará el embed como fallback')
}

// Extrae el medio sin ejecutar el embed (el player manual tiene autoPlay:false
// y ambos documentos inyectan adware/secuencias de clicks). Si el formato
// cambia o la red falla, el caller conserva el embed como fallback. Las URLs
// extensionless se sniffan de forma acotada: nunca se etiquetan HLS por fe.
async function resolveDirectMedia(url, signal) {
  try {
    let referer = `${HOST}/`
    try { referer = `${new URL(url).origin}/` } catch { /* canonical */ }
    const pageHeaders = {
      ...UA,
      Accept: 'text/html,application/xhtml+xml',
      Referer: referer,
    }
    const { data: html } = await fetchTextValidated(url, pageHeaders, shortSignal(signal, 6500), { maxBytes: 400000 })
    const direct = decodePlaybackUrl(html)
    if (!direct) {
      warnDecodeFormatOnce()
      return null
    }
    if (!isFetchableUrl(direct)) return null
    let type = mediaTypeFromUrl(direct)
    if (!type && !isDefinitelyNonMediaUrl(direct)) {
      try {
        type = await sniffMediaType(direct, {
          'User-Agent': UA['User-Agent'],
          Referer: referer,
          Origin: referer.replace(/\/$/, ''),
        }, signal)
      } catch (e) {
        if (e?.name === 'AbortError' && signal?.aborted) throw e
      }
    }
    return type ? { url: direct, type, referer } : null
  } catch (e) {
    // El AbortError puede venir del deadline interno de 6.5s (un mirror
    // colgado no debe tirar todos los streams) o de la señal del caller.
    if (e?.name === 'AbortError' && signal?.aborted) throw e
    return null
  }
}

// live1/live2 son dos players del mismo server, no dos mirrors independientes:
// se prueban en orden y en cuanto uno descifra un medio válido no se descarga
// la otra variante. Esa variante sí puede quedar como fallback embed sin
// resolver (live2/auto y live1/manual no son equivalentes ante captcha/adware).
export async function resolveVariantGroup(variants, signal, resolver = resolveDirectMedia) {
  for (let i = 0; i < variants.length; i++) {
    const direct = await resolver(variants[i].url, signal)
    if (direct) {
      // El resto no se descarga, pero sí queda como fallback embed para que un
      // token directo caducado/403 no deje el evento sin alternativa.
      return [
        { ...variants[i], direct },
        ...variants.filter((_, j) => j !== i).map(variant => ({ ...variant, direct: null })),
      ]
    }
  }
  return variants.map(variant => ({ ...variant, direct: null }))
}

// servers[] puede declarar un directo final (no una página liveN). Los tipos
// con extensión/metadata inequívoca se respetan; un `type=direct` extensionless
// solo se emite si el sniff identifica HLS/DASH/progresivo.
async function resolveServerDirect(url, declaredType, referer, signal) {
  if (declaredType !== 'unknown') return { url, type: declaredType, referer }
  if (isDefinitelyNonMediaUrl(url)) return null
  try {
    const type = await sniffMediaType(url, {
      'User-Agent': UA['User-Agent'],
      Referer: referer,
      Origin: referer.replace(/\/$/, ''),
    }, signal)
    return type ? { url, type, referer } : null
  } catch (e) {
    if (e?.name === 'AbortError' && signal?.aborted) throw e
    return null
  }
}

// Los mirrors oficiales sirven el mismo JSON. Se empieza por el último que
// funcionó; los fallos de un mirror (DNS/SNI/reset de ISP) no son fatales
// mientras otro oficial responda. El deadline interno NO se propaga como
// abort del caller — solo la señal externa cancela la cascada.
async function fetchEventsJson(signal) {
  const ordered = eventsHost
    ? [eventsHost, ...HOSTS.filter(h => h !== eventsHost)]
    : HOSTS
  let lastErr = null
  for (const host of ordered) {
    try {
      const { data, finalUrl } = await fetchTextValidated(`${host}/eventos.json?v=${Date.now()}`, UA, shortSignal(signal, 6500), { maxBytes: 2 * 1024 * 1024 })
      let json
      try { json = JSON.parse(data) } catch { throw new Error('eventos.json no es JSON válido') }
      if (!Array.isArray(json?.sports)) throw new Error('eventos.json sin sports[]')
      const count = json.sports.reduce((n, s) => n + (s.leagues || []).reduce((m, l) => m + (l.events?.length || 0), 0), 0)
      if (!count) throw new Error('eventos.json sin eventos')
      // Si el mirror redirige a otro mirror oficial, ese origen final es el
      // activo para reescribir liveN.php/referer; si no es oficial se conserva
      // el host candidato que produjo el JSON (no se amplía la lista por un redirect).
      try {
        const finalOrigin = new URL(finalUrl).origin
        eventsHost = HOSTS.includes(finalOrigin) ? finalOrigin : host
      } catch { eventsHost = host }
      return json
    } catch (e) {
      if (signal?.aborted || e?.code === 'WARP_NOT_CONNECTED') throw e
      lastErr = e
    }
  }
  throw lastErr || new Error('Ningún mirror oficial de StreamXHD respondió')
}

const OFFICIAL_HOSTNAMES = HOSTS.map(h => new URL(h).hostname)
const isOfficialStreamHost = (hostname) => {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '')
  return OFFICIAL_HOSTNAMES.some(base => h === base || h === `www.${base}`)
}

export function isOfficialPlayerUrl(url) {
  try {
    const u = new URL(url)
    return isOfficialStreamHost(u.hostname) && /^\/live\d+\.php$/i.test(u.pathname)
  } catch { return false }
}

// Los mirrors oficiales también sirven liveN.php. Si la agenda vino de un
// mirror alternativo, cualquier liveN.php oficial del feed (no solo el
// dominio canonical) debe reescribirse al mirror activo.
export function rewritePlayerHost(url, activeMirror = eventsHost || HOST) {
  try {
    const u = new URL(url)
    const mirror = new URL(activeMirror || HOST)
    if (isOfficialStreamHost(u.hostname) && /^\/live\d+\.php$/i.test(u.pathname)) {
      u.protocol = mirror.protocol
      u.host = mirror.host
      return u.href
    }
  } catch { /* URL ajena/malformada: se deja igual */ }
  return url
}

// En un embed/directo de terceros el Referer real es la página padre de
// StreamXHD que lo carga, no el origen del propio iframe/CDN. Para liveN.php
// ambos coinciden; para CDNs/iframes externos se usa el mirror activo.
export function refererForServerUrl(url, activeMirror = eventsHost || HOST) {
  try {
    const u = new URL(url)
    if (isOfficialStreamHost(u.hostname)) return `${u.origin}/`
  } catch { /* cae al mirror activo */ }
  return `${activeMirror || HOST}/`
}

async function fetchAllEvents(signal) {
  const now = Date.now()
  if (eventsCache && now - eventsCache.ts < EVENTS_TTL) return eventsCache.events
  // El fetch compartido NO hereda el signal del primer caller: si ese caller
  // aborta (cambio de pestaña/zap), el AbortError no debe caer sobre todos
  // los consumidores concurrentes. Ellos sí cancelan su espera con la carrera.
  const wait = () => {
    if (!signal) return eventsInflight
    const abortError = () => {
      const err = signal.reason instanceof Error ? signal.reason : new Error('aborted')
      if (!err.name || err.name === 'Error') err.name = 'AbortError'
      return err
    }
    return Promise.race([eventsInflight, new Promise((_, rej) => {
      if (signal.aborted) return rej(abortError())
      const onAbort = () => rej(abortError())
      signal.addEventListener('abort', onAbort, { once: true })
      eventsInflight.finally(() => signal.removeEventListener('abort', onAbort)).catch(() => {})
    })])
  }
  if (eventsInflight) return wait()
  eventsInflight = (async () => {
    try {
      const json = await fetchEventsJson(null)
      const events = flattenEvents(json)
      eventsCache = { ts: Date.now(), events }
      return events
    } catch (e) {
      // Stale-on-failure: con WARP/ISP en un blip la agenda no debe desaparecer
      // si había datos de hace unos minutos. El primer arranque sin caché sí
      // propaga el error.
      if (eventsCache?.events?.length) return eventsCache.events
      throw e
    } finally {
      eventsInflight = null
    }
  })()
  return wait()
}

const catalogFor = (sportId) => SPORT_CAT[sportId] || 'sxhd-others'

// live1/live2 descifran al mismo master cambiando solo el token de la query:
// no se deduplica por path â€” cada token es una credencial independiente y
// descartar uno podÃ­a tirar el Ãºnico mirror vivo. Solo se eliminan copias
// exactas de la misma URL firmada.
export const dedupeDirectStreams = (streams) => {
  const seenDirect = new Set()
  return streams.filter(s => {
    if (!['hls', 'dash', 'mp4'].includes(s.streamType)) return true
    // No se recorta la query: live1/live2 comparten master pero llevan tokens
    // independientes. Descartar por path podía tirar el único token vivo.
    const key = String(s.url || '')
    if (seenDirect.has(key)) return false
    seenDirect.add(key)
    return true
  })
}

function toItem(e) {
  const kickoff = eventKickoff(e)
  const end = eventEnd(e, kickoff)
  const now = Date.now()
  const finished = eventFinished(e, kickoff)
  const statusLive = String(e.status || '').toLowerCase() === 'live'
  const isLive = !finished && ((statusLive && (!kickoff || kickoff - now <= LIVE_GRACE_MIN * 60000)) || (kickoff && now >= kickoff && (!end || now <= end)))
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  const home = e.homeTeam || null
  const away = e.awayTeam || null
  return {
    id: eventId(e),
    type: 'channel',
    pluginId: 'streamxhd',
    name: home && away ? `${home} vs ${away}` : e.title,
    title: e.title,
    description: [e._leagueName, localTime, e.note].filter(Boolean).join(' · '),
    _home: home ? { name: home, logo: e.homeLogo || null } : null,
    _away: away ? { name: away, logo: e.awayLogo || null } : null,
    _league: { name: e._leagueName, logo: e._leagueLogo },
    _matchDate: kickoff,
    _isLive: !!isLive,
    _isFinished: finished,
    _sofaSport: SOFA_SLUG[e._sport] || undefined,
    genre: sportLabel(e._sport),
    poster: e.image || e._leagueLogo || null,
  }
}

function buildCatalogs() {
  return [
    { id: 'sxhd-live', name: 'StreamXHD: En directo', type: 'channel' },
    { id: 'sxhd-all', name: 'StreamXHD: Agenda', type: 'channel' },
    { id: 'sxhd-football', name: 'StreamXHD: Fútbol', type: 'channel' },
    { id: 'sxhd-basketball', name: 'StreamXHD: Baloncesto', type: 'channel' },
    { id: 'sxhd-tennis', name: 'StreamXHD: Tenis', type: 'channel' },
    { id: 'sxhd-motor', name: 'StreamXHD: Motor', type: 'channel' },
    { id: 'sxhd-others', name: 'StreamXHD: Otros', type: 'channel' },
  ]
}

export function streamxhdFactory(config = {}) {
  const manifest = {
    ...(config.manifest || {}),
    id: 'streamxhd',
    name: 'StreamXHD Deportes',
    version: '1.0.0',
    description: 'Deportes en directo desde streamxhd1.com.',
    types: ['channel'],
    catalogs: buildCatalogs(),
    icon: 'trophy',
  }

  return createPlugin(manifest, {
    isExternal: true,
    isBundled: true,
    originalManifest: config.manifest,

    async getCatalog({ id, skip = 0, top = 500, signal }) {
      try {
        const events = await fetchAllEvents(signal)
        const items = events
          .filter(e => id === 'sxhd-live' || id === 'sxhd-all' || catalogFor(e._sport) === id)
          .map(toItem)
          .filter(it => !it._isFinished)
          .filter(it => id !== 'sxhd-live' || it._isLive)
          .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0) || (a._matchDate || 0) - (b._matchDate || 0))
        return items.slice(skip, skip + top)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[StreamXHD] getCatalog failed:', String(e?.message || e))
        return []
      }
    },

    async getStreams({ id, signal }) {
      if (!String(id).startsWith('sxhd:')) return []
      try {
        const events = await fetchAllEvents(signal)
        const e = events.find(ev => eventId(ev) === id)
        if (!e || eventFinished(e)) return []
        const seen = new Set()
        const jobs = []
        for (const srv of e.servers || []) {
          if (srv.active === false || !srv.url) continue
          let url
          try {
            url = new URL(srv.url, eventsHost || HOST).href
          } catch { continue }
          url = rewritePlayerHost(url)
          const directType = directTypeForServer(url, srv.type)
          const officialPlayer = !directType && isOfficialPlayerUrl(url)
          const variantUrls = [url]
          if (officialPlayer) {
            // live1.php (manual) y live2.php ("automática") son dos players del
            // mismo server. Se prueban en orden dentro de resolveVariantGroup,
            // no en paralelo: una variante válida hace innecesaria la otra.
            if (/live1\.php/i.test(url)) variantUrls.push(url.replace(/live1\.php/i, 'live2.php'))
            else if (/live2\.php/i.test(url)) variantUrls.push(url.replace(/live2\.php/i, 'live1.php'))
          }
          const variants = []
          for (const v of variantUrls) {
            if (seen.has(v) || !isFetchableUrl(v)) continue
            seen.add(v)
            variants.push({ srv, url: v, auto: /live2\.php/i.test(v) })
          }
          if (variants.length) jobs.push({ directType, embedOnly: !directType && !officialPlayer, variants })
        }

        // Resolver servers en paralelo con cap acotado. Dentro de cada server
        // las variantes live1/live2 son secuenciales para no duplicar trabajo.
        // Las no descifradas quedan como fallback embed sin haberse descargado;
        // los embeds externos no pasan por el decoder propio de liveN.php.
        const groups = await mapLimit(jobs, 6, async (job) => {
          if (job.directType) {
            const variant = job.variants[0]
            const referer = refererForServerUrl(variant.url)
            const direct = await resolveServerDirect(variant.url, job.directType, referer, signal)
            return direct ? [{ ...variant, direct }] : []
          }
          if (job.embedOnly) return job.variants.map(variant => ({ ...variant, direct: null }))
          return resolveVariantGroup(job.variants, signal)
        })
        const resolved = groups.flat()

        const streams = resolved.map(({ srv, url, auto, direct }) => {
          const name = `StreamXHD ${srv.name || 'Web'}${auto ? ' (auto)' : ''}`
          const embedReferer = refererForServerUrl(url)
          if (direct) {
            const mediaReferer = direct.referer || embedReferer
            const typeLabel = direct.type === 'dash' ? 'DASH' : direct.type === 'mp4' ? 'Vídeo' : 'HLS'
            return {
              name,
              title: `StreamXHD · ${typeLabel}`,
              url: direct.url,
              referer: mediaReferer,
              headers: {
                'User-Agent': UA['User-Agent'],
                Referer: mediaReferer,
                Origin: mediaReferer.replace(/\/$/, ''),
              },
              streamType: direct.type,
              quality: srv.quality || undefined,
              isLive: true,
              _noCache: true,
            }
          }
          return {
            name,
            title: 'StreamXHD · Web',
            url,
            referer: embedReferer,
            streamType: 'embed',
            quality: srv.quality || undefined,
            isLive: true,
            // El CDN de estos players suele ir ligado al documento origen:
            // cuando el resolver oculto capture la media debe reproducirse
            // por relay, no como URL pelada que devolvería 403 en ExoPlayer.
            _wvPlayback: true,
            _noCache: true,
          }
        })
        return dedupeDirectStreams(streams)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[StreamXHD] getStreams failed:', String(e?.message || e))
        return []
      }
    },
  })
}
