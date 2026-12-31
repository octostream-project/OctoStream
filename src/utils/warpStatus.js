// Shared WARP/Aether connection status helper.
// Used by Home.jsx, LiveTV.jsx, Details.jsx, Search.jsx to block requests
// until WARP is ready, preventing IP leaks in ALL scenarios:
// - App startup: WARP connects first, then catalogs load
// - Background→Foreground (repose): WARP reconnects, then requests proceed
// - Manual disconnect: requests blocked, only TDT Spain works (direct)
// - Desktop/Electron dev: Aether SOCKS5 on 127.0.0.1:1819 acts as WARP

import { isAndroidNative, isElectron } from './platform.js'
import { CloudProxy, netIntentOn as netIntentOnMem } from './cloudProxy.js'
import { getItemSync } from './storage.js'

let _connected = false
let _connecting = false
let _planeHeld = false
let _listeners = []
let _pollTimer = null
let _refreshing = null
let _reconnecting = null
const _waiters = new Set()

// Kill-switch estricto (ajuste): si el túnel cae, el proxy muerto se
// conserva y TODA petición falla en vez de salir por la IP real.
export function warpStrictEnabled() {
  try { return getItemSync('octostream_warp_strict') === 'true' } catch { return false }
}

let _strictApplied = null
async function applyStrictSetting() {
  if (!isAndroidNative()) return
  const want = warpStrictEnabled()
  if (_strictApplied === want) return
  _strictApplied = want
  try { await CloudProxy.setStrictMode(want) } catch { /* ignorado */ }
}

// On non-Android (Electron/desktop), the Electron main process routes
// renderer traffic through the Aether SOCKS5 proxy (127.0.0.1:1819) when it
// is present. We detect "WARP connected" by probing a Cloudflare endpoint
// that only resolves through the tunnel. This keeps the anti-leak gating
// consistent across platforms: pages wait for WARP before loading catalogs.
async function probeDesktopWarp() {
  try {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 4000)
    const response = await fetch('https://cloudflare.com/cdn-cgi/trace', {
      signal: controller.signal,
      cache: 'no-store',
    })
    const trace = await response.text()
    clearTimeout(t)
    return response.ok && /(?:^|\n)warp=on(?:\n|$)/.test(trace)
  } catch {
    return false
  }
}

function notifyWaiters(connected) {
  if (!connected) return
  for (const resolve of _waiters) resolve(true)
  _waiters.clear()
}

function setConnected(connected) {
  const changed = _connected !== connected
  _connected = connected
  if (changed) {
    import('./nativeLog.js').then(({ nlog }) =>
      nlog('WARP', connected
        ? 'estado: CONECTADO — el tráfico de la app sale por el túnel'
        : 'estado: DESCONECTADO — tráfico directo o bloqueado')).catch(() => {})
  }
  notifyWaiters(connected)
  if (!changed) return
  for (const listener of _listeners) {
    try { listener(connected) } catch { /* ignorado */ }
  }
}

async function refresh() {
  if (_refreshing) return _refreshing
  if (!isAndroidNative()) {
    // Electron: estado real del proceso aether vía IPC (connecting incluido);
    // fallback al probe cloudflare.com/trace si no hay bridge (web).
    const bridge = window.octostream?.cloudProxy
    _refreshing = (bridge ? bridge.getStatus().then(s => ({ up: !!s.connected, connecting: !!s.connecting, held: !!s.held })) : probeDesktopWarp().then(up => ({ up, connecting: false, held: false })))
      .then(({ up, connecting, held }) => {
        _connecting = connecting
        // routingHeld del main; `connecting` implica plano armado al
        // puerto muerto (fail-closed durante el handshake).
        _planeHeld = held || connecting
        setConnected(up)
        return _connected
      })
      .catch(() => {
        // Fallo de IPC ≠ confirmado desconectado: conservar el último
        // estado conocido — forzar false dejaba fetchFallbackAllowed
        // fail-open ante un getStatus transitoriamente roto.
        return _connected
      })
      .finally(() => { _refreshing = null })
    return _refreshing
  }
  // Fachada estática (import dinámico en frío = regresión del "Conectando
  // WARP" eterno de la 1.61 en WebViews de TV antiguos).
  _refreshing = Promise.resolve()
    .then(() => applyStrictSetting())
    .then(() => CloudProxy.getStatus())
    .then(status => {
      _connecting = !!status.connecting
      _planeHeld = !!status.held
      setConnected(!!status.connected)
      return _connected
    })
    .catch(() => {
      // Igual que en Electron: error de IPC conserva el último estado —
      // false forzado era fail-open en fetchFallbackAllowed y congelaba
      // _planeHeld=true tras errores persistentes.
      return _connected
    })
    .finally(() => { _refreshing = null })
  return _refreshing
}

