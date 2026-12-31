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
import { httpGetJson, httpGetTextRedirectChecked, shortSignal } from '../../../utils/httpClient.js'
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

// Fechas UNIX en segundos o milisegundos (la API ha mezclado ambos en
// distintas versiones). Devuelve ms o null — jamás NaN.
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

// Espera una petición compartida sin atarla al signal del waiter: abortar
// desuscribe y desbloquea al caller de inmediato, retira el listener y deja
// viva la petición para el resto de consumidores.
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
  if (liveInflight) return _waitShared(liveInflight, signal)
  liveInflight = (async () => {
    try {
      // Timeout solo (sin signal del caller): petición compartida — el aborto
      // de un caller no debe tumbar el fetch para el resto.
      const json = await httpGetJson(`${API}/live?_t=${now}`, UA, shortSignal(null, 12000))
      const events = json?.events || []
      // No cachear "vacío" cuando el fetch falló (json null) — un blip de
      // red dejaba el rail vacío 90s/10min.
      if (json) liveCache = { ts: Date.now(), events }
      if (!events.length && liveCache?.events?.length) return liveCache.events
      return events
    } finally {
      liveInflight = null
    }
  })()
  return _waitShared(liveInflight, signal)
}

async function fetchSchedule(signal) {
  const now = Date.now()
  if (schedCache && now - schedCache.ts < SCHED_TTL) return schedCache.events
  if (schedInflight) return _waitShared(schedInflight, signal)
  schedInflight = (async () => {
    try {
      // Timeout solo (sin signal del caller): petición compartida.
      const json = await httpGetJson(`${API}/schedule?_t=${now}`, UA, shortSignal(null, 15000))
      const events = json?.events || []
      if (json) schedCache = { ts: Date.now(), events }
      if (!events.length && schedCache?.events?.length) return schedCache.events
      return events
    } finally {
      schedInflight = null
    }
  })()
  return _waitShared(schedInflight, signal)
}

// Merge schedule+live sin pisar datos buenos con huecos del payload live:
// null/undefined significan "sin dato" en esta API y no deben borrar equipos,
// fecha, escudos o canales ya conocidos. Valores deliberados como false o []
// sí se respetan porque cambian el estado real del evento.
export function _mergeLiveIntoSchedule(sched = {}, live = {}) {
  const out = { ...(sched || {}) }
  for (const [key, value] of Object.entries(live || {})) {
    // Null/undefined solo rellenan huecos; nunca sustituyen un valor schedule
    // presente. False, 0 o [] sí pasan porque son estados deliberados.
    if ((value === undefined || value === null) && out[key] !== undefined && out[key] !== null) continue
    out[key] = value
  }
  out._liveApi = true
  return out
}

const _rethrowAbort = (err) => {
  if (err?.name === 'AbortError') throw err
  return []
}

// Agenda + live fusionados por id: el live aporta canales/marcador; la
// agenda aporta los próximos. Solo se muestran eventos de hoy en adelante
// recientes — el schedule completo mezcla jornadas muy futuras.
async function fetchAllEvents(signal) {
  const [live, sched] = await Promise.all([
    fetchLive(signal).catch(_rethrowAbort),
    fetchSchedule(signal).catch(_rethrowAbort),
  ])
  const byId = new Map()
  for (const e of sched) byId.set(String(e.id), e)
  // _liveApi marca presencia en /live: el endpoint solo lista partidos con
  // canales reales — es el criterio del propio sitio para "watchable en directo".
  for (const e of live) byId.set(String(e.id), _mergeLiveIntoSchedule(byId.get(String(e.id)), e))
  const now = Date.now()
  const horizon = now + 24 * 3600 * 1000
  const pastGrace = now - 5 * 3600 * 1000 // los recién acabados aguantan unas horas
  return [...byId.values()].filter(e => {
    const t = _unixMs(e.kickoff)
    if (!t) return !!e.live
    if (e.live) return true
    return t >= pastGrace && t <= horizon
  })
}

// ids remotos van a path/URL: whitelist estricta o un payload hostil podrÃ­a
// producir embed/channel/null, traversal o query injection.
const safeRemoteId = (v) => {
  const s = String(v ?? '')
  return /^[A-Za-z0-9_-]{1,32}$/.test(s) ? s : null
}
// La whitelist ya hace el encoding inocuo, pero se aplica igualmente como
// defensa en profundidad en cualquier interpolación a URL.
const encodedRemoteId = (v) => {
  const safe = safeRemoteId(v)
  return safe ? encodeURIComponent(safe) : null
}
// fallback estable para ids corruptos sin exponer el valor remoto en paths
const md5ish = (s) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0
  return h.toString(36)
}
const eventId = (e) => {
  const id = safeRemoteId(e.id)
  return id ? `matchora:${id}` : `matchora:invalid-${md5ish(String(e.id))}`
}

