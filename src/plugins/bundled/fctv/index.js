// FCTV sports plugin — live sports streams via the fctv*/rbtv* network.
// The web domain rotates frequently; the API data hosts are semi-stable and
// /api/common/params (ROT47 JSON) publishes the current web/player domains.
// Match list: GET {apiHost}/api/match/live?sportType=N (protobuf).
// Stream playback: the match page /{sport}/{league}-match-{id}/{team}-{MMYYYY}.html
// on a player domain is loaded by the app's WebView embed resolver which
// intercepts the media URL.

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import {
  parseLiveResponse, parseDetailStreams, parseStreamDetail, parseUserInfo, parseSignatureEntries, rot47,
} from './proto.js'
import { enrichLogos } from '../../../utils/sofascore.js'
import { httpGetBlobWithHeadersRedirectChecked, httpGetTextRedirectChecked, shortSignal } from '../../../utils/httpClient.js'
import { retryWithExitRotation } from '../../../utils/warpStatus.js'
import { canonTeam } from '../../../utils/teamMatch.js'
import { parseMasterQuality } from '../../../utils/streamProbe.js'
import { langFromChannelLabel } from '../../../utils/streamMeta.js'
import { isMatchInLiveWindow } from '../../../utils/sportsMatch.js'
import { md5Hex } from '../../../utils/hash.js'
import { isFetchableUrl } from '../../netguard.js'

// slug → API sportType (values reverse-engineered from the official app).
// El hueco 5 es real pero NO existe en la plataforma: /api/match/live
// firmado con sportType=5 devuelve 400 (sonda dic 2026) y el índice de
// sitemaps no publica slug alguno fuera de esta tabla — no hay naming que
// mapear y añadir uno inventado clasificaría mal las URLs de partido.
const SPORT_TYPES = {
  football: 1, basketball: 2, tennis: 3, baseball: 4, cricket: 6,
  motorsport: 7, rugby: 8, 'american-football': 9, 'aussie-rules': 10,
  hockey: 11, badminton: 12, volleyball: 13, fighting: 14, cycling: 15,
  handball: 16, others: 90,
}
const SPORT_SLUG = Object.fromEntries(Object.entries(SPORT_TYPES).map(([k, v]) => [v, k]))

const SPORT_NAMES = {
  1: 'Fútbol', 2: 'Baloncesto', 3: 'Tenis', 4: 'Béisbol', 6: 'Cricket',
  7: 'Motor', 8: 'Rugby', 9: 'F. Americano', 10: 'Aussie Rules',
  11: 'Hockey', 12: 'Bádminton', 13: 'Voleibol', 14: 'Combate',
  15: 'Ciclismo', 16: 'Balonmano', 90: 'Otros',
}

// ─── Domain / host resolution ───────────────────────────────────────────────

const CONFIG_TTL = 30 * 60 * 1000
let cache = null // { ts, apiHost, webDomain, playerDomains }

// Semi-stable API data hosts (rotate rarely; params endpoint lives here).
// Los dos últimos salen del APK oficial v3.0.322 (com.rblive) — los mantienen
// como pool de respaldo.
const API_HOST_CANDIDATES = [
  'https://apis-data10.tcllu137fien.ru',
  'https://apis-data-defra10.tcllu137fien.ru',
  'https://apis-live.ta2mnt200stayr2.cfd',
  'https://apis-data10.tcdru136ovur.ru',
]

// Web-domain fallbacks if both params and hub page fail (fctv33go.buzz es el
// vigente según params dic 2026; .mom/.cv/.sbs redirigen 301 a los dominios
// vivos conservando el path, así que siguen sirviendo de puente).
const WEB_DOMAIN_FALLBACKS = [
  'https://www.fctv33go.buzz',
  'https://www.fctv33go.courses',
  'https://www.fctv33go.mom',
]

// Player-iframe domain fallbacks (g_player_domains.foth, dic 2026)
const PLAYER_DOMAIN_FALLBACKS = [
  'https://nadia11bp.hjhf42ballooni4myqoterm.sbs',
  'https://nia15cc.ra4zxrjoinedq9bv2heat.sbs',
  'https://jack13eo.mpaver6fuiwild.my',
]

// Direct iframe-player host fallbacks (common:web:client.*.iframePlayerDomains).
// Refrescados desde /api/common/params (dic 2026): la tanda anterior
// (nadia01eo/mimi01eo/jack03eo/jack07eo) ya no aparece en params — jack03eo
// devuelve 401. Los dos primeros (trd) y los dos últimos (seth) son los que
// sirven player.html con Referer hoy.
const IFRAME_DOMAIN_FALLBACKS = [
  'morgan01cf.8l3duspoken587uclock.cfd',
  'tim21bp.2wc4tool8utphnumber.cfd',
  'morgan15bp.l3qeezeachv2i683fast.cfd',
  'kami01cf.r5c0m8crackjv0nfell.sbs',
]

function safeJson(s) { try { return JSON.parse(s) } catch { return null } }

// El CDN de logos rota (logosN.<dominio>.cfd suele estar muerto); el host
// actual visto en el APK oficial sirve los mismos paths /aelogo/...
const LOGO_CDN_HOST = 'https://logos1.tcdru136ovur.ru'
const fixLogoCdn = (u) =>
  /^https?:\/\/logos\d*\.[a-z0-9-]+\.cfd\//i.test(u || '')
    ? u.replace(/^https?:\/\/[^/]+/i, LOGO_CDN_HOST)
    : u

// UA de navegador para la API: Cloudflare devuelve 403 con cualquier UA no
// browser (OctoStream/1.0, okhttp, curl). El Referer lo tolera cualquiera.
const API_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

async function fetchParams(apiHost, signal) {
  const raw = (await httpGetTextRedirectChecked(`${apiHost}/api/common/params`, {
    'User-Agent': API_UA,
    'Referer': WEB_DOMAIN_FALLBACKS[0] + '/',
    'Accept': 'application/octet-stream, */*',
  }, signal, isFetchableUrl, 5)).data
  if (!raw || raw.length > 2_000_000) throw new Error('params: bad response')
  return JSON.parse(rot47(raw))
}

// Host DNS público bien formado (etiquetas de 1-63, TLD alfabético). Los
// dominios de params los controla el operador remoto y NO solo se fetchean:
// también se firman con ellos, van de Referer hacia CDN y acaban en el
// relay/embed del WebView — un host inválido o privado no debe colarse aunque
// el JSON pase el parse.
const DNS_HOST_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/i
function isPublicDnsHost(host) {
  return typeof host === 'string' && host.length <= 253
    && DNS_HOST_RE.test(host) && /\.[a-z]{2,}$/i.test(host)
}
// URL https construible sobre host DNS público que además pasa el gate SSRF
// canónico (sin IPs literales privadas/loopback ni wildcard DNS conocidos).
function validPublicBase(u) {
  if (typeof u !== 'string' || !u.startsWith('https://')) return null
  try {
    const p = new URL(u)
    if (!isPublicDnsHost(p.hostname)) return null
    // Solo el origen: estos dominios son BASES sobre las que se construyen
    // paths (match pages, Referer) — un path colado en params lo rompería.
    return isFetchableUrl(p.origin + '/') ? p.origin : null
  } catch { return null }
}

function parseConfig(params, apiHost) {
  const targets = safeJson(params['common:web:sw2'])?.targets
  const digitBlock = targets?.[0]?.digit || {}
  const digit = digitBlock.foth ? 'foth' : digitBlock.seth ? 'seth' : 'foth'
  const foth = digitBlock[digit] || digitBlock.foth || digitBlock.seth
  const webDomain = validPublicBase(foth?.main) || WEB_DOMAIN_FALLBACKS[0]

  const pd = safeJson(params['g_player_domains'])
  const playerDomains = (pd?.foth || pd?.seth || [])
    .map(validPublicBase)
    .filter(Boolean)

  // Iframe player hosts live under common:web:client.<brand>.iframePlayerDomains
  const client = safeJson(params['common:web:client']) || {}
  const iframeDomains = Object.values(client)
    .flatMap(v => v?.iframePlayerDomains || [])
    .filter(d => isPublicDnsHost(d) && isFetchableUrl(`https://${d}/`))

  return {
    ts: Date.now(),
    apiHost,
    webDomain,
    digit,
    playerDomains: playerDomains.length ? playerDomains : PLAYER_DOMAIN_FALLBACKS,
    iframeDomains: iframeDomains.length ? [...new Set(iframeDomains)] : IFRAME_DOMAIN_FALLBACKS,
  }
}

