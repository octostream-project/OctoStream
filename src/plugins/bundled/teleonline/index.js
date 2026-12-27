// Teleonline (teleonline.org) — lista curada de canales en abierto de todo el
// mundo, publicada como JSON en GitHub Pages (repo teleonline/listas):
//
//   canales  https://teleonline.github.io/listas/tv.json
//            {countries:[{name,ambits:[{name,channels:[{name,web,logo,epg_id,
//            options:[{format,url}],catchup}]}]}]} — algún país trae
//            `channels` directo en vez de `ambits`.
//   EPG      https://teleonline.github.io/epg/epg.json.gz (repo teleonline/epg)
//            {channels:[{id,display_names[],programmes:[{start,stop,title,
//            desc,icon}]}]} — casado con epg_id del canal.
//
// Formatos de options: m3u8/hls (directo), youtube (resoluble con
// resolveYouTubeStream como los canales YT de tdtSpain), stream/iframe/geturl
// (players de terceros — Twitch, Watchity, Viloud, Mediaset… → embed) y el
// placeholder "url":"1" que se descarta.

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { httpGetJson, httpGetText } from '../../../utils/httpClient.js'
import { isAndroidNative } from '../../../utils/platform.js'
import { resolveYouTubeStream } from '../../../utils/youtube.js'
import { getChannels as getTdtChannels } from '../tdtSpain/data.js'
import { resolveLiveStream } from '../tdtSpain/resolve.js'

const HOST = 'https://teleonline.org'
const TV_JSON = 'https://teleonline.github.io/listas/tv.json'
const EPG_JSON = 'https://teleonline.github.io/epg/epg.json.gz'
const CHANNELS_TTL = 30 * 60 * 1000
const EPG_TTL = 6 * 60 * 60 * 1000

// ── Datos: lista plana {ch, country, group} ──────────────────────────────────

let channelsCache = { list: null, ts: 0 }
let epgCache = { map: null, ts: 0 }

const slugify = s => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function ambitsOf(country) {
  return Array.isArray(country.ambits)
    ? country.ambits
    : [{ name: '', channels: country.channels || [] }]
}

function flatten(data) {
  const list = []
  const seen = new Set()
  for (const country of data?.countries || []) {
    for (const ambit of ambitsOf(country)) {
      for (const ch of ambit.channels || []) {
        // options:[] también vale (p.ej. Antena 3 — el sitio lo resuelve a
        // parte; getStreams cae al embed de `web` como respaldo).
        if (!ch?.name) continue
        // Grupo = ámbito si tiene nombre (Temáticos: Musicales, Deportivos…)
        // o el país en el resto (España, México…).
        const group = String(ambit.name || country.name || 'Otros').trim()
        const key = `${country.name}|${ch.name}`.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        list.push({
          id: `teleonline-${slugify(country.name)}-${slugify(ch.name)}`,
          raw: ch,
          country: country.name || '',
          group,
        })
      }
    }
  }
  return list
}

async function getChannelList(signal) {
  if (channelsCache.list && Date.now() - channelsCache.ts < CHANNELS_TTL) return channelsCache.list
  const data = await httpGetJson(TV_JSON, {}, signal)
  const list = flatten(data)
  if (list.length) channelsCache = { list, ts: Date.now() }
  return channelsCache.list || []
}

