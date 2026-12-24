// AngulismoTV (angulismotv.pages.dev) — TV argentina en vivo. Astro
// estático: la parrilla de canales y la agenda se montan por JS desde un
// JSON único en GitHub (verificado dic/2026):
//   raw.githubusercontent.com/tadeoallende/repos-web/refs/heads/main/datos.json
//   {
//     events:   [{ id, evento, fecha ("YYYY-MM-DD HH:mm:ss" hora AR),
//                  competencia, logoUrl, team1Logo, team2Logo,
//                  canales: [{ name, options: [{name, iframe}] }] }],
//     channels: [{ name, logo, show, featured,
//                  options: [{name ("Opción 4 (HLS)"…), iframe}] }]
//   }
// Las channel-card de la home enlazan a /transmision/?c={canal}&o={n} —
// página única estática que lee c/o por JS y pone #playerFrame al iframe
// correspondiente (bestleague.life/cvatt.html?get={b64}&lang=1 por
// defecto, streamx-hd/la16hd/streamtp/tvlibre/junkieembeds… en las
// opciones). Esos players extraen el m3u8 con su propio JS → se emiten
// como streamType 'embed' para que los abra el WebView/resolver.
// channels con show:false no salen en la parrilla (Varios, ESPN 5-7,
// DAZN, MOVISTAR, Juegos… — van solo por eventos): se filtran del
// catálogo. 'Discord' es un link externo sin options — queda fuera por
// options vacías.
import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, absoluteUrl } from '../http.js'
import { matchesQueryLoose } from '../scraper.js'

const HOST = 'https://angulismotv.pages.dev'
const TX_URL = `${HOST}/transmision/`
const DATA_URL = 'https://raw.githubusercontent.com/tadeoallende/repos-web/refs/heads/main/datos.json'
const DATA_TTL = 5 * 60 * 1000 // mismo TTL que el main.js del sitio
const LIVE_WINDOW_MS = 2 * 60 * 60 * 1000 // ventana EN VIVO del sitio

let dataCache = null // { ts, data }
let dataInflight = null

async function loadData(signal) {
  if (dataCache && Date.now() - dataCache.ts < DATA_TTL) return dataCache.data
  if (dataInflight) return dataInflight
  dataInflight = (async () => {
    try {
      const raw = await fetchHtml(DATA_URL, signal)
      const data = JSON.parse(raw)
      if (data && (Array.isArray(data.channels) || Array.isArray(data.events))) {
        dataCache = { ts: Date.now(), data }
        return data
      }
    } catch { /* cae a objeto vacío */ }
    return { events: [], channels: [] }
  })().finally(() => { dataInflight = null })
  return dataInflight
}

const channelPageUrl = (name) => `${TX_URL}?c=${encodeURIComponent(name)}&o=0`

const visibleChannels = (data) =>
  (data?.channels || []).filter(c => c?.name && c.show !== false && (c.options || []).some(o => o?.iframe))

const channelItem = (c) => ({
  id: `angulismotv:${channelPageUrl(c.name)}`,
  type: CONTENT_TYPES.CHANNEL,
  name: c.name,
  title: c.name,
  poster: absoluteUrl(c.logo, HOST) || null,
  url: channelPageUrl(c.name),
  pluginId: 'plurtasko',
})

const eventKickoff = (e) => {
  // "2026-12-24 15:30:00" naive — el sitio lo interpreta en hora de Argentina.
  const t = Date.parse(String(e?.fecha || '').trim().replace(' ', 'T') + '-03:00')
  return Number.isFinite(t) ? t : null
}

const eventItem = (e) => {
  const kickoff = eventKickoff(e)
  const now = Date.now()
  const isLive = !!kickoff && now >= kickoff && now <= kickoff + LIVE_WINDOW_MS
  const firstCanal = (e.canales || [])[0]?.name || ''
  return {
    id: `angulismotv:ev:${e.id}`,
    type: CONTENT_TYPES.CHANNEL,
    name: e.evento,
    title: e.evento,
    poster: e.logoUrl || e.team1Logo || e.team2Logo || null,
    url: firstCanal ? channelPageUrl(firstCanal) : TX_URL,
    description: [isLive ? 'EN VIVO' : '', e.competencia, e.fecha].filter(Boolean).join(' · '),
    genre: e.competencia || undefined,
    _isLive: isLive,
    _matchDate: kickoff,
    pluginId: 'plurtasko',
  }
}

