// PasateaTorrent channel — sitio de torrents en castellano.
// Estructura verificada en vivo (dic/2026):
//   catálogo  : /peliculas/ y /series_p/ — cards a[href] > div.media-card
//               > img[alt="{título}"]; la película cuelga de la RAÍZ
//               (/{slug}/) y la serie de /series/{slug}/
//   búsqueda  : /?s={q} — mismas cards
//   películas : ficha con tabla <tr wire:key=episode-N>: flag idioma +
//               formato (MP4) + calidad (720p) + tamaño + a.linktorrent
//               [href="{…}.torrent"] (+ data-src b64 de respaldo)
//   series    : ficha con tabla por episodio — celda "2x1" + .torrent

import { CONTENT_TYPES } from '../../../base.js'
import { fetchHtml, cleanHtml, decodeEntities, absoluteUrl } from '../http.js'
import { findSingleMatch, findMultipleMatches, baseTitle, makeTorrentStream, matchesQueryLoose } from '../scraper.js'
import { extractQualityFromText } from '../meta.js'

const HOST = 'https://pasateatorrent.org/'

const isSerieUrl = (u) => /\/series\//.test(u)

// Cards: <a href="{ficha}" …><div class="media-card …"><img … alt="{title}">
function parseCards(html, typeFilter) {
  if (!html) return []
  const items = []
  const seen = new Set()
  const cards = findMultipleMatches(html,
    /<a href="(https?:\/\/pasateatorrent\.org\/(?:[a-z0-9-]+\/)+)"[^>]*>[\s\S]{0,800}?<img[^>]*class="[^"]*w-full[^"]*"[^>]*src="([^"]+)"[^>]*alt=(?:"([^"]*)"|([^\s>]+))/)
  for (const m of cards) {
    const url = m[1]
    if (seen.has(url)) continue
    seen.add(url)
    const isSeries = isSerieUrl(url)
    if (typeFilter === CONTENT_TYPES.MOVIE && isSeries) continue
    if (typeFilter !== CONTENT_TYPES.MOVIE && typeFilter && !isSeries) continue
    const title = decodeEntities(m[3] || m[4] || '').trim()
    if (!title) continue
    items.push({
      id: `pasateatorrent:${url}`,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: title,
      title,
      poster: absoluteUrl(m[2], HOST),
      url,
      pluginId: 'plurtasko',
    })
  }
  return items
}

