// Extractor de YouTube para desktop — equivalente a NewPipeExtractor en
// Android. Lanza el binario yt-dlp empaquetado (extraResources) y da la
// misma superficie que el plugin Capacitor Youtube: resolve/search/
// searchMore/suggest/getChannel/getChannelInfo.
const { spawn } = require('child_process')
const https = require('https')

let ytdlpResolver = null
let proxyAgentFor = null // (url) => agent | undefined — lo inyecta main.cjs
let proxyUrlFor = null // () => Promise<string> — HTTP CONNECT activo de Aether

function init({ resolver, agentFor, proxyUrl }) {
  ytdlpResolver = resolver
  proxyAgentFor = agentFor
  proxyUrlFor = proxyUrl
}

function ytdlpPath() {
  const exe = ytdlpResolver()
  if (!exe) throw new Error('yt-dlp no encontrado (build/ytdlp o resources)')
  return exe
}

async function runYtDlp(args, timeoutMs = 90000) {
  if (!proxyUrlFor) throw new Error('Proxy WARP de YouTube no configurado')
  const proxyUrl = await proxyUrlFor()
  return new Promise((resolve, reject) => {
    // Resolver y reproducir con el mismo egress: las URLs de googlevideo
    // pueden quedar ligadas a la IP que las obtuvo.
    const proc = spawn(ytdlpPath(), ['--proxy', proxyUrl, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch { /* ya muerto */ }
      reject(new Error(`yt-dlp timeout (${timeoutMs / 1000}s)`))
    }, timeoutMs)
    proc.stdout.on('data', c => { out += c.toString(); if (out.length > 24e6) proc.kill('SIGKILL') })
    proc.stderr.on('data', c => { err += c.toString(); if (err.length > 8192) err = err.slice(-8192) })
    proc.on('error', (e) => { clearTimeout(timer); reject(e) })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(err.trim().split('\n').slice(-3).join(' ') || `yt-dlp exit ${code}`))
    })
  })
}

async function runJson(args, timeoutMs) {
  const out = await runYtDlp(args, timeoutMs)
  return JSON.parse(out)
}

// Los args llegan del renderer por IPC sin shell, pero yt-dlp interpreta
// cualquier argumento con '-' inicial como opción propia (--exec=… → RCE).
// Las URLs que le pasamos deben ser http(s) explícitas.
function safeUrlArg(u) {
  const s = String(u || '')
  if (!/^https?:\/\//i.test(s)) throw new Error('URL inválida')
  return s
}

// ─── Mapeo a las definiciones del plugin ────────────────────────────────────

function bestThumb(thumbnails, videoId) {
  const t = (thumbnails || []).filter(x => x?.url).sort((a, b) => (b.width || 0) - (a.width || 0))[0]
  return t?.url || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '')
}

function mapItem(e) {
  if (!e) return null
  const id = e.id || (e.url || '').match(/v=([a-zA-Z0-9_-]+)/)?.[1] || ''
  return {
    name: e.title || '',
    url: id ? `https://www.youtube.com/watch?v=${id}` : (e.url || ''),
    uploader: e.channel || e.uploader || '',
    uploaderUrl: e.channel_url || e.uploader_url || '',
    uploaderAvatarUrl: '',
    duration: e.duration || 0,
    views: e.view_count || 0,
    thumbnailUrl: bestThumb(e.thumbnails, id),
    isLive: e.live_status === 'is_live',
  }
}