const optionStreams = (entries, seen, out) => {
  for (const { label, iframe } of entries) {
    const url = absoluteUrl(iframe, HOST)
    if (!/^https?:/i.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({
      name: label,
      title: label,
      lang: 'LAT',
      url,
      referer: TX_URL,
      streamType: 'embed',
      quality: '',
      server: 'angulismo',
      isLive: true,
      pluginName: 'AngulismoTV',
      pluginId: 'plurtasko',
    })
  }
}

export const angulismotv = {
  id: 'angulismotv',
  name: 'AngulismoTV',
  defaultLang: 'LAT',
  types: [CONTENT_TYPES.CHANNEL],
  host: `${HOST}/`,

  catalogs: [
    { id: 'angulismo-canales', name: 'AngulismoTV: Canales', type: CONTENT_TYPES.CHANNEL },
    { id: 'angulismo-agenda', name: 'AngulismoTV: Agenda', type: CONTENT_TYPES.CHANNEL },
  ],

  async getCatalog({ id: catId, skip = 0, top = 50, signal }) {
    const data = await loadData(signal)
    if (catId === 'angulismo-canales') {
      return visibleChannels(data).map(channelItem).slice(skip, skip + top)
    }
    if (catId === 'angulismo-agenda') {
      return (data.events || [])
        .filter(e => e?.id != null && e?.evento)
        .map(eventItem)
        .sort((a, b) => (b._isLive ? 1 : 0) - (a._isLive ? 1 : 0)
          || (a._matchDate || Infinity) - (b._matchDate || Infinity))
        .slice(skip, skip + top)
    }
    return []
  },

  async getMeta({ id: metaId, signal }) {
    const payload = String(metaId || '').replace(/^angulismotv:/, '')
    const data = await loadData(signal)
    if (payload.startsWith('ev:')) {
      const e = (data.events || []).find(ev => String(ev.id) === payload.slice(3))
      if (!e) return null
      const it = eventItem(e)
      return {
        id: metaId,
        type: CONTENT_TYPES.CHANNEL,
        name: it.name,
        title: it.title,
        poster: it.poster,
        backdrop: it.poster,
        description: it.description,
        url: it.url,
        pluginId: 'plurtasko',
      }
    }
    let cName = ''
    try { cName = new URL(payload).searchParams.get('c') || '' } catch { /* no es URL */ }
    if (!cName) cName = payload
    const ch = (data.channels || []).find(c => c.name === cName)
    return {
      id: metaId,
      type: CONTENT_TYPES.CHANNEL,
      name: cName || 'Canal',
      title: cName || 'Canal',
      poster: ch ? absoluteUrl(ch.logo, HOST) : null,
      description: ch ? `Canal en vivo · ${(ch.options || []).length} opciones` : '',
      url: /^https?:/i.test(payload) ? payload : channelPageUrl(cName),
      pluginId: 'plurtasko',
    }
  },

  async getStreams({ id: streamId, signal }) {
    const payload = String(streamId || '').replace(/^angulismotv:/, '')
    const data = await loadData(signal)
    const out = []
    const seen = new Set()
    if (payload.startsWith('ev:')) {
      const e = (data.events || []).find(ev => String(ev.id) === payload.slice(3))
      for (const canal of e?.canales || []) {
        optionStreams(
          (canal.options || []).map(o => ({ label: `${canal.name} · ${o.name || 'Opción'}`, iframe: o.iframe })),
          seen, out,
        )
      }
      return out
    }
    let cName = ''
    try { cName = new URL(payload).searchParams.get('c') || '' } catch { /* no es URL */ }
    if (!cName) cName = decodeURIComponent(payload)
    const ch = (data.channels || []).find(c => c.name === cName)
    optionStreams(
      (ch?.options || []).map(o => ({ label: `${cName} · ${o.name || 'Opción'}`, iframe: o.iframe })),
      seen, out,
    )
    if (!out.length && /^https?:/i.test(payload)) {
      // Fallback: la propia página /transmision/?c=…&o=… como embed — su
      // JS monta #playerFrame con la opción pedida.
      optionStreams([{ label: 'AngulismoTV · Web', iframe: payload }], seen, out)
    }
    return out
  },

  async search({ query, signal }) {
    const data = await loadData(signal)
    const out = []
    for (const c of visibleChannels(data)) {
      if (matchesQueryLoose(query, c.name)) out.push(channelItem(c))
    }
    for (const e of data.events || []) {
      if (!e?.id || !e?.evento) continue
      if (matchesQueryLoose(query, e.evento) || matchesQueryLoose(query, e.competencia)
          || (e.canales || []).some(c => matchesQueryLoose(query, c.name))) {
        out.push(eventItem(e))
      }
    }
    return out
  },
}
