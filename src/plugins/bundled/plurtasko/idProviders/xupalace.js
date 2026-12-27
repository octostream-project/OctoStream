// XuPalace — embeds por IMDb id (xupalace.org/video/{imdb}/).
// Port del plugin Nuvio "XuPalace" — el sitio migró al mismo motor que
// embed69 (dataLink cifrado con LINK_CHALLENGE/SALT), así que reutiliza
// el helper compartido datalink.js.
//
//   GET /video/{imdbId}/           (movie)
//   GET /video/{imdbId}-{S}x{EE}/  (tv)

import { fetchHtml } from '../http.js'
import { parseDataLinkPage, dataLinkKeyBytes, dataLinkToStreams } from './datalink.js'

const HOST = 'https://xupalace.org'

export async function xupalaceStreams({ imdbId, mediaType, season, episode, signal }) {
  if (!imdbId) return []
  try {
    const path = mediaType === 'movie'
      ? `/video/${imdbId}/`
      : `/video/${imdbId}-${parseInt(season, 10)}x${String(episode).padStart(2, '0')}/`
    const html = await fetchHtml(`${HOST}${path}`, signal, {
      'Accept-Language': 'es-MX,es;q=0.9',
    })
    if (!html) return []
    const page = parseDataLinkPage(html)
    if (!page) return []
    const keyBytes = await dataLinkKeyBytes(page.challenge, page.salt)
    return await dataLinkToStreams(page.dataLink, keyBytes, { name: 'XuPalace', host: HOST })
  } catch (e) {
    console.log(`[XuPalace] ${e.message}`)
    return []
  }
}
