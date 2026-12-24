// StreamXHD (streamxhd.com) — hub de embeds de deportes en vivo.
// La home es un shell JS que monta la agenda desde un feed propio
// (verificado dic/2026):
//   GET /eventos.json → { sports: [{ id, name, icon, leagues: [{ name,
//   logo, events: [{ title, league, time, timezone, homeTeam, awayTeam,
//   homeLogo, awayLogo, duration, extraTime, status, note, image,
//   servers: [{ name, url, type, active }] }] }] }] }
// Los servers son páginas iframeables streamxhd1.com/live1.php?stream={id}
// (espndeportes, espn5, nba1-5, evento1-2, fox_deportes_usa…) con player
// Clappr + swarmcloud P2P: el m3u8 lo extrae el WebView/resolver de la app
// — se emiten como streamType 'embed' con referer streamxhd.com (sin él
// el player no inicializa). live2.php es el modo "automático" del mismo
// stream — se emite como mirror "(auto)" como hace el plugin streamxhd
// dedicado. La sección "Canales 24/7" enlazada desde la home (/canales/)
// devuelve 404 hoy — el catálogo de canales se construye dedupando los
// stream-ids de la agenda.
// OJO con el id: el canal se llama 'sxhdtv' y no 'streamxhd' a propósito —
// existe un plugin bundled independiente con id 'streamxhd' (misma agenda
// eventos.json, items 'sxhd:…') y matchingPlugins rutea los ids
// '{prefijo}:' al plugin dueño del prefijo. Con el prefijo 'streamxhd:'
// estos items nunca llegarían a plurtasko.
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml } from '../http.js'
import { findSingleMatch, matchesQueryLoose } from '../scraper.js'

const HOST = 'https://streamxhd.com'
const EVENTS_URL = `${HOST}/eventos.json`
const EVENTS_TTL = 2 * 60 * 1000
const LIVE_GRACE_MIN = 20

let eventsCache = null // { ts, events }
let eventsInflight = null

const SPORT_LABEL = {
  football: 'Fútbol', basketball: 'Baloncesto', nfl: 'Fútbol americano',
  tennis: 'Tenis', motorsport: 'Motor', motor: 'Motor', mma: 'MMA',
  boxing: 'Boxeo', baseball: 'Béisbol', hockey: 'Hockey', rugby: 'Rugby',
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
    return guess
  }
}

// time llega ISO con offset ("…T20:15:00-05:00" → Date.parse directo) o
// naive ("2026-12-25 16:30" — se interpreta en event.timezone).
const eventKickoff = (e) =>
  /[+-]\d{2}:?\d{2}$|Z$/.test(String(e.time || ''))
    ? Date.parse(e.time) || null
    : zonedToUtc(e.time, e.timezone)

const eventEnd = (e, kickoff) =>
  kickoff ? kickoff + ((e.duration || 120) + (e.extraTime || 0) + LIVE_GRACE_MIN) * 60000 : null

// Aplana sports→leagues→events preservando deporte y liga (la del
// contenedor manda — los eventos la repiten a veces vacía).
function flattenEvents(json) {
  const out = []
  for (const sport of json?.sports || []) {
    const sportId = sport.id || ''
    for (const league of sport.leagues || []) {
      for (const ev of league.events || []) {
        out.push({
          ...ev,
          _sport: sportId,
          _sportName: sport.name || SPORT_LABEL[sportId] || sportId,
          _leagueName: ev.league || league.name,
          _leagueLogo: league.logo || null,
        })
      }
    }
  }
  return out
}

async function loadEvents(signal) {
  const now = Date.now()
  if (eventsCache && now - eventsCache.ts < EVENTS_TTL) return eventsCache.events
  if (eventsInflight) return eventsInflight
  eventsInflight = (async () => {
    try {
      const raw = await fetchHtml(`${EVENTS_URL}?v=${now}`, signal)
      const json = JSON.parse(raw)
      const events = flattenEvents(json)
      eventsCache = { ts: Date.now(), events }
      return events
    } catch {
      return eventsCache?.events || []
    }
  })().finally(() => { eventsInflight = null })
  return eventsInflight
}

// El item de agenda lleva sus servidores empaquetados en el propio id
// (no hay página de ficha por evento): sxhdtv:ev:{b64(JSON{t,s:[[n,u]]})}.
const b64Encode = (s) => btoa(unescape(encodeURIComponent(s)))
const b64Decode = (s) => { try { return decodeURIComponent(escape(atob(s))) } catch { return '' } }
const decodeEventPayload = (payload) => {
  try {
    const ev = JSON.parse(b64Decode(payload.slice(3)))
    return ev && Array.isArray(ev.s) ? ev : null
  } catch { return null }
}

const channelItem = (name, url) => ({
  id: `sxhdtv:${url}`,
  type: CONTENT_TYPES.CHANNEL,
  name,
  title: name,
  poster: null,
  url,
  pluginId: 'plurtasko',
})

