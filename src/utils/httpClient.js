// HTTP client that works across platforms.
// On Android (Capacitor), uses CapacitorHttp to bypass CORS restrictions.
// On Electron/web, uses standard fetch (Electron strips CORS in main process).
// All functions accept an optional AbortSignal for request cancellation.

import { CapacitorHttp } from '@capacitor/core'
import { isAndroidNative, isElectron } from './platform.js'
import { CloudProxy } from './cloudProxy.js'
import { waitForWarp, isWarpConnected, refreshWarpStatus } from './warpStatus.js'

async function requireWarpForNativeTraffic() {
  if (!isAndroidNative()) return
  if (await waitForWarp(30000)) return
  const error = new Error('Aether/WARP no está conectado; la petición se bloqueó para evitar salir fuera del proxy.')
  error.code = 'WARP_NOT_CONNECTED'
  throw error
}
// La petición nativa no es cancelable (CapacitorHttp/directFetch ignoran el
// AbortSignal): se corre en paralelo a la señal y el await desbloquea al
// abortar. La conexión nativa sigue viva unos segundos hasta su propio
// timeout — sin ella, cada host caído comía 15-20s de timeout nativo aunque
// el caller hubiera presupuestado 7s (los resolvers encadenan varias).
function raceSignal(promise, signal) {
  if (!signal || signal.aborted === undefined) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('aborted'); err.name = 'AbortError'
      reject(err)
    }
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v) },
      e => { signal.removeEventListener('abort', onAbort); reject(e) })
  })
}

async function nativeRequest(opts, signal) {
  const call = async () => {
    if (opts.bypassVpn) {
      const response = await CloudProxy.directFetch(opts)
      if (response && typeof response.status === 'number') return response
      throw new Error('La solicitud directa no devolvió respuesta')
    }
    // WARP es siempre-activo: no se permite que CapacitorHttp salga en claro
    // si el proxy Aether todavía no está arriba (fail-closed).
    await requireWarpForNativeTraffic()
    return CapacitorHttp.request(opts)
  }
  return raceSignal(call(), signal)
}

// Petición por la red física en Electron. El renderer fetch() hereda el proxy
// de la sesión Chromium; el bypass real vive en el proceso main mediante el
// mismo contrato CloudProxy.directFetch que Android.
async function electronDirectRequest(opts, signal) {
  const call = async () => {
    const response = await CloudProxy.directFetch(opts)
    if (response && typeof response.status === 'number') return response
    throw new Error('La solicitud directa no devolvió respuesta')
  }
  return raceSignal(call(), signal)
}

const DEFAULT_UA = 'OctoStream/1.0'

// Default timeout so requests can't hang forever when no signal is passed.
// AbortSignal.timeout needs WebView ~103+; we fall back to a manual controller.
const REQUEST_TIMEOUT_MS = 20000
const NATIVE_TIMEOUTS = { connectTimeout: 15000, readTimeout: REQUEST_TIMEOUT_MS }
function defaultTimeoutSignal() {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }
  } catch { /* older WebViews */ }
  return undefined
}
function effectiveSignal(signal) {
  return signal || defaultTimeoutSignal()
}

function httpError(response) {
  const status = response?.status || 0
  let detail = response?.data
  if (typeof detail === 'string') {
    try { detail = JSON.parse(detail) } catch { /* ignorado */ }
  }
  if (detail && typeof detail === 'object') {
    detail = detail.detail || detail.message || detail.error_description || detail.error || detail.code
  }
  const suffix = typeof detail === 'string'
    ? `: ${detail.replace(/https?:\/\/\S+/gi, '[url]').slice(0, 180)}`
    : ''
  const error = new Error(`HTTP ${status}${suffix}`)
  error.httpStatus = status
  // Adjuntar el body (string, capado) — sitios anómalos sirven páginas
  // válidas con HTTP 5xx (homecine.to) y sin esto el body es irrecuperable.
  if (typeof response?.data === 'string' && response.data.length < 400000) {
    error.data = response.data
  }
  return error
}

