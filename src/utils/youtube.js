import { isAndroidNative, isElectron } from './platform.js'
import { withTimeout } from './timeout.js'

let youtubePlugin = null

// Extrae el videoId de YouTube para deduplicar directos repetidos.
// Acepta watch?v=, /embed/, /live/, youtu.be/, /shorts/ y devuelve null si no encaja.
export function youtubeVideoId(url) {
  if (!url || typeof url !== 'string') return null
  const m = url.match(/(?:watch\?v=|embed\/|youtu\.be\/|shorts\/|live\/)([a-zA-Z0-9_-]{6,})/)
  return m ? m[1] : url
}

// Deduplica una lista de resultados de YouTube por videoId conservando el orden.
export function dedupeYouTubeItems(items) {
  const seen = new Set()
  const out = []
  for (const it of items) {
    const id = youtubeVideoId(it?.url)
    if (!id) continue
    // El fallback devuelve la URL cruda: un item canal/playlist/shelf pasaría
    // el dedupe y luego fallaría al resolver (click → "no se pudo").
    if (/^https?:\/\//.test(id) && !/(?:watch\?v=|embed\/|youtu\.be\/|shorts\/|live\/)/.test(id)) continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push(it)
  }
  return out
}

async function getPlugin() {
  if (!isAndroidNative() && !isElectron()) return null
  if (!youtubePlugin) {
    if (isAndroidNative()) {
      try {
        const mod = await import('@octostream/youtube')
        // Wrap in a plain object to prevent JS from calling .then() on the
        // Capacitor proxy (which would trigger "not implemented on android")
        youtubePlugin = { impl: mod.Youtube }
      } catch (e) {
        console.warn('[YouTube] Plugin not available:', e?.message)
        return null
      }
    } else {
      // Electron: el main lanza yt-dlp por IPC con la misma superficie que
      // el plugin Android (resolve/search/searchMore/suggest/getChannel).
      if (!window.octostream?.youtube) return null
      youtubePlugin = { impl: window.octostream.youtube }
    }
  }
  return youtubePlugin
}

/**
 * Resolve a YouTube URL (watch, embed, or youtu.be) into direct video streams.
 * Uses NewPipeExtractor on Android to get direct MP4/WebM URLs.
 * @param {string} url - YouTube URL (watch?v=, /embed/, youtu.be/)
 * @returns {Promise<{title: string, streams: Array<{url, mimeType, quality, format}>} | null>}
 */
async function resolveYouTube(url) {
  const wrapper = await getPlugin()
  if (!wrapper) return null

  // Normalize URL: convert /embed//live/ to /watch?v= (NewPipeExtractor handles both, but watch is safer)
  let normalizedUrl = url
  const embedMatch = url.match(/youtube(?:-nocookie)?\.com\/(?:embed|live)\/([a-zA-Z0-9_-]+)/)
  if (embedMatch) {
    normalizedUrl = `https://www.youtube.com/watch?v=${embedMatch[1]}`
  } else if (url.includes('youtu.be/')) {
    const shortMatch = url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/)
    if (shortMatch) {
      normalizedUrl = `https://www.youtube.com/watch?v=${shortMatch[1]}`
    }
  }

  try {
    console.log('[YouTube] Resolving:', normalizedUrl)
    // Timeout: una llamada nativa/yt-dlp colgada dejaba la promise (y el
    // spinner + playBusyRef de la página) sin resolver para siempre.
    const result = await withTimeout(wrapper.impl.resolve({ url: normalizedUrl }), 45000, 'resolve timeout')
    console.log(`[YouTube] Resolved: ${result.title} → ${result.streams?.length || 0} streams`)
    return result
  } catch (e) {
    console.warn('[YouTube] Failed to resolve:', e?.message)
    return null
  }
}

// Caché de streams resueltos: las URLs firmadas de googlevideo duran ~6h.
// TTL 15 min da margen de sobra y hace casi instantánea la reanudación desde
// "Continuar viendo" o volver a pulsar el mismo vídeo. Si una URL caducara el
// player la re-resuelve sola vía stream._refreshUrl.
const streamCache = new Map() // videoId → { ts, stream }
const inflight = new Map()    // videoId → Promise (dedup prefetch vs click)
const STREAM_CACHE_TTL_MS = 15 * 60 * 1000

function ytVideoId(url) {
  const m = String(url || '').match(/(?:watch\?v=|embed\/|youtu\.be\/|shorts\/|live\/)([a-zA-Z0-9_-]{6,})/)
  return m ? m[1] : null
}

/**
 * Resuelve en background para llenar la caché (prefetch al enfocar una
 * tarjeta). Nunca lanza — los fallos se ignoran: el click resolverá de nuevo.
 */
export function prefetchYouTubeStream(url) {
  const id = ytVideoId(url)
  if (!id) return
  const hit = streamCache.get(id)
  if (hit && Date.now() - hit.ts < STREAM_CACHE_TTL_MS) return
  resolveYouTubeStream(url).catch(() => {})
}

/**
 * Get the best playable stream from YouTube resolution.
 * Prefers progressive (muxed audio+video) MP4 streams.
 * @returns {Promise<{url: string, streamType: string, quality: string, title: string} | null>}
 */
