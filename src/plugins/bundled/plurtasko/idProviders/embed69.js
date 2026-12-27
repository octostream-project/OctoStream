// Embed69 — agregador de embeds por IMDb id (embed69.org/f/{imdb}).
// Port del plugin Nuvio "Embed69" (la versión actual ya no usa PoW: la clave
// AES es SHA-256(LINK_CHALLENGE + LINK_SALT), ambas inline en el HTML).
//
//   GET /f/{imdbId}           (movie)   →  let dataLink = [{video_language,
//   GET /f/{imdbId}-{S}x{EE}  (tv)          sortedEmbeds:[{servername,link}]}]
//   link = base64( IV(16) || AES-256-CBC(url) ), key = sha256(challenge+salt)
//
// Las URLs descifradas son embeds de hosts (voe, streamwish/hglink, vidhide,
// filemoon…) que resolveStreams/resolver.js ya resuelve — se emiten como
// streamType 'embed' con idioma LAT/ESP/SUB.

import { fetchHtml } from '../http.js'
import { parseDataLinkPage, dataLinkKeyBytes, dataLinkToStreams } from './datalink.js'

const HOST = 'https://embed69.org'

function buildPath(imdbId, mediaType, season, episode) {
  if (mediaType === 'movie') return `/f/${imdbId}`
  const e = String(episode).padStart(2, '0')
  return `/f/${imdbId}-${parseInt(season, 10)}x${e}`
}

export async function embed69Streams({ imdbId, mediaType, season, episode, signal }) {
  if (!imdbId) return []
  try {
    const url = `${HOST}${buildPath(imdbId, mediaType, season, episode)}`
    const html = await fetchHtml(url, signal, { Referer: 'https://sololatino.net/' })
    if (!html) return []
    const page = parseDataLinkPage(html)
    if (!page) return []
    const keyBytes = await dataLinkKeyBytes(page.challenge, page.salt)
    return await dataLinkToStreams(page.dataLink, keyBytes, { name: 'Embed69', host: HOST })
  } catch (e) {
    console.log(`[Embed69] ${e.message}`)
    return []
  }
}