// Señal que aborta cuando lo hace la externa o al cumplirse `ms`.
// Para sondas de dominio: un candidato caído no puede bloquear los demás
// durante los 20s del timeout por defecto.
const _shortSignalTimers = new WeakMap()
const releaseShortSignal = (signal) => {
  const rec = signal && _shortSignalTimers.get(signal)
  if (rec) {
    _shortSignalTimers.delete(signal)
    clearTimeout(rec.timer)
    // El listener sobre la señal padre también se suelta — sondas en ráfaga
    // sobre una señal larga acumulaban listeners vivos.
    rec.parent?.removeEventListener('abort', rec.onAbort)
  }
}
export function shortSignal(signal, ms) {
  const ctl = new AbortController()
  const onOuterAbort = () => {
    _shortSignalTimers.delete(ctl.signal)
    clearTimeout(timer)
    ctl.abort(signal.reason)
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onOuterAbort)
    ctl.abort(new Error(`probe timeout ${ms}ms`))
  }, ms)
  timer.unref?.() // en tests Node un timer pendiente no debe retener el proceso
  _shortSignalTimers.set(ctl.signal, { timer, parent: signal, onAbort: onOuterAbort })
  if (signal?.aborted) onOuterAbort()
  else signal?.addEventListener('abort', onOuterAbort, { once: true })
  return ctl.signal
}

/**
 * Fetch JSON with platform-aware HTTP client.
 * @param {string} url
 * @param {Object} headers
 * @param {AbortSignal} [signal] - optional abort signal (web/fetch only)
 */
export function httpGetJson(url, headers = {}, signal, bypassVpn = false, strictNative = false) {
  signal = effectiveSignal(signal)
  // Si es un shortSignal, su timer se libera al terminar la petición —
  // si no, seguiría vivo hasta cumplir su plazo aunque el fetch ya acabó.
  return _httpGetJson(url, headers, signal, bypassVpn, strictNative)
    .finally(() => releaseShortSignal(signal))
}

async function parseJsonResponseData(rawData, isGz) {
  if (isGz) {
    let blob
    if (rawData instanceof Blob) {
      blob = rawData
    } else if (typeof rawData === 'string') {
      try {
        const binary = atob(rawData)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        blob = new Blob([bytes])
      } catch {
        blob = new Blob([rawData])
      }
    } else {
      blob = rawData
    }
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip')
      const decompressed = blob.stream().pipeThrough(ds)
      const text = await new Response(decompressed).text()
      try { return JSON.parse(text) } catch { throw new Error('Respuesta gzip no es JSON válido') }
    }
    throw new Error('DecompressionStream not available for gzip')
  }
  const data = rawData || ''
  try { return typeof data === 'string' ? JSON.parse(data) : data }
  catch { throw new Error('Respuesta no es JSON válido') }
}