function schedulePoll(delay = 0) {
  if (_pollTimer || _listeners.length === 0) return
  _pollTimer = setTimeout(async () => {
    _pollTimer = null
    await refresh()
    schedulePoll(_connected ? 60000 : 10000)
  }, delay)
}

function stopPolling() {
  if (_pollTimer) clearTimeout(_pollTimer)
  _pollTimer = null
}

export function isWarpConnected() {
  return _connected
}

// Plano proxy retenido/armado (proxyHeld || proxyPlaneArmed nativo):
// durante un swap/reconnect las peticiones SIGUEN yendo al puerto del
// proxy aunque connected=false — es la ruta real, no la creencia del
// flag. Sellar warpBound con isWarpConnected() solo marcaba "directo"
// URLs que en realidad salieron ligadas al túnel → el recovery nativo
// las reconstruía en claro.
export function isWarpPlaneHeld() {
  return _connected || _planeHeld
}

// Reconnect centralizado: single-flight + backoff exponencial (5s→120s
// cap) + respeta la intención del usuario — 'octostream_net_intent'='0'
// es "Continuar sin WARP" y NINGÚN auto-reconnect debe rearmar el túnel
// (antes waitForWarp lo relanzaba y connect() volvía a poner intent='1',
// anulando la elección del usuario en el primer httpGetJson posterior).
// Los lazos previos (waitForWarp, watchdog 45s, App onResume con
// retryTimer 15s infinito, connectWarpForBlocked de plurtasko) llamaban
// connect() directo sin coordinación ni límite.
let _reconnectBackoffMs = 5_000
let _nextReconnectAt = 0

function netIntentOn() {
  // Memoria de sesión (cloudProxy.js) — ver comentario allí: persistir
  // este flag envenenaba el auto-connect del arranque siguiente.
  try { return netIntentOnMem() } catch { return true }
}

export function ensureWarpConnected({ force = false } = {}) {
  // Electron: el bridge del proceso principal SÍ puede conectar aether —
  // antes el return false de no-Android dejaba el catálogo scrapeando con
  // la IP real hasta la primera reproducción.
  const bridge = typeof window !== 'undefined' ? window.octostream?.cloudProxy : null
  if (!isAndroidNative() && !bridge) return Promise.resolve(false)
  if (!netIntentOn()) return Promise.resolve(false)
  if (_connected) return Promise.resolve(true)
  if (_reconnecting) return _reconnecting
  const now = Date.now()
  if (!force && now < _nextReconnectAt) return Promise.resolve(false)
  _nextReconnectAt = now + _reconnectBackoffMs
  const connectP = bridge ? bridge.connect() : CloudProxy.connect()
  // Limpieza INTERNA de un connect obsoleto/tardío: jamás CloudProxy.disconnect(),
  // porque esa fachada marca una acción del usuario y apagaría net_intent.
  const disconnectP = () => (bridge?.disconnectBackground
    ? bridge.disconnectBackground()
    : CloudProxy.disconnectBackground())
  let timedOut = false
  // Si el timeout de 60s gana la carrera, el connect nativo puede seguir
  // en marcha y aterrizar minutos después: un túnel huérfano conectado
  // sin que nadie lo pidiera ni lo reflejara en el estado. Cuando ese
  // connect tardío resuelva tras el timeout, se desconecta.
  connectP.then(() => {
    if (timedOut && netIntentOn() && !_connected) {
      disconnectP().catch(() => {})
    }
  }).catch(() => {})
  _reconnecting = Promise.race([
    connectP,
    // Timeout interno: era el único await a plugin nativo sin límite del
    // archivo — un connect colgado en handshake dejaba _reconnecting
    // zombie para siempre y NADIE podía reconectar hasta reiniciar la app.
    new Promise((_, rej) => setTimeout(() => { timedOut = true; rej(new Error('connect timeout')) }, 60_000)),
  ])
    .then(() => {
      // Disconnect/skip a mitad del handshake (netIntent→false): este
      // connect quedó obsoleto — si aun así levantó el túnel lo tumbamos
      // para honrar la elección del usuario, sin rearmar WARP por detrás.
      if (!netIntentOn()) {
        disconnectP().catch(() => {})
        return false
      }
      _reconnectBackoffMs = 5_000
      _nextReconnectAt = 0
      return refresh()
    })
    .catch(() => false)
    .finally(() => { _reconnecting = null })
  _reconnectBackoffMs = Math.min(_reconnectBackoffMs * 2, 120_000)
  return _reconnecting
}

