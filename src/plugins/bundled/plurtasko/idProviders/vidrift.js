// 7Movies / VidRift — embed.vidrift.net, backend del agregador 7movies.ac.
// Port del plugin Nuvio "7Movies" (el contenido "latino" de 7movies vive en
// los dubs que vidrift expone por proveedor).
//
// Flujo:
//   GET /api/boot/{movie/{id}|tv/{id}/{s}/{e}}?shell=1  (x-embed-parent)
//     → meta.bigbangUrl (master), meta.vexonUrl, meta.orionStreams[] (dubs ES),
//       meta.playbackToken
//   GET /api/source/{path}?token=&provider=&parent=7movies.ac
//     → streams[] por servidor cuando BigBang no trae audio español.
// El master HLS se lee para detectar pistas de audio ES (LANGUAGE=esp/spa).
//
// Emite streams hls/mp4 directos — sin WebView.

import { httpGetJson, httpGetText } from '../../../../utils/httpClient.js'
import { normalizeLang } from '../meta.js'

const EMBED = 'https://embed.vidrift.net'
const PARENT = 'https://7movies.ac'
const PLAYER_REF = `${EMBED}/`
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const BOOT_HEADERS = {
  Accept: 'application/json',
  'x-embed-parent': PARENT,
  Origin: PARENT,
  Referer: `${PARENT}/`,
}
const SOURCE_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'x-embed-parent': PARENT,
  Origin: EMBED,
  Referer: PLAYER_REF,
}
const PLAY_HEADERS = { Origin: EMBED, Referer: PLAYER_REF }

// Proveedores que se consultan cuando BigBang no trae español.
// "vela" cae a "titan" server-side — no se pide.
const PROVIDERS = ['orion', 'titan', 'atlas', 'lyra', 'selfhost', 'evion', 'vexon']

const sourcePath = (mediaType, tmdbId, season, episode) =>
  mediaType === 'tv' ? `tv/${tmdbId}/${parseInt(season, 10)}/${parseInt(episode, 10)}` : `movie/${tmdbId}`

const absolutize = (u) => (u && u.startsWith('/') ? EMBED + u : u)

function qualityFromDimensions(w, h) {
  if (!w && !h) return 'HD'
  if (w >= 3000 || h >= 2000) return '4K'
  if (w >= 1800 || h >= 1000) return '1080p'
  if (w >= 1200 || h >= 700) return '720p'
  if (w >= 800 || h >= 400) return '480p'
  return `${h || w}p`
}

function qualityFromRes(res) {
  const n = parseInt(res, 10)
  if (!n) return ''
  return qualityFromDimensions(n >= 1000 ? 0 : n, n >= 1000 ? n : 0)
}

function qualityFromRungs(rungs) {
  if (!Array.isArray(rungs) || !rungs.length) return ''
  let w = 0, h = 0
  for (const r of rungs) {
    w = Math.max(w, parseInt(r?.width, 10) || 0)
    h = Math.max(h, parseInt(r?.height, 10) || 0)
  }
  return qualityFromDimensions(w, h)
}

const providerLabel = (id) => {
  const k = String(id || '').toLowerCase()
  const map = { bigbang: 'BigBang', orion: 'Orion', vexon: 'Vexon', evion: 'Evion', titan: 'Titan', atlas: 'Atlas', lyra: 'Lyra', selfhost: 'Direct', vela: 'Vela', prime: 'Prime', turbo: 'Turbo', cine: 'Cine', comet: 'Comet' }
  return map[k] || (k ? k[0].toUpperCase() + k.slice(1) : '')
}

const isSpanish = (lang) => /^(lat|esp)$|latin|espa|castell|spanish/i.test(String(lang || ''))
const canonicalLang = (lang) => {
  const n = normalizeLang(lang)
  return n === 'Lat' ? 'LAT' : n === 'Esp' ? 'ESP' : n
}
const displayLang = (lang) => (lang === 'LAT' ? 'Latino' : lang === 'ESP' ? 'Español' : lang === 'Eng' ? 'Original' : lang === 'Dual' ? 'Multi-audio' : lang === 'VOSE' ? 'VOSE' : '')