async function _httpGetJson(url, headers = {}, signal, bypassVpn = false, strictNative = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    // El .gz solo cuenta en el PATH — un `?file=x.gz` en la query no es un
    // blob gzip; y la query tras .gz tampoco rompe la detección (EPG
    // ?date=…).
    const isGz = (() => { try { return new URL(url).pathname.endsWith('.gz') } catch { return /\.gz([?#]|$)/.test(url) } })()
    let response
    try {
      response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
        method: 'GET',
        url,
        headers: { 'User-Agent': DEFAULT_UA, ...headers },
        responseType: isGz ? 'blob' : 'text',
        bypassVpn,
      }, signal)
      if (response.status >= 400) {
        throw httpError(response)
      }
    } catch (e) {
      if (bypassVpn || strictNative || e?.code === 'WARP_NOT_CONNECTED') throw e
      if (e?.name === 'AbortError' || e?.httpStatus) throw e
      if (!(await fetchFallbackAllowed())) throw e
      const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
      if (!res.ok) {
        throw httpError({ status: res.status, data: typeof res.text === 'function' ? await res.text() : '' })
      }
      try { return await res.json() } catch { throw new Error('Respuesta no es JSON válido') }
    }
    // Parseo FUERA del try de red: un cuerpo no-JSON no debe reintentar la
    // petición (antes el catch lo recogía y hacía un segundo fetch idéntico).
    return parseJsonResponseData(response.data, isGz)
  }

  if (isElectron() && bypassVpn) {
    const isGz = (() => { try { return new URL(url).pathname.endsWith('.gz') } catch { return /\.gz([?#]|$)/.test(url) } })()
    const response = await electronDirectRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      responseType: isGz ? 'blob' : 'text',
      bypassVpn: true,
    }, signal)
    if (response.status >= 400) throw httpError(response)
    return parseJsonResponseData(response.data, isGz)
  }

  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
  if (!res.ok) {
    throw httpError({ status: res.status, data: typeof res.text === 'function' ? await res.text() : '' })
  }
  try { return await res.json() } catch { throw new Error('Respuesta no es JSON válido') }
}

/**
 * POST JSON with platform-aware HTTP client.
 */
export function httpPostJson(url, body, headers = {}, form = false, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpPostJson(url, body, headers, form, signal, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpPostJson(url, body, headers = {}, form = false, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    const response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
      bypassVpn,
      method: 'POST',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      // parseBodyForCapacitor respeta strings form-urlencode y deja pasar
      // texto no-JSON — antes JSON.parse() lanzaba SyntaxError con esos bodies.
      data: form ? body : parseBodyForCapacitor(body, headers),
      responseType: 'json',
    }, signal)
    if (response.status >= 400) {
      throw httpError(response)
    }
    try { return typeof response.data === 'string' ? JSON.parse(response.data) : response.data }
    catch { throw new Error('Respuesta no es JSON válido') }
  }
  if (isElectron() && bypassVpn) {
    const directBody = form ? body : (typeof body === 'string' ? body : JSON.stringify(body))
    const direct = await electronDirectRequest({
      method: 'POST',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      data: directBody,
      responseType: 'text',
      bypassVpn: true,
    }, signal)
    if (direct.status >= 400) throw httpError(direct)
    try { return typeof direct.data === 'string' ? JSON.parse(direct.data) : direct.data }
    catch { throw new Error('Respuesta no es JSON válido') }
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    // Body ya-stringificado se manda literal — doble stringify rompía
    // remotePlay/pair en web y Electron (Android re-parseaba y zafaba).
    body: form ? body : (typeof body === 'string' ? body : JSON.stringify(body)),
    signal,
  })
  if (!response.ok) throw httpError({
    status: response.status,
    data: typeof response.text === 'function' ? await response.text() : '',
  })
  try { return await response.json() } catch { throw new Error('Respuesta no es JSON válido') }
}

/**
 * Fetch text with platform-aware HTTP client.
 */
export async function httpGetText(url, headers = {}, signal, bypassVpn = false) {
  const { data } = await httpGetWithHeaders(url, headers, signal, bypassVpn)
  return data
}

// CapacitorHttp auto-parsea bodies application/json a objetos aunque se pida
// responseType:'text' — los callers de las funciones *Text esperan string
// (JSON.parse propio, regex sobre HTML). Sin esto, en Android
// JSON.parse(httpGetText(...)) lanzaba contra una API JSON y tragaba el
// catch (estrenosanime st:0: el ajax de servers devolvia objeto parseado).
const toText = (d) => (typeof d === 'string' ? d : (d == null ? '' : JSON.stringify(d)))

/**
 * GET text and return both body text and response headers.
 * Used for login flows that need to capture Set-Cookie headers.
 */
export function httpGetWithHeaders(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpGetWithHeaders(url, headers, signal, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpGetWithHeaders(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    try {
      const response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
        method: 'GET',
        url,
        headers: { 'User-Agent': DEFAULT_UA, ...headers },
        responseType: 'text',
        bypassVpn,
      }, signal)
      if (response.status >= 400) {
        // 4xx/5xx nativo no es un fallo de transporte: no reintentar por
        // fetch (petición doble + posible fuga directa en modo fail-closed).
        // httpError conserva el body (sitios como homecine sirven 500 con
        // la página válida dentro — fetchHtml puede rescatarlo).
        throw httpError(response)
      }
      return { data: toText(response.data), headers: response.headers || {} }
    } catch (e) {
      if (bypassVpn || e?.name === 'AbortError' || e?.code === 'WARP_NOT_CONNECTED' || e?.httpStatus) throw e
      if (!(await fetchFallbackAllowed())) throw e
      const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
      if (!res.ok) throw httpError({ status: res.status, data: await res.text().catch(() => '') })
      const text = await res.text()
      const hdrs = {}
      res.headers?.forEach?.((v, k) => { hdrs[k] = v })
      // Los sitios Laravel/CSRF necesitan el jar completo: forEach colapsa
      // los múltiples set-cookie — preservarlos aparte sin romper a los
      // consumidores que leen 'set-cookie' como string.
      if (typeof res.headers?.getSetCookie === 'function') {
        const all = res.headers.getSetCookie()
        if (all.length) hdrs['set-cookie-all'] = all
      }
      return { data: text, headers: hdrs }
    }
  }
  if (isElectron() && bypassVpn) {
    const response = await electronDirectRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      responseType: 'text',
      bypassVpn: true,
    }, signal)
    if (response.status >= 400) throw httpError(response)
    return { data: toText(response.data), headers: response.headers || {} }
  }
  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
  if (!res.ok) throw httpError({ status: res.status, data: await res.text().catch(() => '') })
  const text = await res.text()
  const hdrs = {}
  res.headers?.forEach?.((v, k) => { hdrs[k] = v })
  if (typeof res.headers?.getSetCookie === 'function') {
  const all = res.headers.getSetCookie()
  if (all.length) hdrs['set-cookie-all'] = all
  }
  return { data: text, headers: hdrs }
}

