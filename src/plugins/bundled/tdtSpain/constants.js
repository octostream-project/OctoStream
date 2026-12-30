// Shared constants and helpers for the TDT Spain bundled plugin.

import { isFetchableUrl } from '../../netguard.js'

export const CHANNELS_URL = 'https://www.tdtspain.com/canales/canalesv4.json'
export const EPG_URL = 'https://www.tdtspain.com/epg/TV.json.gz'
export const U7D_URL = 'https://www.tdtspain.com/u7d/u7dv1.json'
export const RADIO_CHANNELS_URL = 'https://www.tdtspain.com/radio/canalesv1.json'
export const RADIO_EPG_URL = 'https://www.tdtspain.com/epg/Radio.json.gz'
export const TDTCHANNELS_M3U = 'https://www.tdtchannels.com/lists/tv.m3u8'

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'

export const CACHE_KEY = 'octostream_tdspain_cache'
export const CACHE_TTL_MS = 60 * 60 * 1000 // 1 hour

export const RTVE_HLS_FALLBACK = {
  'La1.TV': 'https://rtvelivestream.rtve.es/rtvesec/la1/la1_main_dvr.m3u8',
  'La2.TV': 'https://rtvelivestream.rtve.es/rtvesec/la2/la2_main_dvr.m3u8',
  '24Horas.TV': 'https://rtvelivestream.rtve.es/rtvesec/24h/24h_main_dvr.m3u8',
  'Clan.TV': 'https://rtvelivestream.rtve.es/rtvesec/clan/clan_main_dvr.m3u8',
  'TDP.TV': 'https://rtvelivestream.rtve.es/rtvesec/tdp/tdp_main.m3u8',
  'TVE_INTER.TV': 'https://rtvelivestream.rtve.es/rtvesec/int/tvei_eu_main_dvr.m3u8',
  'TVE_STAR.TV': 'https://rtvelivestream.rtve.es/rtvesec/int/star_main_dvr.m3u8',
}

// Stream types we can resolve. Channels with types not in this set are filtered out.
// youtube → extractor nativo (NewPipe Android / yt-dlp Electron); stream2 →
// aurora.enhanced.live (token JWT + playback); stream14 → Mediastream GraphQL
// (getPlayerLive → accessToken → playlist mdstrm).
export const RESOLVABLE_TYPES = new Set([
  '', 'hls', 'stream1', 'stream10', 'stream11', 'stream12', 'stream14', 'stream2',
  'geturl', 'posturl', 'youtube',
])

export function normKey(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '').replace(/[^\w.-]/g, '')
}

// URL para logs: origin+path únicamente — las URLs de stream/U7D llevan
// tokens firmados (sid, auth_token) en la query que no deben caer en el
// log de logcat.
export function safeUrlLog(url) {
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch { return '(url no parseable)' }
}

export function tlog(...args) {
  const msg = args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
  console.log(msg)
  if (typeof window !== 'undefined' && window.octostream?.log) {
    window.octostream.log(msg)
  }
}

export function twarn(...args) {
  const msg = args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
  console.warn(msg)
  if (typeof window !== 'undefined' && window.octostream?.log) {
    window.octostream.log('WARN: ' + msg)
  }
}

export function proxied(url) {
  // Gate netguard: las URLs vienen de JSON remoto — sin él una URL a la
  // LAN (192.168.x, 10.x, localhost, decimal) saldría por /proxy → SSRF.
  if (
    typeof window !== 'undefined' &&
    window.octostream?.proxyUrl &&
    isFetchableUrl(url)
  ) {
    if (/mediaset|dai\.google\.com|doubleclick\.net/i.test(url)) return url
    const isHls = /\.m3u8/i.test(url) || /\.ts(\?|$)/i.test(url)
    const isDash = /\.mpd(?:\?|$)/i.test(url)
    const isGz = /\.gz$/i.test(url)
    // APIs JSON de resolución que devuelven manifests/tokens (Atresplayer,
    // stream2/Enhanced y Mediastream). En web/Electron necesitan el mismo
    // salto anti-CORS que las playlists; no es un proxy genérico para
    // cualquier .json remoto.
    let resolverApi = false
    try {
      resolverApi = /(?:^|\.)(api\.atresplayer\.com|enhanced\.live|mediastream\.co)$/i
        .test(new URL(url).hostname)
    } catch { /* isFetchableUrl ya validó la URL */ }
    if (isHls || isDash || isGz || resolverApi) {
      return window.octostream.proxyUrl + encodeURIComponent(url)
    }
  }
  return url
}

// Deshace la reescritura del proxy local: una playlist servida por /proxy
// devuelve sus URLs internas como /proxy?token=…&url=<enc>. Esas URLs solo
// valen en la sesión que las generó (el token rota por arranque); si se
// guardan en caché, la siguiente ejecución devuelve 403/400 y la TV muere.
// Hay que desenvolver antes de persistir o reproducir.
export function unproxied(url) {
  const u = String(url || '')
  const prefix = typeof window !== 'undefined' ? window.octostream?.proxyUrl : ''
  if (!prefix) return u
  try {
    // Solo desenvolver URLs de NUESTRO proxy local. El token rota en cada
    // arranque (por eso no se compara el prefijo completo), pero origin+path
    // sí deben coincidir — antes cualquier host ajeno con /proxy?url= podía
    // hacer que decodificáramos una URL LAN y la devolviéramos como stream.
    const base = new URL(prefix)
    const wrapped = new URL(u)
    if (wrapped.origin !== base.origin || wrapped.pathname !== base.pathname) return u
    const inner = wrapped.searchParams.get('url')
    if (!inner) return u
    return isFetchableUrl(inner) ? inner : u
  } catch { return u }
}