function detectLanguages(label) {
  const out = []
  const l = String(label || '')
  if (/latin|latino/i.test(l)) out.push('Latino')
  if (/castellano|español|spanish/i.test(l)) out.push('Español')
  if (/multi|dual/i.test(l)) out.push('Multi-audio')
  if (/original|english|\beng\b/i.test(l)) out.push('Original')
  if (/vose|subtitul/i.test(l) && !out.includes('Original')) out.push('VOSE')
  return out
}

const languageLabel = (langs) => (Array.isArray(langs) ? langs.join('/') : '')

// Lee el master HLS: calidad máxima + si hay pistas de audio ES.
function parseMaster(text) {
  const info = { quality: '', language: '', languages: [] }
  if (!text) return info
  let w = 0, h = 0
  for (const m of text.matchAll(/RESOLUTION=(\d+)x(\d+)/g)) {
    w = Math.max(w, +m[1]); h = Math.max(h, +m[2])
  }
  info.quality = qualityFromDimensions(w, h)
  for (const m of text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)) {
    const line = m[0]
    const lang = (line.match(/LANGUAGE="([^"]+)"/) || [])[1] || ''
    const name = (line.match(/NAME="([^"]+)"/) || [])[1] || ''
    if (/^es|spa|cast|lat/i.test(lang) || /espa|latin|castell/i.test(name)) {
      if (/latin/i.test(name + lang)) info.languages.push('Latino')
      else info.languages.push('Español')
    } else if (/^en|eng/i.test(lang) || /english|original/i.test(name)) {
      info.languages.push('Original')
    } else if (!info.languages.length) {
      // VidRift/BigBang sirve principalmente master de audio original sin
      // etiquetar; conservarlo como Original evita que caiga al fallback Lat.
      info.languages.push('Original')
    }
  }
  info.languages = [...new Set(info.languages)]
  info.language = info.languages[0] || ''
  return info
}

function toStream(item, fallbackProvider) {
  if (!item?.url) return null
  const providerId = String(item.provider || fallbackProvider || '').toLowerCase()
  const label = item.name || providerLabel(providerId)
  const languages = detectLanguages(label)
  const quality = qualityFromRungs(item.rungs) || qualityFromRes(item.res) || 'HD'
  const langText = languageLabel(languages)
  const s = {
    name: '7Movies',
    server: providerLabel(providerId),
    title: [quality, langText, providerLabel(providerId)].filter(Boolean).join(' · '),
    url: absolutize(item.url),
    quality,
  }
  if (languages.length) {
    const first = languages[0]
    s.lang = first === 'Latino' ? 'LAT' : first === 'Español' ? 'ESP' : first === 'Original' ? 'Eng' : first === 'Multi-audio' ? 'Dual' : 'VOSE'
  }
  if (/\.m3u8/i.test(s.url) || item.type === 'hls') s.streamType = 'hls'
  else if (/\.mp4/i.test(s.url)) s.streamType = 'mp4'
  else s.streamType = 'hls'
  if (s.url.includes('/api/orion/')) s.headers = PLAY_HEADERS
  return s
}

async function resolveProvider(mediaType, tmdbId, season, episode, token, provider, signal) {
  if (!token) return []
  const url = `${EMBED}/api/source/${sourcePath(mediaType, tmdbId, season, episode)}` +
    `?token=${encodeURIComponent(token)}&provider=${encodeURIComponent(provider)}` +
    `&parent=${encodeURIComponent('7movies.ac')}`
  const data = await httpGetJson(url, SOURCE_HEADERS, signal).catch(() => null)
  if (!Array.isArray(data?.streams)) return []
  return data.streams.map((it) => toStream(it, provider)).filter(Boolean)
}

