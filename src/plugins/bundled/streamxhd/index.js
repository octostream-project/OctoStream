// StreamXHD (streamxhd1.com) sports plugin — agenda JSON propia + extracción
// ligera del player. GET /eventos.json → { sports: [{ id, name, icon,
// leagues: [{ name, logo, events: [{ title, league, time, timezone,
// homeTeam, awayTeam, homeLogo, awayLogo, duration, extraTime, status,
// servers: [{ name, url, type, active }] }] }] }] }. Los servers son
// iframes a streamxhd1.com/liveN.php?stream=X — página con player Clappr
// (playbackURL ofuscada + swarmcloud P2P). Se descifra esa URL sin ejecutar
// el documento (lleva adware/secuencias de clicks) y se emite como HLS
// directo; si el descifrado falla, el embed original queda como fallback
// para el resolver headless/WebView de la app.
//
// La hora llega en dos formatos mezclados: ISO con offset propio
// ("2026-12-21T15:00:00-05:00") o "YYYY-MM-DD HH:mm" naive acompañada del
// campo timezone ("America/Lima") — se convierte a ms UTC via Intl.

import { createPlugin } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetJson, httpGetText, shortSignal } from '../../../utils/httpClient.js'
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
  rows.sort((a, b) => a[0] - b[0])
  let out = ''
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[1] !== 'string') return null
    const digits = atob(row[1]).replace(/\D/g, '')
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

// Extrae el HLS sin ejecutar el embed (el player manual tiene autoPlay:false
// y ambos documentos inyectan adware/secuencias de clicks). Si el formato
// cambia o la red falla, el caller conserva el embed como fallback.
async function resolveDirectHls(url, signal) {
  try {
    let referer = `${HOST}/`
    try { referer = `${new URL(url).origin}/` } catch { /* canonical */ }
    const html = await httpGetText(url, {
      ...UA,
      Accept: 'text/html,application/xhtml+xml',
      Referer: referer,
    }, shortSignal(signal, 6500))
    const direct = decodePlaybackUrl(html)
    return direct && /\.m3u8?([?#]|$)/i.test(direct) && isFetchableUrl(direct) ? direct : null
  } catch (e) {
    // El AbortError puede venir del deadline interno de 6.5s (un mirror
    // colgado no debe tirar todos los streams) o de la señal del caller.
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
      const json = await httpGetJson(`${host}/eventos.json?v=${Date.now()}`, UA, shortSignal(signal, 6500))
      if (!Array.isArray(json?.sports)) throw new Error('eventos.json sin sports[]')
      const count = json.sports.reduce((n, s) => n + (s.leagues || []).reduce((m, l) => m + (l.events?.length || 0), 0), 0)
      if (!count) throw new Error('eventos.json sin eventos')
      eventsHost = host
      return json
    } catch (e) {
      if (signal?.aborted || e?.code === 'WARP_NOT_CONNECTED') throw e
      lastErr = e
    }
  }
  throw lastErr || new Error('Ningún mirror oficial de StreamXHD respondió')
}

// Los mirrors oficiales también sirven liveN.php. Si streamxhd1.com está
// bloqueado y la agenda vino de .click/.st, los embeds deben reescribirse al
// mismo mirror — de nada sirve caer al mirror para el JSON si el player sigue
// apuntando al dominio principal bloqueado.
function rewritePlayerHost(url) {
  try {
    const u = new URL(url)
    const mirror = new URL(eventsHost || HOST)
    if (u.hostname === 'streamxhd1.com' && /^\/live[12]\.php$/i.test(u.pathname)) {
      u.protocol = mirror.protocol
      u.host = mirror.host
      return u.href
    }
  } catch { /* URL ajena/malformada: se deja igual */ }
  return url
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
const dedupeDirectStreams = (streams) => {
  const seenHls = new Set()
  return streams.filter(s => {
    if (s.streamType !== 'hls') return true
    // No se recorta la query: live1/live2 comparten master pero llevan tokens
    // independientes. Descartar por path podÃ­a tirar el Ãºnico token vivo.
    const key = String(s.url || '').toLowerCase()
    if (seenHls.has(key)) return false
    seenHls.add(key)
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
        const embeds = []
        for (const srv of e.servers || []) {
          if (srv.active === false || !srv.url) continue
          let url
          try {
            url = new URL(srv.url, eventsHost || HOST).href
          } catch { continue }
          url = rewritePlayerHost(url)
          const srvType = String(srv.type || '').toLowerCase()
          const directType = /\.m3u8?([?#]|$)/i.test(url) || srvType === 'hls' || srvType === 'm3u8'
          // live1.php (manual) y live2.php ("automática") sirven el mismo
          // stream con players distintos — se emiten ambos como mirrors.
          const variants = [url]
          if (!directType) {
            if (/live1\.php/.test(url)) variants.push(url.replace('live1.php', 'live2.php'))
            else if (/live2\.php/.test(url)) variants.push(url.replace('live2.php', 'live1.php'))
          }
          for (const v of variants) {
            if (seen.has(v) || !isFetchableUrl(v)) continue
            seen.add(v)
            embeds.push({ srv, url: v, auto: /live2\.php/.test(v), directUrl: directType ? v : null })
          }
        }

        // Resolver todos los mirrors en paralelo. El HTML trae el m3u8
        // ofuscado pero no requiere login ni ejecución del player: si se
        // descifra se reproduce directo en ExoPlayer/mpv; si no, queda el
        // embed original para el resolver WebView de la app.
        const directUrls = await Promise.all(embeds.map(x => x.directUrl || resolveDirectHls(x.url, signal)))
        const streams = embeds.map(({ srv, url, auto }, i) => {
          const name = `StreamXHD ${srv.name || 'Web'}${auto ? ' (auto)' : ''}`
          const direct = directUrls[i]
          let embedOrigin = `${HOST}/`
          try { embedOrigin = `${new URL(url).origin}/` } catch { /* HOST */ }
          if (direct) {
            return {
              name,
              title: 'StreamXHD · HLS',
              url: direct,
              referer: embedOrigin,
              headers: {
                'User-Agent': UA['User-Agent'],
                Referer: embedOrigin,
                Origin: embedOrigin.replace(/\/$/, ''),
              },
              streamType: 'hls',
              quality: srv.quality || undefined,
              isLive: true,
              _noCache: true,
            }
          }
          return {
            name,
            title: 'StreamXHD · Web',
            url,
            referer: embedOrigin,
            streamType: 'embed',
            quality: srv.quality || undefined,
            isLive: true,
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
