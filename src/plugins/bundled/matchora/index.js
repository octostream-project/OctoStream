// Matchora (matchora.st/.pro) sports plugin — API REST abierta, misma
// filosofía que offside.
//
// GET /api/v1/live     → { count, events: [...] } eventos EN DIRECTO con
//                        equipos, liga, escudos (proxied /img?k=…), kickoff
//                        UNIX, marcador+minuto y los canales ya embebidos:
//                        [{ id, name, country, quality, lang, dead,
//                           embed_url: 'https://matchora.pro/embed/channel/N' }]
// GET /api/v1/schedule → lo mismo pero la agenda completa (~1.500 eventos).
//                        Desde dic/2026 trae los mismos campos que /live
//                        (channels incluidos para muchos eventos, aun próximos).
//                        OJO: schedule marca live:true a partidos EN JUEGO aunque
//                        no tenga ningún canal — /live solo incluye partidos con
//                        cobertura real. Esos "phantom live" (channel_count 0, la
//                        propia página embed dice "No channel is showing this
//                        match yet") no deben salir en el rail En directo.
//
// Resolución de un evento sin canales embebidos: la página
// matchora.pro/embed/match/{id} trae el picker de canales server-rendered:
//   <div class="chan" data-lang="English">
//     <a class="chanmain" href="?ch=1047261"><span class="nm">TNT SPORTS 2</span></a>
//     <a class="qb" href="?ch=1905814">HD</a>…   (variantes de calidad = ids propios)
//   Los embeds /embed/channel/{id} cargan un player hls.js propio.
//
// Anti-extracción del sitio (verificado dic/2026): cada página sella un
// "page pass" (PP) que /api/play exige y rota en cada respuesta — no hay
// atajo API-only, hay que cargar el embed de verdad. Además detectan
// WebViews por "; wv)" en el UA y muestran un gate — inocuo porque los
// WebViews de la app ya van con UA de Chrome desktop. Por tanto las
// fuentes se emiten como embeds `_wvPlayback`/`_wvOnly` igual que offside.

import { createPlugin } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetJson, httpGetText, shortSignal } from '../../../utils/httpClient.js'
import { isFetchableUrl } from '../../netguard.js'

const API = 'https://matchora.st/api/v1'
const WEB = 'https://matchora.pro'
const LIVE_TTL = 90 * 1000        // marcador/minuto cambian rápido
const SCHED_TTL = 10 * 60 * 1000  // la agenda apenas cambia intradía

let liveCache = null   // { ts, events }
let liveInflight = null
let schedCache = null  // { ts, events }
let schedInflight = null

const UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'application/json',
}
const UA_HTML = { ...UA, 'Accept': 'text/html,application/xhtml+xml' }

const SPORT_LABEL = {
  'matchora-football': 'Fútbol', 'matchora-basketball': 'Baloncesto',
  'matchora-tennis': 'Tenis', 'matchora-motor': 'Motor', 'matchora-others': 'Otros',
}

const catFor = (sport) => {
  const s = String(sport || '').toLowerCase()
  if (/soccer|football/.test(s) && !/american/.test(s)) return 'matchora-football'
  if (/basketball/.test(s)) return 'matchora-basketball'
  if (/tennis/.test(s)) return 'matchora-tennis'
  if (/motorsport|racing|formula|nascar|motogp/.test(s)) return 'matchora-motor'
  return 'matchora-others'
}

async function fetchLive(signal) {
  const now = Date.now()
  if (liveCache && now - liveCache.ts < LIVE_TTL) return liveCache.events
  if (liveInflight) return liveInflight
  liveInflight = (async () => {
    try {
      // Timeout solo (sin signal del caller): petición compartida — el aborto
      // de un caller no debe tumbar el fetch para el resto.
      const json = await httpGetJson(`${API}/live?_t=${now}`, UA, shortSignal(null, 12000))
      const events = json?.events || []
      // No cachear "vacío" cuando el fetch falló (json null) — un blip de
      // red dejaba el rail vacío 90s/10min.
      if (json) liveCache = { ts: Date.now(), events }
      return events
    } finally {
      liveInflight = null
    }
  })()
  return liveInflight
}

async function fetchSchedule(signal) {
  const now = Date.now()
  if (schedCache && now - schedCache.ts < SCHED_TTL) return schedCache.events
  if (schedInflight) return schedInflight
  schedInflight = (async () => {
    try {
      // Timeout solo (sin signal del caller): petición compartida.
      const json = await httpGetJson(`${API}/schedule?_t=${now}`, UA, shortSignal(null, 15000))
      const events = json?.events || []
      if (json) schedCache = { ts: Date.now(), events }
      return events
    } finally {
      schedInflight = null
    }
  })()
  return schedInflight
}