// Carrera abortable sobre una promesa compartida: el probe compartido NO
// hereda el aborto de ningún caller (un Back de una vista no mata la
// resolución para las demás), pero cada caller sale en cuanto SU señal
// dispara.
function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    const err = new Error('aborted'); err.name = 'AbortError'
    return Promise.reject(err)
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('aborted'); err.name = 'AbortError'
      reject(err)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v) },
      e => { signal.removeEventListener('abort', onAbort); reject(e) },
    )
  })
}

// Resolve { apiHost, webDomain, playerDomains }. Order: cached → params on
// known API hosts → sonda de los web domains de respaldo → fallbacks.
// Single-flight: getCatalog/getStreams/fctvWarmupSitemap entran a la vez al
// arrancar Deportes y sin dedupe cada uno lanzaba su propia tanda de sondas
// de params (4 hosts × N callers). El probe compartido se lanza sin señal de
// caller; el aborto de cada uno se aplica solo a su espera (raceAbort).
let configInflight = null
async function resolveConfig(signal) {
  if (cache && Date.now() - cache.ts < CONFIG_TTL) return cache
  if (!configInflight) {
    configInflight = probeConfig(null).finally(() => { configInflight = null })
  }
  return raceAbort(configInflight, signal)
}

async function probeConfig(signal) {
  if (cache && Date.now() - cache.ts < CONFIG_TTL) return cache

  // 1. Params on the known API hosts also yields web domain + player domains.
  // Sonda paralela con timeout corto: un host caído no puede bloquear en
  // serie los siguientes candidatos durante 20s cada uno.
  // Si todos fallan con el túnel arriba, rotar la IP de salida (egress CF
  // quemado por bloqueo de rango) y repetir una vez.
  const tryApiHosts = () => Promise.any(API_HOST_CANDIDATES.map(async (apiHost) => {
    const params = await fetchParams(apiHost, shortSignal(signal, 6000))
    return parseConfig(params, apiHost)
  }))
  try {
    const hit = await retryWithExitRotation(tryApiHosts, { signal })
    cache = hit
    return cache
  } catch (e) {
    if (signal?.aborted) { const err = new Error('aborted'); err.name = 'AbortError'; throw err }
    // Todos los hosts fallaron → sonda de los web domains de respaldo.
  }

  // 2. Sondeo de los dominios web de respaldo: hubu.ru (el biolink oficial
  // histórico) fue reutilizado como generador de QR — el dominio ya no es del
  // servicio y el descubrimiento por biolink murió con él (dic 2026). En su
  // lugar se prueba cada fallback pidiendo su sitemap: los dominios rotados
  // redirigen 301 al vigente conservando el path, así que el primero que
  // sirva XML válido es usable como webDomain aunque sea un puente.
  let webDomain = null
  for (const cand of WEB_DOMAIN_FALLBACKS) {
    try {
      const xml = (await httpGetTextRedirectChecked(
        `${cand}/sitemap/es/index.xml`, {}, shortSignal(signal, 8000), isFetchableUrl, 5)).data
      if (xml && xml.includes('<loc>')) { webDomain = cand; break }
    } catch (e) {
      // AbortError no es "dominio no encontrado": no degrada al fallback ni
      // deja una config de respaldo cacheada 30 min.
      if (e?.name === 'AbortError' || signal?.aborted) throw e
    }
  }

  cache = {
    ts: Date.now(),
    apiHost: API_HOST_CANDIDATES[0],
    webDomain: webDomain || WEB_DOMAIN_FALLBACKS[0],
    digit: 'foth',
    playerDomains: PLAYER_DOMAIN_FALLBACKS,
    iframeDomains: IFRAME_DOMAIN_FALLBACKS,
  }
  return cache
}

// ─── API client ─────────────────────────────────────────────────────────────

function blobToBuffer(data) {
  // CapacitorHttp returns base64 strings for blob responses on Android —
  // except when the server lies about Content-Type (e.g. application/json
  // on a protobuf body), in which case it returns the UTF-8-decoded text.
  if (typeof data === 'string') {
    // Texto que casualmente parece base64 no debe decodificarse a binario
    // basura: solo intenta atob si todo el cuerpo es charset base64.
    try {
      if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) throw new Error('not base64')
      const bin = atob(data)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return bytes.buffer
    } catch {
      // UTF-8-decoded text: re-encoding recovers the original bytes.
      // U+FFFD would mean the body was corrupted by the decode.
      if (data.includes('\uFFFD')) throw new Error('protobuf body corrupted by text decode')
      return new TextEncoder().encode(data).buffer
    }
  }
  return data.arrayBuffer()
}

// apiHost failover: si el host cacheado muere (los dominios rotan), invalidar
// la config y reintentar una vez con el siguiente candidato.
// Un 4xx NO es host muerto: es rechazo del endpoint (firma incorrecta, digit
// inválido, geo bloqueada, 429) y rotar/invalidar la config global por él
// tiraba la resolución entera de params para TODAS las llamadas concurrentes
// (invalidación global ante un 4xx). Solo rota ante fallo de red/DNS/timeout
// (sin httpStatus) o 5xx del host.
async function apiCall(cfg0, fn, signal) {
  let cfg = cfg0
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn(cfg)
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      if (e?.httpStatus && e.httpStatus < 500) throw e
      if (attempt === 0) {
        cache = null // forzar re-resolución (itera los hosts API candidatos)
        try { cfg = await resolveConfig(signal) } catch { throw e }
        if (cfg.apiHost === cfg0.apiHost) throw e // mismo host — sin alternativa
      } else throw e
    }
  }
}

async function apiGet(cfg, path, params, signal) {
  const qs = new URLSearchParams(params).toString()
  return apiCall(cfg, async (c) => {
    const { data } = await httpGetBlobWithHeadersRedirectChecked(
      `${c.apiHost}${path}?${qs}`, apiRequestHeaders(c), signal, isFetchableUrl, 5)
    return blobToBuffer(data)
  }, signal)
}

// Same as apiGet but also returns response headers (rb-session lives there).
async function apiGetRaw(cfg, path, params, signal) {
  const qs = new URLSearchParams(params).toString()
  return apiCall(cfg, async (c) => {
    // Mismas cabeceras anti-renderer que apiGet (apiRequestHeaders) — sin el
    // puente X-Octo-Referer Electron no re-inyectaba el Referer y stream/detail
    // iba pelado (el CDN valida Referer en algunos hosts).
    const { data, headers } = await httpGetBlobWithHeadersRedirectChecked(
      `${c.apiHost}${path}?${qs}`, apiRequestHeaders(c), signal, isFetchableUrl, 5)
    const hdrs = {}
    for (const [k, v] of Object.entries(headers || {})) hdrs[k.toLowerCase()] = v
    return { buf: await blobToBuffer(data), headers: hdrs }
  }, signal)
}