// Filas de la tabla: <tr wire:key="episode-N"><td>flag</td><td>2x1|MP4</td>
// <td>calidad|peso</td>…<a class="linktorrent" href="{t}.torrent">
function parseRows(html) {
  const rows = []
  const seen = new Set()
  for (const tr of findMultipleMatches(html, /<tr[^>]*wire:key[^>]*>([\s\S]*?)<\/tr>/)) {
    const block = tr[1]
    const torrent = findSingleMatch(block, /href="(https?:\/\/[^"]+\.torrent[^"]*)"/)
      || (() => {
        const b64 = findSingleMatch(block, /data-src="([A-Za-z0-9+/=_-]{40,})"/)
        if (!b64) return ''
        try { const d = atob(b64); return /\.torrent/i.test(d) ? d : '' } catch { return '' }
      })()
    if (!torrent || seen.has(torrent)) continue
    seen.add(torrent)
    const cells = findMultipleMatches(block, /<td[^>]*>([\s\S]*?)<\/td>/)
      .map(c => decodeEntities(c[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
    const epM = cells.map(c => c.match(/^(\d+)x(\d+)$/)).find(Boolean)
    const langFlag = (block.match(/title="([^"]*(?:Español|Castellano|Latino|Subtitulado|VOSE|Ingl[eé]s)[^"]*)"/i) || [])[1] || ''
    const quality = cells.map(c => c.match(/\b(2160p|1080p|720p|4K|HDTV|BluRay|BRRip|HDRip|DVDRip|MicroHD|WEB-?DL|WEBRip)\b/i)?.[1]).find(Boolean) || ''
    rows.push({
      torrent,
      season: epM ? parseInt(epM[1], 10) : null,
      episode: epM ? parseInt(epM[2], 10) : null,
      label: cells.filter(Boolean).join(' '),
      langFlag,
      quality,
    })
  }
  return rows
}

export const pasateatorrent = {
  id: 'pasateatorrent',
  name: 'PasateaTorrent',
  defaultLang: 'Esp',
  types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
  host: HOST,

  catalogs: [
    { id: 'pasateatorrent-movies', name: 'PasateaTorrent: Películas', type: CONTENT_TYPES.MOVIE },
    { id: 'pasateatorrent-series', name: 'PasateaTorrent: Series', type: CONTENT_TYPES.SERIES },
  ],

  async getCatalog({ id, skip = 0, top = 50, signal }) {
    const path = id === 'pasateatorrent-series' ? 'series_p' : 'peliculas'
    const page = Math.floor(skip / 30) + 1
    const html = await fetchHtml(`${HOST}${path}/${page > 1 ? `page/${page}/` : ''}`, signal)
    const typeFilter = id === 'pasateatorrent-series' ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE
    return parseCards(html, typeFilter).slice(skip % 30, skip % 30 + top)
  },

  async search({ query, type, signal }) {
    // El WP search por defecto solo indexa películas — las series son un
    // post_type aparte (series→/series/{slug}/).
    const q = encodeURIComponent(query.trim()).replace(/%20/g, '+')
    const wantSeries = !type || type !== CONTENT_TYPES.MOVIE
    const wantMovies = !type || type === CONTENT_TYPES.MOVIE
    const [mHtml, sHtml] = await Promise.all([
      wantMovies ? fetchHtml(`${HOST}?s=${q}`, signal) : Promise.resolve(''),
      wantSeries ? fetchHtml(`${HOST}?s=${q}&post_type=series`, signal) : Promise.resolve(''),
    ])
    const items = [...parseCards(mHtml, CONTENT_TYPES.MOVIE), ...parseCards(sHtml, CONTENT_TYPES.SERIES)]
    return items.filter(it => matchesQueryLoose(query, it.name))
  },

  async getMeta({ id, signal }) {
    const url = String(id).replace(/^pasateatorrent:/, '')
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return null
    const isSeries = isSerieUrl(url)
    const rawTitle = decodeEntities(
      findSingleMatch(html, '<h1[^>]*>([\\s\\S]*?)</h1>') ||
      findSingleMatch(html, 'property="og:title"[^>]*content="([^"]+)"') || ''
    ).replace(/<[^>]+>/g, '').replace(/\s*[-–|].*pasatea.*$/i, '').trim()
    const { base } = baseTitle(rawTitle)
    const poster = findSingleMatch(html, 'property="og:image"[^>]*content="([^"]+)"')
      || findSingleMatch(html, '<img[^>]*src="(https?:\/\/[^"]*\(poster\)[^"]*)"')
    const meta = {
      id,
      type: isSeries ? CONTENT_TYPES.SERIES : CONTENT_TYPES.MOVIE,
      name: base || rawTitle || url,
      title: base || rawTitle || url,
      poster: poster || null,
      url,
      pluginId: 'plurtasko',
    }
    if (isSeries) {
      const rows = parseRows(html).filter(r => r.season && r.episode)
      meta.episodes = rows.map(r => ({
        id,
        name: `Episodio ${r.season}x${r.episode}`,
        season: r.season,
        episode: r.episode,
        url,
      }))
      meta.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    }
    return meta
  },

  async getStreams({ id, season, episode, signal }) {
    const url = String(id).replace(/^pasateatorrent:/, '').split('#')[0]
    const html = cleanHtml(await fetchHtml(url, signal))
    if (!html) return []
    const rows = parseRows(html)
    if (isSerieUrl(url) && season != null && episode != null) {
      const s = Number(season), e = Number(episode)
      const matches = rows.filter(r => r.season === s && r.episode === e)
      return matches.map(r => makeTorrentStream('PasateaTorrent', r.torrent, r.quality || 'HDTV', `${r.season}x${r.episode} ${r.langFlag}`.trim()))
    }
    return rows.map(r => {
      const label = r.season ? `${r.season}x${r.episode} ${r.quality}`.trim() : `${r.quality} ${r.langFlag}`.trim()
      return makeTorrentStream('PasateaTorrent', r.torrent, r.quality || 'HD', label || undefined)
    })
  },
}
