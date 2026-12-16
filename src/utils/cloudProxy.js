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
import { setItemSync } from './storage.js'

function api() {
  const bridge = window.octostream?.cloudProxy
  return bridge || NativeCloudProxy
}

// Intención del usuario respecto a la red: el watchdog de warpStatus
// solo reconecta un plano caído cuando la última acción fue encender.
const NET_INTENT_KEY = 'octostream_net_intent'
const setNetIntent = (on) => { try { setItemSync(NET_INTENT_KEY, on ? '1' : '0') } catch { /* sin storage */ } }
export const CloudProxy = {
  // opts.exitLoc: ubicación de salida WARP — "auto" (colo más cercano),
  // "random" (doble salto, otro país cualquiera) o código ISO ("DE","NL"…)
  // verificado contra el trace de Cloudflare por el propio aether.
  connect: (opts) => { setNetIntent(true); return api().connect(opts) },
  disconnect: () => { setNetIntent(false); return api().disconnect() },
  disconnectBackground: () => { setNetIntent(false); return api().disconnectBackground() },
  getStatus: () => api().getStatus(),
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
