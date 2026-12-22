// StreamXHD (streamxhd.com) sports plugin — agenda JSON propia, sin scraping.
// GET /eventos.json → { sports: [{ id, name, icon, leagues: [{ name, logo,
// events: [{ title, league, time, timezone, homeTeam, awayTeam, homeLogo,
// awayLogo, duration, extraTime, status, servers: [{ name, url, type,
// active }] }] }] }] }. Los servers son iframes a streamxhd1.com/live1.php
// ?stream=X — página con player Clappr (playbackURL ofuscada + swarmcloud
// P2P) que el resolver headless/WebView de la app abre y sniffea el m3u8
// como con cualquier embed de plurtasko. Se emiten como streamType 'embed'
// con Referer de streamxhd.com (sin él la página no inicializa el player).
//
// La hora llega en dos formatos mezclados: ISO con offset propio
// ("2026-12-21T15:00:00-05:00") o "YYYY-MM-DD HH:mm" naive acompañada del
// campo timezone ("America/Lima") — se convierte a ms UTC via Intl.

import { createPlugin } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetJson, shortSignal } from '../../../utils/httpClient.js'
import { isFetchableUrl } from '../../netguard.js'

const HOST = 'https://streamxhd.com'
const EVENTS_URL = `${HOST}/eventos.json`
const EVENTS_TTL = 3 * 60 * 1000
const LIVE_GRACE_MIN = 20 // margen tras duration+extraTime para seguir "live"

let eventsCache = null // { ts, events }
let eventsInflight = null

const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) OctoStream/1.0', 'Accept': 'application/json' }

const SPORT_LABEL = {
  football: 'Fútbol', basketball: 'Baloncesto', nfl: 'Fútbol americano',
  tennis: 'Tenis', motorsport: 'Motor', motor: 'Motor', mma: 'MMA',
  boxing: 'Boxeo', baseball: 'Béisbol', hockey: 'Hockey', rugby: 'Rugby',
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

const slugify = (s) => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'

const eventId = (e) => `sxhd:${e._sport}:${slugify(e._leagueName)}:${slugify(e.title)}`

// Aplana sports→leagues→events preservando el deporte y la liga de cada
// evento en _sport/_leagueName (el JSON los repite por evento pero vacíos
// a veces; la liga del contenedor es la autoritativa).
function flattenEvents(json) {
  const out = []
  const seen = new Set()
  for (const sport of json?.sports || []) {
    const sportId = sport.id || slugify(sport.name)
    for (const league of sport.leagues || []) {
      for (const ev of league.events || []) {
        const e = { ...ev, _sport: sportId, _sportName: sport.name, _leagueName: ev.league || league.name, _leagueLogo: league.logo || ev.logo || null }
        const id = eventId(e)
        if (seen.has(id)) continue
        seen.add(id)
        out.push(e)
      }
    }
  }
  return out
}

async function fetchAllEvents(signal) {
  const now = Date.now()
  if (eventsCache && now - eventsCache.ts < EVENTS_TTL) return eventsCache.events
  if (eventsInflight) return eventsInflight
  eventsInflight = (async () => {
    try {
      const json = await httpGetJson(`${EVENTS_URL}?v=${now}`, UA, shortSignal(null, 12000))
      const events = flattenEvents(json)
      eventsCache = { ts: Date.now(), events }
      return events
    } finally {
      eventsInflight = null
    }
  })()
  return eventsInflight
}

const sportLabel = (id) => SPORT_LABEL[id] || 'Otros'
const catalogFor = (sportId) => SPORT_CAT[sportId] || 'sxhd-others'

function toItem(e) {
  const kickoff = eventKickoff(e)
  const end = eventEnd(e, kickoff)
  const now = Date.now()
  const isLive = e.status === 'live' || (kickoff && now >= kickoff && (!end || now <= end))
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
    description: 'Deportes en directo desde streamxhd.com.',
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
        if (!e) return []
        const seen = new Set()
        const streams = []
        for (const srv of e.servers || []) {
          if (srv.active === false || !srv.url) continue
          const url = srv.url.startsWith('//') ? 'https:' + srv.url : srv.url
          // live1.php (manual) y live2.php ("automática") sirven el mismo
          // stream con players distintos — se emiten ambos como mirrors.
          const variants = [url]
          if (/live1\.php/.test(url)) variants.push(url.replace('live1.php', 'live2.php'))
          else if (/live2\.php/.test(url)) variants.push(url.replace('live2.php', 'live1.php'))
          for (const v of variants) {
            if (seen.has(v) || !isFetchableUrl(v)) continue
            seen.add(v)
            streams.push({
              name: `StreamXHD ${srv.name || 'Web'}${/live2\.php/.test(v) ? ' (auto)' : ''}`,
              title: 'StreamXHD · Web',
              url: v,
              referer: `${HOST}/`,
              streamType: 'embed',
              quality: srv.quality || undefined,
              isLive: true,
              _noCache: true,
            })
          }
        }
        return streams
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        logWarn('[StreamXHD] getStreams failed:', String(e?.message || e))
        return []
      }
    },
  })
}