// ─── GET con redirects revalidados por hop (opt-in) ─────────────────────────
// CapacitorHttp sí expone `disableRedirects` (ver typings de @capacitor/core),
// así que en Android el seguimiento es manual de verdad. En Node el 30x llega
// con Location; en un renderer Chromium (web y, según configuración de
// webSecurity, también Electron) la spec puede entregar `opaqueredirect` sin
// Location. En ese caso se reintenta en modo follow y solo se puede validar
// `response.url` final: los hops intermedios ya los siguió el navegador, así
// que la protección SSRF en esa plataforma es post-mortem (limitación de la
// arquitectura renderer-fetch; no existe hoy un IPC genérico al net.fetch del
// main de Electron). La validación es de la URL literal (isFetchableUrl en
// callers): no puede resolver DNS ni detectar rebinding de un host público.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

function headerValue(headers, name) {
  if (!headers) return null
  const wanted = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted) return Array.isArray(v) ? v[0] : v
  }
  return null
}

function assertUrlAllowed(url, validateUrl) {
  if (!validateUrl(url)) {
    const err = new Error('redirect target blocked by URL policy')
    err.code = 'URL_BLOCKED'
    throw err
  }
}

function redirectResponseError(status) {
  const err = new Error(`HTTP ${status} redirect without Location`)
  err.httpStatus = status
  return err
}

// Política de redirect tipo fetch: cookies/authorization no cruzan de origen.
// Los resolvers a veces parten con credenciales del host del embed; reenviarlas
// al CDN o a un dominio de tracking del 302 las filtraría.
function headersForRedirectHop(headers, fromUrl, toUrl) {
  try {
    if (new URL(fromUrl).origin === new URL(toUrl).origin) return headers
  } catch { return headers }
  return Object.fromEntries(Object.entries(headers || {})
    .filter(([k]) => !/^(authorization|proxy-authorization|cookie)$/i.test(k)))
}

function collectFetchHeaders(res) {
  const hdrs = {}
  res.headers?.forEach?.((v, k) => { hdrs[k] = v })
  if (typeof res.headers?.getSetCookie === 'function') {
    const all = res.headers.getSetCookie()
    if (all.length) hdrs['set-cookie-all'] = all
  }
  return hdrs
}

