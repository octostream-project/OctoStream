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
import { withTimeout } from '../../../utils/timeout.js'
import { langFromChannelLabel } from '../../../utils/streamMeta.js'
import { isFetchableUrl } from '../../netguard.js'
import { getChannels as getTdtChannels } from '../tdtSpain/data.js'
import { resolveLiveStream } from '../tdtSpain/resolve.js'
import { usesDirectNetwork } from '../tdtSpain/http.js'

const HOST = 'https://teleonline.org'
const TV_JSON = 'https://teleonline.github.io/listas/tv.json'
const EPG_JSON = 'https://teleonline.github.io/epg/epg.json.gz'
const CHANNELS_TTL = 30 * 60 * 1000
const EPG_TTL = 6 * 60 * 60 * 1000
const SITE_FAIL_TTL = 2 * 60 * 1000
const RESOLVE_TIMEOUT_MS = 8 * 1000

// ── Datos: lista plana {ch, country, group} ──────────────────────────────────

let channelsCache = { list: null, ts: 0 }
let epgCache = { map: null, ts: 0 }
let _channelsPromise = null
let _epgPromise = null

// El fetch compartido va sin señal — si se atara al primer caller, su aborto
// mataría la descarga para todos. El caller cancela solo su ESPERA.
const withAbortWait = (p, signal) => signal
  ? Promise.race([p, new Promise((_, rej) => {
      if (signal.aborted) return rej(signal.reason || new Error('aborted'))
      signal.addEventListener('abort',
        () => rej(signal.reason || new Error('aborted')), { once: true })
    })])
  : p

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
  if (_channelsPromise) return withAbortWait(_channelsPromise, signal)
  _channelsPromise = (async () => {
    try {
      const data = await httpGetJson(TV_JSON, {}, null)
      const list = flatten(data)
      if (list.length) channelsCache = { list, ts: Date.now() }
      return channelsCache.list || []
    } catch (e) {
      logWarn('Teleonline channels fetch failed', String(e?.message || e))
      // Stale beats empty: con una lista vieja se sirve esa; sin ningún
      // cache sí se propaga el fallo.
      if (channelsCache.list?.length) return channelsCache.list
      throw e
    }
  })().finally(() => { _channelsPromise = null })
  return withAbortWait(_channelsPromise, signal)
}

