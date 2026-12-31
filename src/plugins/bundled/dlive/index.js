// DLive (DaddyLive/DLHD) sports plugin — schedule scraping.
// The web domain rotates (dlive.sx, dlhd.sx, daddylive.*); the plugin tries the
// candidates in order and caches the one that serves the schedule markup.
// Schedule: GET / → .schedule__category / .schedule__event blocks
//           GET /schedule-api.php?source=extra_* → JSON { html } with a
//           "LIVE NOW" category carrying /watchlivelive.php?id=HEX links.
// Streams: watchlivelive.php pages expose the m3u8 in the playerFrame iframe
//          src (?url=…) → direct HLS. watchextra.php / stream-N.php are
//          obfuscated players → embed fallback (resolved by the app's headless
//          WebView resolver).

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { shortSignal } from '../../../utils/httpClient.js'
import { retryWithExitRotation } from '../../../utils/warpStatus.js'
import { isAndroidNative } from '../../../utils/platform.js'
import { parseSchedule, extractLiveLiveUrl, catalogFor, eventId, eventKeyNoLeague, sofaSportFor, sortLinks, isGenericLabel, usableLinks, stripIcons, circularKickoffUtc, rewriteToPlayer } from './parse.js'
import { resolveChannelStream, channelIdFromUrl, RESOLVER_UA, NON_DEMBED_SERVER_ROUTES, extractIframeSrcById, dliveGetTextRedirectChecked } from './resolvechain.js'
import { parseMasterQuality } from '../../../utils/streamProbe.js'
import { langFromChannelLabel } from '../../../utils/streamMeta.js'
import { isFetchableUrl } from '../../netguard.js'
import { enrichLogos } from '../../../utils/sofascore.js'

// Candidate domains — the service rotates often; first one answering with
// schedule markup wins and is cached. Fuente de verdad: el directorio oficial
// https://daddylive.pk/ (DaddyLive Mirror Domains). Sonda 2026-12-27 vía WARP:
// dlstreams.pk es el canónico (200 directo); TODOS los demás son cadenas de
// 301 hacia él: thedaddy.li 301→dlstreams.pk, thedaddy.pk 301→thedaddy.li,
// dlhd.st/dlhd.pk 301→thedaddy.pk (¡TRES saltos!), dlstreams.st 301→
// dlstreams.pk; dlive.sx sin DNS (NXDOMAIN — se mantiene al final por si
// rota de vuelta). OJO: estos servidores rechazan HEAD — la sonda debe ser
// siempre GET.
const BASE_CANDIDATES = [
  'https://dlstreams.pk',
  'https://thedaddy.li',
  'https://thedaddy.pk',
  'https://dlstreams.st',
  'https://dlhd.st',
  'https://dlhd.pk',
  'https://dlive.sx',
]
const EXTRA_SOURCES = [
  'extra_sports', 'extra_backup', 'extra_sd',
  'extra_plus', 'extra_ppv', 'extra_topembed',
]
const BASE_TTL = 30 * 60 * 1000
const SCHEDULE_TTL = 5 * 60 * 1000

let baseCache = null // { ts, base }
const scheduleCache = new Map() // 'all' → { ts, events }
let scheduleInflight = null // fetch en curso: lo comparten plan de carga y página

const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) OctoStream/1.0' }

// En Android la AbortSignal NO cancela CapacitorHttp (el bridge nativo no la
// conoce): una sonda a un dominio muerto sigue viva hasta el connectTimeout
// nativo (15s). El timeout por tanto debe ser una carrera de promesas, no la
// señal — si no, Promise.any queda rehén de los candidatos colgados y el
// fallback WebView nunca llega a dispararse.
function withHardTimeout(promise, ms, signal) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      let t, onAbort
      const cleanup = () => {
        clearTimeout(t)
        if (onAbort) signal?.removeEventListener('abort', onAbort)
      }
      const fail = (err) => { cleanup(); reject(err) }
      t = setTimeout(() => fail(new Error(`hard timeout ${ms}ms`)), ms)
      promise.then(cleanup, cleanup)
      if (signal?.aborted) fail(signal.reason || new Error('aborted'))
      else {
        onAbort = () => fail(signal.reason || new Error('aborted'))
        signal?.addEventListener('abort', onAbort, { once: true })
      }
    }),
  ])
}

// WebView oculto (TLS de Chrome real): los hosts de streaming pirata
// rechazan cada vez más al cliente nativo por fingerprint anti-bot mientras
// el WebView pasa — mismo patrón que plurtasko para hosts problemáticos.
// Un solo scrape a la vez (el plugin nativo rechaza con 'busy' el resto).
let wvChain = Promise.resolve()
async function fetchViaWebView(url, timeoutMs = 15000) {
  if (!isAndroidNative()) return ''
  const task = async () => {
    try {
      const { default: WebViewScraper } = await import('@optopus/webview-scraper')
      const res = await WebViewScraper.fetchHtml({ url, timeoutMs })
      return res?.html || ''
    } catch (e) {
      logWarn('[DLive] WebView scrape fail:', String(e?.message || e).slice(0, 120))
      return ''
    }
  }
  // Timeout externo a la cadena: el plugin nativo tiene su timeoutMs pero
  // si el lado Java se atasca (busy wedged, page-load colgado) la cadena
  // no resolvía nunca y todos los scrapes siguientes esperaban para
  // siempre.
  const p = withHardTimeout(wvChain.then(task, task), timeoutMs + 15000)
  wvChain = p.catch(() => {})
  return p
}

