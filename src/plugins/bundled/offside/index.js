// Offside (offside.st) sports plugin — API REST propia, sin scraping.
// GET /api/v1/events → { data: [{ category, events: [...] }] } con 200-300
// eventos (fútbol, baloncesto, NFL, NHL, motor, combate…). Cada evento trae
// equipos con escudos, liga, fecha UNIX real, marcador, stage (LIVE) y las
// fuentes ya embebidas: [{ name, type:'iframe', url: '/embed/aura/…' |
// '/embed/ppv/…' }]. Esos embeds son puentes a hosters pirata (cadenas de
// iframes) — se emiten como streamType 'embed' y la resolución headless/
// WebView de la app extrae el HLS como con cualquier embed de plurtasko.
// La portada es un blob base64 (ofuscación "SECURE RUNTIME") pero la API
// va en claro y same-origin, sin tokens ni firmas.

import { createPlugin } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetJson, shortSignal } from '../../../utils/httpClient.js'
import { normTeam } from '../../../utils/teamMatch.js'
import { isFetchableUrl } from '../../netguard.js'

const HOST = 'https://offside.st'
// 1waves.gd es otro frontal de la MISMA red (ppvservices): mismos eventos,
// mismos ids, mismos hosters — pero sirve los iframes taifood directos (un
// salto menos que el wrapper /embed/ppv de offside), algo de cobertura live
// extra y redundancia si offside.st cae. Se funde aquí con dedupe interno
// por par de equipos normalizado — los dos fronts NO deben duplicar
// tarjetas en la UI.
const WAVES_API = 'https://db.1waves.gd/api/sports/streams'
const EVENTS_TTL = 3 * 60 * 1000

let eventsCache = null // { ts, events }
let eventsInflight = null

const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) OctoStream/1.0', 'Accept': 'application/json' }

// Fechas UNIX en segundos o milisegundos (las APIs mezclan ambos según el
// endpoint). Devuelve ms o null — jamás NaN, para que las ventanas live no
// se vuelvan indecidibles con payloads sucios.
export function _unixMs(value) {
  if (value === undefined || value === null || value === '') return null
  let n = typeof value === 'number' ? value : NaN
  if (!Number.isFinite(n) && typeof value === 'string') {
    const trimmed = value.trim()
    if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) n = Number(trimmed)
    else {
      const parsed = Date.parse(trimmed)
      if (Number.isFinite(parsed)) n = parsed
    }
  }
  if (!Number.isFinite(n) || n <= 0) return null
  // 1e11 separa epoch-segundos actuales (~1.7e9) de epoch-ms (~1.7e12).
  if (n < 1e11) n *= 1000
  return Math.round(n)
}

const _abortError = (signal) => {
  const reason = signal?.reason
  if (reason && typeof reason === 'object' && reason.name === 'AbortError') return reason
  return new DOMException('Aborted', 'AbortError')
}

// Suscripción a una petición compartida: el abort del waiter lo desbloquea
// de inmediato, pero NO aborta la petición (otros callers la siguen usando)
// y siempre retira su listener tanto al abortar como al resolverse.
export function _waitShared(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(_abortError(signal))
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(_abortError(signal))
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(value => finish(resolve, value), err => finish(reject, err))
  })
}

const _stableHash = (s) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0
  return h.toString(36)
}

// Dedupe por URL sin fragmento: `#player=clappr` y la URL cruda son el mismo
// embed, pero la query se conserva porque distingue fuentes/tokens reales.
const _urlDedupeKey = (url) => String(url || '').split('#')[0]

const SPORT_LABEL = {
  'offside-football': 'Fútbol', 'offside-basketball': 'Baloncesto',
  'offside-tennis': 'Tenis', 'offside-motor': 'Motor', 'offside-others': 'Otros',
}

// La API categoriza limpio ('football', 'basketball', 'american football',
// 'ice hockey', 'motorsport', 'boxing', 'mma', 'darts') — mapping directo.
const catFor = (category) => {
  const c = String(category || '').toLowerCase()
  if (/soccer|football/.test(c) && !/american/.test(c)) return 'offside-football'
  if (/basketball/.test(c)) return 'offside-basketball'
  if (/tennis/.test(c)) return 'offside-tennis'
  if (/motorsport|formula|racing|nascar|motogp/.test(c)) return 'offside-motor'
  return 'offside-others'
}