// Agenda + live fusionados por id: el live aporta canales/marcador; la
// agenda aporta los próximos. Solo se muestran eventos de hoy en adelante
// recientes — el schedule completo mezcla jornadas muy futuras.
async function fetchAllEvents(signal) {
  const [live, sched] = await Promise.all([
    fetchLive(signal).catch(() => []),
    fetchSchedule(signal).catch(() => []),
  ])
  const byId = new Map()
  for (const e of sched) byId.set(String(e.id), e)
  // _liveApi marca presencia en /live: el endpoint solo lista partidos con
  // canales reales — es el criterio del propio sitio para "watchable en directo".
  for (const e of live) byId.set(String(e.id), { ...byId.get(String(e.id)), ...e, _liveApi: true })
  const now = Date.now()
  const horizon = now + 24 * 3600 * 1000
  const pastGrace = now - 5 * 3600 * 1000 // los recién acabados aguantan unas horas
  return [...byId.values()].filter(e => {
    const t = e.kickoff ? e.kickoff * 1000 : null
    if (!t) return !!e.live
    if (e.live) return true
    return t >= pastGrace && t <= horizon
  })
}

const eventId = (e) => `matchora:${e.id}`

function parseScore(e) {
  if (!e.score) return null
  const m = String(e.score).match(/^(\d+)\s*[-:]\s*(\d+)$/)
  return m ? { home: parseInt(m[1], 10), away: parseInt(m[2], 10) } : null
}

function toItem(e, catId) {
  const kickoff = e.kickoff ? e.kickoff * 1000 : null
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  const isLive = !!e.live || e.status === 'LIVE'
  const minute = e.minute ? `${e.minute}'` : ''
  return {
    id: eventId(e),
    type: 'channel',
    pluginId: 'matchora',
    name: `${e.home} vs ${e.away}`,
    title: e.league || e.sport,
    description: [e.league, localTime, minute].filter(Boolean).join(' · '),
    _home: { name: e.home, logo: e.home_badge || null },
    _away: { name: e.away, logo: e.away_badge || null },
    _league: { name: e.league || e.sport, logo: e.league_badge || null },
    _score: parseScore(e),
    _matchDate: kickoff,
    _isLive: isLive,
    genre: SPORT_LABEL[catId] || 'Otros',
    poster: null,
    _channels: e.channels || null, // presentes solo en payload live
    _embedMatch: `${WEB}/embed/match/${e.id}`,
  }
}

function buildCatalogs() {
  return [
    { id: 'matchora-live', name: 'Matchora: En directo', type: 'channel' },
    { id: 'matchora-football', name: 'Matchora: Fútbol', type: 'channel' },
    { id: 'matchora-basketball', name: 'Matchora: Baloncesto', type: 'channel' },
    { id: 'matchora-tennis', name: 'Matchora: Tenis', type: 'channel' },
    { id: 'matchora-motor', name: 'Matchora: Motor', type: 'channel' },
    { id: 'matchora-others', name: 'Matchora: Otros', type: 'channel' },
  ]
}

const COUNTRY_LANG = { '🇪🇸': 'Esp', '🇲🇽': 'Lat', '🇦🇷': 'Lat', '🇨🇴': 'Lat', '🇵🇪': 'Lat', '🇨🇱': 'Lat', '🇺🇸': 'Eng', '🇬🇧': 'Eng' }

// Parseo del picker server-rendered de /embed/match/{id}:
// <div class="chan" data-lang="English"><a class="chanmain" href="?ch=N">
//   <span class="nm">NAME</span></a><a class="qb" href="?ch=M">HD</a>…
// Las variantes de calidad son ids de canal distintos del mismo feed.
function parseMatchPicker(html) {
  const out = []
  // class y data-lang en cualquier orden (lookahead sobre el tag).
  const chanRe = /<div(?=[^>]*\bclass="[^"]*\bchan\b)[^>]*\bdata-lang="([^"]*)"[^>]*>([\s\S]*?)<\/div>/g
  let m
  while ((m = chanRe.exec(html))) {
    const lang = m[1] || ''
    const block = m[2]
    const main = block.match(/chanmain" href="\?ch=([a-z0-9-]+)"[\s\S]*?<span class="nm">([^<]*)<\/span>/i)
    if (!main) continue
    const name = main[2].trim()
    const variants = []
    // el propio chanmain es la variante base (suele ser SD o la única)
    variants.push({ id: main[1], quality: '' })
    const qbRe = /<a class="qb" href="\?ch=([a-z0-9-]+)"[^>]*>([^<]*)<\/a>/gi
    let q
    while ((q = qbRe.exec(block))) {
      const qv = q[2].trim().toUpperCase()
      const existing = variants.find(v => v.id === q[1])
      // el primer qb suele apuntar al propio chanmain ("SD") — en vez de
      // descartarlo, etiqueta la variante base con su calidad real.
      if (existing) { if (!existing.quality) existing.quality = qv }
      else variants.push({ id: q[1], quality: qv })
    }
    for (const v of variants) {
      out.push({ id: v.id, name, quality: v.quality, lang })
    }
  }
  return out
}