// Acción explícita del usuario (botón conectar en Ajustes): resetea el
// backoff para que responda al instante.
export function resetWarpBackoff() {
  _reconnectBackoffMs = 5_000
  _nextReconnectAt = 0
}

export function waitForWarp(timeoutMs = 15000) {
  if (_connected) return Promise.resolve(true)
  // On desktop/Electron, refresh() probes the Aether/WARP session proxy.
  // On Android, refresh() queries the native cloud-proxy plugin.
  return new Promise(resolve => {
    let settled = false
    const finish = connected => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      _waiters.delete(onConnected)
      resolve(connected)
    }
    const onConnected = () => finish(true)
    const timeout = setTimeout(() => finish(_connected), timeoutMs)
    _waiters.add(onConnected)
    // Give up early when the tunnel is neither up nor handshaking, instead
    // of burning the whole timeout on every page load. A few spaced probes
    // still cover the startup window where App.jsx is about to call
    // connect() but getStatus() has not observed "connecting" yet.
    let reconnectTried = false
    const probe = async () => {
      for (let i = 0; i < 3 && !settled; i++) {
        await refresh()
        if (_connected || _connecting) return // handshake in progress → wait for it
        // A mitad de sesión el túnel puede marcarse caído y nadie lo
        // reconectaba hasta reabrir la app. Relanzar UNA vez vía
        // ensureWarpConnected: single-flight + backoff + respeta
        // "Continuar sin WARP" (intent='0'). Se espera al connect en vuelo
        // — antes el waiter resolvía false mientras el handshake seguía
        // (WARP_NOT_CONNECTED prematuro); el timeout externo sigue acotando.
        const canReconnect = isAndroidNative()
          || (typeof window !== 'undefined' && !!window.octostream?.cloudProxy)
        if (!reconnectTried && canReconnect) {
          reconnectTried = true
          try { await ensureWarpConnected() } catch { /* ignorado */ }
          await refresh()
          if (_connected || _connecting) return
        }
        if (i < 2) await new Promise(r => setTimeout(r, 700))
      }
      finish(false)
    }
    probe()
  })
}

export function resetWarpReady() {
  setConnected(false)
  // El skip también limpia el plano: un _planeHeld/_connecting stale
  // sellaba warpBound en streams nuevos y el nativo los pinaba a un
  // proxy muerto.
  _planeHeld = false
  _connecting = false
}

// Push del plugin: 'warpStatus' se emite en markDisconnected/connect —
// el estado JS deja de diverger del nativo hasta 60s entre polls.
let _nativeStatusSub = null
function ensureNativeStatusListener() {
  if (_nativeStatusSub || !isAndroidNative()) return
  try {
    const p = CloudProxy.addListener('warpStatus', st => {
      _connecting = !!st?.connecting
      _planeHeld = !!st?.held
      setConnected(!!st?.connected)
    })
    _nativeStatusSub = p
    // addListener devuelve una promesa de handle; si rechaza, reintentar.
    if (p && typeof p.catch === 'function') p.catch(() => { _nativeStatusSub = null })
  } catch { _nativeStatusSub = null }
}