// La API de offside devuelve cada evento DUPLICADO (una vez por agrupación
// — 269 slugs repetidos en una muestra de 270). Dedupe por slug fundiendo
// las fuentes, o el merge con waves y el lookup por id se contradicen.
function flattenEvents(json) {
  const bySlug = new Map()
  for (const cat of json?.data || []) {
    for (const e of cat.events || []) {
      const key = e.clean_slug || e.slug || JSON.stringify([e.home, e.away, e.time])
      const prev = bySlug.get(key)
      if (!prev) { bySlug.set(key, e); continue }
      const seen = new Set((prev.sources || []).map(x => _urlDedupeKey(x.url)))
      for (const src of e.sources || []) {
        // prev.sources puede venir undefined del JSON — ??= evita el crash.
        const key = _urlDedupeKey(src.url)
        if (src.url && !seen.has(key)) { (prev.sources ??= []).push(src); seen.add(key) }
      }
    }
  }
  return [...bySlug.values()]
}

// --- 1waves: normalización de sus streams a la forma de evento offside ---
// "Away at Home" (formato US) / "X vs. Y" (euro, orden ambiguo — se asume
// home primero, cosmético). Sin equipos parseables = canal/evento simple.

const splitTeams = (name) => {
  const m = String(name || '').split(/\s+vs\.?\s+|\s+at\s+/i)
  if (m.length !== 2 || !m[0].trim() || !m[1].trim()) return null
  const isAt = /\s+at\s+/i.test(name)
  // En "Away at Home" el primero es el visitante; en "vs" se asume home-away.
  return isAt ? { home: m[1].trim(), away: m[0].trim() } : { home: m[0].trim(), away: m[1].trim() }
}

const pairKey = (home, away) => [normTeam(home), normTeam(away)].sort().join('|')

function normalizeWave(s) {
  const startMs = _unixMs(s.starts_at)
  const endMs = _unixMs(s.ends_at)
  const rawId = [s.uri_name, s.id]
    .map(v => String(v ?? '').trim())
    .find(Boolean)
  let slug = rawId ? `w${rawId}` : null
  if (!slug && s.name && startMs) slug = `w${_stableHash(`${String(s.name).trim()}|${startMs}`)}`
  // Sin uri/id ni una combinación nombre+fecha estable no hay identidad
  // razonable: mejor descartarlo que crear slugs `wundefined` imposibles de
  // deduplicar o de resolver después.
  if (!slug) return null

  const teams = splitTeams(s.name)
  const sources = []
  const seen = new Set()
  const addSource = (obj, fallbackName) => {
    if (!obj?.iframe) return
    const url = obj.iframe + '#player=clappr'
    const key = _urlDedupeKey(url)
    if (seen.has(key)) return
    seen.add(key)
    sources.push({ name: obj.source_tag || fallbackName || 'Web', ppvLabel: obj.source_tag, url, referer: 'https://www.1waves.gd/' })
  }
  addSource(s, s.tag)
  for (const sub of s.substreams || []) addSource(sub, 'Web')

  return {
    clean_slug: slug,
    event: s.name,
    home: teams?.home || null,
    away: teams?.away || null,
    league: s.tag || null,
    category: s.category_name,
    time: startMs ? Math.round(startMs / 1000) : null,
    live_until: endMs,
    event_stage: s.always_live ? 'LIVE' : null,
    poster: s.poster || null,
    sources,
    _waves: true,
  }
}

