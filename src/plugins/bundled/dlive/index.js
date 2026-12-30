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
import { httpGetText, httpGetJson, shortSignal } from '../../../utils/httpClient.js'
import { retryWithExitRotation } from '../../../utils/warpStatus.js'
import { isAndroidNative } from '../../../utils/platform.js'
import { parseSchedule, extractLiveLiveUrl, catalogFor, eventId, eventKeyNoLeague, sofaSportFor, sortLinks, isGenericLabel, usableLinks, stripIcons, circularKickoffUtc, rewriteToPlayer } from './parse.js'
import { resolveChannelStream, channelIdFromUrl, RESOLVER_UA } from './resolvechain.js'
import { probeHlsQuality } from '../../../utils/streamProbe.js'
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
  const html = await withHardTimeout(
    httpGetText(`${base}/`, UA, shortSignal(signal, 8000)),
    9000, signal)
  if (!html || !html.includes('schedule__')) throw new Error('no schedule markup')
  return base
}

async function probeWebView(base, signal) {
  if (signal?.aborted) throw new Error('aborted')
  const html = await withHardTimeout(fetchViaWebView(`${base}/`), 17000, signal)
  if (!html || !html.includes('schedule__')) throw new Error('no schedule markup (wv)')
  return base
}

async function resolveBase(signal) {
  if (baseCache && Date.now() - baseCache.ts < BASE_TTL) return baseCache.base
  // Sonda paralela con timeout corto: un dominio bloqueado por el ISP ya no
  // puede comerse 20s en serie antes de probar el siguiente.
  const tryNative = () => Promise.any(BASE_CANDIDATES.map(b => probeNative(b, signal)))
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

async function fetchAllEvents(signal) {
  const hit = scheduleCache.get('all')
  if (hit && Date.now() - hit.ts < SCHEDULE_TTL) return hit.events
  // Si ya hay una descarga en curso (plan de carga en background, otra
  // pestaña de deportes), esperar a su resultado en vez de repetirla.
  // La descarga compartida no va atada al signal del primer caller: si éste
  // aborta (zap rápido), la petición moriría para todos los que la esperan.
  // Pero el caller que solo ESPERA la inflight sí debe poder cancelar su
  // espera — de ahí la carrera con el abort.
  const wait = () => signal
    ? Promise.race([scheduleInflight, new Promise((_, rej) => {
        if (signal.aborted) return rej(signal.reason || new Error('aborted'))
        signal.addEventListener('abort',
          () => rej(signal.reason || new Error('aborted')), { once: true })
      })])
    : scheduleInflight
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
      : httpGetText(`${base}/`, UA, signal).then(h => {
          // El dominio cacheado puede degradar a un interstitial de CF entre
          // sonda y refresco: sin esta validación (la rama WebView ya la tenía)
          // scheduleCache guardaba la agenda vacía durante 5 min.
          if (!h || !h.includes('schedule__')) throw new Error('native schedule empty')
          return h
        }),
    ...liveExtras.map(src =>
      httpGetJson(`${base}/schedule-api.php?source=${src}`, UA, signal)
        .then(j => {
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
        .catch(() => '')),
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
const IFRAME_RE = /<iframe[^>]+id="thatframe"[^>]+src="([^"]+)"|<iframe[^>]+src="([^"]+)"[^>]*>/i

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
    const res = await httpGetText(TVNOW_RESOLVE + encodeURIComponent(chanId), UA, shortSignal(signal, 8000))
    const data = JSON.parse(res)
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

async function resolveDembedChain(playerUrl, signal) {
  try {
    const pageHtml = await httpGetText(playerUrl, UA, shortSignal(signal, 8000))
    if (!pageHtml) return null
    const im = pageHtml.match(IFRAME_RE)
    const embedRaw = im?.[1] || im?.[2]
    if (!embedRaw) return null
    let embedUrl
    try { embedUrl = new URL(embedRaw, playerUrl).href } catch { return null }
    if (!isFetchableUrl(embedUrl)) return null
    const embedHtml = await httpGetText(embedUrl, { ...UA, Referer: playerUrl }, shortSignal(signal, 8000))
    if (!embedHtml) return null
    const src = embedHtml.match(DEMBED_SRC_RE)?.[1]
    const edge = embedHtml.match(DEMBED_EDGE_RE)?.[1]
    const slug = embedHtml.match(DEMBED_CHANNEL_RE)?.[1]
    if (!src || !edge || !slug || !isFetchableUrl(src) || !isFetchableUrl(edge)) return null
    try {
      if (new URL(src).hostname !== new URL(edge).hostname) return null
    } catch { return null }
    return { url: src, edge, slug, referer: embedUrl }
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

async function resolveEventStreams(item, signal) {
  // Solo canales con nombre real: los códigos genéricos de respaldo
  // (admin/delta/foxtrot… Stream) se ocultan cuando hay al menos un canal
  // nombrado — usableLinks los conserva solo si TODOS lo son.
  const links = usableLinks(item._links).slice(0, 10)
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
  let genericIdx = 0
  const jobs = links.map(async (link, i) => {
    // Idioma declarado en la etiqueta (bandera 🇪🇸, "(ES)", "… Arabic")
    // antes de limpiarla; el nombre visible va sin emojis.
    const lang = langFromChannelLabel(link.label) || undefined
    const cleanLabel = stripIcons(link.label) || link.label
    if (/watchlivelive\.php/.test(link.url)) {
      try {
        const html = await httpGetText(link.url, UA, shortSignal(signal, 8000))
        const r = extractLiveLiveUrl(html, link.url)
        if (r) {
          // Los m3u8 firmados no se sondean: la descarga previa puede
          // consumir/rotar el token antes de que el usuario reproduzca.
          const signed = /[?&](txSecret|token|expires|wsSecret)=/i.test(r.url)
          const quality = signed ? null : await probeHlsQuality(r.url,
            r.referer ? { Referer: r.referer } : UA, signal)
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
    // 7 rutas /{cast,plus,casting,player,hub,stream,watch}/stream-N.php y solo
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
    const tvnowJob = chanId ? resolveTvnow(chanId, jobSignal).catch(() => null)
      : Promise.resolve(null)
    // La cadena dembed corre en paralelo desde el inicio: en hosts muertos
    // falla rápido y en vivos está lista cuando la carrera acaba.
    const dembedJob = /watch\.php|\/stream\/|watchextra|watchplus|\/plus\b/i.test(playerUrl)
      ? resolveDembedChain(playerUrl, jobSignal).catch(() => null)
      : Promise.resolve(null)
    let resolved = null
    if (chanId && baseCache?.base) {
      try {
        resolved = await withHardTimeout(
          resolveChannelStream(baseCache.base, chanId, shortSignal(jobSignal, 25000)),
          27000, jobSignal)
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
      headers: tvnow.referer ? { Referer: tvnow.referer } : undefined,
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
  const streams = [...slots.filter(Boolean), ...embedExtras]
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