const eventItem = (e) => {
  const kickoff = eventKickoff(e)
  const end = eventEnd(e, kickoff)
  const now = Date.now()
  const isLive = e.status === 'live' || (kickoff && now >= kickoff && (!end || now <= end))
  const servers = (e.servers || []).filter(s => s?.url && s.active !== false)
  const localTime = kickoff
    ? new Date(kickoff).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : ''
  const payload = b64Encode(JSON.stringify({
    t: e.title,
    s: servers.map(s => [s.name || 'StreamXHD', s.url.startsWith('//') ? 'https:' + s.url : s.url]),
  }))
  return {
    id: `sxhdtv:ev:${payload}`,
    type: CONTENT_TYPES.CHANNEL,
    name: e.title,
    title: e.title,
    poster: e.image || e.homeLogo || e._leagueLogo || null,
    url: servers[0]?.url || HOST,
    description: [isLive ? 'EN VIVO' : '', e._sportName, e._leagueName, localTime, e.note]
      .filter(Boolean).join(' · '),
    genre: SPORT_LABEL[e._sport] || e._sportName || undefined,
    _isLive: !!isLive,
    _matchDate: kickoff,
    pluginId: 'plurtasko',
  }
}

function toStreams(servers) {
  const out = []
  const seen = new Set()
  for (const s of servers) {
    // live1.php (manual) y live2.php ("automática") sirven el mismo stream
    // con players distintos — se emiten ambos como mirrors.
    const variants = /live1\.php/.test(s.url) ? [s.url, s.url.replace('live1.php', 'live2.php')] : [s.url]
    for (const v of variants) {
      if (seen.has(v)) continue
      seen.add(v)
      const auto = /live2\.php/.test(v)
      out.push({
        name: `${s.name}${auto ? ' (auto)' : ''}`,
        title: s.name,
        lang: '',
        url: v,
        referer: `${HOST}/`,
        streamType: 'embed',
        quality: '',
        server: 'streamxhd',
        isLive: true,
        pluginName: 'StreamXHD',
        pluginId: 'plurtasko',
      })
    }
  }
  return out
}

const humanizeStreamId = (url) => {
  const sid = findSingleMatch(url, '[?&]stream=([^&]+)') || url.split('/').pop() || 'stream'
  return sid.replace(/\.php.*$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

export const sxhdtv = {
  id: 'sxhdtv',
  name: 'StreamXHD',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.CHANNEL],
  host: `${HOST}/`,

  catalogs: [
    { id: 'sxhdtv-canales', name: 'StreamXHD: Canales', type: CONTENT_TYPES.CHANNEL },
    { id: 'sxhdtv-agenda', name: 'StreamXHD: Agenda', type: CONTENT_TYPES.CHANNEL },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const events = await loadEvents(signal)
    if (catId === 'sxhdtv-canales') {
      const seen = new Set()
      const items = []
      for (const ev of events) {
        for (const s of ev.servers || []) {
          const url = s?.url?.startsWith('//') ? 'https:' + s.url : s?.url
          if (!url || s.active === false || seen.has(url)) continue
          seen.add(url)
          items.push(channelItem(s.name || humanizeStreamId(url), url))
        }
      }
      items.sort((a, b) => a.name.localeCompare(b.name))
      return items.slice(skip, skip + top)
    }
    if (catId === 'sxhdtv-agenda') {
      return events
        .filter(e => e?.title && (e.servers || []).some(s => s?.url && s.active !== false))
        .map(eventItem)
        .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0)
          || (a._matchDate || Infinity) - (b._matchDate || Infinity))
        .slice(skip, skip + top)
    }
    return []
  },

  async getMeta({ id: metaId, signal }) {
    const payload = String(metaId || '').replace(/^sxhdtv:/, '')
    if (payload.startsWith('ev:')) {
      const ev = decodeEventPayload(payload)
      return {
        id: metaId,
        type: CONTENT_TYPES.CHANNEL,
        name: ev?.t || 'Evento',
        title: ev?.t || 'Evento',
        url: ev?.s?.[0]?.[1] || HOST,
        pluginId: 'plurtasko',
      }
    }
    if (!/^https?:/i.test(payload)) return null
    // Recuperar el nombre real del servidor desde la agenda (caché 2min).
    let name = ''
    for (const ev of await loadEvents(signal)) {
      const hit = (ev.servers || []).find(s => s.url === payload)
      if (hit) { name = hit.name || ''; break }
    }
    name = name || humanizeStreamId(payload)
    return {
      id: metaId,
      type: CONTENT_TYPES.CHANNEL,
      name,
      title: name,
      url: payload,
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id: streamId }) {
    const payload = String(streamId || '').replace(/^sxhdtv:/, '')
    let servers = []
    if (payload.startsWith('ev:')) {
      const ev = decodeEventPayload(payload)
      servers = (ev?.s || []).map(([name, url]) => ({ name, url }))
    } else if (/^https?:/i.test(payload)) {
      servers = [{ name: humanizeStreamId(payload), url: payload }]
    }
    return toStreams(servers)
  },

  async search({ query, signal }) {
    const events = await loadEvents(signal)
    const out = []
    const seenChan = new Set()
    for (const ev of events) {
      if (!(ev.servers || []).some(s => s?.url && s.active !== false)) continue
      if (matchesQueryLoose(query, ev.title) || matchesQueryLoose(query, ev._leagueName)
          || matchesQueryLoose(query, ev._sportName)
          || (ev.servers || []).some(s => matchesQueryLoose(query, s.name))) {
        out.push(eventItem(ev))
      }
      for (const s of ev.servers || []) {
        const url = s?.url?.startsWith('//') ? 'https:' + s.url : s?.url
        if (url && !seenChan.has(url) && matchesQueryLoose(query, s.name)) {
          seenChan.add(url)
          out.push(channelItem(s.name || humanizeStreamId(url), url))
        }
      }
    }
    return out
  },
}