// Funde streams de 1waves en la lista de eventos offside: los que casan por
// par de equipos + hora aportan sus iframes taifood directos como fuentes
// extra (un salto de redirección menos); los que no casan son cobertura
// extra propia (canales 24/7, eventos que offside no lista).
function mergeWaves(events, wavesJson) {
  const now = Date.now()
  const waves = []
  for (const cat of wavesJson?.streams || []) {
    // Los canales 24/7 no casan con ningún evento (sin equipos ni hora) y
    // quedarían como cobertura fantasma permanente — se descartan aquí.
    // OJO: la API ya no los agrupa en una categoría "24/7" — ahora van
    // mezclados dentro de cada deporte con tag "24/7 channel"/always_live,
    // así que el filtro es POR STREAM además de por categoría.
    if (!/24\/7/i.test(cat.category)) {
      for (const s of cat.streams || []) {
        if (s.always_live || /24\/7/i.test(s.tag || '') || /24\/7/i.test(s.name || '')) continue
        const wave = normalizeWave(s)
        if (wave) waves.push(wave)
      }
    }
  }
  const byPair = new Map()
  for (const e of events) {
    if (e.home && e.away) byPair.set(pairKey(e.home, e.away), e)
  }
  const extra = []
  for (const w of waves) {
    if (!w.sources.length) continue
    const key = w.home && w.away ? pairKey(w.home, w.away) : null
    const match = key ? byPair.get(key) : null
    if (match) {
      const seen = new Set((match.sources || []).map(x => _urlDedupeKey(x.url)))
      for (const src of w.sources) {
        const srcKey = _urlDedupeKey(src.url)
        if (!seen.has(srcKey)) {
          // al final: el player taifood exige WebRTC-P2P (fatal en WebView)
          // ??=: un evento offside puede venir sin array sources.
          match.sources ??= []
          match.sources.push(src)
          seen.add(srcKey)
        }
      }
    } else {
      // solo en directo o por empezar hoy — la API de waves mezcla mucho.
      // Sin ends_at se acota a 4h desde el inicio: antes un evento liveish
      // huérfano quedaba visible indefinidamente.
      const t = _unixMs(w.time)
      const end = _unixMs(w.live_until) || (t ? t + 4 * 3600 * 1000 : null)
      const inWindow = !!(t && end && now >= t - 30 * 60000 && now <= end)
      if (inWindow) extra.push(w)
    }
  }
  return [...events, ...extra]
}

async function fetchAllEvents(signal) {
  const now = Date.now()
  if (eventsCache && now - eventsCache.ts < EVENTS_TTL) return eventsCache.events
  if (eventsInflight) return _waitShared(eventsInflight, signal)
  eventsInflight = (async () => {
    try {
      // El fetch compartido va solo con su timeout — si se atara al signal
      // del primer caller, su aborto mataría la petición para TODOS los que
      // la comparten (y la caché nunca se llenaría).
      const [offJson, wavesJson] = await Promise.all([
        httpGetJson(`${HOST}/api/v1/events?_t=${now}`, UA, shortSignal(null, 12000)).catch(() => null),
        httpGetJson(`${WAVES_API}?_t=${now}`, UA, shortSignal(null, 12000)).catch(() => null),
      ])
      let events = flattenEvents(offJson)
      if (wavesJson) events = mergeWaves(events, wavesJson)
      // No cachear cuando la API principal falló (respuesta nula/transitoria):
      // la caché de 3 min suprimiría todos los eventos hasta expirar.
      if (offJson) eventsCache = { ts: Date.now(), events }
      // Fallo transitorio de ambas fuentes: mejor servir la Ãºltima lista
      // buena (aunque haya expirado) que vaciar Deportes durante minutos.
      if (!events.length && eventsCache?.events?.length) return eventsCache.events
      return events
    } finally {
      eventsInflight = null
    }
  })()
  return _waitShared(eventsInflight, signal)
}

const parseScore = (score) => {
  const m = String(score || '').match(/^(\d+)\s*[-:]\s*(\d+)$/)
  return m ? { home: parseInt(m[1], 10), away: parseInt(m[2], 10) } : null
}

const eventId = (e) => `offside:${e.clean_slug || e.slug || e.id || e.event}`

function toItem(e, catId) {
  // time puede venir en segundos o ms según el frontal; display_start_time
  // es el fallback. Todo se normaliza a ms sin producir NaN.
  const kickoff = _unixMs(e.time) || _unixMs(e.display_start_time)
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  // Sin live_until la vida de un partido se acota a 4h desde el inicio;
  // antes el fallback `!live_until` dejaba _isLive activo eternamente.
  const now = Date.now()
  const liveUntil = _unixMs(e.live_until)
  const liveEnd = liveUntil || (kickoff ? kickoff + 4 * 3600 * 1000 : null)
  const withinCap = !liveEnd || now <= liveEnd
  const isLive = (e.event_stage === 'LIVE' && withinCap) ||
    !!(kickoff && liveEnd && now >= kickoff && now <= liveEnd)
  return {
    id: eventId(e),
    type: 'channel',
    pluginId: 'offside',
    name: e.home && e.away ? `${e.home} vs ${e.away}` : (e.event || e.title),
    title: e.event || e.title,
    description: [e.league || e.category, localTime].filter(Boolean).join(' · '),
    _home: e.home ? { name: e.home, logo: e.homelogo || null } : null,
    _away: e.away ? { name: e.away, logo: e.awaylogo || null } : null,
    _league: { name: e.league || e.category },
    _score: parseScore(e.score),
    _matchDate: kickoff,
    _isLive: !!isLive,
    genre: SPORT_LABEL[catId] || 'Otros',
    poster: e.poster || null,
    _sources: e.sources || [],
  }
}