// epg.json.gz: en Android httpGetJson detecta el .gz y descomprime el blob;
// en web/Electron se hace UN solo fetch del blob y se descomprime aquí (antes
// httpGetJson descargaba los ~5MB, fallaba .json() y el fallback los bajaba
// otra vez).
async function fetchGzJson(url, signal) {
  const isGz = (() => { try { return new URL(url).pathname.endsWith('.gz') } catch { return /\.gz([?#]|$)/.test(url) } })()
  if (isGz && !isAndroidNative() && typeof DecompressionStream !== 'undefined') {
    const res = await fetch(url, { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    // GitHub Pages sirve el fichero gzip como blob; si algún entorno ya lo
    // descomprimió por content-encoding, no hay magic bytes y se parsea tal cual.
    const text = bytes[0] === 0x1f && bytes[1] === 0x8b
      ? await new Response(
          new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
        ).text()
      : new TextDecoder().decode(bytes)
    return JSON.parse(text)
  }
  return httpGetJson(url, {}, signal)
}

// Nombre normalizado para casar canales de tv.json con el EPG: el epg_id
// (La.1.es) no coincide con los ids del EPG (La 1 HD) — hay que cruzar por
// nombre/display_name normalizado (minúsculas, sin acentos ni tags de
// calidad HD/SD/TV/720/1080).
const normEpgKey = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  // Primero el sufijo de país (.es/.tv…): si se convierten antes los puntos
  // internos a espacios, ya no queda ningún ".es" que reconocer y La.1.es
  // normalizaba a "la 1 es" en vez de "la 1".
  .replace(/\.(es|fr|it|de|pt|mx|ar|co|cl|pe|ve|us|uk|br|int|tv)$/i, '')
  .replace(/([a-z0-9])\.(?=[a-z0-9])/gi, '$1 ')   // La.1 → La 1
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  .replace(/(\s+(hd|sd|fhd|uhd|tv|720|1080|h265|hevc|plus))+\s*$/i, '')
  .trim()

// Algunos canales usan el nombre corto comercial en tv.json y el nombre
// editorial largo en el EPG.
const EPG_NAME_ALIASES = {
  [normEpgKey('FDF')]: normEpgKey('Factoría de Ficción'),
  [normEpgKey('mtmad 24h')]: normEpgKey('Infinity mtmad'),
}

// nombre normalizado → [programmes]. Se casa por id, name y display_names.
async function getEpgMap(signal) {
  if (epgCache.map && Date.now() - epgCache.ts < EPG_TTL) return epgCache.map
  if (_epgPromise) return withAbortWait(_epgPromise, signal)
  _epgPromise = (async () => {
    try {
      const data = await fetchGzJson(EPG_JSON, null)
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
      return epgCache.map || map
    } catch (e) {
      logWarn('Teleonline EPG fetch failed', String(e?.message || e))
      // Como en canales: una guía vieja es mejor que dejar el catálogo sin
      // now/next por un fallo transitorio; solo se lanza si no había nada.
      if (epgCache.map && Object.keys(epgCache.map).length) return epgCache.map
      throw e
    }
  })().finally(() => { _epgPromise = null })
  return withAbortWait(_epgPromise, signal)
}

// Programación del canal: primero por su nombre, luego por epg_id.
function epgProgsOf(entry, epgMap) {
  if (!epgMap) return null
  const nameKey = normEpgKey(entry.raw.name)
  return epgMap[EPG_NAME_ALIASES[nameKey]]
    || epgMap[nameKey]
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

// Idioma aproximado por país del canal. streamMeta cubre las banderas más
// habituales, pero Teleonline trae muchas más (toda LatAm, Europa del este,
// África y Asia); sin mapa propio esas fuentes volvían a salir sin idioma.
const TELEONLINE_ISO_LANG = {
  ES: 'Esp', AD: 'Cat', DE: 'Ale', FR: 'Fra', IT: 'Ita', US: 'Eng', GB: 'Eng',
  PT: 'Por', BE: 'Dual', RO: 'Rum', PL: 'Pol', IE: 'Eng', MT: 'Eng', TR: 'Tur',
  ME: 'Mne', IS: 'Isl', SM: 'Ita', HR: 'Cro', AL: 'Alb', UA: 'Ucr',
  MX: 'Lat', CO: 'Lat', AR: 'Lat', PE: 'Lat', VE: 'Lat', GT: 'Lat', CL: 'Lat',
  EC: 'Lat', BO: 'Lat', CU: 'Lat', DO: 'Lat', HN: 'Lat', PY: 'Lat', NI: 'Lat',
  CR: 'Lat', TT: 'Eng', BR: 'Por',
  CN: 'Chi', QA: 'Ara', JP: 'Jap', KR: 'Cor', AE: 'Ara', PK: 'Urd', IN: 'Hin',
  IR: 'Per', SG: 'Eng', TW: 'Chi', PH: 'Eng', KH: 'Khm', HK: 'Chi', MO: 'Chi',
  MA: 'Ara', GH: 'Eng', NG: 'Eng', GQ: 'Esp', EH: 'Ara', SN: 'Fra',
}
const TELEONLINE_COUNTRY_NAME_LANG = { oman: 'Ara', estonia: 'Est' }
const flagIso = (country) => {
  const flag = String(country || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/u)?.[0]
  if (!flag) return ''
  return [...flag].map(r => String.fromCharCode(r.codePointAt(0) - 0x1F1E6 + 65)).join('')
}
const plainCountryKey = (country) => String(country || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z]+/g, '')
const langFor = (country, ch) => TELEONLINE_ISO_LANG[flagIso(country)]
  || langFromChannelLabel(country)
  || TELEONLINE_COUNTRY_NAME_LANG[plainCountryKey(country)]
  || langFromChannelLabel(ch?.name)
  || ''
const fetchableStream = (s) => s?.url && isFetchableUrl(s.url) ? s : null

// YouTube: /videos NO es una URL reproducible — el tipo de segmento debe
// terminar ahí o ir seguido de otro segmento/query. youtu.be/ID ya identifica
// un vídeo y no debe convertirse en youtu.be/ID/live.
const YT_PLAYABLE_PATH_RE = /\/(?:live|watch|shorts|video)(?:\/|\?|#|$)/i
const YOUTU_BE_VIDEO_RE = /^https?:\/\/(?:www\.)?youtu\.be\/[\w-]{6,}(?:[/?#]|$)/i
function normalizeYouTubeLiveUrl(url) {
  const u = String(url || '').trim()
  if (YT_PLAYABLE_PATH_RE.test(u) || YOUTU_BE_VIDEO_RE.test(u)) return u
  // Una pestaña de canal (/@canal/videos, /streams…) tampoco es el directo:
  // se recorta antes de apuntar al /live del canal.
  const base = u.replace(/\/(?:videos|streams|shorts|featured|playlists|community|channels|about)\/?$/i, '')
  return `${base.replace(/\/+$/, '')}/live`
}

const looksManifestUrl = (s) => typeof s === 'string'
  && /^(?:https?:)?\/\//.test(s.trim())
  && /\.(?:m3u8|mpd)/i.test(s.trim())

function deepFindManifest(value, depth = 0) {
  if (depth > 8 || value == null) return null
  if (typeof value === 'string') return looksManifestUrl(value) ? value.trim() : null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = deepFindManifest(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) {
      const hit = deepFindManifest(item, depth + 1)
      if (hit) return hit
    }
  }
  return null
}

function extractApiManifest(data) {
  // Ruta conocida de cdnapi.codev8.net/apicloud: contentMedias[0].media.m3u8.
  const medias = Array.isArray(data?.contentMedias) ? data.contentMedias : []
  const known = [
    ...medias.map(cm => cm?.media?.m3u8),
    ...medias.map(cm => cm?.media?.mpd),
    data?.media?.m3u8,
    data?.media?.mpd,
  ]
  return known.find(looksManifestUrl) || deepFindManifest(data)
}

function absoluteFetchableUrl(raw, base) {
  try {
    const abs = new URL(String(raw || '').trim(), base).toString()
    return isFetchableUrl(abs) ? abs : null
  } catch { return null }
}

// Algunas opciones geturl no apuntan a un player HTML sino a una API JSON
// con el manifest dentro (Televisión Canaria → cdnapi.codev8.net). Se extrae
// el primer m3u8/mpd; solo si no hay ninguno se emite el embed.
async function resolveGeturlManifest(url, signal) {
  try {
    const data = await withTimeout(
      httpGetJson(url, {}, signal),
      RESOLVE_TIMEOUT_MS,
      'teleonline geturl timeout'
    )
    const raw = extractApiManifest(data)
    return raw ? absoluteFetchableUrl(raw, url) : null
  } catch { return null }
}

// Opción del JSON → stream emitible. Devuelve null si es placeholder/inútil.
async function optionToStream(ch, opt, signal, country = '') {
  const url = String(opt?.url || '').trim()
  const fmt = String(opt?.format || '')
  const lang = langFor(country, ch)
  // "url":"1" es un placeholder; y cualquier URL no pública queda descartada
  // (SSRF a LAN/loopback) en vez de emitirse como stream/embed.
  if (!/^https?:\/\//i.test(url) || !isFetchableUrl(url)) return null
  if (fmt === 'm3u8' || fmt === 'hls' || /\.m3u8(\?|$)/.test(url)) {
    return fetchableStream({
      name: `${ch.name} (HLS)`,
      url,
      streamType: 'hls',
      quality: 'LIVE',
      lang,
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    })
  }
  if (fmt === 'youtube') {
    // El resolver exige URL de vídeo o /live: un @handle o channel/UC…
    // pelado se normaliza a su /live (el directo del canal).
    const ytUrl = normalizeYouTubeLiveUrl(url)
    try {
      const resolved = await withTimeout(
        resolveYouTubeStream(ytUrl),
        RESOLVE_TIMEOUT_MS,
        'teleonline youtube timeout'
      )
      if (resolved?.url && isFetchableUrl(resolved.url)) {
        return {
          ...resolved,
          name: `${ch.name} (YouTube)`,
          quality: resolved.quality || 'LIVE',
          lang,
          pluginName: 'Teleonline',
          pluginId: 'teleonline',
        }
      }
    } catch { /* cae al embed */ }
    if (signal?.aborted) return null
    return fetchableStream({
      name: `${ch.name} (YouTube)`,
      url: ytUrl,
      streamType: 'embed',
      referer: HOST,
      quality: 'LIVE',
      lang,
      server: 'youtube',
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    })
  }
  // stream/iframe/geturl: players web de terceros → embed, salvo endpoints
  // que realmente son APIs JSON con un manifest directo dentro. No solo
  // geturl: algún format=stream apunta a un .json (Dailymotion/Bolivia TV).
  if (fmt === 'stream' || fmt === 'iframe' || fmt === 'geturl') {
    const isJsonEndpoint = (() => {
      try { return new URL(url).pathname.toLowerCase().endsWith('.json') } catch { return /\.json(?:[?#]|$)/i.test(url) }
    })()
    if (fmt === 'geturl' || isJsonEndpoint) {
      const direct = await resolveGeturlManifest(url, signal)
      if (direct && !signal?.aborted) {
        const type = /\.mpd(?:[?#]|$)/i.test(direct) ? 'dash' : 'hls'
        return {
          name: `${ch.name} (${type === 'dash' ? 'DASH' : 'HLS'})`,
          url: direct,
          streamType: type,
          quality: 'LIVE',
          lang,
          pluginName: 'Teleonline',
          pluginId: 'teleonline',
        }
      }
    }
    return fetchableStream({
      name: `${ch.name} (${fmt})`,
      url,
      streamType: 'embed',
      referer: HOST,
      quality: 'LIVE',
      lang,
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    })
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
const SITE_STREAMS_CACHE_MAX = 256
function rememberSiteStreams(cacheKey, value) {
  if (!siteStreamsCache.has(cacheKey) && siteStreamsCache.size >= SITE_STREAMS_CACHE_MAX) {
    // Map conserva orden de inserción: se evicta la entrada más vieja y la
    // caché no crece sin límite al recorrer catálogos internacionales.
    siteStreamsCache.delete(siteStreamsCache.keys().next().value)
  }
  siteStreamsCache.set(cacheKey, value)
}

function decodeXortArray(arr, key) {
  return arr.map(n => String.fromCharCode(n ^ key)).join('')
}

const decodeHtmlUrlEntities = (u) => String(u || '')
  .replace(/&#0*38;/gi, '&')
  .replace(/&amp;/gi, '&')

const isHttp404 = (e) => e?.httpStatus === 404 || /^HTTP 404\b/.test(String(e?.message || ''))

// /canal/be-mad/ es 404 pero /canal/bemad/ existe; mtmad-24h además vive en
// /canal/mtmad/. Antes de rendirse se prueban esas variantes del slug.
async function fetchSiteChannelHtml(slug, signal) {
  const variants = [...new Set([
    slug,
    slug.replace(/-/g, ''),
    slug.replace(/-?24h$/i, ''),
  ].filter(Boolean))]
  let lastErr = null
  for (const candidate of variants) {
    try {
      return await httpGetText(`${HOST}/canal/${candidate}/`, {}, signal)
    } catch (e) {
      lastErr = e
      if (!isHttp404(e)) throw e
    }
  }
  throw lastErr || new Error('HTTP 404')
}

async function resolveSiteEmissions(ch, signal, country = '') {
  const slug = slugify(ch.name)
  // El slug no es único globalmente ("Mega", "Canal 13"): emissions y
  // ClearKeys son por país+canal.
  const cacheKey = `${slugify(country) || 'sin-pais'}:${slug}`
  const hit = siteStreamsCache.get(cacheKey)
  if (hit) {
    const ttl = hit.out ? CHANNELS_TTL : SITE_FAIL_TTL
    if (Date.now() - hit.ts < ttl) return hit.out
  }
  let html = null
  try {
    html = await fetchSiteChannelHtml(slug, signal)
  } catch { /* html null → cache corta de fallo */ }
  if (!html || signal?.aborted) {
    if (!signal?.aborted) rememberSiteStreams(cacheKey, { out: null, ts: Date.now() })
    return null
  }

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
      out = {
        emissions: emissions
          .map(decodeHtmlUrlEntities)
          .filter(u => /^https?:\/\//i.test(u) && isFetchableUrl(u)),
        keys,
      }
    } catch { /* parse roto → iframe fallback */ }
  }
  if (!out?.emissions?.length) {
    const fr = html.match(/<iframe[^>]+(?:data-src|src)="(https?:[^"]+)"/)
    const iframeUrl = fr ? decodeHtmlUrlEntities(fr[1]) : ''
    if (iframeUrl && isFetchableUrl(iframeUrl)) {
      out = { emissions: [iframeUrl], keys: null }
    }
  }
  // Un parseo sin ninguna URL válida cuenta como fallo (TTL corto), no como
  // resultado cacheable durante media hora.
  const finalOut = out?.emissions?.length ? out : null
  rememberSiteStreams(cacheKey, { out: finalOut, ts: Date.now() })
  return finalOut
}

async function emissionToStream(ch, url, keys, signal, country = '') {
  if (!/^https?:\/\//i.test(url) || !isFetchableUrl(url)) return null
  const lang = langFor(country, ch)
  if (/\.mpd(\?|$)/i.test(url)) {
    // Los MPD de tvup rechazan referer de teleonline (403) — sin headers.
    return {
      name: `${ch.name} (DASH)`,
      url,
      streamType: 'dash',
      quality: 'LIVE',
      lang,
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
      lang,
      pluginName: 'Teleonline',
      pluginId: 'teleonline',
    }
  }
  const ytEmb = url.match(/youtube\.com\/embed\/([\w-]{6,})/)
  if (ytEmb) {
    const ytUrl = `https://www.youtube.com/watch?v=${ytEmb[1]}`
    try {
      const resolved = await withTimeout(
        resolveYouTubeStream(ytUrl),
        RESOLVE_TIMEOUT_MS,
        'teleonline youtube timeout'
      )
      if (resolved?.url && isFetchableUrl(resolved.url)) {
        return { ...resolved, name: `${ch.name} (YouTube)`, quality: resolved.quality || 'LIVE', lang, pluginName: 'Teleonline', pluginId: 'teleonline' }
      }
    } catch { /* cae al embed */ }
    if (signal?.aborted) return null
    return { name: `${ch.name} (YouTube)`, url: ytUrl, streamType: 'embed', referer: HOST, quality: 'LIVE', lang, server: 'youtube', pluginName: 'Teleonline', pluginId: 'teleonline' }
  }
  if (signal?.aborted) return null
  return {
    name: `${ch.name} (embed)`,
    url,
    streamType: 'embed',
    referer: HOST,
    quality: 'LIVE',
    lang,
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
    if (!s?.url || !isFetchableUrl(s.url)) return null
    return {
      name: `${name} (HLS)`,
      url: s.url,
      streamType: s.streamType || 'hls',
      quality: 'LIVE',
      lang: langFor('🇪🇸 España', ch),
      headers: s.headers,
      // Misma ruta que usó la resolución TDT: directa solo cuando el
      // usuario va sin WARP; por el túnel cuando el plano WARP está armado.
      // Mezclar ambas rompe los tokens IP-bound con HTTP 492/403.
      ...(usesDirectNetwork() ? { direct: true, bypassVpn: true } : {}),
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
        let hasDirectJsonHls = false
        for (const opt of entry.raw.options || []) {
          if (signal?.aborted) break
          const s = await optionToStream(entry.raw, opt, signal, entry.country)
          if (s) {
            streams.push(s)
            const fmt = String(opt?.format || '')
            const optUrl = String(opt?.url || '')
            if ((fmt === 'm3u8' || fmt === 'hls' || /\.m3u8(\?|$)/.test(optUrl))
              && s.streamType === 'hls') hasDirectJsonHls = true
          }
          // El primer playable basta si es m3u8 (las siguientes opciones son
          // mirrors del mismo canal); para youtube/embed seguimos para
          // tener una alternativa directa si la hay.
          if (s && s.streamType === 'hls' && streams.length >= 3) break
        }
        // Respaldo 1: sin options[] → la ficha del sitio lleva las emisiones
        // (XOR) o un iframe del player oficial.
        if (!streams.length) {
          const site = await withTimeout(
            resolveSiteEmissions(entry.raw, signal, entry.country),
            RESOLVE_TIMEOUT_MS,
            'teleonline site emissions timeout'
          ).catch(() => null)
          for (const u of site?.emissions || []) {
            if (signal?.aborted) break
            const s = await emissionToStream(entry.raw, u, site.keys, signal, entry.country)
            if (s) streams.push(s)
          }
        }
        // Respaldo 2: embed de la web oficial.
        const webUrl = String(entry.raw.web || '')
        if (!streams.length && /^https?:\/\//i.test(webUrl) && isFetchableUrl(webUrl)) {
          streams.push({
            name: entry.raw.name,
            url: webUrl,
            streamType: 'embed',
            referer: HOST,
            quality: 'LIVE',
            lang: langFor(entry.country, entry.raw),
            pluginName: 'Teleonline',
            pluginId: 'teleonline',
          })
        }
        // El stream tvup (DASH+clearkey cbcs) no reproduce en Android y los
        // canales autonómicos/temáticos sin options caían al embed oficial aun
        // teniendo fuente nativa exacta en TDTChannels. Para España se antepone
        // siempre esa fuente salvo que la propia option del JSON ya fuese HLS.
        if (entry.country === '🇪🇸 España' && !hasDirectJsonHls) {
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
          // 'teleonline-' pelado dejaba raw='' y endsWith('') casaba TODA la
          // lista; una id vacía no representa a ningún canal.
          entries = raw
            ? entries.filter(e => e.id === channelId || e.id.endsWith(raw))
            : []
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