// Si la sonda nativa falló en la última resolución, los siguientes intentos
// van WebView-first durante un rato — no quemar 6-8s de timeouts nativos en
// cada refresco del catálogo.
let wvFirstUntil = 0
const WV_FIRST_TTL = 30 * 60 * 1000

async function probeNative(base, signal) {
  const page = await withHardTimeout(
    dliveGetTextRedirectChecked(`${base}/`, UA, shortSignal(signal, 8000), isFetchableUrl, 5),
    9000, signal)
  const html = page?.data || ''
  if (!html || !html.includes('schedule__')) throw new Error('no schedule markup')
  // La mayoría de mirrors son cadenas 301 hacia el canónico (ver comentario
  // de BASE_CANDIDATES): cachear el origen final evita pagar esos redirects
  // en cada schedule-api posterior. Cada hop ya pasó isFetchableUrl.
  try {
    const finalBase = new URL(page.finalUrl || `${base}/`).origin
    if (isFetchableUrl(`${finalBase}/`)) return finalBase
  } catch { /* conservar candidato */ }
  return base
}

async function probeWebView(base, signal) {
  if (signal?.aborted) throw new Error('aborted')
  const html = await withHardTimeout(fetchViaWebView(`${base}/`), 17000, signal)
  if (!html || !html.includes('schedule__')) throw new Error('no schedule markup (wv)')
  return base
}

// Promise.any no cancela a los hermanos: sin una señal solidaria, cuando un
// dominio ganaba los demás candidatos seguían hasta su timeout de 8s en
// segundo plano. Al resolver el ganador se aborta el resto; el listener del
// signal padre siempre se suelta al settle.
async function promiseAnyCancel(tasks, signal) {
  const ctl = new AbortController()
  const onAbort = () => ctl.abort(signal.reason || new Error('aborted'))
  if (signal?.aborted) ctl.abort(signal.reason || new Error('aborted'))
  else signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const winner = await Promise.any(tasks.map((task) => task(ctl.signal)))
    if (!ctl.signal.aborted) ctl.abort(new Error('probe winner'))
    return winner
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (!ctl.signal.aborted) ctl.abort(new Error('probe settled'))
  }
}

async function resolveBase(signal) {
  if (baseCache && Date.now() - baseCache.ts < BASE_TTL) return baseCache.base
  // Sonda paralela con timeout corto: un dominio bloqueado por el ISP ya no
  // puede comerse 20s en serie antes de probar el siguiente.
  const tryNative = () => promiseAnyCancel(
    BASE_CANDIDATES.map((base) => (probeSignal) => probeNative(base, probeSignal)), signal)
  // WebView serializado (uno a la vez) sobre los candidatos más probables —
  // solo se usa cuando el transporte nativo falla entero.
  const tryWebView = async () => {
    for (const base of BASE_CANDIDATES.slice(0, 4)) {
      try { return await probeWebView(base, signal) } catch (e) {
        if (signal?.aborted) throw e
      }
    }
    throw new Error('no dlive domain reachable (wv)')
  }
  const attempt = async () => {
    let base = null
    if (isAndroidNative() && Date.now() < wvFirstUntil) {
      base = await tryWebView().catch(() => null)
      if (!base) base = await tryNative().catch(() => null)
    } else {
      base = await tryNative().catch(() => null)
      if (!base && isAndroidNative()) {
        logWarn('[DLive] sonda nativa falló entera — probando WebView')
        base = await tryWebView().catch(() => null)
        if (base) wvFirstUntil = Date.now() + WV_FIRST_TTL
      }
    }
    if (!base) throw new Error('no dlive domain reachable')
    return base
  }
  try {
    // Si todos los dominios fallan con el túnel arriba, la IP de salida
    // puede estar quemada (bloqueo LaLiga por rango CF): rotar el egress
    // y repetir la sonda una vez antes de rendirse.
    const base = await retryWithExitRotation(attempt, { signal })
    baseCache = { ts: Date.now(), base }
    return base
  } catch (e) {
    if (signal?.aborted || e?.name === 'AbortError') {
      const err = new Error('aborted'); err.name = 'AbortError'; throw err
    }
    throw new Error('no dlive domain reachable')
  }
}

// Espera cancelable de una promesa compartida sin dejar el listener de abort
// registrado cuando la promesa gana la carrera. Exportada para tests unitarios
// del cleanup; no forma parte de la API del plugin.
export function waitForSharedPromise(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onAbort = () => finish(reject, signal.reason || new Error('aborted'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(resolve, value),
      (err) => finish(reject, err),
    )
  })
}