function buildCatalogs() {
  return [
    { id: 'offside-live', name: 'Offside: En directo', type: 'channel' },
    { id: 'offside-football', name: 'Offside: Fútbol', type: 'channel' },
    { id: 'offside-basketball', name: 'Offside: Baloncesto', type: 'channel' },
    { id: 'offside-tennis', name: 'Offside: Tenis', type: 'channel' },
    { id: 'offside-motor', name: 'Offside: Motor', type: 'channel' },
    { id: 'offside-others', name: 'Offside: Otros', type: 'channel' },
  ]
}

// Helpers internos expuestos solo para tests unitarios estáticos.
export const _offsideTest = {
  flattenEvents,
  normalizeWave,
  mergeWaves,
  toItem,
  eventId,
  urlDedupeKey: _urlDedupeKey,
}

export function offsideFactory(config = {}) {
  const manifest = {
    ...(config.manifest || {}),
    id: 'offside',
    name: 'Offside Deportes',
    version: '1.0.0',
    description: 'Deportes en directo desde offside.st.',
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
          .filter(e => id !== 'offside-live' ? catFor(e.category) === id : true)
          .map(e => toItem(e, id === 'offside-live' ? catFor(e.category) : id))
          // "En directo" debe filtrar de verdad — _isLive se calcula en
          // toItem, sobre el evento raw siempre es undefined.
          .filter(it => id !== 'offside-live' || it._isLive)
          .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0) || (a._matchDate || 0) - (b._matchDate || 0))
        return items.slice(skip, skip + top)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[Offside] getCatalog failed:', String(e?.message || e))
        return []
      }
    },

    async getStreams({ id, signal }) {
      if (!String(id).startsWith('offside:')) return []
      try {
        const events = await fetchAllEvents(signal)
        const e = events.find(ev => eventId(ev) === id)
        if (!e || !e.sources?.length) return []
        const seen = new Set()
        const streams = []
        for (const src of e.sources) {
          if (!src.url) continue
          // Las fuentes son iframes a hosters pirata encadenados — el
          // resolver headless/WebView de la app los abre y extrae el HLS.
          // Cada familia publica el canal en su propio campo: sin echo/tim
          // dos fuentes del mismo partido salían ambas como "Offside Echo".
          const sourceLabel = src.echoLabel || src.timLabel || src.ppvLabel
          const label = [...new Set([src.name, sourceLabel].filter(Boolean))].join(' · ')
          const url = src.url.startsWith('//') ? 'https:' + src.url
            : src.url.startsWith('http') ? src.url : `${HOST}${src.url}`
          // La API es contenido remoto no confiable: sin el gate un embed
          // podía apuntar a loopback/LAN (SSRF hacia el WebView del player).
          if (!isFetchableUrl(url)) continue
          const dedupeKey = _urlDedupeKey(url)
          if (seen.has(dedupeKey)) continue
          seen.add(dedupeKey)
          streams.push({
            name: `Offside ${label || 'Web'}`,
            title: 'Offside · Web',
            url,
            referer: (src.referer && !/[\r\n]/.test(src.referer) && isFetchableUrl(src.referer))
              ? src.referer
              : `${HOST}/`,
            streamType: 'embed',
            quality: /hd/i.test(src.ppvLabel || '') ? 'HD' : undefined,
            isLive: true,
            _noCache: true,
            // Los m3u8 de hls.embedme.cfd sirven segmentos que son PNGs
            // legítimos (esteganografía o señuelo) — ni ExoPlayer ni el
            // relay pueden con ellos. Solo reproduce el player clappr del
            // propio sitio con su loader custom → WebView playback directo.
            _wvPlayback: true,
            _wvOnly: true,
          })
        }
        // aura (clappr/HLS — funciona en WebView) primero; ppv/taifood
        // (player P2P-WebRTC — fatal en WebView, pantalla negra) al final.
        const rank = (s) => s.url.includes('/embed/aura/') ? 0 : 1
        streams.sort((a, b) => rank(a) - rank(b))
        return streams
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[Offside] getStreams failed:', String(e?.message || e))
        return []
      }
    },
  })
}
