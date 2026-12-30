// U7D search for TDT Spain.

import { CONTENT_TYPES } from '../../base.js'
import { tlog } from './constants.js'
import { fetchJson } from './http.js'
import { getU7d } from './data.js'
import { logWarn } from '../../../utils/logger.js'
import { isFetchableUrl } from '../../netguard.js'

// Cache de listings U7D por canal y día natural: evita relanzar ~70
// peticiones HTTP en cada búsqueda. El contenido de un día apenas cambia.
const u7dFeedCache = new Map()
const U7D_FEED_TTL = 30 * 60 * 1000
const ONE_DAY = 24 * 60 * 60 * 1000

export async function fetchU7dDay(callSign, dayStart, signal) {
  const key = `${callSign}|${dayStart}`
  const hit = u7dFeedCache.get(key)
  if (hit && Date.now() - hit.ts < U7D_FEED_TTL) return hit.listings

  const end = dayStart + ONE_DAY
  // byListingTime exige ISO 8601 — con epoch ms el feed devolvía vacío y la
  // búsqueda U7D siempre daba 0 resultados.
  const url = `https://services-ott-prod-fe.mediaset.net/esp/feed/v3.0/allListingFeedEpg?byCallSign=${callSign}&byListingTime=${new Date(dayStart).toISOString()}~${new Date(end).toISOString()}`
  const data = await fetchJson(url, {}, signal).catch(() => null)

  // Guardar solo los campos necesarios para el filtrado y la tarjeta.
  const listings = []
  // entry puede venir como objeto suelto cuando solo hay uno — [].concat
  // cubre array y objeto; iterar el objeto lanzaba TypeError.
  for (const entry of [].concat(data?.response?.entries || data?.entry || [])) {
    for (const l of (entry.listings || [])) {
      const prog = l.program || {}
      listings.push({
        title: l['mediasetlisting$epgTitle'] || '',
        desc: l.description || '',
        startTime: l.startTime || 0,
        endTime: l.endTime || 0,
        hasVod: !!prog['mediasetprogram$hasVod'],
        rights: prog['mediasetprogram$channelsRights'] || [],
        poster: prog.thumbnails?.image_keyframe_poster?.url || prog.thumbnails?.image_horizontal_cover?.url || '',
        guid: prog.guid || '',
      })
    }
  }
  // No cachear en fallo (data=null): un blip transitorio dejaba el día
  // "vacío" en caché 30 min y la búsqueda U7D devolvía 0 resultados.
  if (data) u7dFeedCache.set(key, { listings, ts: Date.now() })
  if (u7dFeedCache.size > 120) {
    const oldest = u7dFeedCache.keys().next().value
    u7dFeedCache.delete(oldest)
  }
  return listings
}

export async function searchU7d(query, cache, signal) {
  const q = (query || '').toLowerCase()
  if (!q) return []
  try {
    cache = await getU7d(cache, signal)
    const u7d = cache.u7d || {}
    const u7dConf = u7d.U7dConf || {}
    const results = []

    const mediasetChannels = []
    for (const [chKey, chData] of Object.entries(u7dConf)) {
      const u7dUrl = chData.u7ddata || ''
      if (!u7dUrl || !/^https?:\/\//.test(u7dUrl) || !isFetchableUrl(u7dUrl)) continue
      if (!/mediaset/.test(u7dUrl)) continue
      const callSignMatch = u7dUrl.match(/byCallSign=([^&]+)/)
      const callSign = callSignMatch ? callSignMatch[1] : ''
      if (!callSign) continue
      const chName = chData.idchannel || chKey
      const chMatch = cache.channels?.find(c => c.id === chKey || c.epgid === chKey)
      mediasetChannels.push({ chKey, callSign, chName, chMatch })
    }

    // Ventanas alineadas a días naturales: últimos 7 días + hoy.
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)

    const fetches = []
    for (const mc of mediasetChannels) {
      for (let d = 0; d < 7; d++) {
        const dayStart = todayStart.getTime() - d * ONE_DAY
        fetches.push({ mc, promise: fetchU7dDay(mc.callSign, dayStart, signal) })
      }
    }
    const responses = await Promise.all(fetches.map(f => f.promise))

    for (let i = 0; i < fetches.length; i++) {
      const { mc } = fetches[i]
      for (const listing of (responses[i] || [])) {
        const title = listing.title
        const desc = listing.desc
        if (!title.toLowerCase().includes(q) && !desc.toLowerCase().includes(q)) continue
        const startTs = Math.floor(listing.startTime / 1000)
        const isFree = listing.hasVod && listing.rights.includes('AVOD')
        if (!isFree) continue
        results.push({
          id: `u7d-${mc.chKey}-${startTs}-${listing.guid || 'NOGUID'}`,
          type: CONTENT_TYPES.LIVE,
          name: title,
          title,
          description: desc,
          poster: listing.poster,
          channelName: mc.chMatch?.name || mc.chName,
          channelId: mc.chKey,
          startTimestamp: startTs,
          startTime: startTs ? new Date(startTs * 1000).toISOString() : '',
          endTimestamp: Math.floor(listing.endTime / 1000),
          hasVod: listing.hasVod,
          isFree,
          playable: isFree,
          guid: listing.guid,
        })
      }
    }
    tlog('[TDT Spain] U7D search for', query, ':', results.length, 'results')
    // Deduplicar por título + hora de inicio + poster: el feed puede devolver
    // el mismo programa en ventanas de días solapadas.
    const seen = new Set()
    const deduped = []
    for (const r of results) {
      const key = `${(r.title || '').toLowerCase().trim()}|${r.startTimestamp || 0}|${r.poster || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push(r)
    }
    return deduped
  } catch (e) {
    logWarn('TDT Spain U7D search failed', String(e?.message || e))
    return []
  }
}