const langScore = (l) => (l === 'LAT' ? 0 : l === 'ESP' ? 1 : l === 'Dual' ? 2 : l === 'Eng' ? 3 : l === 'VOSE' ? 4 : l ? 5 : 6)
const qScore = (q) => ({ '4K': 4, '1080p': 3, '720p': 2, '480p': 1 }[q] || 0)

function finish(streams) {
  const seen = new Set()
  const out = streams.filter((s) => s?.url && !seen.has(s.url) && seen.add(s.url))
  out.sort((a, b) => langScore(a.lang) - langScore(b.lang) || qScore(b.quality) - qScore(a.quality))
  return out
}

export async function vidriftStreams({ tmdbId, mediaType, season, episode, signal }) {
  if (!tmdbId || (mediaType !== 'movie' && mediaType !== 'tv')) return []
  if (mediaType === 'tv' && (!season || !episode)) return []
  try {
    const boot = await httpGetJson(
      `${EMBED}/api/boot/${sourcePath(mediaType, tmdbId, season, episode)}?shell=1`,
      BOOT_HEADERS, signal,
    ).catch(() => null)
    const meta = boot?.meta
    if (!meta) return []

    const streams = []
    const bootLang = canonicalLang(meta.lang)
    const bootLangLabel = displayLang(bootLang)

    // 1) BigBang (master incrustado en boot)
    let bigbang = null
    if (meta.bigbangUrl) {
      bigbang = { name: '7Movies', server: 'BigBang', title: [bootLangLabel, 'BigBang'].filter(Boolean).join(' · '), url: meta.bigbangUrl, quality: 'HD', streamType: 'hls' }
      if (bootLang) bigbang.lang = bootLang
      streams.push(bigbang)
    }
    // 2) Vexon
    let vexon = null
    if (meta.vexonUrl) {
      vexon = { name: '7Movies', server: 'Vexon', title: [bootLangLabel, 'Vexon'].filter(Boolean).join(' · '), url: meta.vexonUrl, quality: 'HD', streamType: 'hls' }
      if (bootLang) vexon.lang = bootLang
      streams.push(vexon)
    }
    // 3) Orion dubs incrustados (suelen traer "Latin American Spanish")
    if (Array.isArray(meta.orionStreams)) {
      for (const it of meta.orionStreams) {
        const s = toStream(it, 'orion')
        if (s) streams.push(s)
      }
    }

    // Refinar los masters: calidad real + pistas de audio ES
    const refine = async (s, providerName) => {
      const text = await httpGetText(s.url, { 'User-Agent': UA }, signal).catch(() => '')
      const info = parseMaster(text)
      if (info.quality) s.quality = info.quality
      if (info.languages.includes('Latino')) s.lang = 'LAT'
      else if (info.languages.includes('Español')) s.lang = 'ESP'
      else if (info.languages.includes('Original')) s.lang = 'Eng'
      const langText = info.languages.length ? languageLabel(info.languages) : displayLang(s.lang)
      s.title = [s.quality, langText, providerName].filter(Boolean).join(' · ')
    }
    await Promise.all([
      bigbang && refine(bigbang, 'BigBang'),
      vexon && refine(vexon, 'Vexon'),
    ].filter(Boolean))

    // 4) Sin español: pedir otros servidores uno a uno hasta encontrar dub ES
    if (!streams.some((s) => isSpanish(s.lang))) {
      const token = meta.playbackToken || ''
      for (const provider of PROVIDERS) {
        if (signal?.aborted) break
        const list = await resolveProvider(mediaType, tmdbId, season, episode, token, provider, signal)
        streams.push(...list)
        if (streams.some((s) => isSpanish(s.lang))) break
      }
    }

    return finish(streams)
  } catch (e) {
    console.log(`[7Movies] ${e.message}`)
    return []
  }
}
