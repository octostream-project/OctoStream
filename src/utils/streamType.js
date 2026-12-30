// Inferencia de tipo de stream a partir de la URL final ya resuelta.
//
// Se usa en el boundary del player y tras resoluciones de embeds porque el
// streamType del proveedor puede quedar obsoleto: un enlace resuelto que
// apunta a un .mkv llegaba como 'hls' y ExoPlayer lo parseaba como playlist
// → error 3002 → fallback a WebView.

const HLS_RE = /\.m3u8?$/i
const DASH_RE = /\.mpd([?#]|$)/i
const TORRENT_RE = /^magnet:|\.torrent([?#]|$)/i
const FILE_RE = /\.(mp4|mkv|avi|webm|mov|m4v|ts|mpg|mpeg|wmv|flv|3gp|m2ts)([?#]|$)/i
const GOOGLEVIDEO_RE = /^\/videoplayback$/i
const JKANIME_DIRECT_RE = /^\/(?:c1|um|jk)\.php$/i

// Devuelve 'hls' | 'dash' | 'torrent' | 'mp4' según la URL, o `fallback`
// cuando la URL no permite deducir el contenedor (embeds opacos, CDNs sin
// extensión…). `fallback` respeta el streamType declarado por el proveedor.
export function inferStreamType(url, fallback = 'hls') {
  const u = String(url || '')
  if (!u) return fallback
  if (/^magnet:/i.test(u)) return 'torrent'
  try {
    const parsed = new URL(u)
    if (!/^https?:$/.test(parsed.protocol)) return fallback
    const path = parsed.pathname
    if (TORRENT_RE.test(path)) return 'torrent'
    if (DASH_RE.test(path)) return 'dash'
    if (HLS_RE.test(path)) return 'hls'
    if (FILE_RE.test(path) || (/(^|\.)googlevideo\.com$/i.test(parsed.hostname) && GOOGLEVIDEO_RE.test(path))) return 'mp4'
    // Endpoints sin extensión que sí son el medio final: streamtape sirve el
    // MP4 tras /get_video (302) y JKAnime etiqueta sus wrappers c1/um/jk como
    // descarga directa. Se valida el host para no promover páginas HTML con
    // paths parecidos.
    if (/tape/i.test(parsed.hostname) && /^\/get_video$/i.test(path) && parsed.searchParams.has('id')) return 'mp4'
    if (/(^|\.)jkanime\.net$/i.test(parsed.hostname) && JKANIME_DIRECT_RE.test(path)) return 'mp4'
    // OK.ru sirve sus MP4 progresivos desde vdNNN.okcdn.ru/?expires=… sin
    // extensión. El HLS de OK.ru sí viene como playlist .m3u8 explícita.
    if (/(^|\.)okcdn\.ru$/i.test(parsed.hostname) && path === '/' && parsed.searchParams.has('expires')) return 'mp4'
  } catch { return fallback }
  return fallback
}