async function fetchResourceRedirectChecked(startUrl, headers, signal, validateUrl, maxRedirects, responseType = 'text') {
  let current = startUrl
  let hopHeaders = headers
  let redirects = 0
  for (;;) {
    assertUrlAllowed(current, validateUrl)
    const res = await fetch(current, {
      headers: { 'User-Agent': DEFAULT_UA, ...hopHeaders },
      signal,
      redirect: 'manual',
    })
    // Renderer Chromium: la spec puede ocultar Location en redirect manual.
    // No hay forma segura de inspeccionar los hops desde aquí; repetir en
    // modo follow y al menos rechazar si la URL final ya no es fetchable.
    // En Node el 30x sí llega con status+Location y no se entra en esta rama.
    if (res.type === 'opaqueredirect') {
      const followed = await fetch(current, {
        headers: { 'User-Agent': DEFAULT_UA, ...hopHeaders },
        signal,
      })
      const finalUrl = followed.url || current
      assertUrlAllowed(finalUrl, validateUrl)
      if (!followed.ok) {
        throw httpError({ status: followed.status, data: await followed.text().catch(() => '') })
      }
      const data = responseType === 'blob' ? await followed.blob() : await followed.text()
      return { data, headers: collectFetchHeaders(followed), finalUrl }
    }
    if (REDIRECT_STATUSES.has(res.status)) {
      if (++redirects > maxRedirects) throw new Error(`too many redirects (${maxRedirects})`)
      const loc = res.headers.get('location')
      if (!loc) throw redirectResponseError(res.status)
      let next
      try { next = new URL(loc, current).href } catch { throw new Error('invalid redirect Location') }
      assertUrlAllowed(next, validateUrl)
      try { await res.body?.cancel?.() } catch { /* best-effort */ }
      hopHeaders = headersForRedirectHop(hopHeaders, current, next)
      current = next
      continue
    }
    if (!res.ok) {
      throw httpError({ status: res.status, data: await res.text().catch(() => '') })
    }
    const finalUrl = res.url || current
    // Si una implementación ignorara redirect:'manual' y siguiera sola, la
    // URL final igualmente debe pasar el gate antes de devolver el body.
    assertUrlAllowed(finalUrl, validateUrl)
    const data = responseType === 'blob' ? await res.blob() : await res.text()
    return { data, headers: collectFetchHeaders(res), finalUrl }
  }
}

async function nativeResourceRedirectChecked(startUrl, headers, signal, validateUrl, maxRedirects, bypassVpn, responseType = 'text') {
  let current = startUrl
  let hopHeaders = headers
  let redirects = 0
  for (;;) {
    assertUrlAllowed(current, validateUrl)
    let response
    try {
      response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
        method: 'GET',
        url: current,
        headers: { 'User-Agent': DEFAULT_UA, ...hopHeaders },
        responseType,
        disableRedirects: true,
        bypassVpn,
      }, signal)
    } catch (e) {
      if (bypassVpn || e?.name === 'AbortError' || e?.code === 'WARP_NOT_CONNECTED' || e?.httpStatus) throw e
      if (!(await fetchFallbackAllowed())) throw e
      // Mismo fallback controlado que httpGetText: solo cuando WARP está
      // confirmado caído. Continúa desde el hop actual, no desde la URL inicial.
      return fetchResourceRedirectChecked(current, hopHeaders, signal, validateUrl, maxRedirects - redirects, responseType)
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      if (++redirects > maxRedirects) throw new Error(`too many redirects (${maxRedirects})`)
      const loc = headerValue(response.headers, 'location')
      if (!loc) throw redirectResponseError(response.status)
      let next
      try { next = new URL(loc, current).href } catch { throw new Error('invalid redirect Location') }
      assertUrlAllowed(next, validateUrl)
      hopHeaders = headersForRedirectHop(hopHeaders, current, next)
      current = next
      continue
    }
    if (response.status >= 400) throw httpError(response)
    const finalUrl = response.url || current
    assertUrlAllowed(finalUrl, validateUrl)
    // CapacitorHttp puede decodificar binario como UTF-8 cuando el servidor
    // miente el Content-Type. Conservar el fallback controlado de
    // httpGetBlobWithHeaders, pero siguiendo también redirects con gate.
    if (responseType === 'blob' && !isBase64(response.data)) {
      try {
        if (await fetchFallbackAllowed()) {
          const fallback = await fetchResourceRedirectChecked(
            current, hopHeaders, signal, validateUrl, maxRedirects - redirects, 'blob')
          return {
            data: fallback.data,
            headers: { ...(response.headers || {}), ...(fallback.headers || {}) },
            finalUrl: fallback.finalUrl,
          }
        }
      } catch (fe) {
        if (fe?.name === 'AbortError') throw fe
      }
    }
    return {
      data: responseType === 'blob' ? response.data : toText(response.data),
      headers: response.headers || {},
      finalUrl,
    }
  }
}