function parseScore(e) {
  if (!e.score) return null
  const m = String(e.score).match(/^(\d+)\s*[-:]\s*(\d+)$/)
  return m ? { home: parseInt(m[1], 10), away: parseInt(m[2], 10) } : null
}

// Cobertura live real. Si hay lista detallada de canales manda sobre
// channel_count: ese contador puede incluir canales dead o quedar stale. Solo
// sin lista se usa como fallback; channel_count solo nunca basta para
// contradecir una lista presente pero muerta.
const _usableChannel = (c) => !!(c && !c.dead && (
  safeRemoteId(c.id) || (typeof c.embed_url === 'string' && isFetchableUrl(c.embed_url))
))

export function _hasRealCoverage(e) {
  const channels = Array.isArray(e.channels) ? e.channels : null
  if (channels) {
    if (!channels.length) return false
    return channels.some(_usableChannel)
  }
  if (e._liveApi) return true
  const count = Number(e.channel_count)
  return Number.isFinite(count) && count > 0
}

function toItem(e, catId) {
  const kickoff = _unixMs(e.kickoff)
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  // Para la UI "live" debe significar reproducible: schedule marca live a
  // partidos sin cobertura alguna (phantom-live). Los catÃ¡logos por deporte
  // usan el mismo criterio que el rail En directo.
  const hasCoverage = _hasRealCoverage(e)
  const isLive = (!!e.live || e.status === 'LIVE') && hasCoverage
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
  const byId = new Map()
  let currentName = ''
  let currentLang = ''
  // Escaneo por anchors en orden de documento. La versiÃ³n por <div> se
  // truncaba en el primer </div> anidado y exigÃ­a data-lang en el opening
  // tag; aquÃ­ el idioma se infiere del Ãºltimo data-lang visto antes del
  // anchor y las variantes cuelgan del Ãºltimo chanmain.
  const aRe = /<a\b[^>]*>[\s\S]*?<\/a>/gi
  let m
  while ((m = aRe.exec(html))) {
    const tag = m[0]
    const href = tag.match(/href=["']\?ch=([A-Za-z0-9_-]+)["']/i)?.[1]
    if (!href) continue
    const before = html.slice(Math.max(0, m.index - 2000), m.index)
    const langs = [...before.matchAll(/data-lang=["']([^"']+)["']/gi)]
    if (langs.length) currentLang = langs[langs.length - 1][1]
    const text = tag.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (/chanmain/.test(tag)) {
      const nm = tag.match(/<span[^>]*class=["'][^"']*\bnm\b[^"']*["'][^>]*>([^<]*)<\/span>/i)?.[1]
      currentName = (nm || text || '').trim()
      if (!byId.has(href)) byId.set(href, { id: href, name: currentName, quality: '', lang: currentLang })
      continue
    }
    if (!/\bqb\b/.test(tag)) continue
    const qv = text.toUpperCase()
    const existing = byId.get(href)
    if (existing) { if (!existing.quality) existing.quality = qv; continue }
    byId.set(href, { id: href, name: currentName, quality: qv, lang: currentLang })
  }
  for (const ch of byId.values()) {
    if (ch.id && ch.name) out.push(ch)
  }
  return out
}

function channelToStream(ch, eventLabel) {
  const langTag = COUNTRY_LANG[ch.country] || (/spanish/i.test(ch.lang) ? 'Esp' : /english/i.test(ch.lang) ? 'Eng' : '')
  const label = [ch.name, ch.quality].filter(Boolean).join(' ')
  const safeCh = encodedRemoteId(ch.id)
  const url = ch.embed_url || (safeCh ? `${WEB}/embed/channel/${safeCh}` : '')
  // embed_url viene de la API remota: gate SSRF antes de entregar al WebView.
  if (!url || !isFetchableUrl(url)) return null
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

// Helpers internos expuestos solo para tests unitarios estáticos.
export const _matchoraTest = {
  parseMatchPicker,
  toItem,
  eventId,
  safeRemoteId,
  encodedRemoteId,
  channelToStream,
  catFor,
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
            ? ((e.live || e.status === 'LIVE') && _hasRealCoverage(e))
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
        let channels = (e.channels || []).filter(_usableChannel)
        // Evento no-live (o payload sin canales): el picker de la página
        // embed/match los lista server-rendered.
        const matchId = encodedRemoteId(e.id)
        if (!channels.length && matchId) {
          try {
            const page = await httpGetTextRedirectChecked(
              `${WEB}/embed/match/${matchId}`, UA_HTML,
              shortSignal(signal, 12000), isFetchableUrl, 5)
            const html = page.data
            channels = parseMatchPicker(html).map(c => {
              const channelId = encodedRemoteId(c.id)
              return {
                id: c.id, name: c.name, quality: c.quality, lang: c.lang, dead: false,
                embed_url: channelId ? `${WEB}/embed/channel/${channelId}` : null,
              }
            })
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