function channelToStream(ch, eventLabel) {
  const langTag = COUNTRY_LANG[ch.country] || (/spanish/i.test(ch.lang) ? 'Esp' : /english/i.test(ch.lang) ? 'Eng' : '')
  const label = [ch.name, ch.quality].filter(Boolean).join(' ')
  const url = ch.embed_url || `${WEB}/embed/channel/${ch.id}`
  // embed_url viene de la API remota: gate SSRF antes de entregar al WebView.
  if (!isFetchableUrl(url)) return null
  return {
    name: `Matchora ${label || ch.name || 'Web'}`,
    title: `Matchora · ${eventLabel || 'Web'}`,
    url,
    referer: `${WEB}/`,
    streamType: 'embed',
    quality: /fhd|1080/i.test(ch.quality || '') ? 'FHD' : /hd/i.test(ch.quality || '') ? 'HD' : undefined,
    lang: langTag || undefined,
    isLive: true,
    _noCache: true,
    // El sitio sella un page-pass en cada página que /api/play exige —
    // imposible resolver sin cargar el embed real. Player hls.js propio
    // en WebView, como offside.
    _wvPlayback: true,
    _wvOnly: true,
  }
}

export function matchoraFactory(config = {}) {
  const manifest = {
    ...(config.manifest || {}),
    id: 'matchora',
    name: 'Matchora Deportes',
    version: '1.0.0',
    description: 'Deportes en directo desde matchora.st.',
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
          .filter(e => e.home && e.away)
          .filter(e => id === 'matchora-live'
            // El rail En directo exige cobertura real: /live solo trae partidos
            // con canales; el schedule marca live:true también a partidos en
            // juego SIN ningún canal (phantom live — clicarles da 0 streams
            // siempre). Se admiten live-api, o schedule-live con canales no
            // muertos por si el endpoint omitiera alguno.
            ? ((e.live || e.status === 'LIVE') &&
               (e._liveApi || (e.channels || []).some(c => !c.dead) || e.channel_count > 0))
            : catFor(e.sport) === id)
          .map(e => toItem(e, id === 'matchora-live' ? catFor(e.sport) : id))
          .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0) || (a._matchDate || 0) - (b._matchDate || 0))
        return items.slice(skip, skip + top)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[Matchora] getCatalog failed:', String(e?.message || e))
        return []
      }
    },

    async getStreams({ id, signal }) {
      if (!String(id).startsWith('matchora:')) return []
      try {
        const events = await fetchAllEvents(signal)
        const e = events.find(ev => eventId(ev) === id)
        if (!e) return []
        const label = e.league || e.sport || ''
        let channels = (e.channels || []).filter(c => !c.dead)
        // Evento no-live (o payload sin canales): el picker de la página
        // embed/match los lista server-rendered.
        if (!channels.length && e.id) {
          try {
            const html = await httpGetText(`${WEB}/embed/match/${e.id}`, UA_HTML, shortSignal(signal, 12000))
            channels = parseMatchPicker(html).map(c => ({
              id: c.id, name: c.name, quality: c.quality, lang: c.lang, dead: false,
              embed_url: `${WEB}/embed/channel/${c.id}`,
            }))
          } catch (err) {
            logWarn('[Matchora] picker fetch failed:', String(err?.message || err))
          }
        }
        const seen = new Set()
        const streams = []
        for (const ch of channels) {
          const key = ch.id != null ? String(ch.id) : ch.embed_url
          if (!key || seen.has(key)) continue
          seen.add(key)
          const st = channelToStream(ch, label)
          if (st) streams.push(st)
        }
        // Castellano/latino primero, luego HD antes que SD dentro del idioma.
        const langRank = (s) => s.lang === 'Esp' ? 0 : s.lang === 'Lat' ? 1 : s.lang ? 2 : 3
        const qRank = (s) => s.quality === 'FHD' ? 0 : s.quality === 'HD' ? 1 : 2
        streams.sort((a, b) => langRank(a) - langRank(b) || qRank(a) - qRank(b))
        return streams
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[Matchora] getStreams failed:', String(e?.message || e))
        return []
      }
    },
  })
}
