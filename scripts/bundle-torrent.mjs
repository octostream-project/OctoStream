// Bundlea electron/torrent.cjs + webtorrent en un único archivo ESM
// self-contained (electron/torrent.bundle.mjs) para el asar — la app
// empaquetada no incluye node_modules, así que hay que inlinear el motor.
// Los módulos nativos opcionales (utp, wrtc, fs-ext…) se stubbean a un
// módulo vacío: webtorrent los require()/import() en try/catch o con
// detección de feature, y funciona sin ellos (sin WebRTC ni uTP).
import { rolldown } from 'rolldown'
import { builtinModules } from 'node:module'
import path from 'node:path'

const OPTIONAL_NATIVE = new Set([
  'utp-native', 'node-datachannel', 'bufferutil', 'utf-8-validate',
  'fs-native-extensions', 'wrtc', 'webrtc-polyfill', 'electron',
])
const STUB_ID = '\0octostream:empty-stub'

const stubOptionalNatives = {
  name: 'octostream-stub-optional-natives',
  resolveId(source) {
    if (OPTIONAL_NATIVE.has(source) || source.startsWith('node-datachannel')) {
      return `${STUB_ID}:${source}`
    }
    return null
  },
  load(id) {
    if (!id.startsWith(STUB_ID)) return null
    const src = id.slice(STUB_ID.length + 1)
    if (src === 'webrtc-polyfill') {
      // simple-peer importa las clases RTC estáticamente; undefined = off.
      return `export default {}
export const RTCPeerConnection = undefined
export const RTCSessionDescription = undefined
export const RTCIceCandidate = undefined
`
    }
    if (src === 'utp-native') {
      // Módulo CJS vacío de verdad: webtorrent comprueba
      // Object.keys(utp).length>0 para UTP_SUPPORT → export {} → {}
      return 'export {}\n'
    }
    // Stub vacío con default para imports default estáticos.
    return 'export default {}\n'
  },
}

// Parche anti-fuga IP: las conexiones salientes a peers nacen en un único
// punto (webtorrent/lib/torrent.js → `peer.conn = net.connect(opts)`) y
// WebTorrent no soporta proxy. Se reescribe por octoSocksConnect, un Duplex
// que abre TCP al SOCKS5 de aether (127.0.0.1:1819) y hace el handshake
// antes de emitir 'connect'. Trackers van por proxyOpts (opción nativa).
const SOCKS_SHIM = path.resolve('electron/torrent-socks-peer.cjs').replace(/\\/g, '/')
const socksPeerPatch = {
  name: 'octostream-socks-peers',
  transform(code, id) {
    if (/webtorrent[/\\]lib[/\\]torrent\.js$/.test(id) && code.includes('net.connect(opts)')) {
      return `import { connect as octoSocksConnect } from '${SOCKS_SHIM}'\n` +
        code.replace('peer.conn = net.connect(opts)', 'peer.conn = octoSocksConnect(opts)')
    }
    // El CONNECT_TIMEOUT de peers (5s) es justo pasando por SOCKS+WARP —
    // el handshake suma 1-3s y los peers sanos se descartaban en churn.
    if (/webtorrent[/\\]lib[/\\]peer\.js$/.test(id)) {
      return code.replace('CONNECT_TIMEOUT_TCP = 5_000', 'CONNECT_TIMEOUT_TCP = 15_000')
    }
    return null
  },
}

const bundle = await rolldown({
  input: 'electron/torrent.cjs',
  platform: 'node',
  external: [
    /^node:/,
    ...builtinModules,
    ...builtinModules.map(m => `node:${m}`),
  ],
  plugins: [stubOptionalNatives, socksPeerPatch],
  onLog(level, log) {
    if (level === 'warn') console.warn('[rolldown]', log.message)
  },
})
await bundle.write({
  file: 'electron/torrent.bundle.mjs',
  format: 'esm',
  sourcemap: false,
  minify: false,
  codeSplitting: false,
})
await bundle.close()
console.log('torrent.bundle.mjs generado')