export function subscribeWarpStatus(listener) {
  if (!_listeners.includes(listener)) _listeners.push(listener)
  ensureNativeStatusListener()
  try { listener(_connected) } catch { /* ignorado */ }
  schedulePoll(0)
  return () => {
    _listeners = _listeners.filter(item => item !== listener)
    if (_listeners.length === 0) stopPolling()
  }
}

export async function refreshWarpStatus() {
  return refresh()
}

// Rotación de la IP de salida ante bloqueos (ej. bloqueo LaLiga con el
// egress quemado): reconecta el túnel pidiendo otra salida y repite con
// países distintos hasta que el host cargue. disconnectBackground conserva
// el proxy apuntando al puerto muerto — la ventana es fail-closed.
//
// Pool de salidas: 'random' primero (país cualquiera), luego países
// concretos cercanos a España para latencia decente. La última queda
// persistida en el plugin (pegajosa) — si funcionó, los siguientes
// bloqueos parten de una salida sana.
//
// Acotación: hasta POOL.length rotaciones por ventana de 2 min (evita
// reconexiones en bucle si un canal está simplemente muerto) y
// single-flight (_rotating) para waiters concurrentes.
const EXIT_POOL = ['random', 'de', 'nl', 'fr', 'gb', 'it', 'pt', 'us']
const ROTATE_MIN_INTERVAL_MS = 2 * 60 * 1000
let _rotateWindowStart = 0
let _rotateIdx = 0
let _rotating = null
// Salidas que fallaron validación data-plane en esta sesión. Una salida
// fija que no valida cuesta ~60s (cadena mim→gool antes del fallback a
// auto del plugin) — quemarla evita re-pagar ese coste en cada bloqueo.
const _burnedExits = new Set()
// La selección de salida solo existe en mim/gool (segundo salto WARP);
// masque no soporta exitLoc. En ventanas donde solo masque conecta, TODA
// rotación cae al fallback 'auto' con la misma IP (~2min muertos cada
// una). Cuando detectamos ese patrón, el pool queda inutilizado 10 min.
let _futileUntil = 0

export async function rotateWarpExit() {
  // El estado JS puede ir stale hasta 60s respecto al nativo — rotar sobre
  // un túnel muerto quemaba una rotación (disconnectBackground + connect)
  // para nada. Refrescar antes de gatear por _connected.
  await refresh()
  // netIntentOn: connect() re-arma net_intent — rotar tras "Continuar sin
  // WARP" reconectaba contra la elección del usuario.
  if (!_connected || !netIntentOn()) return false
  if (_rotating) return _rotating
  const now = Date.now()
  if (now < _futileUntil) return false // solo masque conecta — ninguna salida fija puede validar
  if (now - _rotateWindowStart >= ROTATE_MIN_INTERVAL_MS) {
    _rotateWindowStart = now
    _rotateIdx = 0
  }
  while (_rotateIdx < EXIT_POOL.length && _burnedExits.has(EXIT_POOL[_rotateIdx])) _rotateIdx++
  if (_rotateIdx >= EXIT_POOL.length) return false // pool agotado — cooldown
  const loc = EXIT_POOL[_rotateIdx++]
  _rotating = _rotateTo(loc).then(ok => {
    if (ok) return true
    _burnedExits.add(loc)
    // Una rotación fija que no valida en 30s implica mim/gool muertos
    // (el exitLoc solo existe ahí — masque lo ignora): ninguna otra
    // salida del pool puede conectar. Pool fútil 10 min.
    if (loc !== 'auto') _futileUntil = Date.now() + 10 * 60 * 1000
    return false
  }).finally(() => { _rotating = null })
  return _rotating
}