async function fetchAllEvents(signal) {
  const hit = scheduleCache.get('all')
  if (hit && Date.now() - hit.ts < SCHEDULE_TTL) return hit.events
  // Si ya hay una descarga en curso (plan de carga en background, otra
  // pestaña de deportes), esperar a su resultado en vez de repetirla.
  // La descarga compartida no va atada al signal del primer caller: si éste
  // aborta (zap rápido), la petición moriría para todos los que la esperan.
  // Pero el caller que solo ESPERA la inflight sí debe poder cancelar su
  // espera — de ahí la carrera con el abort.
  const wait = () => waitForSharedPromise(scheduleInflight, signal)
  if (scheduleInflight) return wait()
  scheduleInflight = fetchAllEventsUncached(null)
    .finally(() => { scheduleInflight = null })
  return wait()
}

// Fuentes extra que respondieron "No … available": memoria de 30 min para no
// repetir 6 peticiones vacías por refresco (cada una cuesta un viaje WARP en
// Android). Hoy todas las fuentes extra responden vacío siempre.
const emptyExtras = new Map() // source → ts
const EMPTY_EXTRA_TTL = 30 * 60 * 1000

async function fetchAllEventsUncached(signal) {
  const base = await resolveBase(signal)
  const wvMode = isAndroidNative() && Date.now() < wvFirstUntil
  const now = Date.now()
  const liveExtras = EXTRA_SOURCES.filter(src => {
    const t = emptyExtras.get(src)
    return !t || now - t > EMPTY_EXTRA_TTL
  })
  const [mainHtml, ...extras] = await Promise.all([
    wvMode
      ? fetchViaWebView(`${base}/`).then(h => {
          if (!h || !h.includes('schedule__')) throw new Error('wv schedule empty')
          return h
        })
      : dliveGetTextRedirectChecked(`${base}/`, UA, signal, isFetchableUrl, 5).then(res => {
          // El dominio cacheado puede degradar a un interstitial de CF entre
          // sonda y refresco: sin esta validación (la rama WebView ya la tenía)
          // scheduleCache guardaba la agenda vacía durante 5 min.
          const h = res?.data || ''
          if (!h || !h.includes('schedule__')) throw new Error('native schedule empty')
          return h
        }),
    ...liveExtras.map(src =>
      // Durante la ventana WebView-first el transporte nativo ya ha fallado
      // por fingerprint/bloqueo en este mismo host: dejar los extras en
      // httpGetJson quemaba 6 timeouts inútiles por refresco. Se omiten de
      // forma coherente hasta que expire wvFirstUntil (la agenda principal sí
      // va por WebView). Hoy estas fuentes responden vacías la mayor parte
      // del tiempo, así que el coste de serializar 6 cargas JSON adicionales
      // en el WebView no compensa.
      (wvMode ? Promise.resolve('') :
      dliveGetTextRedirectChecked(`${base}/schedule-api.php?source=${src}`, UA, signal, isFetchableUrl, 5)
        .then(res => {
          const j = JSON.parse(res.data || '{}')
          const html = j?.html || ''
          // Body vacío = fallo transitorio, NO se memoriza (suprimiría la
          // fuente 30 min por un solo viaje WARP fallido). Solo el texto
          // "No … available" marca la fuente como vacía.
          if (!html) return ''
          if (/no .*available/i.test(html) && !html.includes('schedule__')) {
            emptyExtras.set(src, Date.now())
            return ''
          }
          return html
        })
        .catch(() => ''))),
  ])

  const byKey = new Map()
  // Índice sin liga: localiza el mismo partido cuando una fuente no da la
  // liga (extra_backup solo trae "Betis vs Getafe", sin "Spain LaLiga") sin
  // fundir partidos realmente distintos entre las mismas dos ligas ese día.
  const byNoLeague = new Map()
  const hasLeague = (e) => !!String(e.league || '').trim()
  const register = (k, e) => {
    byKey.set(k, e)
    const nk = eventKeyNoLeague(e)
    if (nk && !byNoLeague.has(nk)) byNoLeague.set(nk, k)
  }
  for (const e of parseSchedule(mainHtml, base)) register(eventId(e), e)
  for (const html of extras) {
    for (const e of parseSchedule(html, base)) {
      const k = eventId(e)
      let prev = byKey.get(k)
      // Sin match exacto: si ESTE evento no lleva liga, o el ya registrado
      // para ese par de equipos tampoco la llevaba, es el mismo partido con
      // liga inconsistente entre fuentes — fusionar. Dos ligas reales que
      // difieren (liga y copa el mismo día) no entran aquí y quedan aparte.
      if (!prev) {
        const nk = eventKeyNoLeague(e)
        // Comodín solo si UNO de los dos lados carece de liga — si ambos la
        // traen y difieren (Liga vs Copa el mismo día) son partidos distintos
        // y no se funden aunque el par de equipos coincida.
        const cand = nk ? byKey.get(byNoLeague.get(nk)) : null
        if (cand && (!hasLeague(e) || !hasLeague(cand))) prev = cand
      }
      if (!prev) { register(k, e); continue }
      // Same match in the main schedule and in LIVE NOW/extras: keep the live
      // flag, earliest time and the union of links.
      const seen = new Set(prev.links.map(l => l.url))
      for (const l of e.links) if (!seen.has(l.url)) { prev.links.push(l); seen.add(l.url) }
      prev.links = sortLinks(prev.links)
      prev.live = prev.live || e.live
      if (!prev.time && e.time) prev.time = e.time
      if (!hasLeague(prev) && hasLeague(e)) prev.league = e.league
    }
  }

  const events = [...byKey.values()]
  scheduleCache.set('all', { events, ts: Date.now() })
  return events
}