async function resolve({ url }) {
  const d = await runJson(['-j', '--no-playlist', '--no-warnings', safeUrlArg(url)], 90000)
  // Progresivos (audio+vídeo juntos) — el <video>/mpv los reproducen directo.
  const qualityOf = f => (f.height ? `${f.height}p` : (f.format_note || ''))
  const mapVideo = f => ({
    url: f.url,
    mimeType: f.ext === 'mp4' ? 'video/mp4' : `video/${f.ext || 'mp4'}`,
    quality: qualityOf(f),
    format: f.ext === 'webm' ? 'webm' : (f.ext === 'm3u8' ? 'm3u8' : 'mp4'),
  })
  const progressive = (d.formats || [])
    .filter(f => f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && /^https?$/.test(f.protocol || ''))
    .map(mapVideo)
  // Video-only mp4 (adaptativo): YouTube ya casi nunca sirve progresivos a
  // yt-dlp; las descargas de escritorio los emparejan con audioStreams[] y
  // ffmpeg los muxea sin recodificar (paridad MediaMuxer de Android). Se
  // marcan videoOnly para que la reproducción directa NUNCA los elija mudos.
  const videoOnly = (d.formats || [])
    .filter(f => f.url && f.ext === 'mp4' && f.vcodec && f.vcodec !== 'none'
      && (!f.acodec || f.acodec === 'none') && /^https?$/.test(f.protocol || ''))
    .map(f => ({ ...mapVideo(f), quality: f.height ? `${f.height}p` : qualityOf(f), videoOnly: true }))
  const streams = [...progressive, ...videoOnly]
    .sort((a, b) => (parseInt(String(b.quality || '').match(/\d{3,4}/)?.[0] || '0', 10)
      - parseInt(String(a.quality || '').match(/\d{3,4}/)?.[0] || '0', 10)))
  // Manifest HLS master (hls_variant): lista variantes A+V+subs — mpv/hls.js
  // lo reproducen adaptativo. OJO: el primer formato m3u8 puede ser SOLO
  // AUDIO (itag 233/234) — hay que preferir el manifest de un formato con
  // vídeo; si no, VOD actual sonaría sin imagen.
  // Y manifest_url sin comprobar protocolo puede ser un MPD DASH — mpv no
  // reproduce MPDs de forma fiable: HLS solo de manifiestos m3u8.
  const isHls = f => /m3u8/i.test(f?.manifest_url || '') || /m3u8/i.test(f?.protocol || '')
  const isDash = f => /\.mpd/i.test(f?.manifest_url || '') || /dash/i.test(f?.protocol || '')
  const master = (d.formats || []).find(f => f.vcodec && f.vcodec !== 'none' && f.manifest_url && isHls(f))?.manifest_url
    || (d.formats || []).find(f => f.manifest_url && isHls(f))?.manifest_url || ''
  const m3u8 = (d.formats || []).find(f => f.url && f.vcodec && f.vcodec !== 'none' && /m3u8/.test(f.protocol || ''))
    || (d.formats || []).find(f => f.url && /m3u8/.test(f.protocol || ''))
  const hlsUrl = (d.is_live || progressive.length === 0) ? (master || m3u8?.url || d.url || '') : ''
  // Manifest DASH por separado — misma paridad que Android (selector de
  // calidad real en VOD adaptativo).
  const dashUrl = (d.formats || []).find(f => f.vcodec && f.vcodec !== 'none' && f.manifest_url && isDash(f))?.manifest_url
    || (d.formats || []).find(f => f.manifest_url && isDash(f))?.manifest_url || ''
  const subtitles = []
  for (const [lang, tracks] of Object.entries(d.subtitles || {})) {
    const vtt = (tracks || []).find(t => t.ext === 'vtt' && t.url) || (tracks || []).find(t => t.url)
    if (vtt) subtitles.push({ url: vtt.url, language: lang, name: lang.toUpperCase(), autoGenerated: false, mimeType: `text/${vtt.ext}` })
  }
  for (const [lang, tracks] of Object.entries(d.automatic_captions || {})) {
    const vtt = (tracks || []).find(t => t.ext === 'vtt' && t.url)
    if (vtt) subtitles.push({ url: vtt.url, language: lang, name: `${lang.toUpperCase()} (auto)`, autoGenerated: true, mimeType: 'text/vtt' })
  }
  // Solo audio (descarga "solo audio") — misma superficie que el plugin
  // Android (audioStreams[] con bitrate para elegir el mejor).
  const audioStreams = (d.formats || [])
    .filter(f => f.url && (!f.vcodec || f.vcodec === 'none') && f.acodec && f.acodec !== 'none' && /^https?$/.test(f.protocol || ''))
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))
    .map(f => ({
      url: f.url,
      mimeType: f.ext === 'm4a' ? 'audio/mp4' : `audio/${f.ext || 'webm'}`,
      bitrate: Math.round(f.abr || f.tbr || 0),
      format: f.ext || 'webm',
    }))
  return { title: d.title || '', streams, audioStreams, hlsUrl, dashUrl, subtitles, isLive: d.is_live === true }
}

const PAGE_SIZE = 20

function validQuery(query) {
  if (typeof query !== 'string' || !query.trim()) throw new Error('query inválida')
  return query.trim()
}

async function search({ query }) {
  const q = validQuery(query)
  const d = await runJson([`ytsearch${PAGE_SIZE}:${q}`, '--flat-playlist', '-J', '--no-warnings'], 60000)
  const items = (d.entries || []).map(mapItem).filter(Boolean)
  const hasNext = items.length >= PAGE_SIZE
  // offset = índice del ÚLTIMO item (searchMore hace start=offset+1);
  // items.length sin el -1 saltaba un resultado por página. Y null cuando
  // no hay más — el renderer usa nextPage para el botón "Cargar más".
  return { items, hasNextPage: hasNext, nextPage: hasNext ? { offset: items.length - 1 } : null }
}