async function _rotateTo(exitLoc) {
  try {
    // Fail-closed: el proxy queda apuntando al puerto muerto durante la
    // reconexión — ninguna petición sale por la IP física en la ventana.
    await CloudProxy.disconnectBackground()
    await Promise.race([
      CloudProxy.connect({ exitLoc }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('rotate timeout')), 30000)),
    ])
    await refresh()
    if (!_connected) return false
    // ¿La salida pedida quedó aplicada? El plugin cae a 'auto' cuando la
    // fija no valida — entonces la rotación no cambió la IP de salida y
    // cualquier otra salida del pool tampoco podrá (mim/gool muertos).
    // 'random' nunca cuadra con el exitLoc reportado (es un país real) —
    // sin saltarlo, una rotación 'random' exitosa marcaba TODO el pool
    // como fútil durante 10 min.
    const st = await getWarpDetails().catch(() => null)
    if (exitLoc !== 'random' && st?.exitLoc && st.exitLoc !== exitLoc) {
      console.warn(`[WARP] salida ${exitLoc} no quedó aplicada (real: ${st.exitLoc}) — pool fútil 10 min`)
      _futileUntil = Date.now() + 10 * 60 * 1000
      return false
    }
    console.log(`[WARP] salida rotada → ${exitLoc}`)
    return true
  } catch {
    return false
  }
}

// Reintenta una operación rotando la IP de salida WARP cuando falla con el
// túnel arriba — la salida actual puede estar quemada (bloqueo por rango,
// CDN que veta el egress de Cloudflare, bloqueo LaLiga por país).
// maxRotations = intentos de rotación tras el primer fallo (defecto 3 —
// "rotar hasta que cargue", acotado por EXIT_POOL y el cooldown global).
export async function retryWithExitRotation(fn, { signal, maxRotations = 3 } = {}) {
  let lastErr
  for (let i = 0; i <= maxRotations; i++) {
    try { return await fn() } catch (e) {
      lastErr = e
      if (signal?.aborted || e?.name === 'AbortError') throw e
      if (i === maxRotations || !(await rotateWarpExit())) throw e
    }
  }
  throw lastErr
}

// Detalle del túnel para el indicador de Ajustes: transporte activo
// (masque / masque-h2 / wg), guardián foreground y racha de muertes.
// En Electron el bridge devuelve el estado del proceso aether del main.
export async function getWarpDetails() {
  try {
    if (!isAndroidNative()) {
      const bridge = window.octostream?.cloudProxy
      const st = bridge ? await bridge.getStatus().catch(() => ({})) : {}
      return { connected: !!st.connected, connecting: !!st.connecting, protocol: st.protocol || '', guard: false, tunnelFails: 0, exitLoc: st.exitLoc || '', remote: st.remote || '' }
    }
    const st = await CloudProxy.getStatus()
    return {
      connected: !!st?.connected,
      connecting: !!st?.connecting,
      protocol: st?.protocol || '',
      guard: !!st?.guard,
      tunnelFails: st?.tunnelFails || 0,
      strict: !!st?.strict,
      reconnects: st?.reconnects || 0,
      uptimeMs: st?.uptimeMs || 0,
      error: st?.error || '',
      exitLoc: st?.exitLoc || '',
      exitIp: st?.exitIp || '',
      exitCountry: st?.exitCountry || '',
      exitColo: st?.exitColo || '',
    }
  } catch {
    return null
  }
}

