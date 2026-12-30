// Data loading: channels, EPG, U7D, RTVE HLS map.

import { CHANNELS_URL, EPG_URL, U7D_URL, RADIO_CHANNELS_URL, RADIO_EPG_URL, TDTCHANNELS_M3U, RTVE_HLS_FALLBACK, normKey, twarn, unproxied } from './constants.js'
import { fetchGzJson, fetchJson, fetchText } from './http.js'
import { saveCache } from './cache.js'
import { logWarn } from '../../../utils/logger.js'

// El fetch compartido (_channelsPromise/_epgPromise) va sin señal — si se
// atara al primer caller, su aborto mataría la descarga para todos. El
// caller cancela solo su ESPERA vía esta carrera.
const withAbortWait = (p, signal) => {
  if (!signal) return p
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      cleanup()
      reject(signal.reason || new Error('aborted'))
    }
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      value => { cleanup(); resolve(value) },
      error => { cleanup(); reject(error) },
    )
  })
}

export async function getChannels(cache, signal) {
  if (cache.channels && Date.now() - (cache.channelsTs || cache.ts || 0) < 60 * 60 * 1000) return cache
  // Guard in-flight como el del EPG: catálogo + meta concurrentes no
  // duplican la descarga del JSON de canales.
  if (cache._channelsPromise) return withAbortWait(cache._channelsPromise, signal)
  cache._channelsPromise = (async () => {
    try {
      const data = await fetchJson(CHANNELS_URL, {}, null)
      cache.streamTypes = data.streamstype || {}
      cache.channels = data.canales || []
      cache.channelsTs = Date.now()
      cache.ts = Date.now()
      saveCache(cache)
    } catch (e) {
      logWarn('TDT Spain channels fetch failed', String(e?.message || e))
      // Stale beats empty: con canales viejos servir esos en vez de tumbar
      // el catálogo entero; sin nada, propagar el fallo.
      if (!cache.channels?.length) throw e
    }
    return cache
  })().finally(() => { cache._channelsPromise = null })
  return withAbortWait(cache._channelsPromise, signal)
}

export function getEpg(cache, signal) {
  // Solo epgTs cuenta para la frescura del EPG; cache.ts cambia al guardar
  // channels/u7d y marcaría un EPG viejo como fresco.
  if (cache.epg && Object.keys(cache.epg).length > 0 && Date.now() - (cache.epgTs || 0) < 60 * 60 * 1000) {
    return Promise.resolve(cache)
  }
  // Guard in-flight: si ya hay un fetch EPG en curso, reutilizarlo.
  if (!cache._epgPromise) {
    cache._epgPromise = fetchEpg(cache, null).finally(() => { cache._epgPromise = null })
  }
  return withAbortWait(cache._epgPromise, signal)
}

async function fetchEpg(cache, signal) {
  try {
    const data = await fetchGzJson(EPG_URL, signal)
    const m = {}
    if (Array.isArray(data)) {
      for (const ch of data) {
        if (ch && ch.name) {
          const events = (ch.events || ch.programs || ch.epg || []).map(ev => ({
            title: ev.t || ev.title || ev.name || '',
            description: ev.d || ev.desc || ev.description || '',
            start: ev.hi ? new Date(ev.hi * 1000).toISOString() : (ev.start || null),
            end: ev.hf ? new Date(ev.hf * 1000).toISOString() : (ev.end || ev.stop || null),
            startTimestamp: ev.hi || null,
            endTimestamp: ev.hf || null,
            duration: ev.hi && ev.hf ? (ev.hf - ev.hi) : (ev.duration || 0),
            genre: ev.g || ev.genre || '',
          }))
          m[String(ch.name)] = events
          m[normKey(ch.name)] = events
        }
      }
    }
    // Preservar el EPG de radio que getRadioEpg fusionó en cache.epg —
    // reemplazar el mapa entero lo borraba silenciosamente (los epgid
    // *.Radio no vuelven a pedirse porque _radioEpgLoaded/epgRadioTs
    // siguen marcándolo como cargado).
    if (cache.epg) {
      const knownRadioKeys = new Set(cache.radioEpgKeys || [])
      for (const [k, v] of Object.entries(cache.epg)) {
        // No depender solo del sufijo `.Radio`: si el feed publica un nombre
        // distinto, un refresh de TV no debe borrar la guía de radio ya fusionada.
        if (/\.radio$/i.test(k) || knownRadioKeys.has(k)) m[k] = v
      }
    }
    cache.epg = m
    cache.epgTs = Date.now()
    saveCache(cache)
  } catch (e) {
    logWarn('TDT Spain EPG fetch failed', String(e?.message || e))
    twarn('[TDT Spain] EPG fetch error:', e)
  }
  return cache
}