// ─── Signed API (/sfver…) ───────────────────────────────────────────────────
// Desde dic/2026 el prefijo sfver se valida: /sfver000000 devuelve 423 y el
// path plano cae en Cloudflare. La firma es
//   /sfver<md5(JSON.stringify(paramsOrdenados))[0:6]><suffix>/api/…
// donde suffix lo publica /api/common/bs para el código de endpoint
// (0x64=live, 0x66=match/detail). Los parámetros se serializan en el orden
// fijo del cliente oficial y sportType/language como números.
const SIGNATURE_CODES = [0x64, 0x65, 0x66, 0x67, 0x68, 0x69]
const SIG_LIVE = 0x64
const SIG_MATCH_DETAIL = 0x66
const REQUEST_PARAM_ORDER = ['matchId', 'sportType', 'language', 'stream']
// Los suffix son material de arranque por código de endpoint. Cachear por
// matchId generaba una llamada /common/bs EXTRA por cada partido abierto
// (N partidos = N round-trips). Verificado en vivo (dic 2026): /common/bs
// devuelve los mismos suffix de 0x64/0x65 para cualquier matchId; los de
// 0x66+ varían en la respuesta pero el servidor acepta un suffix bootstrap
// de matchId=0 firmando el detalle de OTRO partido (incluso sufijos a cero
// dan 200 — validación laxa hoy). Se cachea por sportType y, si una llamada
// firmada falla, se descarta para re-bootstrap antes del fallback plano.
const signatureCache = new Map() // `st:${sportType}` → Map(code,suffix)

function sortRequestParams(params) {
  const order = new Map(REQUEST_PARAM_ORDER.map((k, i) => [k, i]))
  const normalized = {}
  for (const [key, value] of Object.entries(params)) {
    normalized[key] = (key === 'sportType' || key === 'language') && /^\d+$/.test(String(value))
      ? Number(value)
      : value
  }
  return Object.fromEntries(Object.keys(normalized)
    .sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map(k => [k, normalized[k]]))
}

function requestHashPrefix(params) {
  return md5Hex(JSON.stringify(sortRequestParams(params))).slice(0, 6)
}

// Cabeceras de la API firmada y plana. fetch() descarta Referer (prohibido):
// en Electron lo re-inyecta onBeforeSendHeaders leyendo el puente
// X-Octo-Referer — TODA petición API debe llevarlo, no solo las firmadas.
function apiRequestHeaders(c) {
  return {
    'User-Agent': API_UA,
    'Referer': c.webDomain + '/',
    'X-Octo-Referer': c.webDomain + '/',
    'Accept': 'application/octet-stream, */*',
  }
}

async function loadSignatures(cfg, matchId, sportType, signal) {
  const cacheKey = `st:${sportType}`
  if (signatureCache.get(cacheKey)?.size) return
  const qs = new URLSearchParams()
  qs.set('stream', 'true')
  qs.set('sportType', String(sportType))
  qs.set('matchId', String(matchId || 0))
  for (const code of SIGNATURE_CODES) qs.append('code', String(code))
  await apiCall(cfg, async (c) => {
    const { data } = await httpGetBlobWithHeadersRedirectChecked(
      `${c.apiHost}/api/common/bs?${qs}`, apiRequestHeaders(c), signal, isFetchableUrl, 5)
    const entries = parseSignatureEntries(new Uint8Array(await blobToBuffer(data)))
    if (!entries.length) throw new Error('signature bootstrap empty')
    signatureCache.set(cacheKey, new Map(entries.map(e => [e.code, e.value])))
  }, signal)
}

async function signedApiGet(cfg, path, params, code, signal) {
  const matchId = params.matchId || 0
  await loadSignatures(cfg, matchId, params.sportType, signal)
  return apiCall(cfg, async (c) => {
    const cacheKey = `st:${params.sportType}`
    const suffix = signatureCache.get(cacheKey)?.get(code)
    // Sin suffix para este código: descartar el material cacheado (puede
    // estar incompleto tras una rotación) para que el próximo intento
    // vuelva a pedir /common/bs en vez de fallar siempre igual.
    if (!suffix) {
      signatureCache.delete(cacheKey)
      throw new Error(`missing signature ${code}`)
    }
    const ordered = sortRequestParams(params)
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(ordered)) qs.set(k, String(v))
    const signedPath = `/sfver${requestHashPrefix(params)}${suffix}${path}`
    const { data } = await httpGetBlobWithHeadersRedirectChecked(
      `${c.apiHost}${signedPath}?${qs}`, apiRequestHeaders(c), signal, isFetchableUrl, 5)
    return blobToBuffer(data)
  }, signal)
}

// ─── Normalization ──────────────────────────────────────────────────────────

const LIST_TTL = 60 * 1000 // live data changes fast
const listCache = new Map()
const listInflight = new Map() // sportType → promise en curso (dedup página/precarga)

function formatMatchTime(ms) {
  if (!ms) return ''
  return new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
}

// Real match-page URL used by the site and the player iframe hosts:
// /{sportSlug}/{leagueSlug}-match-{matchId}/{teamSlug}-{MMYYYY}.html
function matchPageUrl(base, m) {
  const sportSlug = SPORT_SLUG[m.sportType] || 'football'
  const league = m.leagueSlug || 'league'
  const team = m.slug || `match-${m.matchId}`
  const d = new Date(m.matchDate || Date.now())
  // El sitio compone MMYYYY con fecha de España — usar Europe/Madrid
  // explícito: con la zona del dispositivo un usuario fuera de CET
  // calculaba otro mes en la frontera (404 en la página del partido).
  const parts = new Intl.DateTimeFormat('es-ES',
    { timeZone: 'Europe/Madrid', month: '2-digit', year: 'numeric' }).formatToParts(d)
  // El formato real del sitio es -MM-YYYY.html (SITEMAP_MATCH_RE), no MMYYYY.
  const mmyyyy = parts.find(p => p.type === 'month').value + '-' + parts.find(p => p.type === 'year').value
  return `${base}/${sportSlug}/${league}-match-${m.matchId}/${team}-${mmyyyy}.html`
}

// Config de último recurso sin red: los dominios conocidos del APK oficial.
const OFFLINE_CFG = {
  apiHost: API_HOST_CANDIDATES[0],
  webDomain: WEB_DOMAIN_FALLBACKS[0],
  digit: 'foth',
  playerDomains: PLAYER_DOMAIN_FALLBACKS,
  iframeDomains: IFRAME_DOMAIN_FALLBACKS,
}

// Embeds baratos (iframe player + página del partido). Se construyen sin más
// red que la config — incluso con los dominios de respaldo cuando la API no
// responde. The site's own iframe uses mdata=b64(matchId_sportType). The
// player page rejects requests without a Referer — pass the match page URL
// so the native resolver sends it on the initial loadUrl.
// channelNames: canales disponibles del partido (match/detail) — el player
// web lleva selector interno y no se puede enlazar uno concreto (mdata solo
// lleva matchId_sportType), así que el nombre va delante y todos quedan en
// el subtítulo.
function buildEmbedStreams(cfg, m, matchId, channelNames = []) {
  const referer = matchPageUrl(cfg.webDomain, m)
  const mdata = btoa(`${matchId}_${m.sportType}`)
  const chans = channelNames.filter(Boolean)
  const lead = chans[0] ? `${chans[0]}${chans.length > 1 ? ` +${chans.length - 1}` : ''}` : 'FCTV'
  const sub = chans.length ? ` · ${chans.join(', ')}` : ''
  const embeds = []
  for (const [i, dom] of cfg.iframeDomains.slice(0, 3).entries()) {
    const url = `https://${dom}/es/player.html?mdata=${mdata}&ilang=es`
    if (!isFetchableUrl(url)) continue
    embeds.push({
      name: `${lead} · Web ${i + 1}`,
      title: `FCTV · Web${sub}`,
      url,
      referer,
      streamType: 'embed',
      quality: 'auto',
      isLive: true,
      _noCache: true,
    })
  }
  // Fallback: the full match page on the player/web domains (the page
  // itself creates the iframe with the proper Referer).
  for (const [i, base] of [cfg.playerDomains[0], cfg.webDomain].entries()) {
    if (!base) continue
    const url = matchPageUrl(base, m)
    if (!isFetchableUrl(url)) continue
    embeds.push({
      name: `${lead} · Página${i ? ' (alt)' : ''}`,
      title: `FCTV · Web${sub}`,
      url,
      streamType: 'embed',
      quality: 'auto',
      isLive: true,
      _noCache: true,
    })
  }
  return embeds
}