async function searchMore({ query, nextPage }) {
  const q = validQuery(query)
  // offset viene del renderer (JSON arbitrario): entero seguro y acotado —
  // un string concatena ('5'+1='51'), un número enorme pagina masivamente.
  const offset = Number.isSafeInteger(nextPage?.offset) && nextPage.offset >= 0 && nextPage.offset < 10000
    ? nextPage.offset : null
  if (offset === null) throw new Error('nextPage inválido')
  const start = offset + 1
  const end = start + PAGE_SIZE - 1
  // ytsearchN: debe pedir al menos `end` resultados para que el slice exista.
  const d = await runJson([`ytsearch${end}:${q}`, '--flat-playlist', '-J', '--no-warnings', '--playlist-start', String(start), '--playlist-end', String(end)], 60000)
  const items = (d.entries || []).map(mapItem).filter(Boolean)
  const hasNext = items.length >= PAGE_SIZE
  return { items, hasNextPage: hasNext, nextPage: hasNext ? { offset: start + items.length - 1 } : null }
}

// Sugerencias: igual que búsqueda y reproducción, usa el proxy activo.
async function suggest({ query }) {
  const target = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(validQuery(query))}`
  if (!proxyUrlFor) throw new Error('Proxy WARP de YouTube no configurado')
  await proxyUrlFor()
  return new Promise((resolve, reject) => {
    const agent = proxyAgentFor ? proxyAgentFor(target) : undefined
    const req = https.get(target, { agent, timeout: 15000 }, (res) => {
      let body = ''
      res.on('data', c => {
        body += c
        // Cap 256KB: un JSON de sugerencias son unos KB; sin tope un
        // endpoint hostil agota la memoria del proceso main.
        if (body.length > 256 * 1024) req.destroy(new Error('suggest body demasiado grande'))
      })
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error(`suggest HTTP ${res.statusCode}`)); return }
        try {
          const parsed = JSON.parse(body)
          resolve({ suggestions: Array.isArray(parsed?.[1]) ? parsed[1] : [] })
        } catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('suggest timeout')))
    req.on('error', reject)
  })
}

// channelId del contrato (@handle / UCxxxx / custom) → URL, igual que
// YoutubePlugin.java. Sin esto un caller que pase solo channelId rompía en
// desktop.
function channelUrlFrom({ url, channelId }) {
  if (url) return safeUrlArg(url)
  const id = String(channelId || '')
  if (id.startsWith('@')) return `https://www.youtube.com/${encodeURIComponent(id)}`
  if (id.startsWith('UC')) return `https://www.youtube.com/channel/${encodeURIComponent(id)}`
  if (id) return `https://www.youtube.com/c/${encodeURIComponent(id)}`
  throw new Error('channelId or url is required')
}

async function getChannel({ url, channelId }) {
  let chUrl = channelUrlFrom({ url, channelId })
  if (!/\/(videos|streams|shorts)\b/.test(chUrl)) chUrl = chUrl.replace(/\/+$/, '') + '/videos'
  const d = await runJson([chUrl, '--flat-playlist', '-J', '--no-warnings', '--playlist-end', '30'], 90000)
  const items = (d.entries || []).map(mapItem).filter(Boolean)
  return {
    name: d.channel || d.uploader || '',
    url: d.channel_url || d.uploader_url || chUrl,
    description: d.description || '',
    subscriberCount: d.channel_follower_count || 0,
    avatarUrl: bestThumb(d.thumbnails, ''),
    bannerUrl: '',
    items,
  }
}

async function getChannelInfo({ url, channelId }) {
  let chUrl = channelUrlFrom({ url, channelId })
  if (!/\/(videos|streams|shorts)\b/.test(chUrl)) chUrl = chUrl.replace(/\/+$/, '') + '/videos'
  const d = await runJson([chUrl, '--flat-playlist', '-J', '--no-warnings', '--playlist-end', '1'], 60000)
  return {
    name: d.channel || d.uploader || '',
    url: d.channel_url || d.uploader_url || chUrl,
    subscriberCount: d.channel_follower_count || 0,
    avatarUrl: bestThumb(d.thumbnails, ''),
  }
}

module.exports = { init, resolve, search, searchMore, suggest, getChannel, getChannelInfo }