export async function resolveYouTubeStream(url, { force = false } = {}) {
  const id = ytVideoId(url)
  if (!force && id) {
    const hit = streamCache.get(id)
    if (hit && Date.now() - hit.ts < STREAM_CACHE_TTL_MS) {
      console.log('[YouTube] Stream cache hit:', id)
      return { ...hit.stream }
    }
    const pending = inflight.get(id)
    if (pending) return pending
  }

  const work = (async () => {
    const result = await resolveYouTube(url)
    if (!result) return null

  const subtitles = (result.subtitles || [])
    .filter(s => s && s.url)
    .map(s => ({
      url: s.url,
      lang: s.language || '',
      label: s.name || (s.language || '').toUpperCase() || 'Subtítulos',
      autoGenerated: s.autoGenerated === true,
      mimeType: s.mimeType || 'application/ttml+xml',
    }))

    // Directos → HLS. VOD → manifest DASH (adaptativo: todas las calidades y
    // pistas de audio → selector de calidad real en ExoPlayer). Fallback al
    // mejor MP4 progresivo si el vídeo no expone manifest.
    // Mantener resolución y reproducción por el mismo proxy WARP: YouTube
    // firma sus URLs de googlevideo con la IP que las resolvió.
    const direct = false
    if (result.hlsUrl) {
      // isLive solo lo informa el backend de escritorio (yt-dlp); en Android
      // hlsUrl implica directo — mantener la etiqueta 'Live' en ese caso.
      const label = result.isLive === false ? 'Auto' : 'Live'
      return { url: result.hlsUrl, streamType: 'hls', quality: label, title: result.title, subtitles, direct }
    }
    if (result.dashUrl) {
      return { url: result.dashUrl, streamType: 'dash', quality: '', title: result.title, subtitles, direct }
    }
    if (!result.streams || result.streams.length === 0) return null

    // Prefer mp4 progressive streams (muxed audio+video), de MAYOR a menor
    // calidad: streams[0] confiaba en el orden del extractor y podía ser
    // 144p — o un audio-only si no hay mp4 en absoluto.
    const heightOf = s => parseInt(String(s?.quality || '').match(/\d{3,4}/)?.[0] || '0', 10)
    const videoStreams = result.streams.filter(s => !/audio/i.test(s?.mimeType || ''))
    const mp4Streams = videoStreams.filter(s => s.mimeType?.includes('mp4'))
    const pool = mp4Streams.length > 0 ? mp4Streams : (videoStreams.length > 0 ? videoStreams : result.streams)
    const bestStream = [...pool].sort((a, b) => heightOf(b) - heightOf(a))[0]

    return {
      url: bestStream.url,
      streamType: 'mp4',
      quality: bestStream.quality || '',
      title: result.title,
      subtitles,
      direct,
    }
  })()

  if (!id) return work
  inflight.set(id, work)
  try {
    const stream = await work
    if (stream) {
      // Cap FIFO: prefetch por foco de tarjeta llenaba el mapa sin límite.
      if (streamCache.size >= 60) streamCache.delete(streamCache.keys().next().value)
      streamCache.set(id, { ts: Date.now(), stream })
    }
    return stream
  } finally {
    if (inflight.get(id) === work) inflight.delete(id)
  }
}

/**
 * Search YouTube videos using NewPipeExtractor, with pagination support.
 * @param {string} query - Search query
 * @param {object|null} nextPage - Continuation page from a previous search
 * @returns {Promise<{items: Array, nextPage: object|null} | null>}
 */
export async function searchYouTubeFull(query, nextPage = null) {
  const wrapper = await getPlugin()
  if (!wrapper) return null

  try {
    const result = nextPage
      ? await withTimeout(wrapper.impl.searchMore({ query, nextPage }), 45000, 'searchMore timeout')
      : await withTimeout(wrapper.impl.search({ query }), 45000, 'search timeout')
    console.log(`[YouTube] Search returned ${result.items?.length || 0} results, hasNext=${!!result.nextPage}`)
    return { items: result.items || [], nextPage: result.nextPage || null, error: null }
  } catch (e) {
    console.warn('[YouTube] Search failed:', e?.message)
    return { items: [], nextPage: null, error: e?.message || 'error desconocido' }
  }
}


/**
 * Get a YouTube channel's info + first-tab videos.
 * @param {string} url - Channel URL (@handle, /channel/UCxxx, /c/xxx)
 * @returns {Promise<{name, url, description, subscriberCount, avatarUrl, bannerUrl, items} | null>}
 */
export async function getChannelInfo(url) {
  const wrapper = await getPlugin()
  if (!wrapper) return null

  try {
    const result = await withTimeout(wrapper.impl.getChannel({ url }), 45000, 'getChannel timeout')
    return result || null
  } catch (e) {
    console.warn('[YouTube] getChannel failed:', e?.message)
    return null
  }
}

/**
 * Get search suggestions from YouTube using NewPipeExtractor.
 * @param {string} query - Partial search query
 * @returns {Promise<string[] | null>}
 */
export async function suggestYouTube(query) {
  const wrapper = await getPlugin()
  if (!wrapper) return null

  try {
    const result = await withTimeout(wrapper.impl.suggest({ query }), 15000, 'suggest timeout')
    return result.suggestions || []
  } catch (e) {
    console.warn('[YouTube] Suggest failed:', e?.message)
    return null
  }
}

