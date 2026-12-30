// MegaPlay — embeds de anime del API megaplay.buzz (librería Anikoto/HiAnime).
// Réplica del plugin "MegaPlay Dub" de VyseTV.
//
// No busca por nombre: resuelve por IDs externos del item. Se invoca desde
// index.js en paralelo a los canales (como hacía Torrentio por IMDb ID).
//   anilist-anime-k<kitsuId>  → api.ani.zip/mappings → anilist_id + mal_id
//   anilist-anime-<malId>     → mal_id (+ anilist_id via ani.zip)
//
// Endpoints del embed:  /stream/ani/{anilistId}/{ep}/{lang}
//                       /stream/mal/{malId}/{ep}/{lang}     lang: sub | dub
// Se emiten como streamType 'embed' — el WebView headless extrae el m3u8.

import { httpGetJson } from '../../../../utils/httpClient.js'

const HOST = 'https://megaplay.buzz'
const ANI_ZIP = 'https://api.ani.zip/mappings'
const mappingsCache = new Map()

async function fetchMappings(query, signal) {
  const cached = mappingsCache.get(query)
  if (cached !== undefined) return cached
  const data = await httpGetJson(`${ANI_ZIP}?${query}`, {}, signal).catch(() => null)
  const m = data?.mappings || null
  mappingsCache.set(query, m)
  if (mappingsCache.size > 80) mappingsCache.delete(mappingsCache.keys().next().value)
  return m
}

// Extrae anilist_id/mal_id del id del item. Devuelve null si el item no es
// un anime del catálogo anilist/kitsu.
async function resolveAnimeIds(id, signal) {
  const s = String(id || '')
  let m = s.match(/^anilist-anime-k(\d+)$/)
  if (m) {
    const map = await fetchMappings(`kitsu_id=${m[1]}`, signal)
    return map ? { anilistId: map.anilist_id, malId: map.mal_id } : null
  }
  m = s.match(/^(?:anilist|jikan)-anime-(\d+)$/)
  if (m) {
    const map = await fetchMappings(`mal_id=${m[1]}`, signal).catch(() => null)
    return { anilistId: map?.anilist_id || null, malId: Number(m[1]) }
  }
  return null
}

// Emite los embeds MegaPlay para un episodio. Devuelve [] si el item no trae
// un id anilist/kitsu o si ani.zip no tiene mappings para él.
export async function megaplayStreams({ id, episode, season, seasonsList, signal }) {
  // MegaPlay/AniList/MAL numeran la serie completa de forma absoluta. TMDB
  // numera por temporada: S2E1 debe convertirse sumando los episodios de las
  // temporadas anteriores o reproduce el capítulo 1 otra vez.
  let ep = Number(episode) > 0 ? Number(episode) : 1
  if (Number(season) > 1 && Array.isArray(seasonsList)) {
    for (const s of seasonsList) {
      const n = Number(s?.seasonNumber)
      if (n >= 1 && n < Number(season)) ep += Number(s?.episodeCount) || 0
    }
  }
  const ids = await resolveAnimeIds(id, signal).catch(() => null)
  if (!ids || (!ids.anilistId && !ids.malId)) return []

  const base = ids.anilistId ? `${HOST}/stream/ani/${ids.anilistId}` : `${HOST}/stream/mal/${ids.malId}`
  const embed = (lang) => ({
    name: `MegaPlay (${lang.toUpperCase()})`,
    url: `${base}/${ep}/${lang}`,
    streamType: 'embed',
    server: 'megaplay',
    lang: lang === 'dub' ? 'ENG' : 'JAP',
    referer: `${HOST}/`,
    quality: 'HD',
    pluginName: 'MegaPlay',
    pluginId: 'plurtasko',
  })
  return [embed('sub'), embed('dub')]
}