// epg.json.gz: en Android httpGetJson detecta el .gz y descomprime el blob;
// en web/Electron hay que pasar el stream por DecompressionStream.
async function fetchGzJson(url, signal) {
  try {
    return await httpGetJson(url, { 'Accept-Encoding': 'gzip' }, signal)
  } catch (e) {
    if (typeof DecompressionStream === 'undefined' || isAndroidNative()) throw e
    const res = await fetch(url, { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const buf = await res.arrayBuffer()
    const text = await new Response(
      new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
    ).text()
    return JSON.parse(text)
  }
}

// Nombre normalizado para casar canales de tv.json con el EPG: el epg_id
// (La.1.es) no coincide con los ids del EPG (La 1 HD) — hay que cruzar por
// nombre/display_name normalizado (minúsculas, sin acentos ni tags de
// calidad HD/SD/TV/720/1080).
const normEpgKey = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/([a-z0-9])\.(?=[a-z0-9])/gi, '$1 ')   // La.1 → La 1
  .replace(/\.(es|fr|it|de|pt|mx|ar|co|cl|pe|ve|us|uk|br|int|tv)$/i, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  .replace(/(\s+(hd|sd|fhd|uhd|tv|720|1080|h265|hevc|plus))+\s*$/i, '')
  .trim()

// nombre normalizado → [programmes]. Se casa por id, name y display_names.
async function getEpgMap(signal) {
  if (epgCache.map && Date.now() - epgCache.ts < EPG_TTL) return epgCache.map
  const data = await fetchGzJson(EPG_JSON, signal)
  const map = {}
  for (const ch of data?.channels || []) {
    const progs = ch.programmes || []
    if (!progs.length) continue
    for (const key of [ch.id, ch.name, ...(ch.display_names || [])]) {
      const nk = normEpgKey(key)
      if (nk && !map[nk]) map[nk] = progs
    }
  }
  if (Object.keys(map).length) epgCache = { map, ts: Date.now() }
  return epgCache.map || {}
}

// Programación del canal: primero por su nombre, luego por epg_id.
function epgProgsOf(entry, epgMap) {
  if (!epgMap) return null
  return epgMap[normEpgKey(entry.raw.name)]
    || epgMap[normEpgKey(entry.raw.epg_id)]
    || null
}

function currentAndNext(programmes) {
  const now = Date.now() / 1000
  let cur = null, nxt = null
  for (const p of programmes || []) {
    const hi = new Date(p.start).getTime() / 1000
    const hf = new Date(p.stop).getTime() / 1000
    if (hi <= now && now < hf) cur = { p, hi, hf }
    else if (hi > now && (!nxt || hi < nxt.hi)) nxt = { p, hi, hf }
  }
  return { cur, nxt }
}

function toItem(entry, epgMap) {
  const { ch } = { ch: entry.raw }
  const progs = epgProgsOf(entry, epgMap)
  const { cur, nxt } = progs ? currentAndNext(progs) : { cur: null, nxt: null }
  return {
    id: entry.id,
    type: CONTENT_TYPES.LIVE,
    name: ch.name,
    title: ch.name,
    poster: ch.logo || '',
    logo: ch.logo || '',
    description: cur?.p?.title
      ? `Ahora: ${cur.p.title}`
      : `Canal en directo — ${entry.group}`,
    genres: [entry.group],
    group: entry.group,
    quality: 'LIVE',
    nowPlaying: cur?.p?.title || '',
    nextPlaying: nxt?.p?.title || '',
    nowPlayingStart: cur?.hi || 0,
    nowPlayingEnd: cur?.hf || 0,
    nextPlayingStart: nxt?.hi || 0,
    url: ch.web || null,
    pluginId: 'teleonline',
    _raw: ch,
  }
}

// Opción del JSON → stream emitible. Devuelve null si es placeholder/inútil.
async function optionToStream(ch, opt, signal) {
  const url = String(opt?.url || '')
  const fmt = String(opt?.format || '')
  if (fmt === 'm3u8' || fmt === 'hls' || /\.m3u8(\?|$)/.test(url)) {
    return {
      name: `${ch.name} (HLS)`,
      url,
      streamType: 'hls',
      quality: 'LIVE',
      lang: 'Esp',
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  if (fmt === 'youtube') {
    // El resolver exige URL de vídeo o /live: un @handle o channel/UC…
    // pelado se normaliza a su /live (el directo del canal).
    const ytUrl = /\/(live|watch|shorts|video)/.test(url) ? url : url.replace(/\/?$/, '/live')
    try {
      const resolved = await resolveYouTubeStream(ytUrl)
      if (resolved?.url) {
        return {
          ...resolved,
          name: `${ch.name} (YouTube)`,
          quality: resolved.quality || 'LIVE',
          lang: 'Esp',
          pluginName: 'Teleonline',
          pluginId: 'teleonline',
        }
      }
    } catch { /* cae al embed */ }
    if (signal?.aborted) return null
    return {
      name: `${ch.name} (YouTube)`,
      url: ytUrl,
      streamType: 'embed',
      referer: HOST,
      quality: 'LIVE',
      lang: 'Esp',
      server: 'youtube',
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  // stream/iframe/geturl: players web de terceros → embed. "url":"1" es un
  // placeholder del sitio, no una URL.
  if ((fmt === 'stream' || fmt === 'iframe' || fmt === 'geturl') && /^https?:\/\//.test(url)) {
    return {
      name: `${ch.name} (${fmt})`,
      url,
      streamType: 'embed',
      referer: HOST,
      quality: 'LIVE',
      lang: 'Esp',
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  return null
}

// Canales con options:[] en tv.json (los privados: Antena 3, Cuatro,
// Telecinco, Barça TV…): el sitio los resuelve en su propia ficha
// (/canal/{slug}/) con las URLs de emisión ofuscadas en la página:
//   var _t = [[int…],…]  — cada subarray = URL, chars XOR (data-ref - 500)
//   var _d = [int…]      — ClearKeys JSON, XOR igual empezando en data-idx
//   <iframe id="repro-iframe" data-src="…"> — respaldo (YouTube oficial…)
const siteStreamsCache = new Map()

function decodeXortArray(arr, key) {
  return arr.map(n => String.fromCharCode(n ^ key)).join('')
}

async function resolveSiteEmissions(ch, signal) {
  const slug = slugify(ch.name)
  const hit = siteStreamsCache.get(slug)
  if (hit && Date.now() - hit.ts < CHANNELS_TTL) return hit.out
  let html
  try {
    html = await httpGetText(`${HOST}/canal/${slug}/`, {}, signal)
  } catch { return null }
  if (!html || signal?.aborted) return null

  let out = null
  const ref = html.match(/data-ref="(\d+)"/)
  const tm = html.match(/_t\s*=\s*(\[\[[\d,\s[\]]+\]\])/)
  if (ref && tm) {
    try {
      const key = parseInt(ref[1], 10) - 500
      const emissions = JSON.parse(tm[1]).map(d => decodeXortArray(d, key))
      // ClearKeys (Widevine KID→key en hex): _d XOR a partir de data-idx,
      // concatenando chars hasta que cierra un JSON parseable.
      let keys = null
      const idx = html.match(/data-idx="(\d+)"/)
      const dm = html.match(/_d\s*=\s*(\[[\d,\s]+\])/)
      if (idx && dm) {
        try {
          const decoded = decodeXortArray(JSON.parse(dm[1]).slice(+idx[1]), key)
          let acc = ''
          for (const c of decoded) {
            acc += c
            if (c === '}') { try { keys = JSON.parse(acc); break } catch { /* sigue */ } }
          }
        } catch { /* sin keys */ }
      }
      out = { emissions: emissions.filter(u => /^https?:\/\//.test(u)), keys }
    } catch { /* parse roto → iframe fallback */ }
  }
  if (!out?.emissions?.length) {
    const fr = html.match(/<iframe[^>]+(?:data-src|src)="(https?:[^"]+)"/)
    if (fr) out = { emissions: [fr[1].replace(/&amp;/g, '&')], keys: null }
  }
  siteStreamsCache.set(slug, { out, ts: Date.now() })
  return out
}

async function emissionToStream(ch, url, keys, signal) {
  if (/\.mpd(\?|$)/i.test(url)) {
    // Los MPD de tvup rechazan referer de teleonline (403) — sin headers.
    return {
      name: `${ch.name} (DASH)`,
      url,
      streamType: 'dash',
      quality: 'LIVE',
      lang: 'Esp',
      drm: keys ? { type: 'clearkey', keys } : undefined,
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  if (/\.m3u8(\?|$)/i.test(url)) {
    return {
      name: `${ch.name} (HLS)`,
      url,
      streamType: 'hls',
      quality: 'LIVE',
      lang: 'Esp',
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  const ytEmb = url.match(/youtube\.com\/embed\/([\w-]{6,})/)
  if (ytEmb) {
    const ytUrl = `https://www.youtube.com/watch?v=${ytEmb[1]}`
    try {
      const resolved = await resolveYouTubeStream(ytUrl)
      if (resolved?.url) {
        return { ...resolved, name: `${ch.name} (YouTube)`, quality: resolved.quality || 'LIVE', lang: 'Esp', pluginName: 'Teleonline', pluginId: 'teleonline' }
      }
    } catch { /* cae al embed */ }
    return { name: `${ch.name} (YouTube)`, url: ytUrl, streamType: 'embed', referer: HOST, quality: 'LIVE', lang: 'Esp', server: 'youtube', pluginName: 'Teleonline', pluginId: 'teleonline' }
  }
  return {
    name: `${ch.name} (embed)`,
    url,
    streamType: 'embed',
    referer: HOST,
    quality: 'LIVE',
    lang: 'Esp',
    pluginName: 'Teleonline',
    pluginId: 'teleonline',
  }
}

// Los MPD de tvup son cbcs (AES-CBC pattern): el ClearKey CDM de Android
// solo soporta AES-CTR (cenc) y aborta con "selected encryption mode is
// not supported by the ClearKey DRM Plugin" / ERROR_DRM_CANNOT_HANDLE —
// ningún canal muxeado por tvup reproduce en Android. Fallback: casar el
// canal con TDTChannels (tdtSpain) y anteponer su fuente nativa
// (Atresplayer/Mediaset/RTVE → HLS sin DRM).
let tdtCache = null
const compactName = s => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '')

async function resolveTdtFallback(name, signal) {
  try {
    if (!tdtCache) tdtCache = {}
    const cache = await getTdtChannels(tdtCache, signal)
    const key = compactName(name)
    const ch = (cache.channels || []).find(c => compactName(c.name) === key)
    if (!ch) return null
    const s = await resolveLiveStream(ch, cache, signal)
    if (!s?.url) return null
    return {
      name: `${name} (HLS)`,
      url: s.url,
      streamType: s.streamType || 'hls',
      quality: 'LIVE',
      lang: 'Esp',
      headers: s.headers,
      // La resolución salió por la red física (bypassVpn) — el token va
      // ligado a esa IP; reproducir por WARP lo rompe con HTTP 492. Los
      // streams de tdtSpain juegan directos por la misma razón.
      direct: true,
      bypassVpn: true,
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  } catch { return null }
}

const TEMATICOS = 'Temáticos'

export const teleonlineFactory = (config) => {
  const manifest = new PluginManifest({
    id: 'teleonline',
    name: config.manifest?.name || 'Teleonline',
    version: config.manifest?.version || '1.0.0',
    description: config.manifest?.description || 'Teleonline: ~800 canales en abierto por país y temática (m3u8, YouTube, embeds).',
    types: [CONTENT_TYPES.LIVE, CONTENT_TYPES.CHANNEL],
    catalogs: [
      { id: 'teleonline-todos', name: 'Teleonline: Todos', type: CONTENT_TYPES.LIVE },
      { id: 'teleonline-espana', name: 'Teleonline: España', type: CONTENT_TYPES.LIVE },
      { id: 'teleonline-paises', name: 'Teleonline: Por país', type: CONTENT_TYPES.LIVE },
      { id: 'teleonline-tematicos', name: 'Teleonline: Temáticos', type: CONTENT_TYPES.LIVE },
    ],
    icon: 'tv',
  })

  return createPlugin(manifest, {
    isExternal: true,
    isBundled: true,
    originalManifest: config.manifest,

    async getCatalog({ id, skip = 0, top = 100, signal }) {
      try {
        const list = await getChannelList(signal)
        // EPG: si está cacheado se usa ya; si no, prefetch en segundo plano
        // para la siguiente llamada (no bloquear el pintado con 4.8MB gz).
        const epgMap = epgCache.map
        if (!epgMap) getEpgMap(signal).catch(() => {})

        if (id === 'teleonline-paises' || id === 'teleonline-tematicos') {
          const isTema = id === 'teleonline-tematicos'
          const groups = new Map()
          for (const e of list) {
            const isTematico = e.country === '🌐 Temáticos'
            if (isTema !== isTematico) continue
            const key = isTema ? e.group : e.country
            if (!groups.has(key)) groups.set(key, { n: 0, logo: '' })
            const g = groups.get(key)
            g.n++
            if (!g.logo && e.raw.logo) g.logo = e.raw.logo
          }
          return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, g]) => ({
            id: `teleonline-${isTema ? 'tema' : 'pais'}-${slugify(name)}`,
            type: CONTENT_TYPES.LIVE,
            name,
            title: name,
            poster: g.logo || undefined,
            description: `${g.n} canales`,
            genres: [name],
            isGroup: true,
            pluginId: 'teleonline',
          }))
        }

        let filtered = list
        if (id === 'teleonline-espana') {
          filtered = list.filter(e => e.country === '🇪🇸 España')
        } else if (id.startsWith('teleonline-pais-')) {
          const slug = id.slice('teleonline-pais-'.length)
          filtered = list.filter(e => slugify(e.country) === slug)
        } else if (id.startsWith('teleonline-tema-')) {
          const slug = id.slice('teleonline-tema-'.length)
          filtered = list.filter(e => e.country === '🌐 Temáticos' && slugify(e.group) === slug)
        }
        return filtered.slice(skip, skip + top).map(e => toItem(e, epgMap))
      } catch (e) {
        logWarn('Teleonline getCatalog failed', String(e?.message || e))
        return []
      }
    },

    async getMeta({ id, signal }) {
      try {
        const list = await getChannelList(signal)
        const entry = list.find(e => e.id === id)
        if (!entry) return null
        const epgMap = await getEpgMap(signal).catch(() => null)
        return toItem(entry, epgMap)
      } catch (e) {
        logWarn('Teleonline getMeta failed', String(e?.message || e))
        return null
      }
    },

    async getStreams({ id, signal }) {
      try {
        const list = await getChannelList(signal)
        const entry = list.find(e => e.id === id)
        if (!entry) return []
        const streams = []
        for (const opt of entry.raw.options || []) {
          if (signal?.aborted) break
          const s = await optionToStream(entry.raw, opt, signal)
          if (s) streams.push(s)
          // El primer playable basta si es m3u8 (las siguientes opciones son
          // mirrors del mismo canal); para youtube/embed seguimos para
          // tener una alternativa directa si la hay.
          if (s && s.streamType === 'hls' && streams.length >= 3) break
        }
        // Respaldo 1: sin options[] → la ficha del sitio lleva las emisiones
        // (XOR) o un iframe del player oficial.
        if (!streams.length) {
          const site = await resolveSiteEmissions(entry.raw, signal)
          for (const u of site?.emissions || []) {
            if (signal?.aborted) break
            const s = await emissionToStream(entry.raw, u, site.keys, signal)
            if (s) streams.push(s)
          }
        }
        // Respaldo 2: embed de la web oficial.
        if (!streams.length && /^https?:\/\//.test(entry.raw.web || '')) {
          streams.push({
            name: entry.raw.name,
            url: entry.raw.web,
            streamType: 'embed',
            referer: HOST,
            quality: 'LIVE',
            lang: 'Esp',
            pluginName: 'Teleonline',
            pluginId: 'teleonline',
          })
        }
        // El stream tvup (DASH+clearkey cbcs) no reproduce en Android
        // (ClearKey CDM solo soporta AES-CTR) — anteponer la fuente nativa
        // de TDTChannels si el canal casa; es más fiable en todas partes.
        if (streams[0]?.streamType === 'dash' && streams[0]?.drm?.type === 'clearkey'
          && entry.country === '🇪🇸 España') {
          const alt = await resolveTdtFallback(entry.raw.name, signal)
          if (alt) streams.unshift(alt)
        }
        return streams
      } catch (e) {
        logWarn('Teleonline getStreams failed', String(e?.message || e))
        return []
      }
    },

    async search({ query, signal }) {
      try {
        const list = await getChannelList(signal)
        const q = String(query || '').toLowerCase().trim()
        if (!q) return []
        const epgMap = epgCache.map
        return list
          .filter(e => e.raw.name.toLowerCase().includes(q) || e.group.toLowerCase().includes(q))
          .slice(0, 80)
          .map(e => toItem(e, epgMap))
      } catch (e) {
        logWarn('Teleonline search failed', String(e?.message || e))
        return []
      }
    },

    async getEpg({ date, channelId, signal } = {}) {
      try {
        const epgMap = await getEpgMap(signal)
        const list = await getChannelList(signal)
        // date puede llegar como objeto Date (LiveTV) — String(DateObj)+
        // 'T00:00:00' produce Invalid Date y la guía quedaba vacía.
        const targetDate = date instanceof Date
          ? new Date(date.getFullYear(), date.getMonth(), date.getDate())
          : date ? new Date(String(date) + 'T00:00:00') : new Date()
        const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        const dayStr = localDay(targetDate)
        let entries = list
        if (channelId) {
          const raw = String(channelId).replace(/^teleonline-/, '')
          entries = entries.filter(e => e.id === channelId || e.id.endsWith(raw))
        }
        const programs = []
        for (const e of entries) {
          for (const p of epgProgsOf(e, epgMap) || []) {
            const start = new Date(p.start)
            if (isNaN(start) || localDay(start) !== dayStr) continue
            programs.push({
              id: `${e.id}-${start.getTime()}`,
              channelId: e.id,
              channelName: e.raw.name,
              channelLogo: e.raw.logo,
              title: p.title || 'Sin título',
              description: p.desc || '',
              poster: p.icon || undefined,
              start: p.start,
              end: p.stop,
              startTimestamp: start.getTime() / 1000,
              duration: p.stop ? (new Date(p.stop).getTime() - start.getTime()) / 1000 : 0,
            })
          }
        }
        return programs
      } catch (e) {
        logWarn('Teleonline getEpg failed', String(e?.message || e))
        return []
      }
    },
  })
}