// Fallback sin red para Sports.jsx: si getStreams devolvió vacío (timeout,
// API caída), los embeds se construyen solo con los metadatos de la tarjeta
// — su url ya lleva el dominio web vigente cuando se generó el catálogo.
export function fctvEmbedFallbacks(item) {
  const parts = String(item?.id || '').replace(/^fctv:/, '').split(':')
  const matchId = parts[0]
  if (!/^\d+$/.test(matchId)) return []
  const m = {
    matchId: Number(matchId),
    sportType: item?._sportType || Number(parts[1]) || SPORT_TYPES.football,
    leagueSlug: item?._leagueSlug,
    slug: item?._slug,
    matchDate: item?._matchDate,
  }
  let webDomain = OFFLINE_CFG.webDomain
  try {
    if (/^https?:\/\//.test(item?.url || '')) webDomain = new URL(item.url).origin
  } catch { /* fallback domain */ }
  return buildEmbedStreams({ ...OFFLINE_CFG, webDomain }, m, matchId)
}

// ─── Índice de partidos por sitemap ───────────────────────────────────────
// /api/match/live va tras un challenge interactivo de Cloudflare (Turnstile):
// ni el stack HTTP ni un WebView oculto lo resuelven sin interacción, así que
// el catálogo de directos queda vacío. El dominio web NO está protegido y
// publica sitemaps mensuales por deporte con todas las páginas de partido:
//   /{sport}/{leagueSlug}-match-{matchId}/{teamSlug}-{MM-YYYY}.html
// y <lastmod> = fecha del partido. Con el matchId basta — /api/match/detail
// y /api/stream/detail responden sin challenge, así que la resolución de
// streams funciona igual; lo único perdido es la lista "en vivo".
const SITEMAP_TTL = 6 * 60 * 60 * 1000
const SITEMAP_EMPTY_TTL = 5 * 60 * 1000
const SITEMAP_PAGE_RE = /<loc>(https?:\/\/[^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g
// Alternancia de slugs derivada de SPORT_TYPES (estáticos, charset [a-z-]
// seguro — sin regex remoto). Antes la lista era fija y quedaron fuera
// rugby/cricket/béisbol/bádminton/ciclismo/balonmano/aussie… al agregarlos
// en fctv-others: sus partidos no entraban al índice y fctvLookupItem no
// podía fusionarlos. Ordenados por longitud desc para que 'american-football'
// case antes que 'football'.
const SITEMAP_MATCH_RE = new RegExp(
  `\\/(${Object.keys(SPORT_TYPES).sort((a, b) => b.length - a.length).join('|')})`
  + `\\/([a-z0-9-]+?)-match-(\\d+)\\/([a-z0-9-]+?)-\\d{2}-\\d{4}\\.html$`)
// Los 4 catálogos propios descargan más páginas/mes; el resto (agregados en
// fctv-others) tienen mucho menos volumen — 2 páginas cubren sus directos
// sin multiplicar el ancho de banda del índice (~650KB por página).
const PRIMARY_SITEMAP_SPORTS = new Set(['football', 'basketball', 'tennis', 'motorsport'])

let sitemapIdx = null      // { ts, entries: [{matchId, sportType, leagueSlug, slug, home, away, dateMs}] }
let sitemapPromise = null

async function loadSitemapIndex(signal) {
  if (sitemapIdx) {
    // Un índice vacío suele ser caída transitoria de la red/regex roto en un
    // batch — no puede quedar congelado las 6h del TTL normal. Tampoco un
    // índice parcial por aborto (le faltan páginas): TTL corto de recarga.
    const ttl = sitemapIdx.entries.length && !sitemapIdx.partial ? SITEMAP_TTL : SITEMAP_EMPTY_TTL
    if (Date.now() - sitemapIdx.ts < ttl) return sitemapIdx.entries
  }
  if (sitemapPromise) return sitemapPromise
  sitemapPromise = (async () => {
    let cfg
    try { cfg = await resolveConfig(signal) } catch { cfg = OFFLINE_CFG }
    // El sitemap index lista los ficheros por deporte-mes-página; las
    // páginas van en orden cronológico, así que las últimas cubren las
    // fechas recientes — las únicas que pueden tener directos.
    const idxXml = (await httpGetTextRedirectChecked(
      `${cfg.webDomain}/sitemap/es/index.xml`, {}, shortSignal(signal, 10000), isFetchableUrl, 5)).data
    if (!idxXml || !idxXml.includes('<loc>')) throw new Error('sitemap index empty')
    // Todos los deportes que la plataforma publica (el índice alimenta el
    // lookup de las tarjetas agregadas de fctv-others, no solo los 4
    // catálogos propios).
    const wanted = new Set(Object.keys(SPORT_TYPES))
    const files = []
    for (const m of idxXml.matchAll(/<loc>[^<]*\/sitemap\/es\/([a-z-]+)-(\d{4}-\d{2})-(\d{3})\.xml<\/loc>/g)) {
      if (wanted.has(m[1])) files.push({ sport: m[1], ym: m[2], page: Number(m[3]), file: m[0].slice(5, -6) })
    }
    const now = new Date()
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const ymPrev = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`
    const nextD = new Date(now.getFullYear(), now.getMonth() + 1, 1)
    const ymNext = `${nextD.getFullYear()}-${String(nextD.getMonth() + 1).padStart(2, '0')}`
    // Por deporte: últimas páginas del mes en curso; la última del mes
    // anterior a inicio de mes y las primeras del siguiente a fin de mes
    // (los directos de los primeros días del mes próximo viven ahí).
    // ~650KB por página → 4 páginas ≈ 2.5MB por deporte.
    const picked = []
    for (const sport of wanted) {
      const cap = PRIMARY_SITEMAP_SPORTS.has(sport) ? 4 : 2
      const cur = files.filter(f => f.sport === sport && f.ym === ym).sort((a, b) => b.page - a.page).slice(0, cap)
      picked.push(...cur)
      if (now.getDate() <= 7) {
        picked.push(...files.filter(f => f.sport === sport && f.ym === ymPrev)
          .sort((a, b) => b.page - a.page).slice(0, 1))
      }
      if (now.getDate() >= 25) {
        picked.push(...files.filter(f => f.sport === sport && f.ym === ymNext)
          .sort((a, b) => a.page - b.page).slice(0, cap === 4 ? 2 : 1))
      }
    }
    // Hasta ~20 ficheros de ~650KB cada uno: descargarlos uno a uno tardaba
    // segundos (20 round-trips secuenciales). En paralelo con un límite de
    // concurrencia (evita saturar el puente nativo/HTTP en Android) el
    // tiempo total baja al del fichero más lento, no a la suma de todos.
    const entries = []
    const CONCURRENCY = 6
    let next = 0
    let sawAbort = false
    const worker = async () => {
      while (next < picked.length) {
        if (signal?.aborted) { sawAbort = true; return }
        const f = picked[next++]
        let xml = null
        // AbortError no es "este fichero falló": tragárselo con `continue`
        // hacía que los workers consumieran todas las páginas en aborto y
        // el índice quedara cacheado vacío/incompleto como si fuera real.
        try {
          xml = (await httpGetTextRedirectChecked(
            f.file, {}, shortSignal(signal, 10000), isFetchableUrl, 5)).data
        }
        catch (e) {
          if (e?.name === 'AbortError' || signal?.aborted) { sawAbort = true; return }
          continue
        }
        if (!xml || !xml.includes('<urlset')) continue
        for (const m of xml.matchAll(SITEMAP_PAGE_RE)) {
          const mm = m[1].match(SITEMAP_MATCH_RE)
          if (!mm || mm[1] !== f.sport) continue
          const [hs, as] = String(mm[4]).split('-vs-')
          if (!hs || !as) continue
          entries.push({
            matchId: Number(mm[3]),
            sportType: SPORT_TYPES[mm[1]] || SPORT_TYPES.football,
            leagueSlug: mm[2],
            slug: mm[4],
            home: hs.replace(/-/g, ' '),
            away: as.replace(/-/g, ' '),
            dateMs: Date.parse(m[2]) || 0,
          })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, picked.length) }, worker))
    // Precálculo por entrada: canon/skel/tokens/flags de cada equipo una
    // sola vez. fctvLookupItem los comparaba por llamada y por entrada —
    // ~300 tarjetas × ~5000 entradas × regex de canonTeam = renderer
    // congelado al entrar en Deportes.
    for (const e of entries) {
      const ch = canonTeam(e.home), ca = canonTeam(e.away)
      e._ch = ch
      e._ca = ca
      e._sh = ch.replace(/[aeiou]/g, '')
      e._sa = ca.replace(/[aeiou]/g, '')
      e._th = ch.split(' ').filter(Boolean)
      e._ta = ca.split(' ').filter(Boolean)
      e._ths = new Set(e._th)
      e._tas = new Set(e._ta)
      const f = smFlags(e.home, e.away, e.leagueSlug)
      e._w = f.w
      e._b = f.b
    }
    if (sawAbort) {
      // Aborto a mitad de descarga: conservar lo reunido como índice PARCIAL
      // (TTL corto — le faltan páginas y no debe congelarse 6h) pero propagar
      // el aborto al caller: su flujo murió y no debe seguir trabajando.
      if (entries.length) {
        sitemapIdx = { ts: Date.now(), entries, partial: true }
        lookupCache.clear()
      }
      const err = new Error('aborted'); err.name = 'AbortError'
      throw err
    }
    sitemapIdx = { ts: Date.now(), entries }
    lookupCache.clear()
    return entries
  })().finally(() => { sitemapPromise = null })
  return sitemapPromise
}

// Precarga el índice (se usa en segundo plano al entrar en Deportes).
export async function fctvWarmupSitemap(signal) {
  try { return (await loadSitemapIndex(signal)).length > 0 } catch { return false }
}

// Los slugs del sitemap pierden letras acentuadas ("córdoba"→"crdoba") y
// abrevian ("gimnasia-jujuy" por "Gimnasia y Esgrima Jujuy"), así que el
// matching añade dos relajados sobre el canon: esqueleto consonántico y
// subconjunto de tokens. Los filtros mujeres/filial siguen separando.
const SM_WOMEN_RE = /femenin|feminine|women|ladies|\bw\b|liga f\b/i
// 'atletic' solo marca filial cuando NO encabeza el nombre: "Barcelona
// Atlètic" (filial real del Barça) lo lleva de sufijo, pero "Atlètic Club
// d'Escaldes" / "Atlètic Saguntino" son PRIMEROS equipos con el catalanismo
// delante — `\batletic\b` a secas los marcaba como filial y sus tarjetas
// nunca fusionaban. También se excluye "atletic club" en cualquier posición.
const SM_BTEAM_RE = /(?:\s|-)b$|\breserv|\bu2[0-3]\b|\bjuvenil|\bcastilla\b|[\s-]atletic\b(?![\s-]+club)|\bii{1,2}\b|cantera/i
const smFlags = (home, away, league) => {
  const t = `${home || ''} ${away || ''} ${league || ''}`
  return { w: SM_WOMEN_RE.test(t), b: SM_BTEAM_RE.test(t) }
}
// Comparación sobre datos precalculados: la entrada trae _c(canon)/_s(skel)/
// _t(tokens array)/_ts(tokens Set); el query se calcula una vez por llamada.
const smAllIn = (arr, set) => arr.every(t => set.has(t))
function smTeamishPre(qc, qs, qt, qts, ec, es, et, ets) {
  if (qc && ec && (qc === ec || qc.includes(ec) || ec.includes(qc))) return true
  if (qs && qs === es) return true
  if (qt.length < 2 || et.length < 2) return false
  return smAllIn(qt, ets) || smAllIn(et, qts)
}

// Caché de resultados por tarjeta: la misma pareja equipo-equipo aparece en
// muchas jornadas; el índice es inmutable entre recargas, así que el
// resultado se puede reutilizar hasta que el sitemap se regenere.
// Cap LRU: la clave incluye la fecha y cada jornada regenera entradas — sin
// tope crecía sin límite durante la sesión (se vacía al recargar el índice,
// pero el índice dura 6h).
const LOOKUP_CACHE_CAP = 500
const lookupCache = new Map()
function lookupCacheSet(key, value) {
  if (lookupCache.has(key)) lookupCache.delete(key) // reinsertar al final (MRU)
  else if (lookupCache.size >= LOOKUP_CACHE_CAP) {
    lookupCache.delete(lookupCache.keys().next().value) // evict LRU
  }
  lookupCache.set(key, value)
}

// Busca el partido FCTV equivalente a una tarjeta ({_home,_away,_matchDate,
// _league}) en el índice del sitemap. Devuelve un item sintético con el
// matchId embebido en el id — getStreams lo resuelve por /api/match/detail
// (sin challenge) y los embeds se construyen con sus metadatos.
export function fctvLookupItem(item) {
  const home = item?._home?.name, away = item?._away?.name
  if (!home || !away || !sitemapIdx) return null
  const qf = smFlags(home, away, item._league?.name)
  const qd = item._matchDate || 0
  // El mismo equipo sale en ~30 jornadas: cachear por par home/away/fecha.
  const cacheKey = `${home}|${away}|${item._league?.name || ''}|${qf.w}|${qf.b}|${qd}`
  if (lookupCache.has(cacheKey)) return lookupCache.get(cacheKey)
  // Precalcular UNA vez la consulta (antes: canonTeam/skel/tokens de ambos
  // equipos por cada una de las ~5000 entradas → renderer congelado).
  const qch = canonTeam(home), qca = canonTeam(away)
  const qsh = qch.replace(/[aeiou]/g, ''), qsa = qca.replace(/[aeiou]/g, '')
  const qth = qch.split(' ').filter(Boolean), qta = qca.split(' ').filter(Boolean)
  const qths = new Set(qth), qtas = new Set(qta)
  let best = null
  const partials = []
  // Tokens demasiado genéricos no prueban compatibilidad del "otro" equipo:
  // sin este filtro "Al Ahly vs Al Ittihad" se fundía con "Al Magd vs Al
  // Ittihad Misrata" solo porque compartían el token vacío «al».
  const GENERIC_TEAM_TOKENS = new Set(['real', 'united', 'city', 'town', 'wanderers', 'rovers', 'athletic', 'atletico', 'sporting', 'olympic', 'club'])
  const meaningful = (tokens) => tokens.filter(t => t.length > 2 && !GENERIC_TEAM_TOKENS.has(t))
  const tokenOverlap = (a, b) => {
    const as = new Set(meaningful(a))
    return meaningful(b).some(t => as.has(t))
  }
  for (const e of sitemapIdx.entries) {
    if (qd && e.dateMs && Math.abs(e.dateMs - qd) > 48 * 3600e3) continue
    if (!qd && e.dateMs && Math.abs(e.dateMs - Date.now()) > 72 * 3600e3) continue
    if (e._w !== qf.w || e._b !== qf.b) continue
    const qhEh = smTeamishPre(qch, qsh, qth, qths, e._ch, e._sh, e._th, e._ths)
    const qhEa = smTeamishPre(qch, qsh, qth, qths, e._ca, e._sa, e._ta, e._tas)
    const qaEh = smTeamishPre(qca, qsa, qta, qtas, e._ch, e._sh, e._th, e._ths)
    const qaEa = smTeamishPre(qca, qsa, qta, qtas, e._ca, e._sa, e._ta, e._tas)
    const direct = qhEh && qaEa
    const swapped = !direct && qhEa && qaEh
    if (!direct && !swapped) {
      // Rescate: las fuentes transliteran distinto al mismo club
      // ("Abou Qir Fertilizers SC" FCTV vs "Abu Qair Semad" DLive). Un
      // equipo que case en la ventana de fecha puede ser el mismo partido —
      // menor prioridad que el full-match. Si hay varios candidatos en esa
      // ventana, el equipo NO casado debe tener al menos un token significativo
      // compatible; si no, el rescate es ambiguo y no se fusiona.
      if (qhEh || qhEa || qaEh || qaEa) {
        const compatible = (qhEh && tokenOverlap(qta, e._ta))
          || (qaEa && tokenOverlap(qth, e._th))
          || (qhEa && tokenOverlap(qta, e._th))
          || (qaEh && tokenOverlap(qth, e._ta))
        partials.push({ e, compatible })
      }
      continue
    }
    if (!best || Math.abs(e.dateMs - (qd || Date.now())) < Math.abs(best.dateMs - (qd || Date.now()))) best = e
  }
  if (!best && partials.length) {
    // Con un único candidato se conserva el rescate histórico. Con varios,
    // solo compiten los que no contradicen claramente al otro equipo.
    const pool = partials.length === 1 ? partials : partials.filter(p => p.compatible)
    for (const p of pool) {
      if (!best || Math.abs(p.e.dateMs - (qd || Date.now())) < Math.abs(best.dateMs - (qd || Date.now()))) best = p.e
    }
  }
  if (!best) { lookupCacheSet(cacheKey, null); return null }
  // dateMs del sitemap es el <lastmod> de la página (lotes de partidos
  // comparten el mismo instante de regeneración — NO es el saque). La
  // fecha real de la tarjeta (Marca/Sofascore, qd) es la única válida;
  // sin fecha real no se fabrica una — el lastmod solo filtra arriba.
  const matchDate = qd || 0
  const m = { matchId: best.matchId, sportType: best.sportType, leagueSlug: best.leagueSlug, slug: best.slug, matchDate }
  const webDomain = cache?.webDomain || OFFLINE_CFG.webDomain
  const name = `${home} vs ${away}`
  const result = {
    id: `fctv:${best.matchId}:${best.sportType}:${best.leagueSlug}:${best.slug}:${matchDate}`,
    type: CONTENT_TYPES.CHANNEL,
    name,
    title: name,
    genre: SPORT_NAMES[best.sportType] || 'Deporte',
    url: matchPageUrl(webDomain, m),
    pluginId: 'fctv',
    _sportType: best.sportType,
    _leagueSlug: best.leagueSlug,
    _slug: best.slug,
    _matchDate: matchDate,
    _home: { name: home, logo: null },
    _away: { name: away, logo: null },
    _league: { name: best.leagueSlug.replace(/-/g, ' '), logo: null },
    _sportName: SPORT_NAMES[best.sportType] || 'Deporte',
  }
  lookupCacheSet(cacheKey, result)
  return result
}

function matchToItem(m, cfg, streamEntry) {
  const hasStream = !!streamEntry
  const name = m.title || [m.home.name, m.away.name].filter(Boolean).join(' vs ')
  const sportName = SPORT_NAMES[m.sportType] || 'Deporte'
  const league = m.league?.name || ''
  const time = formatMatchTime(m.matchDate)

  const desc = [
    sportName,
    league,
    time,
    m.score?.home != null && m.score?.away != null ? `${m.score.home} - ${m.score.away}` : null,
  ].filter(Boolean).join(' · ')

  return {
    id: `fctv:${m.matchId}:${m.sportType}`,
    type: CONTENT_TYPES.CHANNEL,
    name: `${hasStream ? '🔴 ' : ''}${name}`,
    title: name,
    poster: m.home?.logo || m.league?.logo || null,
    description: desc,
    genre: sportName,
    url: matchPageUrl(cfg.webDomain, m),
    pluginId: 'fctv',
    _sportType: m.sportType,
    _leagueSlug: m.leagueSlug,
    _slug: m.slug,
    _matchDate: m.matchDate,
    // Stream availability is not live status: FCTV also exposes stale and
    // upcoming streams. Only mark a match live around its real kickoff.
    _isLive: hasStream && isMatchInLiveWindow(m.matchDate),
    // Structured metadata for the sports page (team crests, league, kickoff).
    _home: m.home?.name ? { name: m.home.name, logo: m.home.logo || null } : null,
    _away: m.away?.name ? { name: m.away.name, logo: m.away.logo || null } : null,
    _league: m.league?.name ? { name: m.league.name, logo: m.league.logo || null } : null,
    _score: m.score || null,
    _status: m.status || 0,
    _sportName: sportName,
  }
}

// ─── Direct stream resolution ───────────────────────────────────────────────
// Reverse-engineered from the official player bundle:
//  1. /api/match/detail?stream=true → stream entries {streamId, siteType}
//     (firmado /sfver…; el fallback plano conserva usls=rbp)
//  2. /api/stream/detail?…&digit=<foth|seth>&continent&country → f4=ROT47 url
//     (8-char prefix), f12=ROT47 backup origins, header rb-session.
//     usls=rbp/withOriginal=true ya devuelven 403 en este endpoint.
//  3. final url = origin + '/token-' + encUri(base64(AES-256-CBC(rbSession))) + 'a'
//     + pathname + search

const TOKEN_KEY = 'a7981cc9eb2f4d19dcfea57b101ecd89'
const TOKEN_IV = '8017d3a8f1400d2f'
let tokenKeyPromise = null

function u8ToB64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
  }
  return btoa(s)
}

async function signRbSession(rbSession) {
  const te = new TextEncoder()
  if (!tokenKeyPromise) {
    tokenKeyPromise = crypto.subtle.importKey('raw', te.encode(TOKEN_KEY), 'AES-CBC', false, ['encrypt'])
  }
  const key = await tokenKeyPromise
  const ct = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: te.encode(TOKEN_IV) }, key, te.encode(rbSession))
  return encodeURIComponent(u8ToB64(new Uint8Array(ct))) + 'a'
}

function decodeStreamUrl(enc) {
  const dec = rot47(enc).slice(8)
  return /^https?:\/\//.test(dec) ? dec : ''
}

let userInfoCache = null // { ts, country, continent }
async function getUserInfo(cfg, signal) {
  if (userInfoCache && Date.now() - userInfoCache.ts < CONFIG_TTL) return userInfoCache
  try {
    const buf = await apiGet(cfg, '/api/user/info', {}, signal)
    const ui = parseUserInfo(new Uint8Array(buf))
    userInfoCache = { ts: Date.now(), ...ui }
  } catch {
    // Fallo transitorio: geo vacío SIN cachear — cachearlo 30 min enviaba
    // todas las llamadas siguientes sin country/continent.
    return { country: '', continent: '' }
  }
  return userInfoCache
}

// Stream entries del partido ({streamId, siteType, name…}) — los nombres
// alimentan también las etiquetas de los embeds web.
async function fetchStreamEntries(cfg, m, signal) {
  // Mismo esquema sfver que match/live: el prefijo ya se valida y hay que
  // firmarlo con el suffix publicado por /api/common/bs.
  let detBuf
  try {
    detBuf = await signedApiGet(cfg, '/api/match/detail', {
      matchId: m.matchId, language: 4, sportType: m.sportType, stream: true,
    }, SIG_MATCH_DETAIL, signal)
  } catch (e) {
    if (e?.name === 'AbortError' || signal?.aborted) throw e
    // La firma cacheada (por sportType) puede haber quedado inválida si el
    // servidor endurece la validación — descartarla para re-bootstrap en el
    // próximo intento antes de caer al path plano.
    signatureCache.delete(`st:${m.sportType}`)
    detBuf = await apiGet(cfg, '/api/match/detail', {
      matchId: m.matchId, sportType: m.sportType, stream: 'true', usls: 'rbp',
    }, signal)
  }
  return parseDetailStreams(new Uint8Array(detBuf))
    .filter(e => e.streamId && e.siteType)
}

async function resolveDirectStreams(cfg, m, entries, signal) {
  if (!entries.length) return []

  let ui = { country: '', continent: '' }
  try {
    ui = await getUserInfo(cfg, shortSignal(signal, 6000))
  } catch (e) {
    if (signal?.aborted) return []
  }
  const geo = ui.country ? { continent: ui.continent, country: ui.country } : {}
  const streams = []

  // stream/detail ya no acepta usls/withOriginal (403); el cliente oficial
  // manda digit + geo. Se resuelven las primeras entradas en paralelo y cada
  // una con presupuesto propio para que un host lento no queme los 30s del
  // manager ni arrastre los embeds ya construidos.
  const results = await Promise.allSettled(entries.slice(0, 4).map(async (e, index) => {
    const { buf, headers } = await apiGetRaw(cfg, '/api/stream/detail', {
      matchId: m.matchId, sportType: m.sportType,
      streamId: e.streamId, siteType: e.siteType, digit: cfg.digit || 'foth',
      ...geo,
    }, shortSignal(signal, 8000))
    const sd = parseStreamDetail(new Uint8Array(buf))
    const rbSession = headers['rb-session']
    const decUrl = decodeStreamUrl(sd.url)
    if (!decUrl || !isFetchableUrl(decUrl) || !rbSession) return null

    const token = await signRbSession(rbSession)
    const u = new URL(decUrl)
    const sign = (origin) => `${origin}/token-${token}${u.pathname}${u.search}`
    // e.name (match/detail) es el nombre del canal/emisora ("Tod Arabic",
    // "beIN Sports") — sd.name (stream/detail) suele ser un codename
    // interno tipo "SKA", solo sirve de respaldo.
    const label = e.name || sd.name || 'Live'
    const lang = langFromChannelLabel(label) || undefined
    // The segment CDN 302-redirects to an edge host that requires the
    // iframe-player Referer — ExoPlayer must send it on every request.
    // Rotar el dominio de iframe por entrada: si uno muere, los siguientes
    // enlaces usan otro (los dominios rotan a menudo).
    const iframeDom = cfg.iframeDomains[index % cfg.iframeDomains.length] || cfg.iframeDomains[0]
    const reqHeaders = { Referer: `https://${iframeDom}/` }

    const out = [{
      name: label,
      title: 'FCTV · Directo',
      url: sign(u.origin),
      streamType: 'hls',
      quality: 'LIVE',
      lang,
      isLive: true,
      headers: reqHeaders,
      _noCache: true,
      _viaRelay: true,
    }]
    // Backup origins (same token works across their CDN hosts)
    for (const b of sd.backups.slice(0, 2)) {
      const bd = decodeStreamUrl(b)
      if (!bd || !isFetchableUrl(bd) || bd === u.origin || bd === decUrl) continue
      try {
        out.push({
          name: `${label} (alt)`,
          title: 'FCTV · Directo (respaldo)',
          url: sign(new URL(bd).origin),
          streamType: 'hls',
          quality: 'LIVE',
          lang,
          isLive: true,
          headers: reqHeaders,
          _noCache: true,
          _viaRelay: true,
        })
      } catch { /* bad backup origin */ }
    }
    return out
  }))
  for (const [i, r] of results.entries()) {
    if (r.status === 'fulfilled' && r.value) streams.push(...r.value)
    else if (r.status === 'rejected' && r.reason?.name !== 'AbortError') {
      logWarn('[FCTV] stream detail failed:', String(r.reason?.message || r.reason), entries[i]?.streamId)
    }
  }

  // Resolución real del master .m3u8 (los CDN rotan; sonda paralela con
  // timeout propio — nunca bloquea la lista si un origen está caído). Si el
  // cuerpo no es playlist ("ok rtmp" en hosts play.* cuando la API no da el
  // endpoint HLS regional) el stream se descarta: ExoPlayer no lo abriría.
  await Promise.allSettled(streams.slice(0, 8).map(async (s) => {
    try {
      // Las playlists firmadas pueden responder con 30x de rotación regional:
      // cada hop se revalida para que un CDN/hoster no redirija al player a
      // loopback/LAN después de pasar el gate de la URL inicial.
      const text = (await httpGetTextRedirectChecked(
        s.url, s.headers, shortSignal(signal, 5000), isFetchableUrl, 5)).data
      if (!text.includes('#EXT')) { s._dead = true; return }
      const q = parseMasterQuality(text)
      if (q) s.quality = q
    } catch { /* sonda fallida — se conserva el stream */ }
  }))
  return streams.filter(s => !s._dead)
}

// ─── Plugin ─────────────────────────────────────────────────────────────────

function buildCatalogs() {
  return [
    { id: 'fctv-football', name: 'Fútbol', type: CONTENT_TYPES.CHANNEL },
    { id: 'fctv-basketball', name: 'Baloncesto', type: CONTENT_TYPES.CHANNEL },
    { id: 'fctv-tennis', name: 'Tenis', type: CONTENT_TYPES.CHANNEL },
    { id: 'fctv-motor', name: 'Motor', type: CONTENT_TYPES.CHANNEL },
    { id: 'fctv-others', name: 'Otros deportes', type: CONTENT_TYPES.CHANNEL },
  ]
}

const CATALOG_SPORT = {
  'fctv-football': SPORT_TYPES.football,
  'fctv-basketball': SPORT_TYPES.basketball,
  'fctv-tennis': SPORT_TYPES.tennis,
  'fctv-motor': SPORT_TYPES.motorsport,
  'fctv-others': SPORT_TYPES.others,
}

// 'Otros deportes' agrega los sportTypes sin catálogo propio: la plataforma
// lleva rugby, cricket, NFL, hockey, voleibol, combate, béisbol… pero el
// sportType 90 literal solo cubre una fracción — el resto era inaccesible
// desde la UI pese a tener directos (verificado dic 2026: NFL 12 eventos,
// rugby 13, cricket 9 en una sola tarde).
const OTHERS_SPORTS = [
  SPORT_TYPES.others, SPORT_TYPES.rugby, SPORT_TYPES.cricket,
  SPORT_TYPES['american-football'], SPORT_TYPES.hockey, SPORT_TYPES.volleyball,
  SPORT_TYPES.fighting, SPORT_TYPES.baseball, SPORT_TYPES['aussie-rules'],
  SPORT_TYPES.badminton, SPORT_TYPES.cycling, SPORT_TYPES.handball,
]

async function fetchLive(cfg, sportType, signal) {
  const cacheKey = `live:${sportType}`
  const hit = listCache.get(cacheKey)
  if (hit && Date.now() - hit.ts < LIST_TTL) return hit.items
  // Compartir la petición en curso: si el plan de carga o otra vista ya está
  // pidiendo este deporte, esperar su resultado en vez de duplicarla.
  if (listInflight.has(cacheKey)) return listInflight.get(cacheKey)
  // Compartida → sin signal del caller (su aborto no debe matarla para otros).
  const p = fetchLiveUncached(cfg, sportType, null)
    .catch(e => {
      // Stale-on-failure: un blip de Cloudflare/API no debe vaciar Deportes
      // cuando hay una lista anterior aunque haya expirado LIST_TTL.
      const stale = listCache.get(cacheKey)
      if (e?.name !== 'AbortError' && stale?.items?.length) return stale.items
      throw e
    })
    .finally(() => listInflight.delete(cacheKey))
  listInflight.set(cacheKey, p)
  return p
}

async function fetchLiveUncached(cfg, sportType, signal) {
  const cacheKey = `live:${sportType}`
  // La app oficial firma el path /sfver<md6(qs)[0:6]><suffix>/api/match/live.
  // El path plano cae tras el challenge de Cloudflare (403 HTML) mientras el
  // prefijado lo esquiva; la validación de la firma es laxa en la práctica
  // (sonda dic 2026: sufijos cruzados e incluso a cero devuelven 200 válido),
  // pero se firma como el cliente oficial por si la endurecen.
  // language=4 (PBLanguage.L_ES) — la app lo manda siempre.
  let buf
  try {
    buf = await signedApiGet(cfg, '/api/match/live', { language: 4, sportType, stream: true }, SIG_LIVE, signal)
  } catch (e) {
    if (e?.name === 'AbortError' || signal?.aborted) throw e
    signatureCache.delete(`st:${sportType}`) // re-bootstrap en el próximo intento
    buf = await apiGet(cfg, '/api/match/live', { sportType }, signal)
  }
  // Un cuerpo de error 200 (HTML/JSON) parsea como protobuf vacío y se
  // cacheaba como "sin partidos" 60s — exigir aspecto de protobuf.
  const u8 = new Uint8Array(buf)
  if (!u8.length || u8[0] === 0x3c || u8[0] === 0x7b) throw new Error('non-protobuf live response')
  const parsed = parseLiveResponse(u8)
  // live list stream markers carry matchId (f50) — a match is streamable
  // when its matchId appears there.
  const streamByMatch = new Map()
  for (const s of parsed.streams) {
    if (s.matchId && !streamByMatch.has(s.matchId)) streamByMatch.set(s.matchId, s)
  }

  const items = parsed.matches
    .filter(m => m.matchId && (m.title || m.home?.name || m.away?.name))
    .map(m => matchToItem(m, cfg, streamByMatch.get(m.matchId)))
    .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0))

  // El CDN de logos de FCTV está muerto: pasada rápida de Sofascore (eventos
  // live, ~1 request por deporte). La búsqueda profunda de escudos la hace
  // la página en segundo plano tras pintar las tarjetas.
  try { await enrichLogos(items, signal, { deep: false }) } catch { /* best-effort */ }

  // El CDN de logos rotó de logos*.cfd (muerto) a logos1.tcdru136ovur.ru:
  // reescribir los que Sofascore no haya cubierto (sirven en redes sin
  // bloqueo; donde haya bloqueo el <img> falla y se oculta, sin regresión).
  for (const it of items) {
    for (const side of ['_home', '_away', '_league']) {
      if (it[side]?.logo) it[side].logo = fixLogoCdn(it[side].logo)
    }
    if (it.poster) it.poster = fixLogoCdn(it.poster)
  }

  listCache.set(cacheKey, { items, ts: Date.now() })
  return items
}