// Variante Electron del redirect-check nativo: cloud:direct-fetch puede
// devolver el 3xx sin seguirlo, así cada hop pasa por el validador del caller
// igual que en Android en vez de delegar ciegamente en el redirector del main.
async function electronResourceRedirectChecked(startUrl, headers, signal, validateUrl, maxRedirects, responseType = 'text') {
  let current = startUrl
  let hopHeaders = headers
  let redirects = 0
  for (;;) {
    assertUrlAllowed(current, validateUrl)
    const response = await electronDirectRequest({
      method: 'GET',
      url: current,
      headers: { 'User-Agent': DEFAULT_UA, ...hopHeaders },
      responseType,
      disableRedirects: true,
      bypassVpn: true,
    }, signal)
    if (REDIRECT_STATUSES.has(response.status)) {
      if (++redirects > maxRedirects) throw new Error(`too many redirects (${maxRedirects})`)
      const loc = headerValue(response.headers, 'location')
      if (!loc) throw redirectResponseError(response.status)
      let next
      try { next = new URL(loc, current).href } catch { throw new Error('invalid redirect Location') }
      assertUrlAllowed(next, validateUrl)
      hopHeaders = headersForRedirectHop(hopHeaders, current, next)
      current = next
      continue
    }
    if (response.status >= 400) throw httpError(response)
    const finalUrl = response.url || current
    assertUrlAllowed(finalUrl, validateUrl)
    return {
      data: responseType === 'blob' ? response.data : toText(response.data),
      headers: response.headers || {},
      finalUrl,
    }
  }
}

/**
 * GET text following redirects manually and validating every hop.
 * `validateUrl` is mandatory and receives each absolute URL before fetching it.
 * Returns `{ data, headers, finalUrl }`. Opt-in: use it for URLs derived from
 * remote/hostile markup; regular callers keep the lighter platform client.
 */
export function httpGetTextRedirectChecked(url, headers = {}, signal, validateUrl, maxRedirects = 5, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpGetTextRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpGetTextRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn) {
  if (typeof validateUrl !== 'function') throw new TypeError('httpGetTextRedirectChecked requires validateUrl')
  if (isAndroidNative()) {
    return nativeResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn, 'text')
  }
  if (isElectron() && bypassVpn) {
    return electronResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, 'text')
  }
  return fetchResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, 'text')
}

/**
 * Blob variant of httpGetTextRedirectChecked for small binary tokens/payloads
 * derived from hostile markup. Same redirect validation and return shape.
 */
export function httpGetBlobWithHeadersRedirectChecked(url, headers = {}, signal, validateUrl, maxRedirects = 5, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpGetBlobWithHeadersRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpGetBlobWithHeadersRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn) {
  if (typeof validateUrl !== 'function') throw new TypeError('httpGetBlobWithHeadersRedirectChecked requires validateUrl')
  if (isAndroidNative()) {
    return nativeResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, bypassVpn, 'blob')
  }
  if (isElectron() && bypassVpn) {
    return electronResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, 'blob')
  }
  return fetchResourceRedirectChecked(url, headers, signal, validateUrl, maxRedirects, 'blob')
}

/**
 * POST text/form with platform-aware HTTP client. Returns text response.
 */