// Carga channels + EPG antes de normalizar el catálogo. Las tarjetas de TV
// necesitan el EPG ya disponible para mostrar el programa actual; cargarlo en
// background dejaba nowPlaying vacío y no había una segunda normalización.
// getEpg tiene guard in-flight: no duplica fetches si ya hay uno en curso.
export async function getChannelsAndEpg(cache, signal) {
  // Son feeds independientes y ambos tienen guard in-flight: cargarlos en
  // serie doblaba la espera de la primera parrilla de TV.
  const needChannels = !(cache.channels && Date.now() - (cache.channelsTs || cache.ts || 0) < 60 * 60 * 1000)
  await Promise.all([
    needChannels ? getChannels(cache, signal) : Promise.resolve(cache),
    getEpg(cache, signal),
  ])
  return cache
}

// Emisoras de radio: catálogo aparte (radio/canalesv1.json) + EPG propio
// (epg/Radio.json.gz) que se fusiona en cache.epg — los epgid `*.Radio` no
// colisionan con los de TV, así que currentEvent/nextPlaying funcionan igual.
export async function getRadioChannels(cache, signal) {
  if (cache.radioChannels && Date.now() - (cache.radioChannelsTs || 0) < 60 * 60 * 1000) return cache
  if (cache._radioChannelsPromise) return withAbortWait(cache._radioChannelsPromise, signal)
  cache._radioChannelsPromise = (async () => {
    try {
      const data = await fetchJson(RADIO_CHANNELS_URL, {}, null)
      cache.radioChannels = data.canales || []
      // El timestamp solo se marca en éxito: un fallo transitorio dejaba la
      // radio vacía cacheada durante 1 hora.
      cache.radioChannelsTs = Date.now()
      saveCache(cache)
    } catch (e) {
      logWarn('TDT Spain radio channels fetch failed', String(e?.message || e))
    }
    return cache
  })().finally(() => { cache._radioChannelsPromise = null })
  return withAbortWait(cache._radioChannelsPromise, signal)
}

export async function getRadioEpg(cache, signal) {
  if (cache._radioEpgLoaded || (cache.epgRadioTs && Date.now() - cache.epgRadioTs < 60 * 60 * 1000)) return cache
  if (cache._radioEpgPromise) return withAbortWait(cache._radioEpgPromise, signal)
  cache._radioEpgPromise = (async () => {
    try {
      const data = await fetchGzJson(RADIO_EPG_URL, null)
      cache.epg = cache.epg || {}
      const radioKeys = []
      if (Array.isArray(data)) {
        for (const ch of data) {
          if (!ch || !ch.name) continue
          const events = (ch.events || ch.programs || ch.epg || []).map(ev => ({
            title: ev.t || ev.title || ev.name || '',
            description: ev.d || ev.desc || ev.description || '',
            start: ev.hi ? new Date(ev.hi * 1000).toISOString() : (ev.start || null),
            end: ev.hf ? new Date(ev.hf * 1000).toISOString() : (ev.end || ev.stop || null),
            startTimestamp: ev.hi || null,
            endTimestamp: ev.hf || null,
            duration: ev.hi && ev.hf ? (ev.hf - ev.hi) : (ev.duration || 0),
            genre: ev.g || ev.genre || '',
          }))
          const rawKey = String(ch.name)
          const normalizedKey = normKey(ch.name)
          cache.epg[rawKey] = events
          cache.epg[normalizedKey] = events
          radioKeys.push(rawKey, normalizedKey)
        }
      }
      cache.radioEpgKeys = [...new Set(radioKeys)]
      cache.epgRadioTs = Date.now()
      saveCache(cache)
      cache._radioEpgLoaded = true
    } catch (e) {
      logWarn('TDT Spain radio EPG fetch failed', String(e?.message || e))
      // Fallo: NO marcar loaded — antes un error dejaba el EPG de radio
      // "cargado" (vacío) para toda la sesión.
    }
    return cache
  })().finally(() => { cache._radioEpgPromise = null })
  return withAbortWait(cache._radioEpgPromise, signal)
}

