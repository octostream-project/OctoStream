// Fachada multiplataforma de CloudProxy (WARP/Aether):
// - Electron: window.octostream.cloudProxy (IPC al proceso principal, que
//   lanza el binario aether empaquetado igual que hace el plugin Android).
// - Android: plugin Capacitor @octostream/cloud-proxy (libaether.so).
// - Web: stub del plugin — devuelve 'unsupported'.
// La superficie es la del plugin: connect/disconnect/disconnectBackground/
// getStatus.
//
// IMPORTANTE: import ESTÁTICO del plugin — registra 'CloudProxy' al cargar
// la app igual que hacía la versión estable. Un import dinámico en frío
// (chunk + __vite__mapDeps) resultó frágil en WebViews de Android TV
// antiguos y podía dejar la app bloqueada en "Conectando WARP".

import { CloudProxy as NativeCloudProxy } from '@octostream/cloud-proxy'

function api() {
  const bridge = window.octostream?.cloudProxy
  return bridge || NativeCloudProxy
}

// Intención del usuario respecto a la red: el watchdog de warpStatus
// solo reconecta un plano caído cuando la última acción fue encender.
// EN MEMORIA, no persistente: todas las desconexiones de la app están
// documentadas como "solo esta sesión" (skipWarp, toggleVpn de Settings)
// — persistir '0' en storage envenenaba el arranque siguiente: el
// auto-connect se autocensuraba en netIntentOn() y WARP no volvía a
// conectar jamás sin reinstalar la app (observado en vivo en el Pixel:
// overlay "reconnect failed" en bucle sin una sola llamada al nativo).
let netIntentMem = true
const setNetIntent = (on) => { netIntentMem = on }
export const netIntentOn = () => netIntentMem
export const CloudProxy = {
  // opts.exitLoc: ubicación de salida WARP — "auto" (colo más cercano),
  // "random" (doble salto, otro país cualquiera) o código ISO ("DE","NL"…)
  // verificado contra el trace de Cloudflare por el propio aether.
  connect: (opts) => {
    setNetIntent(true)
    import('./nativeLog.js').then(({ nlog }) =>
      nlog('WARP', 'acción de usuario: conectar' + (opts?.exitLoc ? ` | exit=${opts.exitLoc}` : ''))).catch(() => {})
    return api().connect(opts)
  },
  disconnect: () => {
    setNetIntent(false)
    import('./nativeLog.js').then(({ nlog }) => nlog('WARP', 'acción de usuario: desconectar')).catch(() => {})
    return api().disconnect()
  },
  // disconnectBackground es una acción INTERNA (rotación de exit, ahorro
  // de batería) — no es un gesto del usuario: antes ponía net_intent='0'
  // y una rotación fallida dejaba el watchdog apagado toda la sesión.
  disconnectBackground: () => api().disconnectBackground(),
  getStatus: () => api().getStatus(),
  // Evento push del plugin ('warpStatus'): el estado JS se entera del flap
  // nativo al instante en vez de esperar al poll de hasta 60s.
  addListener: (event, cb) =>
    typeof api().addListener === 'function'
      ? api().addListener(event, cb)
      : Promise.resolve({ remove() {} }),
  setStrictMode: (enabled) =>
    typeof api().setStrictMode === 'function'
      ? api().setStrictMode({ enabled })
      : Promise.resolve({ enabled: false }),
  // Fetch ligado a la red física (hosts con geo-bypass). Só existe en
  // Android; rejeita noutras plataformas — o chamador deve fazer fallback.
  directFetch: (opts) =>
    typeof api().directFetch === 'function'
      ? api().directFetch(opts)
      : Promise.reject(new Error('directFetch unsupported')),
}
