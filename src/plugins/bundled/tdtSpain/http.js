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
import { isWarpPlaneHeld } from '../../../utils/warpStatus.js'
import { netIntentOn } from '../../../utils/cloudProxy.js'
import { isFetchableUrl } from '../../netguard.js'
import { proxied } from './constants.js'

// Las URLs intermedias vienen del JSON remoto o de respuestas encadenadas
// de APIs externas. Sin este gate un feed comprometido podía hacer que el
// resolver pidiera LAN/loopback incluso sin pasar por el proxy local.
function guardedUrl(url) {
  if (!isFetchableUrl(String(url || ''))) throw new Error('URL remota no permitida')
  return proxied(url)
}

// La resolución sigue la misma ruta que tendrá el playback: con el plano
// WARP armado sale por el túnel; si el usuario eligió continuar sin WARP
// usa la red física. Mezclar ambas rompe los tokens IP-bound de
// Atresmedia/Mediaset. En Android NO basta con mirar el plano: mientras la
// intención sigue encendida, una caída transitoria debe esperar/reconectar
// en vez de filtrar la IP real.
export function usesDirectNetwork() {
  return isAndroidNative() ? !netIntentOn() : !isWarpPlaneHeld()
}

function directWhenNoWarpPlane() {
  return usesDirectNetwork()
}

export async function fetchGzJson(url, signal) {
  const fetchUrl = guardedUrl(url)
  try {
    return await httpGetJson(fetchUrl, { 'Accept-Encoding': 'gzip' }, signal, directWhenNoWarpPlane())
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
  return httpGetJson(guardedUrl(url), headers, signal, directWhenNoWarpPlane())
}

export async function fetchText(url, headers = {}, signal) {
  return httpGetText(guardedUrl(url), headers, signal, directWhenNoWarpPlane())
}

export function httpPostJson(url, body, headers = {}, form = false, signal) {
  if (!isFetchableUrl(String(url || ''))) return Promise.reject(new Error('URL remota no permitida'))
  return httpPostJsonImpl(url, body, headers, form, signal, directWhenNoWarpPlane())
}

export function httpPostText(url, body, headers = {}, signal) {
  if (!isFetchableUrl(String(url || ''))) return Promise.reject(new Error('URL remota no permitida'))
  return httpPostTextImpl(url, body, headers, signal, directWhenNoWarpPlane())
}