export const fctvFactory = (config) => {
  const manifest = new PluginManifest({
    id: 'fctv',
    name: config.manifest?.name || 'FCTV Deportes',
    version: config.manifest?.version || '1.0.0',
    description: config.manifest?.description || 'Deportes en directo — fútbol, baloncesto, tenis, motor y más.',
    types: [CONTENT_TYPES.CHANNEL],
    catalogs: buildCatalogs(),
    icon: 'trophy',
  })

  return createPlugin(manifest, {
    isExternal: true,
    isBundled: true,
    originalManifest: config.manifest,

    async getCatalog({ id, skip = 0, top = 50, signal }) {
      try {
        const cfg = await resolveConfig(signal)
        const sportType = CATALOG_SPORT[id] ?? 0
        let items
        if (id === 'fctv-others') {
          // Agregado multi-deporte en lotes de 4: en paralelo total el host
          // responde 429 tras ~10 requests rápidas (verificado dic 2026).
          // Un deporte que falla no tira el resto.
          items = []
          for (let i = 0; i < OTHERS_SPORTS.length; i += 4) {
            const batch = await Promise.allSettled(
              OTHERS_SPORTS.slice(i, i + 4).map(st => fetchLive(cfg, st, signal)))
            for (const r of batch) {
              if (r.status === 'fulfilled') items.push(...r.value)
              else if (r.reason?.name === 'AbortError') throw r.reason
            }
          }
          items.sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0))
        } else {
          items = await fetchLive(cfg, sportType, signal)
        }
        return items.slice(skip, skip + top)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[FCTV] getCatalog failed:', String(e?.message || e))
        return []
      }
    },

    async getMeta({ id, signal }) {
      const matchId = parseInt(String(id).replace(/^fctv:/, ''), 10)
      if (!matchId) return null
      try {
        const cfg = await resolveConfig(signal)
        // The detail endpoint needs the sportType; live list already has it cached.
        for (const entry of listCache.values()) {
          const item = entry.items.find(i => i.id === id)
          if (item) return item
        }
        const items = await fetchLive(cfg, 0, signal)
        return items.find(i => i.id === id) || null
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[FCTV] getMeta failed:', String(e?.message || e))
        return null
      }
    },

    // La cadena config(10s) + entries(10s) + resolución directa presupuesta
    // ~25s — el timeout global de 15s cortaba a mitad y los embeds ya
    // construidos se perdían con el rechazo.
    streamsTimeoutMs: 30000,

    async getStreams({ id, signal }) {
      const parts = String(id).replace(/^fctv:/, '').split(':')
      const matchId = parts[0]
      if (!/^\d+$/.test(matchId)) return []
      // Parciales en ámbito externo: un aborto (propio o del caller) tras
      // construir embeds/directos no debe perderlos — el catch los devuelve.
      let embeds = []
      let direct = []
      try {
        // Config con presupuesto propio de 10s: si los hosts API van lentos
        // se usan los dominios de respaldo — el total (config + directos)
        // debe quedar por debajo del timeout del plugin (streamsTimeoutMs,
        // 30s). Si aun así se corta, el catch externo devuelve los parciales.
        let cfg
        try {
          cfg = await resolveConfig(shortSignal(signal, 10000))
        } catch (e) {
          if (signal?.aborted) throw e
          cfg = OFFLINE_CFG
        }
        // Recover match metadata from the cached catalog entries
        let item = null
        for (const entry of listCache.values()) {
          item = entry.items.find(i => i.id === id)
          if (item) break
        }

        // Metadatos del partido: del item cacheado del catálogo o, para items
        // sintéticos del sitemap, embebidos en el propio id
        // (fctv:{matchId}:{sportType}:{leagueSlug}:{slug}:{matchDateMs}).
        const m = {
          matchId: Number(matchId),
          sportType: item?._sportType || Number(parts[1]) || SPORT_TYPES.football,
          leagueSlug: item?._leagueSlug || parts[2] || undefined,
          slug: item?._slug || parts[3] || undefined,
          matchDate: item?._matchDate || Number(parts[4]) || undefined,
        }

        // match/detail: stream entries (nombres de canal para los embeds y
        // datos para la resolución directa). Presupuesto propio de 10s: si el
        // manager corta antes, los embeds ya construidos no se pierden.
        let entries = []
        try {
          entries = await fetchStreamEntries(cfg, m, shortSignal(signal, 10000))
          if (!entries.length) logWarn('[FCTV] no stream entries:', matchId)
        } catch (e) {
          if (!signal?.aborted) logWarn('[FCTV] match detail failed:', String(e?.message || e))
        }

        embeds = buildEmbedStreams(cfg, m, matchId, entries.map(e => e.name))

        // Direct HLS: stream/detail → ROT47 + rb-session token.
        try {
          direct = await resolveDirectStreams(cfg, m, entries, signal)
        } catch (e) {
          if (!signal?.aborted) {
            logWarn('[FCTV] direct resolve failed:', String(e?.message || e))
          }
        }
        return [...direct, ...embeds]
      } catch (e) {
        if (e?.name === 'AbortError') {
          // Aborto con trabajo útil ya construido (típicamente un presupuesto
          // interno shortSignal que expira con los embeds listos): devolverlo
          // es seguro — todo lleva _noCache y el caller descarta lo que no
          // quiera. Solo se pierde si no hay NADA que aprovechar. Los
          // parciales no se cachean: _noCache está en cada stream.
          const partial = [...direct, ...embeds]
          if (partial.length) return partial
          throw e
        }
        logWarn('[FCTV] getStreams failed:', String(e?.message || e))
        return []
      }
    },

    async search({ query, signal }) {
      try {
        const cfg = await resolveConfig(signal)
        const items = await fetchLive(cfg, 0, signal)
        const q = query.toLowerCase()
        return items
          .filter(i => i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))
          .slice(0, 30)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[FCTV] search failed:', String(e?.message || e))
        return []
      }
    },
  })
}