// ─── Item mapping ────────────────────────────────────────────────────────────

// Categorías del site que no son deportes (reality, TV, marcadores genéricos).
const JUNK_CAT_RE = /big brother|tv shows?|upcoming events|movies?|entertainment|news|music|kids|documentar|24\/7|ppv events/i

const SPORT_LABEL = {
  'dlive-football': 'Fútbol', 'dlive-basketball': 'Baloncesto',
  'dlive-tennis': 'Tenis', 'dlive-motor': 'Motor', 'dlive-others': 'Otros',
}

// La categoría "LIVE NOW" desapareció del schedule (los extras que la
// llevaban responden vacíos), así que el flag live se deriva del horario:
// en emisión si el saque fue hace <3h o es en ≤20 min — misma ventana que
// la página (LIVE_EARLY_MS) para que los canales se scrapeen antes del
// inicio. circularKickoffUtc convierte el HH:mm UTC en timestamp real.
const LIVE_BACK_MS = 3 * 3600e3
const LIVE_AHEAD_MS = 20 * 60e3

function toItem(e, catId) {
  const kickoff = circularKickoffUtc(e.time)
  const now = Date.now()
  const inWindow = kickoff && (now - kickoff) <= LIVE_BACK_MS && (kickoff - now) <= LIVE_AHEAD_MS
  // La hora visible va en local del usuario — el data-time crudo es UTC.
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : e.time
  return {
    id: eventId(e),
    type: 'channel',
    pluginId: 'dlive',
    name: e.home && e.away ? `${e.home} vs ${e.away}` : e.title,
    title: e.home && e.away ? `${e.home} vs ${e.away}` : e.title,
    description: [e.league || e.category, localTime].filter(Boolean).join(' · '),
    _home: e.home ? { name: e.home, logo: null } : null,
    _away: e.away ? { name: e.away, logo: null } : null,
    _league: { name: e.league || e.category },
    _score: null,
    _sofaSport: sofaSportFor(e.category, e.league),
    // Horario circular (±12h): el schedule no publica fecha, solo HH:mm UTC.
    // FCTV/Marca la sobrescriben con la suya (authoritative) al fusionar.
    _matchDate: kickoff,
    _isLive: !!e.live || !!inWindow,
    genre: SPORT_LABEL[catId] || 'Otros',
    _links: e.links,
  }
}

// ─── Stream resolution ───────────────────────────────────────────────────────

// El player real (dembed…/premiumtv/daddy.php) exige estar DENTRO de un
// iframe: cargado como documento top-level muestra "this player only works
// when embedded" y no reproduce. Los enlaces van por tanto a stream-N.php
// (el embedder legítimo — un solo wrapper de anuncios en vez de los dos de
// watch.php), nunca directos a daddy.php.

// watchlivelive.php expone el m3u8 firmado en el iframe (sin JS) → HLS directo.
// watch.php / watchextra / stream-N son players ofuscados → embed (la app los
// resuelve con el WebView headless). El picker de Sports prefiere siempre los
// directos; los embeds quedan como fallback cuando no hay HLS.

// ─── Cadena dembed por HTTP puro (sin WebView) ─────────────────────────────
// El player premiumtv/daddy.php publica en su HTML tres constantes en claro:
//   const SRC     = "https://edge.xxx/premium<N>/index.m3u8"  (playlist)
//   const EDGE    = "https://edge.xxx"                        (CDN)
//   const CHANNEL = "premium<N>"                              (slug)
// El edge sirve el playlist solo con un token corto (t=) que se mintea con un
// GET plano a {EDGE}/api/playlist-token?slug={CHANNEL} con Origin/Referer del
// embed — SIN Turnstile de por medio (eso es lo que hace la comunidad, ver
// daddylive-stream-resolver). El minteo y la renovación los hace el relay
// nativo por petición de playlist; aquí solo se extrae la terna SRC/EDGE/
// CHANNEL y se produce un HLS directo marcado `_viaRelay`.
const DEMBED_SRC_RE = /const\s+SRC\s*=\s*"(https?:\/\/[^"\s]+\.m3u8)"/
const DEMBED_EDGE_RE = /const\s+EDGE\s*=\s*"(https?:\/\/[^"\s]+)"/
const DEMBED_CHANNEL_RE = /const\s+CHANNEL\s*=\s*"([^"\s]+)"/
// El iframe thatframe se extrae con extractIframeSrcById (resolvechain):
// insensible al orden de atributos y a comillas simples/dobles. La regex
// anterior casaba cualquier iframe con src en su segunda alternativa.