// Return the body ready for CapacitorHttp: form-encoded strings go raw
// (CapacitorHttp would otherwise serialize objects as JSON and break form
// POSTs); JSON strings are parsed into objects.
function parseBodyForCapacitor(body, headers = {}) {
  if (typeof body !== 'string') return body
  if (headers['Content-Type']?.includes('form')) return body
  try { return JSON.parse(body) } catch { return body }
}

export function httpPostText(url, body, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpPostText(url, body, headers, signal, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpPostText(url, body, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    // Sin fallback fetch en POSTs: reintentar reenviaría el body (doble
    // submit). Abort/errores nativos se propagan al caller.
    const response = await nativeRequest({
      ...NATIVE_TIMEOUTS,
      method: 'POST',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      data: parseBodyForCapacitor(body, headers),
      responseType: 'text',
      bypassVpn,
    }, signal)
    if (response.status >= 400) throw httpError(response)
    return toText(response.data)
  }
  if (isElectron() && bypassVpn) {
    const response = await electronDirectRequest({
      method: 'POST',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      data: body,
      responseType: 'text',
      bypassVpn: true,
    }, signal)
    if (response.status >= 400) throw httpError(response)
    return toText(response.data)
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    body,
    signal,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw httpError({ status: res.status, data: text })
  }
  return res.text()
}

/**
 * POST text/form and return both body text and response headers.
 * Used for login flows that need to capture Set-Cookie headers.
 */
export function httpPostWithHeaders(url, body, headers = {}, signal) {
  signal = effectiveSignal(signal)
  return _httpPostWithHeaders(url, body, headers, signal)
    .finally(() => releaseShortSignal(signal))
}

async function _httpPostWithHeaders(url, body, headers = {}, signal) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    // Sin fallback fetch en POSTs: reintentar reenviaría el body (doble
    // submit). Errores nativos se propagan al caller.
    const response = await nativeRequest({
      ...NATIVE_TIMEOUTS,
      method: 'POST',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      data: parseBodyForCapacitor(body, headers),
      responseType: 'text',
    }, signal)
    if (response.status >= 400) throw httpError(response)
    return { data: toText(response.data), headers: response.headers || {} }
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    body,
    signal,
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw httpError({ status: res.status, data: errText })
  }
  const text = await res.text()
  const hdrs = {}
  res.headers?.forEach?.((v, k) => { hdrs[k] = v })
  if (typeof res.headers?.getSetCookie === 'function') {
  const all = res.headers.getSetCookie()
  if (all.length) hdrs['set-cookie-all'] = all
  }
  return { data: text, headers: hdrs }
}

// Un blob de CapacitorHttp es base64; cualquier otra cosa significa que el
// servidor mintió el Content-Type (p.ej. "application/json" sobre binario) y
// Capacitor decodificó el cuerpo como texto, corrompiendo los bytes.
const isBase64 = (s) => typeof s === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(s)

// Fallback a fetch() plano en Android: solo cuando WARP está confirmado
// caído. Con el túnel "arriba" la petición iba dirigida al proxy — si el
// override del WebView ya se limpió (markDisconnected) o el estado JS está
// stale, el fetch sale por la IP física a un endpoint que el usuario quiere
// anonimizado. Con WARP caído el fail-open ya es el diseño.
async function fetchFallbackAllowed() {
  if (!isAndroidNative()) return true
  try { await refreshWarpStatus() } catch { /* estado desconocido → prudente */ }
  return !isWarpConnected()
}

async function fetchBlobFallback(url, headers, signal) {
  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res
}

/**
 * Fetch blob/binary with platform-aware HTTP client.
 */
