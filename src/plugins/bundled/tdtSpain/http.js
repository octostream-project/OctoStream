// HTTP helpers for TDT Spain (platform-aware).
//
// EXPERIMENTO TDT-via-WARP: bypassVpn=false en todo â€” la resolucion sale
// por el plano WARP (CapacitorHttp honra las props del sistema / Chromium
// sigue AETHER_BYPASS, ya sin exencion geo). El token IP-bound se mintea
// con la misma IP de salida que reproduce el player. Antes la resolucion
// iba por la red fisica y el playback por el tunel: 492 determinista.

import {
  httpGetJson,
  httpGetText,
  httpPostJson as httpPostJsonImpl,
  httpPostText as httpPostTextImpl,
} from '../../../utils/httpClient.js'
import { logWarn } from '../../../utils/logger.js'
import { isAndroidNative } from '../../../utils/platform.js'
import { proxied } from './constants.js'

export async function fetchGzJson(url, signal) {
  const fetchUrl = proxied(url)
  try {
    return await httpGetJson(fetchUrl, { 'Accept-Encoding': 'gzip' }, signal, false)
  } catch (e) {
    if (typeof DecompressionStream !== 'undefined' && !isAndroidNative()) {
      try {
        const res = await fetch(fetchUrl, {
          signal: signal || (AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const ds = new DecompressionStream('gzip')
        const decompressed = res.body.pipeThrough(ds)
        const text = await new Response(decompressed).text()
        return JSON.parse(text)
      } catch (e2) {
        logWarn('TDT Spain fetchGzJson decompress failed', String(e2?.message || e2))
      }
    }
    throw e
  }
}

export async function fetchJson(url, headers = {}, signal) {
  return httpGetJson(proxied(url), headers, signal, false)
}

export async function fetchText(url, headers = {}, signal) {
  return httpGetText(proxied(url), headers, signal, false)
}

export function httpPostJson(url, body, headers = {}, form = false, signal) {
  return httpPostJsonImpl(url, body, headers, form, signal, false)
}

export function httpPostText(url, body, headers = {}, signal) {
  return httpPostTextImpl(url, body, headers, signal, false)
}