// Mirror tvnow247 (port del fork pkwesi709/daddylive-stream-resolver):
// GET /api/resolve-dlstream/<channelId> → { m3u8, proxyPlaylistUrl,
// proxyPlayerUrl, referer }. Devuelve el MISMO feed DaddyLive proxyado —
// los segmentos /api/proxy/seg?token&u=<cdn real .ts> redirigen 302 a
// cdn.tvnow247.today con MPEG-TS real (verificado 2026-12-14). Una sola
// llamada, sin cadena de iframes ni Turnstile, y el dominio resuelve en
// ISPs que ya bloquean thedaddy.li/dembed.st por DNS. proxyPlayerUrl es
// el player del proveedor servido por su proxy → fallback embed que
// funciona aun con thedaddy.li bloqueado por DNS en el dispositivo.
const TVNOW_RESOLVE = 'https://chat.cfbu247.sbs/api/resolve-dlstream/'

async function resolveTvnow(chanId, signal) {
  try {
    const res = await dliveGetTextRedirectChecked(
      TVNOW_RESOLVE + encodeURIComponent(chanId), UA,
      shortSignal(signal, 8000), isFetchableUrl, 5)
    const data = JSON.parse(res.data)
    const url = data?.m3u8 || data?.proxyPlaylistUrl
    if (!url || !isFetchableUrl(url)) return null
    // playerUrl va al WebView de playback — mismo gate.
    const playerUrl = data.proxyPlayerUrl && isFetchableUrl(data.proxyPlayerUrl)
      ? data.proxyPlayerUrl : null
    return {
      url,
      referer: data.referer && isFetchableUrl(data.referer) ? data.referer : null,
      playerUrl,
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

export async function resolveDembedChain(playerUrl, signal) {
  try {
    // Mismo UA de navegador del resolver multi-player: dembed/premiumtv sirve
    // markup distinto (o interstitial anti-bot) con el UA genérico de app.
    const dembedHeaders = { 'User-Agent': RESOLVER_UA }
    const page = await dliveGetTextRedirectChecked(
      playerUrl, dembedHeaders, shortSignal(signal, 8000), isFetchableUrl, 5)
    if (!page.data) return null
    const finalPlayerUrl = page.finalUrl || playerUrl
    // Order-independent: el provider alterna id/src y a veces pone otros
    // iframes de ads antes que el player. La regex vieja casaba esos ads.
    const embedRaw = extractIframeSrcById(page.data, 'thatframe')
    if (!embedRaw) return null
    let embedUrl
    try { embedUrl = new URL(embedRaw, finalPlayerUrl).href } catch { return null }
    if (!isFetchableUrl(embedUrl)) return null
    const embed = await dliveGetTextRedirectChecked(
      embedUrl, { ...dembedHeaders, Referer: finalPlayerUrl },
      shortSignal(signal, 8000), isFetchableUrl, 5)
    if (!embed.data) return null
    const finalEmbedUrl = embed.finalUrl || embedUrl
    const src = embed.data.match(DEMBED_SRC_RE)?.[1]
    const edge = embed.data.match(DEMBED_EDGE_RE)?.[1]
    const slug = embed.data.match(DEMBED_CHANNEL_RE)?.[1]
    if (!src || !edge || !slug || !isFetchableUrl(src) || !isFetchableUrl(edge)) return null
    try {
      if (new URL(src).hostname !== new URL(edge).hostname) return null
    } catch { return null }
    return { url: src, edge, slug, referer: finalEmbedUrl }
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

function canonicalUrlKey(url) {
  try {
    const u = new URL(url)
    u.hash = ''
    return u.href
  } catch { return String(url || '') }
}

// Dedupe de entrada por el documento de player real. La agenda mezcla a
// veces watch.php?id=N con /stream/stream-N.php (mismo player tras
// rewriteToPlayer) o repite el mismo enlace entre fuentes: antes lanzaban
// dos carreras multi-player idénticas en paralelo. Exportado para tests.
export function uniqueResolutionLinks(input, cap = 10) {
  const out = []
  const seen = new Set()
  for (const link of input || []) {
    const key = canonicalUrlKey(rewriteToPlayer(link?.url))
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(link)
    if (out.length >= cap) break
  }
  return out
}

// Dedupe final por URL reproducible. El primer stream gana porque slots ya
// vienen ordenados por calidad/nombre y los extras son fallback; si el
// duplicado trae metadatos que el primero no tenía (quality/lang/referer),
// se completan sin crear otra entrada en el picker.
export function dedupeStreams(streams) {
  const out = []
  const byUrl = new Map()
  for (const stream of streams || []) {
    const key = canonicalUrlKey(stream?.url)
    if (!key) continue
    const prev = byUrl.get(key)
    if (prev) {
      for (const k of ['quality', 'lang', 'referer', 'headers']) {
        if (prev[k] === undefined && stream[k] !== undefined) prev[k] = stream[k]
      }
      continue
    }
    byUrl.set(key, stream)
    out.push(stream)
  }
  return out
}

async function resolveEventStreams(item, signal) {
  // Solo canales con nombre real: los códigos genéricos de respaldo
  // (admin/delta/foxtrot… Stream) se ocultan cuando hay al menos un canal
  // nombrado — usableLinks los conserva solo si TODOS lo son.
  const links = uniqueResolutionLinks(usableLinks(item._links), 10)
  // Los jobs corren en paralelo pero el resultado se coloca en el índice
  // original: sortLinks ya puso los canales con nombre real antes que los
  // códigos genéricos de respaldo (admin/delta/foxtrot…) — si se empujara al
  // array según resuelve cada uno, ese orden se perdería por timing de red.
  const slots = new Array(links.length)
  // Embeds de respaldo para enlaces que SÍ extrajeron directo: si el HLS/webm
  // muere en reproducción (el ISP bloquea también los CDN de segmentos), el
  // usuario conserva una alternativa visible en el picker.
  // Van al final para no competir con los directos.
  const embedExtras = []
  // Dos wrappers distintos (watchextra/watchplus/watch) pueden llevar el
  // mismo channelId. El embed fallback sí depende del wrapper, así que el
  // enlace se conserva; lo que se comparte es el trabajo idéntico y caro
  // (tvnow y la carrera multi-player) para no lanzarlo N veces en paralelo.
  const sharedTvnowJobs = new Map()
  const sharedChannelJobs = new Map()
  let genericIdx = 0
  const jobs = links.map(async (link, i) => {
    // Idioma declarado en la etiqueta (bandera 🇪🇸, "(ES)", "… Arabic")
    // antes de limpiarla; el nombre visible va sin emojis.
    const lang = langFromChannelLabel(link.label) || undefined
    const cleanLabel = stripIcons(link.label) || link.label
    if (/watchlivelive\.php/.test(link.url)) {
      try {
        const page = await dliveGetTextRedirectChecked(
          link.url, UA, shortSignal(signal, 8000), isFetchableUrl, 5)
        // Los iframes/params relativos se resuelven contra la URL final tras
        // redirects; cada hop ya pasó el gate SSRF en el helper.
        const r = extractLiveLiveUrl(page.data, page.finalUrl || link.url)
        if (r) {
          // Los m3u8 firmados no se sondean: la descarga previa puede
          // consumir/rotar el token antes de que el usuario reproduzca.
          const signed = /[?&](txSecret|token|expires|wsSecret)=/i.test(r.url)
          let quality = null
          if (!signed) {
            try {
              // Sonda con redirects revalidados: la playlist sale de markup
              // hostil y probeHlsQuality seguiría un 30x a LAN/loopback.
              const playlist = await dliveGetTextRedirectChecked(r.url,
                r.referer ? { Referer: r.referer } : UA,
                shortSignal(signal, 6000), isFetchableUrl, 3)
              quality = parseMasterQuality(playlist.data)
            } catch { /* sonda best-effort */ }
          }
          slots[i] = {
            name: cleanLabel,
            title: 'Directo',
            url: r.url,
            referer: r.referer,
            headers: r.referer ? { Referer: r.referer } : undefined,
            streamType: 'hls',
            quality: quality || undefined,
            lang,
            isLive: true,
            _noCache: true,
          }
          return
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e
      }
    }
    // Player web (ofuscado) o watchlivelive no resuelto: primero la cadena
    // dembed por HTTP puro — stream-N → iframe thatframe → SRC/EDGE/CHANNEL
    // en el HTML del embed. El playlist del edge solo se sirve con un token
    // t= minteado en /api/playlist-token (lo renueva el relay nativo), así
    // que el HLS va marcado `_viaRelay`: ExoPlayer lo pide al loopback y el
    // relay hace minteo/rewrite/unwrap. Sin cadena → embed fallback como
    // antes (watch.php?id=N → stream-N.php: el embedder legítimo del player
    // — daddy.php cargado directo se niega, exige estar en iframe).
    const playerUrl = rewriteToPlayer(link.url)
    // Códigos genéricos de respaldo (isGenericLabel) sin nombre real: el
    // proveedor ya no da el canal, así que se numeran en vez de mostrar la
    // palabra en crudo ("admin Stream" → "DLive · Enlace 1").
    const name = isGenericLabel(link.label) ? null : cleanLabel
    // Extracción multi-player (port del resolver Lunatic16): cada canal tiene
    // 7 rutas /{cast,plus,casting,player,hub,stream,watch}/stream-N.php; aquí
    // se cubren 6 ('watch' es duplicado exacto de 'stream') y solo
    // la familia dembed exige Turnstile. Se disparan todas en paralelo y gana
    // la primera NO-dembed que produzca stream reproducible; un dembed queda
    // como último recurso vía relay. Presupuesto total ~25s (la cadena más
    // profunda son ~4 fetches encadenados con timeout de 7s).
    const chanId = channelIdFromUrl(link.url) || channelIdFromUrl(playerUrl)
    // Presupuesto por enlace: la carrera multi-player (~25s) seguida de la
    // cadena dembed en serie podía superar los 45s del manager — el abort se
    // llevaba por delante TODO el lote (incluido el tvnow ya resuelto en
    // ~1s). Con señal propia el enlace muere a los 30s y el resto sobrevive.
    const jobSignal = shortSignal(signal, 30000)
    // Mirror tvnow247: una sola llamada → HLS proxy del feed DaddyLive
    // (ver cabecera de resolveTvnow). Corre en paralelo a la cadena
    // multi-player — resuelve en ~1s frente a los ~25s de la cadena.
    let tvnowJob = Promise.resolve(null)
    if (chanId) {
      const sharedKey = String(chanId).toLowerCase()
      if (!sharedTvnowJobs.has(sharedKey)) {
        sharedTvnowJobs.set(sharedKey, resolveTvnow(chanId, jobSignal).catch(() => null))
      }
      tvnowJob = sharedTvnowJobs.get(sharedKey)
    }
    // La cadena dembed corre en paralelo desde el inicio: en hosts muertos
    // falla rápido y en vivos está lista cuando la carrera acaba. Cuando está
    // activa, la carrera multi-player usa rutas reducidas sin 'stream': esa
    // ruta acaba en el mismo thatframe/dembed y recorrerla aquí duplicaba
    // exactamente los dos fetches de resolveDembedChain.
    const hasDembedJob = /watch\.php|\/stream\/|watchextra|watchplus|\/plus\b/i.test(playerUrl)
    const dembedJob = hasDembedJob
      ? resolveDembedChain(playerUrl, jobSignal).catch(() => null)
      : Promise.resolve(null)
    let resolved = null
    if (chanId && baseCache?.base) {
      try {
        const routesKey = `${String(chanId).toLowerCase()}|${hasDembedJob ? 'non-dembed' : 'all'}`
        if (!sharedChannelJobs.has(routesKey)) {
          sharedChannelJobs.set(routesKey, resolveChannelStream(
            baseCache.base, chanId, shortSignal(jobSignal, 25000),
            hasDembedJob ? NON_DEMBED_SERVER_ROUTES : undefined,
          ))
        }
        resolved = await withHardTimeout(sharedChannelJobs.get(routesKey), 27000, jobSignal)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        resolved = null
      }
    }
    const tvnow = await tvnowJob
    const tvnowDirect = tvnow && {
      name,
      title: 'Directo',
      url: tvnow.url,
      referer: tvnow.referer || undefined,
      headers: {
        ...(tvnow.referer ? { Referer: tvnow.referer } : {}),
        // El proxy/CDN de tvnow clasifica por UA igual que el CDN original;
        // sin él la reproducción heredaba el UA genérico del motor y algunos
        // segmentos devolvían 403 aunque el playlist hubiera resuelto.
        'User-Agent': RESOLVER_UA,
      },
      streamType: 'hls',
      lang,
      isLive: true,
      _noCache: true,
    }
    const tvnowEmbed = tvnow?.playerUrl && {
      name,
      title: 'DLive · Web',
      url: tvnow.playerUrl,
      streamType: 'embed',
      lang,
      isLive: true,
      _noCache: true,
      _wvPlayback: true,
    }
    if (resolved && resolved.family !== 'dembed') {
      slots[i] = {
        name,
        title: 'Directo',
        url: resolved.url,
        referer: resolved.referer,
        headers: { Referer: resolved.referer, 'User-Agent': RESOLVER_UA },
        // hub/livelive24 sirven webm progresivo en vez de HLS
        streamType: resolved.mime === 'video/webm' ? 'mp4' : 'hls',
        lang,
        isLive: true,
        _noCache: true,
      }
      if (tvnowDirect) embedExtras.push({ ...tvnowDirect, title: 'Directo · Alt' })
      embedExtras.push(tvnowEmbed || {
        name,
        title: 'DLive · Web',
        url: playerUrl,
        referer: baseCache?.base ? baseCache.base + '/' : undefined,
        streamType: 'embed',
        lang,
        isLive: true,
        _noCache: true,
        _wvPlayback: true,
      })
      return
    }
    const chain = resolved && resolved.family === 'dembed'
      ? { url: resolved.url, edge: resolved.edge, slug: resolved.slug, referer: resolved.referer }
      : await dembedJob
    const relayStream = chain && {
      name,
      title: 'Directo',
      url: chain.url,
      referer: chain.referer,
      headers: { Referer: chain.referer },
      streamType: 'hls',
      lang,
      isLive: true,
      _noCache: true,
      _viaRelay: true,
    }
    const wvPlayback = /watch\.php|\/stream\/|watchextra|watchplus|\/plus\b|daddy\.php|premiumtv/i.test(playerUrl)
    const fallbackEmbed = tvnowEmbed || {
      name,
      title: 'DLive · Web',
      url: playerUrl,
      referer: baseCache?.base ? baseCache.base + '/' : undefined,
      streamType: 'embed',
      lang,
      isLive: true,
      _noCache: true,
      _wvPlayback: wvPlayback || undefined,
    }
    if (tvnowDirect || relayStream) {
      // tvnow gana al relay dembed: es un proxy del mismo feed que no
      // depende del minteo de tokens (hoy tras Turnstile/edge caído).
      slots[i] = tvnowDirect || relayStream
      if (tvnowDirect && relayStream) embedExtras.push({ ...relayStream, title: 'Directo · Alt' })
      // El embed por el proxy de tvnow sigue funcionando aunque el
      // dispositivo tenga thedaddy.li/dembed.st bloqueado por DNS.
      embedExtras.push(fallbackEmbed)
      return
    }
    slots[i] = fallbackEmbed
  })
  // allSettled: un enlace abortado por su propio presupuesto (o por el abort
  // del manager) no debe arrastrar los resultados ya colocados de los demás.
  await Promise.allSettled(jobs)
  const streams = dedupeStreams([...slots.filter(Boolean), ...embedExtras])
  for (const s of streams) {
    if (s.name === null) s.name = `DLive · Enlace ${++genericIdx}`
  }
  return streams
}

// ─── Plugin ─────────────────────────────────────────────────────────────────

function buildCatalogs() {
  return [
    { id: 'dlive-live', name: 'DLive · Directos', type: CONTENT_TYPES.CHANNEL },
    { id: 'dlive-football', name: 'DLive · Fútbol', type: CONTENT_TYPES.CHANNEL },
    { id: 'dlive-basketball', name: 'DLive · Baloncesto', type: CONTENT_TYPES.CHANNEL },
    { id: 'dlive-tennis', name: 'DLive · Tenis', type: CONTENT_TYPES.CHANNEL },
    { id: 'dlive-motor', name: 'DLive · Motor', type: CONTENT_TYPES.CHANNEL },
    { id: 'dlive-others', name: 'DLive · Otros', type: CONTENT_TYPES.CHANNEL },
  ]
}

export const dliveFactory = (config) => {
  const manifest = new PluginManifest({
    id: 'dlive',
    name: config.manifest?.name || 'DLive Deportes',
    version: config.manifest?.version || '1.0.0',
    description: config.manifest?.description || 'Deportes en directo desde dlive (DaddyLive).',
    types: [CONTENT_TYPES.CHANNEL],
    catalogs: buildCatalogs(),
    icon: 'trophy',
  })

  return createPlugin(manifest, {
    isExternal: true,
    isBundled: true,
    originalManifest: config.manifest,

    async getCatalog({ id, skip = 0, top = 500, signal }) {
      try {
        const events = await fetchAllEvents(signal)
        const items = events
          .filter(e => !JUNK_CAT_RE.test(e.category) &&
            (id === 'dlive-live' || catalogFor(e.category, e.league) === id))
          .map(e => toItem(e, id === 'dlive-live' ? catalogFor(e.category, e.league) : id))
          .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0) || a._matchDate - b._matchDate)
        // Escudos: pasada rápida (eventos live). La búsqueda profunda la
        // hace la página en segundo plano tras pintar.
        const page = items.slice(skip, skip + top)
        try { await enrichLogos(page, signal, { deep: false }) } catch { /* best-effort */ }
        return page
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[DLive] getCatalog failed:', String(e?.message || e))
        return []
      }
    },

    async getMeta({ id, signal }) {
      if (!String(id).startsWith('dlive:')) return null
      try {
        const events = await fetchAllEvents(signal)
        for (const e of events) {
          const it = toItem(e, 'dlive-live')
          if (it.id === id) return it
        }
        return null
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        return null
      }
    },

    // Las cadenas de resolución multi-link presupuestan ~27s por canal —
    // el timeout global de getStreams (15s) abortaba antes y el evento
    // devolvía 0 fuentes pese a estar en directo. 45s: en frío se paga el
    // descubrimiento de dominio (sonda + schedule) además de los enlaces —
    // con 30s abortaba justo en el límite (medido: 30008ms → 0 fuentes;
    // caliente ~18s → 14 fuentes).
    streamsTimeoutMs: 45000,

    async getStreams({ id, signal }) {
      if (!String(id).startsWith('dlive:')) return []
      try {
        const events = await fetchAllEvents(signal)
        const e = events.find(ev => eventId(ev) === id)
        if (!e) return []
        return await resolveEventStreams(toItem(e, 'dlive-live'), signal)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[DLive] getStreams failed:', String(e?.message || e))
        return []
      }
    },
  })
}