export function httpGetBlob(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpGetBlob(url, headers, signal, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpGetBlob(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    try {
      const response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
        method: 'GET',
        url,
        headers: { 'User-Agent': DEFAULT_UA, ...headers },
        responseType: 'blob',
        bypassVpn,
      }, signal)
      if (response.status >= 400) {
        const err = new Error(`HTTP ${response.status}`); err.httpStatus = response.status
        throw err
      }
      if (isBase64(response.data)) return response.data
      // Contenido corrupto por decodificación de texto: reintentar con fetch
      // (los endpoints afectados exponen CORS abierto) — solo si la ruta
      // directa está permitida (WARP caído), si no es fuga de IP.
      try {
        if (await fetchFallbackAllowed()) {
          return await (await fetchBlobFallback(url, headers, signal)).blob()
        }
      } catch (fe) {
        if (fe?.name === 'AbortError') throw fe
      }
      return response.data
    } catch (e) {
      if (e?.name === 'AbortError' || e?.code === 'WARP_NOT_CONNECTED' || e?.httpStatus) throw e
      if (!(await fetchFallbackAllowed())) throw e
    }
  }

  if (isElectron() && bypassVpn) {
    const response = await electronDirectRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      responseType: 'blob',
      bypassVpn: true,
    }, signal)
    if (response.status >= 400) {
      const err = new Error(`HTTP ${response.status}`); err.httpStatus = response.status
      throw err
    }
    return response.data
  }

  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.blob()
}

/**
 * Fetch blob/binary and return both body and response headers.
 * Needed by providers that return session tokens in headers (e.g. FCTV).
 */
export function httpGetBlobWithHeaders(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  return _httpGetBlobWithHeaders(url, headers, signal, bypassVpn)
    .finally(() => releaseShortSignal(signal))
}

async function _httpGetBlobWithHeaders(url, headers = {}, signal, bypassVpn = false) {
  signal = effectiveSignal(signal)
  if (isAndroidNative()) {
    try {
      const response = await nativeRequest({
        ...NATIVE_TIMEOUTS,
        method: 'GET',
        url,
        headers: { 'User-Agent': DEFAULT_UA, ...headers },
        responseType: 'blob',
        bypassVpn,
      }, signal)
      if (response.status >= 400) {
        const err = new Error(`HTTP ${response.status}`); err.httpStatus = response.status
        throw err
      }
      if (isBase64(response.data)) return { data: response.data, headers: response.headers || {} }
      // Mismo fallback de fetch que httpGetBlob (CORS abierto en el endpoint)
      // — gateado por ruta: sin WARP caído es fuga de IP.
      try {
        if (!(await fetchFallbackAllowed())) {
          return { data: response.data, headers: response.headers || {} }
        }
        const res = await fetchBlobFallback(url, headers, signal)
        const hdrs = { ...(response.headers || {}) }
        res.headers?.forEach?.((v, k) => { hdrs[k] = v })
        // Los sitios Laravel/CSRF necesitan el jar completo: forEach colapsa
        // los múltiples set-cookie — preservarlos aparte sin romper a los
        // consumidores que leen 'set-cookie' como string.
        if (typeof res.headers?.getSetCookie === 'function') {
          const all = res.headers.getSetCookie()
          if (all.length) hdrs['set-cookie-all'] = all
        }
        return { data: await res.blob(), headers: hdrs }
      } catch (fe) {
        if (fe?.name === 'AbortError') throw fe
        return { data: response.data, headers: response.headers || {} }
      }
    } catch (e) {
      if (e?.name === 'AbortError' || e?.code === 'WARP_NOT_CONNECTED' || e?.httpStatus) throw e
      if (!(await fetchFallbackAllowed())) throw e
    }
  }

  if (isElectron() && bypassVpn) {
    const response = await electronDirectRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      responseType: 'blob',
      bypassVpn: true,
    }, signal)
    if (response.status >= 400) {
      const err = new Error(`HTTP ${response.status}`); err.httpStatus = response.status
      throw err
    }
    return { data: response.data, headers: response.headers || {} }
  }

  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, ...headers }, signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const hdrs = {}
  res.headers?.forEach?.((v, k) => { hdrs[k] = v })
  if (typeof res.headers?.getSetCookie === 'function') {
  const all = res.headers.getSetCookie()
  if (all.length) hdrs['set-cookie-all'] = all
  }
  return { data: await res.blob(), headers: hdrs }
}