// ─── Watchdog de planos ──────────────────────────────────────────────────
// Sonda ligera (45s): si un plano muere mientras la sesión debería estar
// viva (el usuario encendió la red y no la apagó), dispara una reconexión.
// Respeta la intención: tras un disconnect manual ('octostream_net_intent'
// = '0') no reconecta nada. Un solo intento por caída — si fracasa espera
// a la siguiente sonda, no un bucle caliente.
let _watchTimer = null
let _wasConnected = false
export function startNetWatchdog() {
  if (_watchTimer || typeof window === 'undefined') return
  _watchTimer = setInterval(async () => {
    const st = await getWarpDetails().catch(() => null)
    if (!st) return
    const intentOn = netIntentOn()
    if (_wasConnected && !st.connected && !st.connecting && intentOn) {
      _wasConnected = false // un intento; la siguiente sonda evalúa de nuevo
      console.warn('[NetWatchdog] plano caído con sesión viva — reconectando')
      ensureWarpConnected() // single-flight + backoff global
      return
    }
    _wasConnected = st.connected
  }, 45000)
}
// ─── Test de fuga de IP ─────────────────────────────────────────────────
// Compara la IP que sale por la ruta normal de la app (proxy WARP) con la
// de la red física. Es la prueba honesta de "sin fugas": si ambas
// coinciden, el tráfico sale por la IP real aunque WARP diga conectado.
export async function checkIpLeak() {
  const parseTrace = data => {
    // CapacitorHttp puede devolver ya el JSON parseado; fetch devuelve texto.
    if (data && typeof data === 'object') {
      return {
        ip: data.ip || '',
        loc: data.loc || '',
        colo: data.colo || '',
        warp: data.warp || '',
      }
    }
    const body = String(data || '').trim()
    try { return parseTrace(JSON.parse(body)) } catch { /* ignorado */ }
    return {
      ip: (body.match(/(?:^|\n)ip=([^\n]+)/) || [])[1] || body,
      loc: (body.match(/(?:^|\n)loc=([^\n]+)/) || [])[1] || '',
      colo: (body.match(/(?:^|\n)colo=([^\n]+)/) || [])[1] || '',
      warp: (body.match(/(?:^|\n)warp=([^\n]+)/) || [])[1] || '',
    }
  }
  // cloudflare trace informa ip+loc+colo+warp; api.ipify solo devolvía la IP
  // y dejaba el diagnóstico de WARP siempre vacío.
  const TRACE_URL = 'https://cloudflare.com/cdn-cgi/trace'
  const result = { tunnel: null, app: null, direct: null }
  const desktop = !isAndroidNative()
    && (isElectron() || (typeof window !== 'undefined' && !!window.octostream))

  // Ruta normal de la app. En Android es CapacitorHttp (proxy WARP nativo);
  // en Electron es la sesión Chromium, que el main configura con el SOCKS de
  // aether cuando el túnel está armado.
  let observed = null
  try {
    if (isAndroidNative()) {
      const { CapacitorHttp } = await import('@capacitor/core')
      const r = await CapacitorHttp.get({ url: TRACE_URL, responseType: 'text', connectTimeout: 8000, readTimeout: 8000 })
      observed = parseTrace(r.data || '')
    } else {
      const r = await fetch(TRACE_URL, { cache: 'no-store' })
      observed = parseTrace(await r.text())
    }
  } catch (e) {
    observed = { error: e?.message || 'sin respuesta' }
  }

  if (desktop) {
    // En escritorio no existe una sonda "directa" separada desde el renderer:
    // toda la sesión Chromium está enrutada (o fail-closed) por el proxy de
    // aether. `app` es la observación real de esa ruta; `tunnel` conserva la
    // misma IP por compatibilidad y añade el estado de control del túnel.
    let st = null
    try { st = await CloudProxy.getStatus() } catch { /* estado no disponible */ }
    result.app = observed
    result.tunnel = {
      ...observed,
      connected: !!st?.connected,
      connecting: !!st?.connecting,
      held: !!st?.held,
    }
    result.direct = {
      unavailable: true,
      error: 'sonda directa no disponible en escritorio',
    }
    return result
  }

  result.tunnel = observed
  // Red física (directFetch con bypass — solo Android; en web no hay ruta
  // directa separada que medir).
  if (isAndroidNative()) {
    try {
      const r = await CloudProxy.directFetch({ url: TRACE_URL, bypassVpn: true, responseType: 'text' })
      result.direct = parseTrace(r.data || '')
    } catch (e) {
      result.direct = { error: e?.message || 'sin respuesta' }
    }
  }
  return result
}
