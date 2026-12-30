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
      const seen = new Set((prev.sources || []).map(x => x.url))
      for (const src of e.sources || []) {
        // prev.sources puede venir undefined del JSON — ??= evita el crash.
        if (src.url && !seen.has(src.url)) { (prev.sources ??= []).push(src); seen.add(src.url) }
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
  const teams = splitTeams(s.name)
  const sources = []
  if (s.iframe) sources.push({ name: s.source_tag || s.tag || 'Web', ppvLabel: s.source_tag, url: s.iframe + '#player=clappr', referer: 'https://www.1waves.gd/' })
  for (const sub of s.substreams || []) {
    if (sub.iframe && sub.iframe !== s.iframe) {
      sources.push({ name: sub.source_tag || 'Web', ppvLabel: sub.source_tag, url: sub.iframe + '#player=clappr', referer: 'https://www.1waves.gd/' })
    }
  }
  return {
    clean_slug: `w${s.uri_name || s.id}`,
    event: s.name,
    home: teams?.home || null,
    away: teams?.away || null,
    league: s.tag || null,
    category: s.category_name,
    time: s.starts_at || null,
    live_until: s.ends_at ? s.ends_at * 1000 : null,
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
        waves.push(normalizeWave(s))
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
      const seen = new Set((match.sources || []).map(x => x.url))
      for (const src of w.sources) {
        if (!seen.has(src.url)) {
          // al final: el player taifood exige WebRTC-P2P (fatal en WebView)
          match.sources.push(src)
          seen.add(src.url)
        }
      }
    } else {
      // solo en directo o por empezar hoy — la API de waves mezcla mucho.
      // Sin ends_at se acota a 4h desde el inicio: antes un evento liveish
      // huérfano quedaba visible indefinidamente.
      const t = w.time ? w.time * 1000 : null
      const end = w.live_until || (t ? t + 4 * 3600 * 1000 : null)
      const inWindow = !!(t && end && now >= t - 30 * 60000 && now <= end)
      if (inWindow) extra.push(w)
    }
  }
  return [...events, ...extra]
}

async function fetchAllEvents(signal) {
  const now = Date.now()
  if (eventsCache && now - eventsCache.ts < EVENTS_TTL) return eventsCache.events
  if (eventsInflight) return eventsInflight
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
  return eventsInflight
}

const parseScore = (score) => {
  const m = String(score || '').match(/^(\d+)\s*[-:]\s*(\d+)$/)
  return m ? { home: parseInt(m[1], 10), away: parseInt(m[2], 10) } : null
}

const eventId = (e) => `offside:${e.clean_slug || e.slug || e.id || e.event}`

function toItem(e, catId) {
  // time va en segundos UNIX; display_start_time en ms — fecha autoritativa,
  // nada de adivinanza circular como en DLive.
  const kickoff = e.time ? e.time * 1000 : (e.display_start_time || null)
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  const isLive = e.event_stage === 'LIVE' ||
    (kickoff && Date.now() >= kickoff && (!e.live_until || Date.now() <= e.live_until))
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
          if (!src.url || seen.has(src.url)) continue
          seen.add(src.url)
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