export async function getU7d(cache, signal) {
  // u7dTs propio: cache.ts cambia en cada saveCache() (incluidos los de
  // EPG/canales), así que usando ts el catálogo U7D quedaba "fresco" para
  // siempre en sesiones largas y nunca se refrescaba.
  if (cache.u7d && Date.now() - (cache.u7dTs || 0) < 60 * 60 * 1000) return cache
  if (cache._u7dPromise) return withAbortWait(cache._u7dPromise, signal)
  cache._u7dPromise = (async () => {
    try {
      cache.u7d = await fetchJson(U7D_URL, {}, null)
      cache.u7dTs = Date.now()
      saveCache(cache)
    } catch (e) {
      logWarn('TDT Spain U7D fetch failed', String(e?.message || e))
      // Stale beats empty, igual que en canales: un blip de red no debe
      // vaciar una parrilla U7D previamente descargada.
      if (!cache.u7d) cache.u7d = {}
    }
    return cache
  })().finally(() => { cache._u7dPromise = null })
  return withAbortWait(cache._u7dPromise, signal)
}

export async function getRtveHls(cache, signal) {
  // Igual que u7d: rtveHlsTs propio en vez del ts global de último guardado.
  if (cache.rtveHls && Date.now() - (cache.rtveHlsTs || 0) < 60 * 60 * 1000) {
    // La playlist viene del proxy local y sus URLs internas llegan
    // reescritas con el token de AQUELLA sesión — al reutilizar la cache en
    // otro arranque el token es viejo y el proxy responde 403. Se
    // desenvuelven al raw antes de usarlas (y se re-persiste limpio).
    for (const [k, v] of Object.entries(cache.rtveHls)) {
      const raw = unproxied(v)
      if (raw !== v) cache.rtveHls[k] = raw
    }
    return cache.rtveHls
  }
  if (cache._rtveHlsPromise) return withAbortWait(cache._rtveHlsPromise, signal)
  cache._rtveHlsPromise = fetchRtveHls(cache).finally(() => { cache._rtveHlsPromise = null })
  return withAbortWait(cache._rtveHlsPromise, signal)
}

async function fetchRtveHls(cache) {
  const m = {}
  for (const [cid, url] of Object.entries(RTVE_HLS_FALLBACK)) {
    m[cid] = url
    m[normKey(cid)] = url
  }

  let m3uOk = false
  try {
    const body = await fetchText(TDTCHANNELS_M3U, { Referer: 'https://www.tdtchannels.com/' }, null)
    m3uOk = !!body
    let curId = null, curName = null
    for (const line of body.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.startsWith('#EXTINF:')) {
        const idMatch = trimmed.match(/tvg-id="([^"]+)"/)
        const nameMatch = trimmed.match(/tvg-name="([^"]+)"/)
        curId = idMatch?.[1] || null
        curName = nameMatch?.[1] || null
        if (!curName) {
          const commaMatch = trimmed.match(/,\s*(.+?)\s*$/)
          curName = commaMatch?.[1] || null
        }
      } else if (/^https?:\/\//.test(trimmed)) {
        if (/rtve|ztnr/.test(trimmed.toLowerCase())) {
          const keys = []
          if (curId) keys.push(curId, normKey(curId))
          if (curName) keys.push(normKey(curName))
          // La playlist llega por el proxy local → URLs internas reescritas
          // con el token de sesión → desenvolver antes de persistir.
          const raw = unproxied(trimmed)
          for (const k of keys) {
            if (!m[k] || /rtvelivestream/.test(raw)) m[k] = raw
          }
        }
        // Cualquier línea URL cierra su EXTINF, aunque no sea RTVE — una
        // entrada multi-calidad no debe heredar el canal anterior.
        curId = curName = null
      }
    }
  } catch (e) {
    logWarn('TDT Spain RTVE M3U fetch failed, using fallbacks', String(e?.message || e))
  }

  cache.rtveHls = m
  // ts solo si la playlist bajó: con solo fallbacks no hay nada que
  // "frescar" y el ts bloqueaba el reintento durante 1 hora.
  cache.rtveHlsTs = m3uOk ? Date.now() : 0
  saveCache(cache)
  return m
}
