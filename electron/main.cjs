// Silence Fontconfig warnings (harmless on some Linux distros)
process.env.FONTCONFIG_PATH = process.env.FONTCONFIG_PATH || '/etc/fonts'

const { app, BrowserWindow, shell, session, ipcMain, components, dialog, powerSaveBlocker } = require('electron')

// Anti-fuga WebRTC: el UDP de STUN/TURN no pasa por el proxy SOCKS5 —
// sin esta política cualquier embed con RTCPeerConnection revelaría la IP
// real aunque el renderer entero vaya por WARP. Debe ir antes de app ready.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')
const path = require('path')
const fs = require('fs')
const http = require('http')
const https = require('https')
const os = require('os')
const { spawn, execSync } = require('child_process')
const crypto = require('crypto')
const { URL } = require('url')
const dns = require('dns')
const { SyncServer } = require('./sync-server.cjs')
const Youtube = require('./youtube.cjs')
const Embed = require('./embed.cjs')
const Dlna = require('./dlna.cjs')
const Mpv = require('./mpv.cjs')
// El motor torrent llega bundleado (electron/torrent.bundle.mjs, generado
// por scripts/bundle-torrent.mjs) porque el asar no incluye node_modules;
// en dev sin bundle se usa el fuente (torrent.cjs + webtorrent de npm).
const torrentBundlePath = path.join(__dirname, 'torrent.bundle.mjs')
const torrentModulePath = fs.existsSync(torrentBundlePath) ? torrentBundlePath : null

// ─── Aether / WARP local proxy ──────────────────────────────────────────────
// El mismo cliente WARP userspace que en Android (CluvexStudio/Aether):
// SOCKS5 en 127.0.0.1:1819 y HTTP CONNECT en 127.0.0.1:1820. El binario se
// empaqueta en resources/aether (scripts/fetch-aether.mjs) y se lanza con
// las mismas variables de entorno que el plugin CloudProxy de Android.
// Cuando está conectado: (1) el renderer va por session proxy SOCKS5 y
// (2) el proxy local de Node rutea por el túnel — paridad total con Android.
const net = require('net')
const tls = require('tls')
const AETHER_SOCKS_HOST = '127.0.0.1'
const AETHER_SOCKS_PORT = 1819
const AETHER_HTTP_PORT = 1820

// Geo-restricted TV hosts and LAN stay outside WARP; YouTube and other app
// traffic use Aether/WARP.
// EXPERIMENTO TDT-via-WARP: los hosts de TV geo/IP-bound (rtve, mediaset,
// atresmedia, mdstrm, flumotion, interactvty, tdtspain, tdtchannels,
// dai.google.com) ya NO bypassan WARP — resolucion y playback salen por el
// tunel de forma consistente (el token IP-bound se mintea y se reproduce
// con la misma IP de salida WARP). Al conectar desde España la salida WARP
// tambien es española y el geo-bloqueo sigue pasando. Quedan fuera solo los
// hosts de deportes IP-bound (enhanced.live/mediastream.co), cuya
// resolucion sigue siendo fisica — pareja autoconsistente.
const AETHER_BYPASS_SUFFIX = /(^|\.)(enhanced\.live|mediastream\.co)$/i
const AETHER_BYPASS_CHROMIUM = [
  '<local>', 'localhost', '127.0.0.1', '*.local',
  '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '169.254.0.0/16',
  '*.enhanced.live', '*.mediastream.co',
].join(';')
function isAetherBypassHost(host) {
  return AETHER_BYPASS_SUFFIX.test(host || '')
}

// Loopback y LAN privada — las fetches Node a hosts locales (remux del
// servidor torrent, otro OctoStream en la LAN) por el túnel harían CONNECT
// a una IP privada que el extremo remoto no puede alcanzar → fallo total.
// Misma lista que el bypass de Chromium/Android.
// Las comprobaciones de rangos exigen literal IPv4 estricto — un prefijo
// sobre el hostname crudo clasificaba "127.0.0.1.evil.com"/"192.168.evil.com"
// como LAN y las sacaba del túnel con la IP real (fail-open selectivo).
function ipv4Parts(host) {
  const h = String(host || '').replace(/\.$/, '')
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return null
  const parts = h.split('.').map(Number)
  return parts.every(p => p <= 255) ? parts : null
}
function isPrivateIpv4Parts(p) {
  return p[0] === 127 || p[0] === 10 || (p[0] === 192 && p[1] === 168)
    || p[0] === 0 || (p[0] === 169 && p[1] === 254)
    || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
    || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) // CGNAT 100.64/10
}
function expandIpv6Parts(input) {
  let v = String(input || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.+$/, '')
  if (!v.includes(':')) return null
  if (v.includes('.')) {
    const at = v.lastIndexOf(':')
    const tail = ipv4Parts(v.slice(at + 1))
    if (!tail) return null
    v = v.slice(0, at + 1)
      + ((tail[0] << 8) | tail[1]).toString(16)
      + ':' + ((tail[2] << 8) | tail[3]).toString(16)
  }
  const sides = v.split('::')
  if (sides.length > 2) return null
  const parseSide = (s) => {
    if (!s) return []
    const parts = s.split(':')
    if (parts.some(x => !/^[0-9a-f]{1,4}$/.test(x))) return null
    return parts.map(x => parseInt(x, 16))
  }
  const left = parseSide(sides[0])
  const right = parseSide(sides[1] || '')
  if (!left || !right) return null
  if (sides.length === 1) return left.length === 8 ? left : null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...Array(missing).fill(0), ...right]
}
function embeddedIpv4PartsFromV6(input) {
  const n = expandIpv6Parts(input)
  if (!n) return null
  const mapped = n.slice(0, 5).every(x => x === 0) && n[5] === 0xffff
  const nat64 = n[0] === 0x64 && n[1] === 0xff9b && n.slice(2, 6).every(x => x === 0)
  if (!mapped && !nat64) return null
  return [n[6] >> 8, n[6] & 255, n[7] >> 8, n[7] & 255]
}
function isLanHost(host) {
  const h = String(host || '').replace(/\.$/, '').toLowerCase()
  if (/^(localhost|0\.0\.0\.0|\[?::1\]?)$/.test(h)) return true
  const p = ipv4Parts(h)
  if (p) return isPrivateIpv4Parts(p)
  const v6 = h.replace(/^\[|\]$/g, '').replace(/%.+$/, '')
  if (!v6.includes(':')) return false
  if (v6 === '::') return true
  // ULA fc00::/7 y link-local fe80::/10.
  if (/^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)) return true
  // IPv4-mapeada ::ffff:a.b.c.d y NAT64 64:ff9b::a.b.c.d — en dotted o en
  // hextetos hex, comprimidos o no — clasificar por la IPv4 embebida.
  const ep = embeddedIpv4PartsFromV6(v6)
  if (ep) return isPrivateIpv4Parts(ep)
  return false
}

// Generación de sesión: aetherDisconnect la baja — un connect en vuelo
// que resuelva tarde NO debe armar routing ni declarar connected (túnel
// huérfano que el usuario acababa de desconectar).
let aetherGen = 0
const aetherState = { proc: null, connected: false, connecting: false, error: '', protocol: '', tunnelFails: 0, lastTunnelFailAt: 0, switching: false, exitLoc: '', routingHeld: false }

// Ubicación de salida WARP ("auto"|"random"|ISO code) — paridad con el
// pref warp_exit_loc del plugin Android: persiste en userData para que
// los auto-connect y las escaladas mantengan el modo elegido.
function setWarpExitLoc(v) {
  aetherState.exitLoc = v || 'auto'
  saveWarpPrefs()
}
function saveWarpPrefs() {
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'warp-prefs.json'),
      JSON.stringify({ exitLoc: aetherState.exitLoc, wiwInner: aetherState.wiwInner || '', remote: aetherState.remote || '' }))
  } catch {}
}
function loadWarpPrefs() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'warp-prefs.json'), 'utf8'))
    aetherState.exitLoc = p.exitLoc || 'auto'
    aetherState.wiwInner = p.wiwInner || ''
    aetherState.remote = p.remote || ''
  } catch { aetherState.exitLoc = 'auto' }
}
function warpExitLoc() {
  if (!aetherState.exitLoc) loadWarpPrefs()
  return aetherState.exitLoc
}
// Exit pegajoso: el edge interior que usó el último gool bueno — fijarlo
// con AETHER_WIW_INNER_PEER devuelve la salida al mismo colo/pool entre
// sesiones (IP visible estable en vez de rotar dentro de Cloudflare).
function wiwInner() {
  if (aetherState.wiwInner === undefined) loadWarpPrefs()
  return aetherState.wiwInner || ''
}
function setWiwInner(v) {
  aetherState.wiwInner = v || ''
  saveWarpPrefs()
}
// aether persiste "assigned_endpoint" en su *gool*.toml tras un gool
// bueno — se memoriza para fijarlo como AETHER_WIW_INNER_PEER luego.
function learnInnerPeer() {
  try {
    const dir = app.getPath('userData')
    for (const n of fs.readdirSync(dir)) {
      if (!n.includes('gool') || !n.endsWith('.toml')) continue
      const m = fs.readFileSync(path.join(dir, n), 'utf8').match(/assigned_endpoint\s*=\s*"?([^"\s]+)"?/)
      if (m && m[1]) {
        setWiwInner(m[1].includes(':') ? m[1] : m[1] + ':2408')
        console.log('[Aether] sticky exit: inner peer', aetherState.wiwInner)
        return
      }
    }
  } catch {}
}
// Siempre doble salto (gool → mim = Cloudflare→Cloudflare) en todo arranque
// de aether — la IP sale enmascarada detrás de un segundo hop WARP también
// en modo "auto". exitLoc solo decide el spec de país cuando hay uno fijado.
const warpExitMode = () => true
const warpExitSpec = () => warpExitLoc() === 'random' ? '' : warpExitLoc()

// WARP remoto: usar un proxy externo ya accesible en :1819/:1820
// (compatibilidad). '' = aether local propio.
function warpRemote() {
  if (aetherState.remote === undefined) loadWarpPrefs()
  return aetherState.remote || ''
}
function setWarpRemote(v) { aetherState.remote = (v || '').trim(); saveWarpPrefs() }
// Host del proxy efectivo: el remoto si hay uno, localhost si no.
const proxyHost = () => warpRemote() || AETHER_SOCKS_HOST
function aetherHttpProxyUrl() {
  const host = proxyHost()
  const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `http://${authority}:${AETHER_HTTP_PORT}`
}
let mainWindow = null

function probePort(port) {
  return new Promise((resolve) => {
    const socket = new net.Socket()
    socket.setTimeout(proxyHost() === '127.0.0.1' ? 400 : 1500)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('timeout', () => { socket.destroy(); resolve(false) })
    socket.once('error', () => { socket.destroy(); resolve(false) })
    socket.connect(port, proxyHost())
  })
}
async function isAetherProxyUp() {
  return (await probePort(AETHER_SOCKS_PORT)) && (await probePort(AETHER_HTTP_PORT))
}

// Verifica que el túnel pase tráfico REAL — un aether zombie escucha en
// :1819 con el data-plane muerto (handshake MASQUE ok, UDP descartado) y
// adoptarlo enruta todo a un proxy roto. CONNECT SOCKS + TLS + GET mínimo
// a cloudflare.com/cdn-cgi/trace; si no llegan bytes, el túnel está caído.
let tunnelAliveCache = { ts: 0, ok: false, host: '' }
function probeTunnel(timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    socksHandshake('cloudflare.com', 443, (err, sock) => {
      if (err || !sock) { clearTimeout(timer); return finish(false) }
      const tlsSock = tls.connect({ socket: sock, servername: 'cloudflare.com' })
      tlsSock.once('secureConnect', () => {
        tlsSock.write('GET /cdn-cgi/trace HTTP/1.1\r\nHost: cloudflare.com\r\nConnection: close\r\n\r\n')
      })
      tlsSock.once('data', () => {
        clearTimeout(timer)
        try { tlsSock.destroy() } catch {}
        finish(true)
      })
      tlsSock.once('error', () => { clearTimeout(timer); finish(false) })
    })
  })
}

// Adopción de un aether externo: puerto vivo + túnel que pasa tráfico.
// La caché solo amortigua el probe e2e; los puertos se comprueban siempre
// reutilizar un resultado bueno de otro proxy).
async function isAetherTunnelAlive() {
  const host = proxyHost()
  if (!(await isAetherProxyUp())) {
    tunnelAliveCache = { ts: Date.now(), ok: false, host }
    return false
  }
  if (tunnelAliveCache.host === host && Date.now() - tunnelAliveCache.ts < 15000) {
    return tunnelAliveCache.ok
  }
  const ok = await probeTunnel()
  tunnelAliveCache = { ts: Date.now(), ok, host }
  return ok
}

function resolveAether() {
  if (process.env.OCTOSTREAM_AETHER && fs.existsSync(process.env.OCTOSTREAM_AETHER)) {
    return process.env.OCTOSTREAM_AETHER
  }
  const exe = process.platform === 'win32' ? 'aether.exe' : 'aether'
  try {
    const bundled = path.join(process.resourcesPath || '', 'aether',
      `${process.platform}-${process.arch}`, exe)
    if (app.isPackaged && fs.existsSync(bundled)) return bundled
  } catch {}
  try {
    const devPath = path.resolve(__dirname, '..', 'build', 'aether',
      `${process.platform}-${process.arch}`, exe)
    if (fs.existsSync(devPath)) return devPath
  } catch {}
  // PATH del sistema (aether instalado aparte).
  return null // sin binario → no se lanza nada; un aether externo en :1819 sí se usa
}

// Rutea el renderer por el túnel (session proxy) y marca el estado para
// que el proxy local de Node use el agente SOCKS5 en sus fetches.
async function applyAetherRouting() {
  await session.defaultSession.setProxy({
    proxyRules: `socks5://${proxyHost()}:${AETHER_SOCKS_PORT}`,
    proxyBypassRules: AETHER_BYPASS_CHROMIUM,
  })
  aetherState.connected = true
  // routingHeld: el session proxy quedó armado — si aether muere después,
  // connected pasa a false pero el flag se retiene para que las fetches
  // Node (agentFor) sigan yendo al puerto muerto (fail-closed paritario
  // con Chromium) en vez de fugarse con la IP real. Solo se limpia en un
  // disconnect limpio/intencional (clearAetherRouting).
  aetherState.routingHeld = true
  Embed.applySessionRouting()
  console.log('[Aether] routing via WARP — renderer SOCKS5 + proxy local')
}

async function clearAetherRouting() {
  aetherState.connected = false
  aetherState.routingHeld = false
  try { await session.defaultSession.setProxy({ mode: 'direct' }) } catch {}
  Embed.applySessionRouting()
}

async function configureAetherProxy() {
  // Arranque: si un aether ya corre (externo o lanzado antes), adoptar el
  // túnel existente — pero SOLO si pasa tráfico; un zombie con túnel muerto
  // enrutaría todo a un proxy roto (fail-closed en cada request).
  if (!(await isAetherTunnelAlive())) {
    console.log('[Aether] No working WARP tunnel on 127.0.0.1:1819 — direct traffic')
    return false
  }
  try {
    await applyAetherRouting()
    return true
  } catch (e) {
    console.error('[Aether] Failed to set proxy:', e.message)
    return false
  }
}

// Escalada a mitad de sesión (paridad con Android): una racha de
// "tunnel ended/failed" reinicia aether con el siguiente transporte —
// gool → mim. En mim no hay más escalones.
function aetherTunnelDied(proc) {
  if (aetherState.proc !== proc || aetherState.connecting || aetherState.switching) return
  const now = Date.now()
  if (now - aetherState.lastTunnelFailAt > 60000) aetherState.tunnelFails = 0
  aetherState.lastTunnelFailAt = now
  aetherState.tunnelFails++
  if (aetherState.tunnelFails < 5) return
  const chain = ['gool', 'mim']
  const idx = chain.indexOf(aetherState.protocol)
  const next = idx >= 0 && idx < chain.length - 1 ? chain[idx + 1] : null
  if (!next) return
  aetherState.switching = true
  aetherState.tunnelFails = 0
  console.warn(`[Aether] ${aetherState.protocol || '?'} tunnel can't hold — restarting with ${next}`)
  aetherConnect(next)
    .catch(e => console.warn('[Aether] switch to ' + next + ' failed:', e?.message))
    .finally(() => { aetherState.switching = false })
}

async function aetherConnect(preferred, exitLoc) {
  if (exitLoc) setWarpExitLoc(exitLoc)
  // Validar el túnel real, no solo los puertos — un aether zombie escucha
  // en :1819 con el data-plane muerto y devolver "connected" le diría a la
  // UI que todo va bien mientras cada request muere contra un proxy roto.
  if (aetherState.connected && await isAetherTunnelAlive()) {
    return { status: 'connected', socks: `${proxyHost()}:${AETHER_SOCKS_PORT}`, http: `${proxyHost()}:${AETHER_HTTP_PORT}` }
  }
  if (aetherState.connecting) {
    // Otro connect en curso (auto-connect de App.jsx + request bloqueada):
    // esperar al resultado en vez de fallar con "already in progress".
    // En modo doble salto (gool/mim) el handshake puede tardar ~3min.
    const deadline = Date.now() + (warpExitMode() ? 200000 : 70000)
    while (aetherState.connecting && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 500))
    }
    if (aetherState.connected) {
      return { status: 'connected', socks: `${proxyHost()}:${AETHER_SOCKS_PORT}`, http: `${proxyHost()}:${AETHER_HTTP_PORT}` }
    }
    throw new Error('WARP connection failed')
  }
  aetherState.connecting = true
  aetherState.error = ''
  const connectGen = aetherGen
  // Si ya había un plano proxy retenido (routingHeld), un connect que
  // falla NO debe liberarlo: el clear abría la red justo donde el
  // kill-switch prometía fail-closed — Chromium+Node salían en claro.
  const hadRouting = aetherState.routingHeld
  // Fail-closed de Chromium DURANTE el handshake (hasta ~3min en
  // gool/mim): el session proxy se arma ya al puerto SOCKS aún muerto —
  // las requests del renderer mueren por conn refused en vez de salir en
  // claro con la IP real (agentFor ya cubría el plano Node en
  // `connecting`; esto lo iguala en Chromium). Si el connect falla y no
  // había routing previo, el catch restaura directo.
  if (!hadRouting) {
    try {
      await session.defaultSession.setProxy({
        proxyRules: `socks5://${proxyHost()}:${AETHER_SOCKS_PORT}`,
        proxyBypassRules: AETHER_BYPASS_CHROMIUM,
      })
      Embed.applySessionRouting()
    } catch {}
  }
  try {
    // MODO REMOTO: usar un proxy WARP externo — sin aether local.
    if (warpRemote()) {
      if (aetherState.proc) { try { aetherState.proc.kill('SIGKILL') } catch {} aetherState.proc = null }
      let up = false
      for (let i = 0; i < 20 && !up; i++) {
        up = (await probePort(AETHER_SOCKS_PORT)) && (await probePort(AETHER_HTTP_PORT)) && await isAetherTunnelAlive()
        if (!up) await new Promise(r => setTimeout(r, 500))
      }
      if (!up) throw new Error(`Proxy remoto ${warpRemote()} no responde en :${AETHER_SOCKS_PORT}/:${AETHER_HTTP_PORT}`)
      aetherState.protocol = 'remote'
      await applyAetherRouting()
      aetherState.connected = true
      return { status: 'connected', socks: `${proxyHost()}:${AETHER_SOCKS_PORT}`, http: `${proxyHost()}:${AETHER_HTTP_PORT}` }
    }
    // Un aether externo ya corriendo en :1819 se adopta sin lanzar otro —
    // pero solo si el túnel pasa tráfico; un zombie se mata y se relanza.
    if (await isAetherTunnelAlive()) {
      await applyAetherRouting()
      return { status: 'connected', socks: `${proxyHost()}:${AETHER_SOCKS_PORT}`, http: `${proxyHost()}:${AETHER_HTTP_PORT}` }
    }
    const exe = resolveAether()
    if (!exe) throw new Error('binario aether no encontrado (build/aether o resources)')
    const workDir = app.getPath('userData')
    // Fallback de protocolo: el data-plane QUIC de MASQUE es filtrado por
    // algunos ISP (handshake ok, tráfico descartado → scan de 120s sin
    // gateway). Si el protocolo preferido no levanta los proxies a tiempo
    // se reintenta con el otro — WireGuard clásico valida en ~10s cuando
    // el UDP pasa. El que funcionó se recuerda para la próxima conexión.
    const spawnAndWait = async (protocol, timeoutMs) => {
      // Matar un proceso viejo primero — aether puede quedar vivo con el
      // túnel caído reintentando y dos instancias compiten por :1819/:1820.
      if (aetherState.proc) { try { aetherState.proc.kill('SIGKILL') } catch {} aetherState.proc = null }
      const env = {
        ...process.env,
        AETHER_PROTOCOL: protocol,
        AETHER_SCAN: 'ironclad',
        AETHER_IP: 'v4',
        AETHER_NOIZE: 'aggressive',
        AETHER_LOG_LEVEL: 'warn',
        AETHER_SOCKS: `${AETHER_SOCKS_HOST}:${AETHER_SOCKS_PORT}`,
        AETHER_HTTP_PROXY: `${AETHER_SOCKS_HOST}:${AETHER_HTTP_PORT}`,
        AETHER_CONFIG: path.join(workDir, 'aether.toml'),
        AETHER_QUICK_RECONNECT: '1',
        AETHER_ROUTE_SNIFF: '1',
        TMPDIR: os.tmpdir(),
      }
      if (protocol === 'masque') {
        // Peer fijado para saltarse el scan — solo vale para QUIC/443;
        // en WG los endpoints son otros puertos (908…) y hay que escanear.
        env.AETHER_PEER = '162.159.198.1:443'
        env.AETHER_QUIC_V2 = '1'
      } else if (protocol === 'gool' || protocol === 'mim') {
        // Doble salto (WARP-en-WARP / MASQUE-en-MASQUE): la IP visible la
        // da el segundo salto, no el colo cercano del usuario. Con país
        // fijado, aether valida el exit contra cdn-cgi/trace y reintenta.
        const spec = warpExitSpec()
        if (spec) env.AETHER_EXIT_LOC = spec
        // Exit pegajoso: edge interior memorizado → misma salida.
        const inner = wiwInner()
        if (inner && protocol === 'gool') env.AETHER_WIW_INNER_PEER = inner
      } else if (protocol === 'masque-h2') {
        // MASQUE sobre HTTP/2 (TCP 443): parece HTTPS normal y sobrevive a
        // redes que bloquean o ahogan UDP/QUIC. El binario sigue en
        // protocolo "masque" — el h2 es el transporte.
        env.AETHER_PROTOCOL = 'masque'
        env.AETHER_MASQUE_HTTP2 = '1'
        env.AETHER_MASQUE_H2_PEER = '162.159.198.1:443'
      }
      const proc = spawn(exe, [], { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
      aetherState.proc = proc
      proc.on('exit', (code) => {
        console.warn('[Aether] proceso salió code=', code)
        if (aetherState.proc === proc) {
          aetherState.proc = null
          aetherState.connected = false
          // El session proxy queda apuntando al puerto muerto → fail-closed,
          // las requests fallan en vez de filtrar la IP real (como Android).
          // routingHeld se mantiene → agentFor enruta las fetches Node al
          // mismo puerto muerto (paridad, no fuga).
        }
      })
      let stderrTail = ''
      const onLog = (c) => {
        const s = c.toString()
        stderrTail = (stderrTail + s).slice(-4096)
        for (const line of s.split('\n')) {
          if (/error|warn|listening|expos/i.test(line)) console.log('[Aether]', line.trim())
          // Túnel muerto a mitad de sesión: los puertos siguen aceptando
          // con el data-plane caído (zombie) — igual que en Android, una
          // racha de muertes escala al siguiente transporte.
          if (/tunnel ended|tunnel failed/i.test(line)) aetherTunnelDied(proc)
        }
      }
      proc.stdout.on('data', onLog)
      proc.stderr.on('data', onLog)

      // Esperar a que suban ambos proxies con salida anticipada si el
      // proceso muere.
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (proc.exitCode !== null) break
        if (await isAetherProxyUp() && await probeTunnel()) {
          if (connectGen !== aetherGen) return { error: 'connect superseded by disconnect' }
          aetherState.protocol = protocol
          await applyAetherRouting()
          if (connectGen !== aetherGen) {
            // El routing quedó armado antes de notarlo — desarmar y fallar.
            await clearAetherRouting().catch(() => {})
            return { error: 'connect superseded by disconnect' }
          }
          return { status: 'connected', socks: `${proxyHost()}:${AETHER_SOCKS_PORT}`, http: `${proxyHost()}:${AETHER_HTTP_PORT}` }
        }
        await new Promise(r => setTimeout(r, 500))
      }
      return { error: `aether (${protocol}) no respondió en ${timeoutMs / 1000}s${stderrTail ? ': ' + stderrTail.slice(-200) : ''}` }
    }

    // Cadena siempre de doble salto (Cloudflare→Cloudflare): gool
    // (WireGuard-en-WARP) → mim (MASQUE-en-MASQUE), empezando por el
    // último que funcionó. No hay fallback a single-hop — la IP real no
    // se expone nunca a Cloudflare ni al destino.
    const chain = ['gool', 'mim']
    let startIdx = 0
    const pref = preferred || aetherState.protocol || 'gool'
    for (let i = 0; i < chain.length; i++) {
      if (chain[i] === pref) { startIdx = i; break }
    }
    let lastErr = null
    for (let i = 0; i < chain.length; i++) {
      const proto = chain[(startIdx + i) % chain.length]
      // gool/mim = dos provisiones + scan exterior + dial interior — hasta
      // ~3min en frío (el quick-reconnect recorta las siguientes veces).
      let r = await spawnAndWait(proto,
        proto === 'gool' || proto === 'mim' ? 180000 : proto === 'wg' ? 60000 : 35000)
      // Sticky exit: si el inner fijado murió, una segunda oportunidad
      // sin pin antes de caer al siguiente protocolo.
      if (!r.status && proto === 'gool' && wiwInner()) {
        console.warn('[Aether] pinned inner peer dead — retrying gool unpinned')
        setWiwInner('')
        r = await spawnAndWait(proto, 180000)
      }
      if (r.status === 'connected') {
        if (proto === 'gool') learnInnerPeer()
        return r
      }
      if (connectGen !== aetherGen) throw new Error('connect superseded by disconnect')
      lastErr = r
      console.warn(`[Aether] ${proto} falló — probando siguiente`)
    }
    throw new Error(lastErr?.error || 'no aether protocol worked')
  } catch (e) {
    aetherState.error = e.message
    if (aetherState.proc) { try { aetherState.proc.kill('SIGKILL') } catch {} aetherState.proc = null }
    if (!hadRouting) await clearAetherRouting()
    else aetherState.connected = false // plano previo sigue retenido (fail-closed)
    throw e
  } finally {
    aetherState.connecting = false
  }
}

async function aetherDisconnect(keepProxy) {
  aetherGen++
  aetherState.connecting = false
  const proc = aetherState.proc
  aetherState.proc = null
  if (proc) {
    try { proc.kill('SIGKILL') } catch {}
  }
  // Frontera de generación: vaciar los pools keep-alive para que ningún
  // socket del túnel viejo sobreviva ni se reutilice tras un reconnect.
  try { warpHttpAgent.destroy() } catch {}
  try { warpHttpsAgent.destroy() } catch {}
  if (keepProxy) {
    // Desconexión en background: el proxy queda apuntando al puerto muerto →
    // las requests fallan en vez de filtrar la IP real durante el repose.
    // routingHeld se mantiene → agentFor también fail-closed en Node.
    aetherState.connected = false
  } else {
    await clearAetherRouting()
  }
  tunnelAliveCache = { ts: 0, ok: false, host: proxyHost() }
  return { status: 'disconnected' }
}

async function ensureAetherHttpProxy() {
  if (!aetherState.connected || !(await isAetherTunnelAlive())) {
    await aetherConnect()
  }
  if (!aetherState.connected || !(await isAetherTunnelAlive())) {
    throw new Error('Proxy WARP no disponible')
  }
  return aetherHttpProxyUrl()
}

// ─── Agente SOCKS5 para las fetches Node del proxy local ────────────────────
// El handshake RFC 1928 vive en socks.cjs (compartido con el shim de peers
// WebTorrent). Así las requests del proxy local van por WARP igual que el
// renderer — paridad con OkHttp/ExoPlayer.
const { socksHandshake } = require('./socks.cjs')

const warpHttpAgent = new http.Agent({ keepAlive: true })
warpHttpAgent.createConnection = (opts, cb) => socksHandshake(opts.host, +opts.port, cb, proxyHost(), AETHER_SOCKS_PORT)
const warpHttpsAgent = new https.Agent({ keepAlive: true })
warpHttpsAgent.createConnection = (opts, cb) => {
  socksHandshake(opts.host, +opts.port, (err, sock) => {
    if (err) return cb(err)
    cb(null, tls.connect({
      socket: sock,
      servername: opts.servername || opts.host,
      ALPNProtocols: opts.ALPNProtocols,
      rejectUnauthorized: opts.rejectUnauthorized !== false,
    }))
  }, proxyHost(), AETHER_SOCKS_PORT)
}

// Agente para fetches Node: WARP cuando está conectado salvo hosts bypass.
// routingHeld cubre la caída de aether y disconnectBackground(keepProxy):
// el session proxy del renderer sigue apuntando al puerto muerto y las
// fetches Node hacen lo mismo — conn refused, no fuga con la IP real.
function agentFor(target, isHttps) {
  if (isLanHost(target.hostname) || isAetherBypassHost(target.hostname)) {
    return isHttps ? secureHttpsAgent : undefined
  }
  // `connecting` también cuenta: durante el handshake (hasta ~3min en
  // gool) las fetches Node salían DIRECTAS con la IP real — el usuario ya
  // pidió WARP, así que la ventana debe fallar cerrada igual que el resto.
  if (!aetherState.connected && !aetherState.routingHeld && !aetherState.connecting) {
    return isHttps ? secureHttpsAgent : undefined
  }
  return isHttps ? warpHttpsAgent : warpHttpAgent
}

// fetch() del proceso principal NO hereda el proxy de sesión (esa config
// solo cubre Chromium): sin esta envoltura esas peticiones salían directas
// con la IP real. Rutea por WARP vía agentFor y devuelve un Response mínimo
// (ok/status/headers.get/body iterable/text/json/arrayBuffer). Sigue
// redirecciones 3xx como el fetch nativo (máx. 5 saltos).
function warpFetch(url, opts = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(url) } catch { return reject(new Error('URL inválida')) }
    // antiSsrf: bloquear targets privados (validProxyTarget) en CADA salto
    // de redirect — una URL pública con 302 a 192.168.x/169.254.x era SSRF.
    if (opts.antiSsrf && !validProxyTarget(u.href)) {
      return reject(new Error('target no permitido'))
    }
    const isHttps = u.protocol === 'https:'
    const req = (isHttps ? https : http).request(u, {
      method: opts.method || 'GET',
      headers: opts.headers,
      agent: opts.direct === true ? false : agentFor(u, isHttps),
      lookup: opts.antiSsrf ? safeLookup : undefined,
    }, (res) => {
      const loc = res.headers.location
      if (loc && res.statusCode >= 300 && res.statusCode < 400 && redirects < 5 && opts.disableRedirects !== true) {
        res.resume()
        const nextOpts = { ...opts }
        const nextUrl = new URL(loc, u)
        // Semántica fetch para formularios POST: los 301/302/303 reintentan
        // como GET sin body; 307/308 sí conservan método y cuerpo.
        if (res.statusCode !== 307 && res.statusCode !== 308 && String(nextOpts.method || 'GET').toUpperCase() === 'POST') {
          nextOpts.method = 'GET'
          delete nextOpts.body
          // Un GET sin body no debe heredar Content-Length/Type del POST:
          // el servidor puede quedarse esperando un cuerpo que nunca llega.
          nextOpts.headers = Object.fromEntries(Object.entries(nextOpts.headers || {})
            .filter(([k]) => !/^(content-length|content-type)$/i.test(k)))
        }
        // Credenciales jamás cruzan de origen en un redirect: un 302 hostil
        // cosecharía cookies/tokens del resolver en el host de destino.
        if (nextUrl.origin !== u.origin) {
          nextOpts.headers = Object.fromEntries(Object.entries(nextOpts.headers || {})
            .filter(([k]) => !/^(authorization|proxy-authorization|cookie)$/i.test(k)))
        }
        warpFetch(nextUrl.href, nextOpts, redirects + 1).then(resolve, reject)
        return
      }
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode || 0,
        url: u.href,
        headers: { get: (n) => res.headers[String(n).toLowerCase()] ?? null },
        rawHeaders: { ...res.headers },
        body: res, // async iterable (descargas)
        async text() { return (await consumeBody(res)).toString('utf8') },
        async json() { return JSON.parse((await consumeBody(res)).toString('utf8')) },
        async arrayBuffer() {
          const b = await consumeBody(res)
          return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)
        },
      })
    })
    req.on('error', reject)
    // Timeout de inactividad: sin señal del llamador una descarga colgada
    // podría quedar para siempre (update:download no pasa AbortSignal).
    req.setTimeout(opts.timeoutMs || 120000, () => req.destroy(new Error('timeout')))
    const sig = opts.signal
    if (sig) {
      const onAbort = () => req.destroy(new Error('The operation was aborted'))
      if (sig.aborted) onAbort()
      else {
        sig.addEventListener('abort', onAbort, { once: true })
        req.on('close', () => sig.removeEventListener('abort', onAbort))
      }
    }
    req.end(opts.body)
  })
}
async function consumeBody(res) {
  const chunks = []
  for await (const c of res) chunks.push(c)
  return Buffer.concat(chunks)
}

// Get local network IP (for Chromecast access to proxy)
function getLocalIP() {
  const interfaces = os.networkInterfaces()
  const cands = []
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        cands.push(iface.address)
      }
    }
  }
  // Preferir 192.168.x (LAN doméstica) sobre 10.x/172.16-31.x (Docker/VPN).
  const lan = cands.find(ip => ip.startsWith('192.168.'))
  return lan || cands[0] || '127.0.0.1'
}

const secureHttpsAgent = new https.Agent({ keepAlive: true })

// ─── YouTube (yt-dlp) ──────────────────────────────────────────────────────
// Equivalente desktop de NewPipeExtractor (Android). El binario se empaqueta
// en resources/ytdlp (scripts/fetch-ytdlp.mjs).
function resolveYtdlp() {
  if (process.env.OCTOSTREAM_YTDLP && fs.existsSync(process.env.OCTOSTREAM_YTDLP)) {
    return process.env.OCTOSTREAM_YTDLP
  }
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  try {
    const bundled = path.join(process.resourcesPath || '', 'ytdlp',
      `${process.platform}-${process.arch}`, exe)
    if (app.isPackaged && fs.existsSync(bundled)) return bundled
  } catch { /* sin resourcesPath en dev */ }
  try {
    const devPath = path.resolve(__dirname, '..', 'build', 'ytdlp',
      `${process.platform}-${process.arch}`, exe)
    if (fs.existsSync(devPath)) return devPath
  } catch { /* sin build/ytdlp */ }
  return exe // PATH
}

Youtube.init({
  resolver: resolveYtdlp,
  proxyUrl: ensureAetherHttpProxy,
  agentFor: (url) => {
    try {
      const u = new URL(url)
      return agentFor(u, u.protocol === 'https:')
    } catch { return undefined }
  },
})

// ─── Local stream proxy ────────────────────────────────────────────────────
// Solves CORS + SSL issues: fetches streams server-side (Node) and serves
// them to the renderer via http://127.0.0.1:PROXY_PORT/proxy?url=...
// The proxy injects provider-specific headers while retaining normal TLS
// certificate validation.

const PROXY_PORT = 19588
const LOCAL_IP = getLocalIP()
const PROXY_TOKEN = process.env.OCTOSTREAM_PROXY_TOKEN || crypto.randomBytes(32).toString('hex')
// Proxy prefix for renderer (localhost) and for Chromecast (LAN IP)
const PROXY_PREFIX_LOCAL = `http://127.0.0.1:${PROXY_PORT}/proxy?token=${PROXY_TOKEN}&url=`
// Playlists (m3u8/mpd) se acumulan enteros para reescribir URLs — tope anti-DoS.
const MAX_PLAYLIST_BYTES = 8 * 1024 * 1024
const PROXY_PREFIX_LAN = `http://${LOCAL_IP}:${PROXY_PORT}/proxy?token=${PROXY_TOKEN}&url=`
let proxyServer = null

function validProxyTarget(rawUrl) {
  try {
    const target = new URL(rawUrl)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return null
    const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || host === '::1' || host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.') || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^fc|^fd|^fe80:/i.test(host)) return null
    return target
    // NOTA: para resolver el SSRF por DNS rebinding habría que validar la IP
    // resuelta — se hace vía lookup en proxyGet/proxyPost (ver abajo).
  } catch {
    return null
  }
}

// lookup anti-SSRF: tras resolver el hostname se verifica que la IP no sea
// privada/loopback/link-local — un dominio público que resuelva a IP interna
// (DNS rebinding) queda bloqueado en el request real.
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err)
    const bad = addrs.find(a => {
      let ip = String(a.address || '').toLowerCase()
      // IPv4 embebida en IPv6: ::ffff:a.b.c.d (mapped), 64:ff9b::a.b.c.d
      // (NAT64), 6to4 2002:XX:XX:: y Teredo 2001:0:... llevan la IPv4 real
      // dentro — sin desenvolverlas un DNS maligno esquivaba el filtro.
      const v6 = ip.replace(/^\[|\]$/g, '')
      const embedded = embeddedIpv4PartsFromV6(v6)
      if (embedded) ip = embedded.join('.')
      else if (/^2002:/.test(v6) || /^2001:0{0,3}:/.test(v6) || /^::(?:ffff:)?0{0,4}:/.test(v6)) return true
      else if (/^(f[cd]|fe80:)/.test(v6)) return true
      if (/^::1?$/.test(v6)) return true
      const p = ipv4Parts(ip)
      if (p) return isPrivateIpv4Parts(p)
      // Cualquier IPv6 no global unicast restante (ula/link-local/multicast)
      return v6.includes(':') && !/^[23]/.test(v6) ? true : false
    })
    if (bad) return cb(new Error('Blocked private IP: ' + hostname))
    cb(null, options && options.all ? addrs : addrs[0].address, options && options.all ? undefined : addrs[0].family)
  })
}

// Log only host:port — stream URLs carry signed tokens/cookies.
function hostOf(url) {
  try { const u = new URL(url); return u.host } catch { return 'unknown' }
}

function headersForHost(host) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
    'Accept': '*/*',
  }
  if (/rtve/i.test(host)) {
    headers['Origin'] = 'https://www.rtve.es'
    headers['Referer'] = 'https://www.rtve.es/'
  } else if (/atresplayer|atresmedia|atres-live|nogeovod/i.test(host)) {
    headers['Origin'] = 'https://www.atresplayer.com'
    headers['Referer'] = 'https://www.atresplayer.com/'
  } else if (/mediaset|widevine\.entitlement\.theplatform\.eu/i.test(host)) {
    headers['Origin'] = 'https://www.mediasetinfinity.es'
    headers['Referer'] = 'https://www.mediasetinfinity.es/'
  } else if (/doubleclick\.net/i.test(host)) {
    // Google DAI streams used by Mediaset
    headers['Origin'] = 'https://www.mediasetinfinity.es'
    headers['Referer'] = 'https://www.mediasetinfinity.es/'
  } else if (/tdtchannels/i.test(host)) {
    headers['Referer'] = 'https://www.tdtchannels.com/'
  } else if (/tdtspain/i.test(host)) {
    headers['Referer'] = 'https://www.tdtspain.com/'
  }
  return headers
}

// Whitelist para el param ?headers= (JSON). Sin ella, un cliente LAN con el
// token podría inyectar Host/Content-Length arbitrarios (smuggling).
const PROXY_REQ_HEADER_ALLOW =
  /^(accept|accept-language|authorization|cache-control|cookie|origin|pragma|range|referer|user-agent|x-[a-z0-9_-]+)$/i

function sanitizeProxyHeaders(obj) {
  const out = {}
  if (!obj || typeof obj !== 'object') return out
  let count = 0
  for (const [k, v] of Object.entries(obj)) {
    if (count >= 20) break
    if (typeof v !== 'string' || v.length > 2048 || /[\r\n]/.test(v)) continue
    if (!PROXY_REQ_HEADER_ALLOW.test(k)) continue
    out[k] = v
    count++
  }
  return out
}

function proxyFetch(targetUrl, res, proxyPrefix, extraHeaders, clientHeaders) {
  const prefix = proxyPrefix || PROXY_PREFIX_LOCAL
  console.log('[Proxy] fetching:', hostOf(targetUrl))
  const target = validProxyTarget(targetUrl)
  if (!target) {
    if (!res.headersSent) { res.writeHead(400); res.end('Invalid or forbidden url') }
    return
  }

  // Headers del resolver (Referer/cookies/UA) ganan a los defaults por host.
  const headers = { ...headersForHost(target.hostname), ...sanitizeProxyHeaders(extraHeaders) }
  // Range del player (seek en mp4 progresivo): antes se descartaba → el CDN
  // devolvía 200 con el archivo entero y el seek no funcionaba.
  if (clientHeaders?.range && !headers['Range']) {
    headers['Range'] = clientHeaders.range
  }
  // Sufijo que propaga esos headers a segmentos/subplaylists reescritos —
  // sin él el manifest pasaba pero los .ts seguían dando 403.
  const hdrSuffix = extraHeaders && Object.keys(extraHeaders).length
    ? '&headers=' + encodeURIComponent(JSON.stringify(sanitizeProxyHeaders(extraHeaders)))
    : ''
  const isHttps = target.protocol === 'https:'
  const options = {
    hostname: target.hostname,
    port: target.port || (isHttps ? 443 : 80),
    path: target.pathname + target.search,
    method: 'GET',
    headers,
  }

  options.agent = agentFor(target, isHttps)
  options.lookup = safeLookup // anti-SSRF: validar IP resuelta

  const lib = isHttps ? https : http

  const proxyReq = lib.request(options, (proxyRes) => {
    // Handle redirects
    if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
      const redirectUrl = proxyRes.headers.location
      const absoluteRedirect = redirectUrl.startsWith('http') ? redirectUrl : new URL(redirectUrl, targetUrl).href
      console.log('[Proxy] redirect', proxyRes.statusCode, '->', hostOf(absoluteRedirect))
      res.writeHead(302, { 'Location': `${prefix}${encodeURIComponent(absoluteRedirect)}${hdrSuffix}` })
      res.end()
      return
    }

    const contentType = proxyRes.headers['content-type'] || ''
    const isM3u8 = /\.m3u8/i.test(targetUrl) || /mpegurl|vnd\.apple\.mpeg/i.test(contentType)
    const isMpd = /\.mpd/i.test(targetUrl) || /dash\+xml/i.test(contentType)
    const isGzJson = /\.gz$/i.test(targetUrl) || /gzip/i.test(contentType)
    console.log('[Proxy] response', proxyRes.statusCode, contentType, isM3u8 ? '(m3u8)' : '', isMpd ? '(mpd)' : '', isGzJson ? '(gz)' : '', hostOf(targetUrl))

    const respHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    }

    if (isGzJson) {
      // Decompress gzip and return as JSON
      const chunks = []
      proxyRes.on('data', (chunk) => chunks.push(chunk))
      proxyRes.on('end', () => {
        try {
          const zlib = require('zlib')
          const buf = Buffer.concat(chunks)
          const decompressed = zlib.gunzipSync(buf)
          const body = decompressed.toString('utf8')
          respHeaders['Content-Type'] = 'application/json; charset=utf-8'
          respHeaders['Content-Length'] = Buffer.byteLength(body)
          res.writeHead(proxyRes.statusCode || 200, respHeaders)
          res.end(body)
        } catch (e) {
          console.error('[Proxy] gzip decompress error:', e.message)
          respHeaders['Content-Type'] = 'application/json; charset=utf-8'
          res.writeHead(502, respHeaders)
          res.end(JSON.stringify({ error: 'gzip decompress failed', detail: e.message }))
        }
      })
      return
    }

    respHeaders['Content-Type'] = contentType || 'application/octet-stream'
    if (proxyRes.headers['content-length']) {
      respHeaders['Content-Length'] = proxyRes.headers['content-length']
    }
    // Respuestas parciales (206) para que el seek funcione de verdad.
    for (const h of ['content-range', 'accept-ranges', 'etag', 'last-modified']) {
      if (proxyRes.headers[h]) respHeaders[h] = proxyRes.headers[h]
    }

    if (isM3u8) {
      // Rewrite m3u8: convert relative/absolute segment URLs to proxy URLs.
      // Capado: el playlist se acumula entero en memoria — sin tope un "m3u8"
      // malicioso agotaría la RAM del proceso principal.
      let body = ''
      let bodyLen = 0
      proxyRes.on('data', (chunk) => {
        bodyLen += chunk.length
        if (bodyLen > MAX_PLAYLIST_BYTES) { proxyRes.destroy(); return }
        body += chunk.toString()
      })
      proxyRes.on('end', () => {
        if (bodyLen > MAX_PLAYLIST_BYTES) {
          res.writeHead(413, respHeaders)
          res.end('Playlist too large')
          return
        }
        const lines = body.split('\n')
        const rewritten = lines.map(line => {
          const trimmed = line.trim()
          if (!trimmed || trimmed.startsWith('#')) {
            // Rewrite URI= in #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA and #EXT-X-SESSION-DATA tags
            if (/^#EXT-X-(KEY|MAP|MEDIA|SESSION-DATA)/.test(trimmed) && /URI="([^"]+)"/.test(trimmed)) {
              const uriMatch = trimmed.match(/URI="([^"]+)"/)
              if (uriMatch) {
                const originalUri = uriMatch[1]
                const absoluteUri = originalUri.startsWith('http') ? originalUri : new URL(originalUri, targetUrl).href
                return trimmed.replace(uriMatch[0], `URI="${prefix}${encodeURIComponent(absoluteUri)}${hdrSuffix}"`)
              }
            }
            // Also rewrite URL= in #EXT-X-I-FRAME-STREAM-INF tags
            if (/^#EXT-X-I-FRAME-STREAM-INF/.test(trimmed) && /URL="([^"]+)"/.test(trimmed)) {
              const urlMatch = trimmed.match(/URL="([^"]+)"/)
              if (urlMatch) {
                const originalUri = urlMatch[1]
                const absoluteUri = originalUri.startsWith('http') ? originalUri : new URL(originalUri, targetUrl).href
                return trimmed.replace(urlMatch[0], `URL="${prefix}${encodeURIComponent(absoluteUri)}${hdrSuffix}"`)
              }
            }
            return line
          }
          // It's a segment URL (relative or absolute)
          if (/^https?:\/\//.test(trimmed)) {
            return `${prefix}${encodeURIComponent(trimmed)}${hdrSuffix}`
          }
          // Relative URL: resolve against the m3u8 base URL
          try {
            const absolute = new URL(trimmed, targetUrl).href
            return `${prefix}${encodeURIComponent(absolute)}${hdrSuffix}`
          } catch {
            return line
          }
        })
        const rewrittenBody = rewritten.join('\n')
        // El body reescrito incrusta el token del proxy — no loguearlo en claro.
        // Solo conteo — el body lleva URLs firmadas del CDN remoto.
        console.log('[Proxy] m3u8 rewritten, lines:', rewritten.length)
        delete respHeaders['Content-Length']
        respHeaders['Content-Length'] = Buffer.byteLength(rewrittenBody)
        res.writeHead(proxyRes.statusCode || 200, respHeaders)
        res.end(rewrittenBody)
      })
    } else if (isMpd) {
      // Rewrite MPD: convert <BaseURL> to proxy URL so segments resolve through proxy
      let body = ''
      let bodyLen = 0
      proxyRes.on('data', (chunk) => {
        bodyLen += chunk.length
        if (bodyLen > MAX_PLAYLIST_BYTES) { proxyRes.destroy(); return }
        body += chunk.toString()
      })
      proxyRes.on('end', () => {
        if (bodyLen > MAX_PLAYLIST_BYTES) {
          res.writeHead(413, respHeaders)
          res.end('Playlist too large')
          return
        }
        // Rewrite <BaseURL> elements - segments are relative to BaseURL
        let rewritten = body.replace(/<BaseURL>([^<]+)<\/BaseURL>/g, (match, url) => {
          try {
            const absolute = url.startsWith('http') ? url : new URL(url, targetUrl).href
            return `<BaseURL>${prefix}${encodeURIComponent(absolute)}${hdrSuffix}</BaseURL>`
          } catch { return match }
        })
        // Also rewrite any absolute http(s) URLs in initialization/media/sourceURL attributes
        rewritten = rewritten.replace(/(initialization|media|sourceURL)="(https?:\/\/[^"]+)"/g, (match, attr, url) => {
          return `${attr}="${prefix}${encodeURIComponent(url)}${hdrSuffix}"`
        })
        console.log('[Proxy] mpd rewritten (first 500 chars):\n',
          rewritten.substring(0, 500).split(PROXY_TOKEN).join('[TOKEN]'))
        delete respHeaders['Content-Length']
        respHeaders['Content-Length'] = Buffer.byteLength(rewritten)
        res.writeHead(proxyRes.statusCode || 200, respHeaders)
        res.end(rewritten)
      })
    } else {
      // Binary content (TS segments, keys, etc.) - pipe directly
      res.writeHead(proxyRes.statusCode || 200, respHeaders)
      proxyRes.pipe(res)
    }
  })

  proxyReq.on('error', (e) => {
    console.error('[Proxy] error fetching', hostOf(targetUrl), e.message)
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' })
      // Sin url en el payload — targetUrl lleva tokens firmados y el
      // response lo lee cualquier cliente LAN con el proxy token.
      res.end(JSON.stringify({ error: e.message }))
    }
  })

  proxyReq.setTimeout(15000, () => {
    proxyReq.destroy()
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Gateway timeout' }))
    }
  })

  proxyReq.end()
}

function proxyPost(targetUrl, postBody, postHeaders, res) {
  const target = validProxyTarget(targetUrl)
  if (!target) {
    if (!res.headersSent) { res.writeHead(400); res.end('Invalid or forbidden url') }
    return
  }
  console.log('[Proxy] POST:', target.hostname + target.pathname)

  const baseHeaders = headersForHost(target.hostname)
  const headers = { ...baseHeaders, ...postHeaders }
  delete headers.host; delete headers['transfer-encoding']; delete headers['x-forwarded-for']
  const bodyData = Buffer.isBuffer(postBody) ? postBody : (typeof postBody === 'string' ? postBody : JSON.stringify(postBody))
  headers['Content-Length'] = Buffer.byteLength(bodyData)
  if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'
  const isHttps = target.protocol === 'https:'
  const options = {
    hostname: target.hostname,
    port: target.port || (isHttps ? 443 : 80),
    path: target.pathname + target.search,
    method: 'POST',
    headers,
  }

  options.agent = agentFor(target, isHttps)
  options.lookup = safeLookup // anti-SSRF: validar IP resuelta
  const lib = isHttps ? https : http

  const proxyReq = lib.request(options, (proxyRes) => {
    const respHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Content-Type': proxyRes.headers['content-type'] || 'application/json',
    }
    // Use Buffer for binary responses (Widevine license is binary)
    const chunks = []
    proxyRes.on('data', (chunk) => { chunks.push(chunk) })
    proxyRes.on('end', () => {
      const buf = Buffer.concat(chunks)
      const statusCode = proxyRes.statusCode || 200
      console.log('[Proxy] POST response:', statusCode, target.hostname + target.pathname, respHeaders['Content-Type'], buf.length)
      if (statusCode >= 400 && /json|text/i.test(respHeaders['Content-Type'])) {
        const safeError = buf.toString('utf8', 0, 500)
          .replace(/("?token"?\s*[:=]\s*"?)[^"&\s]+/gi, '$1[REDACTED]')
          .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
        console.error('[Proxy] POST error response:', safeError)
      }
      respHeaders['Content-Length'] = buf.length
      res.writeHead(statusCode, respHeaders)
      res.end(buf)
    })
  })

  proxyReq.on('error', (e) => {
    console.error('[Proxy] POST error:', e.message)
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ error: e.message }))
    }
  })

  proxyReq.setTimeout(15000, () => {
    proxyReq.destroy()
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ error: 'Gateway timeout' }))
    }
  })

  proxyReq.write(bodyData)
  proxyReq.end()
}

// ─── Reproductores externos (mpv / VLC) ────────────────────────────────────
// En desktop los esquemas vlc:// / mpv:// no existen — se lanza el binario
// real con la URL del stream (que puede ser la del proxy local, con headers).
function findExe(candidates) {
  for (const c of candidates) {
    if (c.includes(path.sep) || /^[A-Za-z]:[\\/]/.test(c)) {
      if (fs.existsSync(c)) return c
    } else {
      try {
        execSync(`${process.platform === 'win32' ? 'where' : 'command -v'} "${c}"`, { stdio: 'ignore' })
        return c
      } catch {}
    }
  }
  return null
}

function openExternalPlayer({ player, url, headers, title, direct }) {
  if (!/^https?:\/\//.test(url || '')) return { ok: false, error: 'URL no válida' }
  // El player externo (mpv/VLC) resuelve con SU stack: sin proxy env el
  // stream salía por la IP física — fuga y, en URLs ligadas al túnel
  // (firma "expected ip"), un 403 seguro. Mismo criterio que agentFor:
  // salvo `direct` explícito, el plano decide.
  let proxyEnv = null
  try {
    const u = new URL(url)
    // Fail-closed (paridad con el clamp de Android): `direct` se ignora si
    // el plano está retenido/conectando y el destino no es LAN — saldría
    // con la IP real. agentFor ya devuelve el agente WARP (puerto muerto
    // → conn refused) en ese caso.
    const clampDirect = direct === true && !isLanHost(u.hostname)
      && (aetherState.routingHeld || aetherState.connecting)
    const agent = (direct === true && !clampDirect) ? undefined : agentFor(u, u.protocol === 'https:')
    if (agent === warpHttpAgent || agent === warpHttpsAgent) {
      proxyEnv = `http://${proxyHost()}:${AETHER_HTTP_PORT}`
    }
  } catch {}
  const progs = {
    mpv: {
      names: process.platform === 'win32'
        ? ['mpv', 'C:\\Program Files\\mpv\\mpv.exe', path.join(process.env.LOCALAPPDATA || '', 'Programs', 'mpv', 'mpv.exe')]
        : ['mpv', '/usr/bin/mpv', '/usr/local/bin/mpv', '/snap/bin/mpv', '/var/lib/flatpak/exports/bin/io.mpv.Mpv'],
      args: (exe, u) => {
        const a = [`--force-media-title=${title || 'OctoStream'}`, '--fs']
        // mpv acepta headers HTTP arbitrarios (Referer exigido por muchos CDN).
        const h = sanitizeProxyHeaders(headers)
        for (const [k, v] of Object.entries(h)) a.push(`--http-header-fields-append=${k}: ${v}`)
        a.push(u)
        return a
      },
    },
    vlc: {
      names: process.platform === 'win32'
        ? ['vlc', 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', 'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe']
        : ['vlc', '/usr/bin/vlc', '/usr/local/bin/vlc', '/snap/bin/vlc', '/var/lib/flatpak/exports/bin/org.videolan.VLC'],
      args: (exe, u) => {
        const a = ['--play-and-exit', `--meta-title=${title || 'OctoStream'}`]
        const h = sanitizeProxyHeaders(headers)
        if (h['Referer'] || h['referer']) a.push(`--http-referrer=${h['Referer'] || h['referer']}`)
        if (h['User-Agent'] || h['user-agent']) a.push(`--http-user-agent=${h['User-Agent'] || h['user-agent']}`)
        a.push(u)
        return a
      },
    },
  }
  const p = progs[player]
  if (!p) return { ok: false, error: 'player desconocido' }
  const exe = findExe(p.names)
  if (!exe) return { ok: false, error: `${player} no está instalado` }
  try {
    // mpv (vía ffmpeg) y VLC honran http_proxy/https_proxy — sin ellas el
    // fetiche salía directo aunque el plano WARP estuviera armado.
    const env = proxyEnv
      ? { ...process.env, http_proxy: proxyEnv, https_proxy: proxyEnv, HTTP_PROXY: proxyEnv, HTTPS_PROXY: proxyEnv }
      : process.env
    const child = spawn(exe, p.args(exe, url), { detached: true, stdio: 'ignore', env })
    child.unref()
    console.log('[External]', player, '→', hostOf(url), proxyEnv ? '(vía WARP)' : '')
    return { ok: true, exe }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

function servePackagedApp(pathname, res) {
  const distDir = path.resolve(__dirname, '..', 'dist')
  const relativePath = pathname === '/app' || pathname === '/app/'
    ? 'index.html'
    : pathname.replace(/^\/app\//, '').replace(/^\//, '')
  const filePath = path.resolve(distDir, relativePath)
  if (!filePath.startsWith(distDir + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false
  }
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.woff2': 'font/woff2',
  }
  res.writeHead(200, {
    'Content-Type': contentTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': fs.statSync(filePath).size,
  })
  fs.createReadStream(filePath).pipe(res)
  return true
}

function startProxyServer() {
  if (proxyServer) return

  proxyServer = http.createServer((req, res) => {
    const parsed = new URL(req.url, `http://localhost:${PROXY_PORT}`)
    const clientIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
    const isLocal = clientIp === '127.0.0.1' || clientIp === '::1'

    if (req.method === 'GET' && isLocal && (parsed.pathname.startsWith('/app') || parsed.pathname.startsWith('/assets/'))) {
      if (!servePackagedApp(parsed.pathname, res)) {
        res.writeHead(404)
        res.end('Not found')
      }
      return
    }

    // Assets públicos de raíz (logo-symbol.png usado por LogoLoader, sidebar,
    // splash, favicon…): sin esto las imágenes con src="/logo-*.png" daban
    // 404/403 en el empaquetado y los loaders se veían vacíos. Solo archivos
    // existentes en dist/ — si no existe se sigue con el routing normal.
    if (req.method === 'GET' && isLocal && parsed.pathname.length > 1 &&
        !parsed.pathname.slice(1).includes('/')) {
      if (servePackagedApp(parsed.pathname, res)) return
    }

    const suppliedToken = parsed.searchParams.get('token') || req.headers['x-octostream-proxy-token']
    if (suppliedToken !== PROXY_TOKEN) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }

    if (parsed.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
      return
    }

    if (parsed.pathname === '/post') {
      // POST proxy: read URL from ?url=, headers from ?headers= (JSON), body from request body
      const targetUrl = parsed.searchParams.get('url')
      if (!targetUrl || !/^https?:\/\//.test(targetUrl)) {
        res.writeHead(400)
        res.end('Missing or invalid url param')
        return
      }
      // Parse headers from query param
      let extraHeaders = {}
      const headersParam = parsed.searchParams.get('headers')
      if (headersParam) {
        try { extraHeaders = JSON.parse(headersParam) } catch {}
      }
      // Also check X-Proxy-Header-* for backwards compat
      for (const [key, val] of Object.entries(req.headers)) {
        if (key.startsWith('x-proxy-header-')) {
          const realName = key.substring('x-proxy-header-'.length).replace(/_/g, '-')
          extraHeaders[realName] = val
        }
      }
      // Collect body (capped — token-protected but LAN-reachable)
      let body = ''
      let tooLarge = false
      req.on('data', (chunk) => {
        if (tooLarge) return
        body += chunk.toString()
        if (body.length > 1024 * 1024) {
          tooLarge = true
          res.writeHead(413)
          res.end('Payload too large')
          req.destroy()
        }
      })
      req.on('end', () => {
        if (!tooLarge) proxyPost(targetUrl, body, sanitizeProxyHeaders(extraHeaders), res)
      })
      return
    }

    if (parsed.pathname === '/embed-relay') {
      // Relay de origen para CDNs ligados al documento del embed
      // (DLive/tiestep): el fetch se hace con la sesión del BrowserWindow del
      // embed (TLS Chromium + sus cookies) — espejo del playRelay de Android.
      // Misma validación de destino que /proxy (loopback/LAN fuera — SSRF).
      const relayTarget = parsed.searchParams.get('u')
      if (!relayTarget || !validProxyTarget(relayTarget)) {
        res.writeHead(400)
        res.end('Invalid or forbidden url')
        return
      }
      // Anti-SSRF por DNS rebinding: ses.fetch es Chromium (sin safeLookup),
      // así que resolvemos en Node y rechazamos IPs privadas antes de
      // delegar. TOCTOU residual: la resolución de Chromium puede diferir.
      dns.promises.lookup(new URL(relayTarget).hostname, { all: true }).then((addrs) => {
        const bad = addrs.some(a => /^127\.|0\.0\.0\.0|::1|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|f[cd]|fe80:/i.test(a.address))
        if (bad) { res.writeHead(403); res.end('Blocked private IP'); return }
        Embed.handleRelayRequest(parsed, req, res)
      }).catch(() => { res.writeHead(403); res.end('DNS lookup failed') })
      return
    }

    if (parsed.pathname !== '/proxy') {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    const targetUrl = parsed.searchParams.get('url')
    if (!targetUrl) {
      res.writeHead(400)
      res.end('Missing url param')
      return
    }

    // Headers extra del stream (Referer/cookies/UA de los resolvers), como en /post.
    let extraHeaders = {}
    const headersParam = parsed.searchParams.get('headers')
    if (headersParam) {
      try { extraHeaders = JSON.parse(headersParam) } catch { /* JSON inválido: sin headers extra */ }
    }

    // Determine which proxy prefix to use based on client IP
    // If request comes from localhost (renderer), use 127.0.0.1
    // If from LAN (Chromecast), use the machine's LAN IP
    const prefix = isLocal ? PROXY_PREFIX_LOCAL : PROXY_PREFIX_LAN
    if (!isLocal) {
      console.log('[Proxy] LAN request from', clientIp, '- using LAN prefix')
    }

    // If POST, forward as POST (used by Widevine license requests)
    // Body cap 1MB: un post desbordado desde la LAN podía inflar la memoria.
    if (req.method === 'POST') {
      const chunks = []
      let size = 0
      let aborted = false
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > 1024 * 1024) {
          aborted = true
          res.writeHead(413)
          res.end('payload too large')
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (aborted) return
        const contentType = req.headers['content-type'] || 'application/octet-stream'
        proxyPost(targetUrl, Buffer.concat(chunks),
          { ...sanitizeProxyHeaders(extraHeaders), 'Content-Type': contentType }, res)
      })
      return
    }

    proxyFetch(targetUrl, res, prefix, extraHeaders, req.headers)
  })

  // Listen on all interfaces so Chromecast can reach the proxy
  proxyServer.listen(PROXY_PORT, '0.0.0.0', () => {
    console.log(`[Proxy] Stream proxy running on http://0.0.0.0:${PROXY_PORT}`)
    console.log(`[Proxy] Local:    http://127.0.0.1:${PROXY_PORT}`)
    console.log(`[Proxy] LAN:      http://${LOCAL_IP}:${PROXY_PORT}`)
  })

  proxyServer.on('error', (e) => {
    console.error('[Proxy] failed to start:', e.message)
  })
}

// ─── App setup ─────────────────────────────────────────────────────────────

// IPC handler: return LAN-accessible proxy URL for Chromecast
ipcMain.handle('get-lan-proxy-url', () => {
  return PROXY_PREFIX_LAN
})
ipcMain.on('get-proxy-config', (event) => {
  event.returnValue = {
    port: PROXY_PORT,
    url: PROXY_PREFIX_LOCAL,
    base: `http://127.0.0.1:${PROXY_PORT}`,
  }
})

// Abrir el stream en un reproductor externo instalado (mpv/VLC).
ipcMain.handle('player:open-external', (_event, arg) => openExternalPlayer(arg || {}))

// Cloud-proxy WARP — misma superficie que el plugin CloudProxy de Android.
ipcMain.handle('cloud:connect', (_e, opts) => aetherConnect(null, opts?.exitLoc))
ipcMain.handle('cloud:set-remote', (_e, opts) => {
  const host = (opts?.host || '').trim()
  if (host && !/^[0-9a-zA-Z.\-]{3,45}$/.test(host)) throw new Error('host inválido')
  setWarpRemote(host)
  return { remote: warpRemote() }
})
// directFetch de escritorio: mismo contrato que el plugin Android. Sale por
// la red física a propósito (geo-bypass/direct-first), nunca por el túnel;
// anti-SSRF en la URL inicial y en cada redirect lo hace warpFetch.
ipcMain.handle('cloud:direct-fetch', async (_e, opts = {}) => {
  const method = String(opts.method || 'GET').toUpperCase()
  if (!['GET', 'POST'].includes(method)) throw new Error('método no permitido')
  const url = String(opts.url || '')
  if (!/^https?:\/\//i.test(url) || !validProxyTarget(url)) throw new Error('URL no permitida')
  const headers = {}
  for (const [k, v] of Object.entries(opts.headers || {})) {
    // Host spoofing y framing hop-by-hop no son headers legítimos del resolver;
    // Content-Length manual puede desincronizar la respuesta del target.
    if (/^(host|content-length|transfer-encoding|connection|upgrade|te|trailer|expect)$/i.test(k)) continue
    if (/^[A-Za-z0-9-]+$/.test(k) && typeof v === 'string' && !/[\r\n]/.test(v)) headers[k] = v
  }
  let body
  if (method === 'POST') {
    body = typeof opts.data === 'string' ? opts.data : (opts.data == null ? undefined : JSON.stringify(opts.data))
    if (body && Buffer.byteLength(body, 'utf8') > 1024 * 1024) throw new Error('body demasiado grande')
  }
  const timeoutMs = Math.max(3000, Math.min(30000, Number(opts.readTimeout || opts.connectTimeout || 15000) || 15000))
  const resp = await warpFetch(url, {
    method, headers, body, direct: true, antiSsrf: true, timeoutMs,
    disableRedirects: opts.disableRedirects === true,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const chunks = []
  let bytes = 0
  const MAX_BODY = 4 * 1024 * 1024
  for await (const chunk of resp.body) {
    bytes += chunk.length
    if (bytes > MAX_BODY) throw new Error('respuesta demasiado grande')
    chunks.push(chunk)
  }
  const bodyBuf = Buffer.concat(chunks)
  const binary = /^(blob|arraybuffer)$/i.test(String(opts.responseType || ''))
  return {
    status: resp.status,
    url: resp.url || url,
    headers: resp.rawHeaders || {},
    // Mismo contrato que CapacitorHttp en Android: blob/binario llega al
    // renderer como base64; text/json permanece UTF-8.
    data: binary ? bodyBuf.toString('base64') : bodyBuf.toString('utf8'),
  }
})
ipcMain.handle('cloud:disconnect', () => aetherDisconnect(false))
ipcMain.handle('cloud:disconnect-background', () => aetherDisconnect(true))
ipcMain.handle('cloud:status', async () => {
  const alive = aetherState.proc ? aetherState.proc.exitCode === null : false
  const up = aetherState.connected && await isAetherTunnelAlive()
  // Solo se muta `connected` si el proceso es NUESTRO: con un aether
  // adoptado/externo (proc===null) alive es siempre false y un solo fallo
  // transitorio de sonda dejaba connected=false irreversible (nada lo
  // restauraba aunque el túnel volviera) — con proc propio la muerte sí
  // la observa el handler de exit, no la sonda.
  if (aetherState.connected && !up && !alive && aetherState.proc) aetherState.connected = false
  return {
    connected: up,
    connecting: aetherState.connecting,
    // Paridad con `held` del plugin Android: el plano proxy retenido —
    // el renderer lo usa para sellar warpBound con la ruta REAL, no con
    // la creencia del flag connected.
    held: aetherState.routingHeld,
    socks: up ? `${proxyHost()}:${AETHER_SOCKS_PORT}` : '',
    http: up ? `${proxyHost()}:${AETHER_HTTP_PORT}` : '',
    error: aetherState.error,
    protocol: aetherState.protocol || '',
    tunnelFails: aetherState.tunnelFails || 0,
    exitLoc: warpExitLoc(),
    remote: warpRemote(),
  }
})

// YouTube — misma superficie que el plugin Youtube de Android.
for (const [method, fn] of Object.entries({
  'youtube:resolve': 'resolve',
  'youtube:search': 'search',
  'youtube:search-more': 'searchMore',
  'youtube:suggest': 'suggest',
  'youtube:get-channel': 'getChannel',
  'youtube:get-channel-info': 'getChannelInfo',
})) {
  ipcMain.handle(method, (_event, arg) => Youtube[fn](arg || {}))
}

// Torrent P2P — misma superficie que el plugin TorrentEngine de Android
// (jlibtorrent) implementado con WebTorrent en el main.
let torrentEngine = null
async function getTorrentEngine() {
  if (!torrentEngine) {
    let mod
    if (torrentModulePath) {
      let bundlePath = torrentModulePath
      // import() desde app.asar puede fallar según la versión de Electron;
      // además el bundle hace createRequire(import.meta.url), que exige una
      // URL file:// real. Se extrae a temp y se importa desde disco.
      if (bundlePath.includes('app.asar')) {
        const dest = path.join(app.getPath('temp'), 'octostream-torrent.bundle.mjs')
        try {
          if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(bundlePath).size) {
            fs.copyFileSync(bundlePath, dest)
          }
        } catch { /* si ya existe lo usamos igual */ }
        bundlePath = fs.existsSync(dest) ? dest : bundlePath
      }
      mod = await import(require('url').pathToFileURL(bundlePath).href)
    } else {
      mod = require('./torrent.cjs')
    }
    const E = mod.TorrentEngine || mod.default?.TorrentEngine
    torrentEngine = new E({
      sendEvent: (name, data) => {
        for (const w of BrowserWindow.getAllWindows()) {
          try { w.webContents.send('torrent-event', { name, data }) } catch {}
        }
      },
      downloadDir: path.join(app.getPath('temp'), 'octostream-torrent'),
      offlineDir: savedDownloadDir() || path.join(app.getPath('downloads'), 'OctoStream'),
      downloadRoots: downloadRootHistory(),
      // P2P por el túnel: peers van por SOCKS5 (shim en el bundle), trackers
      // HTTP por estos agentes y trackers UDP por UDP-associate. Con WARP
      // caído el proxy es un puerto muerto → fail-closed (como Android).
      socksAddr: () => ({ host: proxyHost(), port: AETHER_SOCKS_PORT }),
      httpAgent: warpHttpAgent,
      httpsAgent: warpHttpsAgent,
      // Mismo selector que warpFetch: bypass LAN/hosts permitidos, fail-closed
      // mientras el plano esté retenido/conectando — downloadHttp lo usa por hop.
      agentFor: (u) => agentFor(u, u && u.protocol === 'https:'),
      // Anti-SSRF del motor: downloadHttp/fetchTorrentFile reciben URLs de
      // plugins (no confiables) — targets LAN/loopback y DNS-rebinding fuera.
      isSafeTarget: (u) => !!validProxyTarget(u),
      lookup: safeLookup,
    })
  }
  return torrentEngine
}

// Carpeta de descargas elegida por el usuario — persiste en userData.
const dlDirFile = () => path.join(app.getPath('userData'), 'download-dir.json')
function savedDownloadDir() {
  try {
    const p = JSON.parse(fs.readFileSync(dlDirFile(), 'utf8'))?.path
    if (p && fs.existsSync(p)) return p
  } catch {}
  return null
}
const defaultDownloadDir = () => path.join(app.getPath('downloads'), 'OctoStream')
// Historial de raíces de descarga (paridad Android downloadRoots()): al
// cambiar/resetear la carpeta custom, los ficheros ya bajados deben seguir
// listándose, reproduciéndose y pudiendo borrarse.
function downloadRootHistory() {
  const out = []
  const seen = new Set()
  const add = (p) => {
    if (!p || typeof p !== 'string') return
    const r = path.resolve(p)
    const key = process.platform === 'win32' ? r.toLowerCase() : r
    if (!seen.has(key)) { seen.add(key); out.push(r) }
  }
  add(defaultDownloadDir())
  try {
    const data = JSON.parse(fs.readFileSync(dlDirFile(), 'utf8'))
    add(data?.path)
    for (const p of Array.isArray(data?.roots) ? data.roots : []) add(p)
  } catch {}
  return out
}
function writeDownloadDirState(activePath) {
  const roots = downloadRootHistory()
  const activeKey = activePath
    ? (process.platform === 'win32' ? path.resolve(activePath).toLowerCase() : path.resolve(activePath))
    : null
  if (activePath && !roots.some(r => (process.platform === 'win32' ? path.resolve(r).toLowerCase() : path.resolve(r)) === activeKey)) {
    roots.unshift(path.resolve(activePath))
  }
  try {
    fs.writeFileSync(dlDirFile(), JSON.stringify({ path: activePath || null, roots }))
  } catch {}
  return roots
}
ipcMain.handle('torrent:start', async (_e, arg) => (await getTorrentEngine()).start(arg || {}))
ipcMain.handle('torrent:listFiles', async (_e, arg) => (await getTorrentEngine()).listFiles(arg || {}))
ipcMain.handle('torrent:download', async (_e, arg) => (await getTorrentEngine()).download(arg || {}))
ipcMain.handle('torrent:downloadHttp', async (_e, arg) => (await getTorrentEngine()).downloadHttp(arg || {}))
ipcMain.handle('torrent:listDownloads', async () => (await getTorrentEngine()).listDownloads())
ipcMain.handle('torrent:deleteDownload', async (_e, arg) => (await getTorrentEngine()).deleteDownload(arg || {}))
ipcMain.handle('torrent:stop', async () => (await getTorrentEngine()).stop())
ipcMain.handle('torrent:status', async () => (await getTorrentEngine()).status())
ipcMain.handle('torrent:getDownloadDir', async () => {
  const e = await getTorrentEngine()
  return { path: e.offlineDir, custom: e.offlineDir !== defaultDownloadDir() }
})
ipcMain.handle('torrent:pickDownloadDir', async () => {
  const r = await dialog.showOpenDialog({
    title: 'Carpeta de descargas',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (r.canceled || !r.filePaths?.[0]) return { cancelled: true }
  const p = r.filePaths[0]
  const roots = writeDownloadDirState(p)
  const e = await getTorrentEngine()
  e.setOfflineDir(p)
  if (typeof e.setDownloadRoots === 'function') e.setDownloadRoots(roots)
  return { path: p, custom: true }
})
ipcMain.handle('torrent:resetDownloadDir', async () => {
  const roots = writeDownloadDirState(null)
  const e = await getTorrentEngine()
  e.setOfflineDir(defaultDownloadDir())
  if (typeof e.setDownloadRoots === 'function') e.setDownloadRoots(roots)
  return { path: e.offlineDir, custom: false }
})

// Pantalla completa de la ventana: la app Android reproduce siempre a
// pantalla completa; en escritorio el player se comporta igual.
ipcMain.handle('win:fullscreen', (event, on) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return false
  win.setFullScreen(!!on)
  return win.isFullScreen()
})
ipcMain.handle('win:fullscreen-state', (event) => {
  return BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false
})

// Mini reproductor (PiP): ventana pequeña siempre-encima mientras mpv sigue
// embebido en ella — equivalente al PiP del player Android.
let pipSavedBounds = null
let pipWasFullscreen = false
let pipActive = false
let pipHookedWindowId = 0
ipcMain.handle('win:pip', (event, on) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return false
  if (on) {
    if (!pipSavedBounds) {
      pipWasFullscreen = win.isFullScreen()
      pipSavedBounds = win.getNormalBounds()
    }
    const applyPipBounds = () => {
      if (win.isDestroyed()) return
      win.setAlwaysOnTop(true)
      const sw = 480, sh = 290
      const area = pipSavedBounds || win.getBounds()
      win.setBounds({ x: area.x + area.width - sw - 16, y: area.y + area.height - sh - 16, width: sw, height: sh })
    }
    // Salir de fullscreen es asíncrono en varios WMs: aplicar el resize
    // pequeño solo después del leave-full-screen o X11/Windows lo ignoran.
    if (win.isFullScreen()) {
      win.once('leave-full-screen', () => setTimeout(applyPipBounds, 80))
      win.setFullScreen(false)
    } else {
      applyPipBounds()
    }
    pipActive = true
    if (pipHookedWindowId !== win.id) {
      pipHookedWindowId = win.id
      win.once('closed', () => { pipActive = false; pipSavedBounds = null; pipWasFullscreen = false; pipHookedWindowId = 0 })
    }
    return true
  }
  win.setAlwaysOnTop(false)
  const restoreBounds = pipSavedBounds
  const restoreFullscreen = pipWasFullscreen
  pipSavedBounds = null
  pipWasFullscreen = false
  if (restoreBounds) win.setBounds(restoreBounds)
  if (restoreFullscreen) win.setFullScreen(true)
  pipActive = false
  return false
})
ipcMain.handle('win:pip-state', () => ({ active: pipActive }))

// IPC handler: log messages from renderer to terminal
// Rate-limit: un renderer roto/hostil podía spamear el log del main.
let rendererLogBudget = 50
setInterval(() => { rendererLogBudget = 50 }, 10000).unref?.()
ipcMain.on('renderer-log', (_event, msg) => {
  if (rendererLogBudget-- <= 0) return
  console.log('[Renderer]', String(msg).slice(0, 2000))
})

// ─── Sync server LAN ───────────────────────────────────────────────────────
// Mismo servicio que el plugin Android (@optopus/sync-server) corriendo en el
// proceso principal: HTTP :8765, descubrimiento UDP :8766 (multicast
// 239.255.60.60 + broadcast). El renderer habla con él por IPC igual que en
// Android habla con el plugin Capacitor — la UI es idéntica en ambos.
let syncServer = null
function getSync() {
  if (!syncServer) {
    syncServer = new SyncServer({
      dataDir: app.getPath('userData'),
      sendEvent: (name, data) => {
        for (const w of BrowserWindow.getAllWindows()) {
          try { w.webContents.send('sync-event', { name, data }) } catch {}
        }
      },
    })
  }
  return syncServer
}

const SYNC_IPC = {
  'sync:start': (s) => s.start(),
  'sync:stop': (s) => s.stop(),
  'sync:device-info': (s) => s.getDeviceInfo(),
  'sync:set-local-data': (s, a) => s.setLocalData(a || {}),
  'sync:received-data': (s) => s.getReceivedData(),
  'sync:clear-received': (s) => s.clearReceivedData(),
  'sync:allow-device': (s, a) => s.allowDevice(a || {}),
  'sync:answer-pair': (s, a) => s.answerPair(a || {}),
  'sync:paired-devices': (s) => s.getPairedDevices(),
  'sync:forget-devices': (s) => s.forgetDevices(),
  'sync:discovered': (s) => s.getDiscoveredDevices(),
}
for (const [channel, fn] of Object.entries(SYNC_IPC)) {
  ipcMain.handle(channel, (_event, arg) => Promise.resolve(fn(getSync(), arg)))
}

// ─── Embeds WAF (paridad con el WebView oculto/relay de Android) ─────────────
Embed.init({
  getProxyBase: () => `http://127.0.0.1:${PROXY_PORT}`,
  getProxyToken: () => PROXY_TOKEN,
  // routingHeld incluido: un embed abierto tras la caída de aether hereda
  // el fail-closed del renderer (conn refused al puerto muerto, no directo).
  // connecting también: el handshake puede tardar ~3min y el renderer ya
  // está apuntando al puerto muerto — misma política para los embeds.
  getRouting: () => (aetherState.connected || aetherState.routingHeld || aetherState.connecting)
    ? { proxyRules: `socks5://${proxyHost()}:${AETHER_SOCKS_PORT}`, proxyBypassRules: AETHER_BYPASS_CHROMIUM }
    : null,
  getMainWindow: () => mainWindow,
})
ipcMain.handle('embed:resolve', (_e, arg) => Embed.resolve(arg || {}))
// Resolución oculta, relay servido al player propio y scraping WebView-equivalente.
// La única ventana visible permitida es login/verificación explícita del usuario
// (embed:scrape-interactive); no hay endpoint de reproducción visible de embeds.
ipcMain.handle('embed:scrape', (_e, arg) => Embed.scrape(arg || {}))
ipcMain.handle('embed:scrape-interactive', (_e, arg) => Embed.openInteractive(arg || {}))
ipcMain.handle('embed:close-interactive', () => Embed.closeInteractive())
ipcMain.handle('embed:relay', (_e, arg) => Embed.relay(arg || {}))
ipcMain.handle('embed:relay-stop', (_e, arg) => Embed.stopRelay(arg?.id || arg))
ipcMain.handle('embed:close-all', () => Embed.closeAll())

// ─── DLNA "Enviar a TV" (paridad con openDlna de Android) ────────────────────
ipcMain.handle('cast:dlna-scan', (_e, arg) => Dlna.scan(arg?.timeout || 3500))
ipcMain.handle('cast:dlna', (_e, arg = {}) => {
  // Paridad con isRemotePlaybackBlocked() de Android: un stream
  // tunnel-bound lo descarga la TV con su propia red → 403 (firma ligada
  // a la IP del túnel) y la URL con tokens viaja en claro por la LAN.
  let host = ''
  try { host = new URL(arg.url || '').hostname } catch {}
  const bound = (aetherState.connected || aetherState.routingHeld || aetherState.connecting)
    && !isLanHost(host) && !isAetherBypassHost(host)
  if (bound) return { sent: false, reason: 'warp_bound' }
  return Dlna.scanAndPlay(arg || {})
})

// ─── Reproductor nativo mpv (paridad con el plugin ExoPlayer de Android) ────
// Ventana propia controlada por JSON IPC (--input-ipc-server): la app manda
// play/pause/seek/switch y recibe position/ended/closed/zap como playbackState.
let mpvSession = null
function mpvSendToRenderer(ev) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('player:event', ev) } catch {}
  }
}
function getMpv() {
  if (mpvSession?.running) return mpvSession
  if (mpvSession) { try { mpvSession.close() } catch {} mpvSession = null }
  return null
}
// Entrada reproducible por mpv: http(s), ruta absoluta existente o file://.
// La validación de archivos vive en mpv.cjs y se repite dentro de MpvSession
// antes de loadfile — no se acepta javascript:, data:, edl:, smb:, etc.
function normalizeMpvMediaInput(input) {
  try { return Mpv.normalizeMpvMediaInput(input) } catch { return null }
}

// Autorización de archivos locales para mpv. Android solo obtiene acceso por
// SAF o por sus directorios de descargas; en desktop el picker nativo crea el
// grant equivalente. Sin esto cualquier JS del renderer podía hacer que mpv
// leyera rutas arbitrarias del usuario.
const mpvLocalGrants = new Set()
function localPathKey(p) {
  const r = path.resolve(String(p || ''))
  return process.platform === 'win32' ? r.toLowerCase() : r
}
function grantMpvLocalPath(p) {
  if (!p) return
  const key = localPathKey(p)
  mpvLocalGrants.add(key)
  if (mpvLocalGrants.size > 200) mpvLocalGrants.delete(mpvLocalGrants.values().next().value)
}
function pathInside(root, p) {
  if (!root || !p) return false
  const rel = path.relative(path.resolve(root), path.resolve(p))
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel))
}
function isAuthorizedMpvLocalPath(p) {
  if (!p) return false
  if (mpvLocalGrants.has(localPathKey(p))) return true
  // Descargas gestionadas por la app en cualquier raíz histórica (como
  // downloadRoots() de Android) son reproducibles sin picker.
  return downloadRootHistory().some(root => pathInside(root, p))
}
function authorizedMpvSubtitles(subs) {
  if (!Array.isArray(subs)) return subs
  return subs.filter(sub => {
    const u = String(sub?.url || sub?.uri || '')
    if (!u || /^https?:\/\//i.test(u)) return true
    const local = Mpv.resolveLocalMediaPath(u)
    return !local || isAuthorizedMpvLocalPath(local)
  })
}
function mpvLogTarget(media) {
  return media?.local ? `<archivo ${path.basename(media.url)}>` : hostOf(media?.url || '')
}

// Mientras haya una sesión mpv activa se bloquean suspensión y apagado de
// pantalla (paridad con FLAG_KEEP_SCREEN_ON de Android). Se mantiene un set
// de sesiones para que el cierre tardío de una sesión reemplazada no apague
// el bloqueo de la sesión nueva.
const mpvPowerSessions = new Set()
let mpvPowerBlockerIds = []
function acquireMpvPowerSave(sessionRef) {
  if (!sessionRef || mpvPowerSessions.has(sessionRef)) return
  mpvPowerSessions.add(sessionRef)
  if (mpvPowerBlockerIds.length) return
  for (const type of ['prevent-app-suspension', 'prevent-display-sleep']) {
    try {
      const id = powerSaveBlocker.start(type)
      if (Number.isInteger(id)) mpvPowerBlockerIds.push(id)
    } catch (e) {
      console.warn('[Mpv] powerSaveBlocker no disponible:', e?.message || e)
    }
  }
}
function releaseMpvPowerSave(sessionRef) {
  if (!sessionRef || !mpvPowerSessions.delete(sessionRef)) return
  if (mpvPowerSessions.size) return
  for (const id of mpvPowerBlockerIds) {
    try { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id) } catch {}
  }
  mpvPowerBlockerIds = []
}

// mpv embebido en la ventana de la app (--wid): X11 y Windows. En Wayland
// nativo --wid no existe → ventana flotante (misma UI vía nuestro OSC).
function mpvEmbedWid(event) {
  if (process.platform !== 'linux' && process.platform !== 'win32') return 0
  if (process.platform === 'linux') {
    const wayland = process.env.XDG_SESSION_TYPE === 'wayland' &&
      (process.argv.includes('--ozone-platform=wayland') ||
        process.env.ELECTRON_OZONE_PLATFORM_HINT === 'wayland')
    if (wayland) return 0
  }
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    const h = win?.getNativeWindowHandle?.()
    if (!h || !h.length) return 0
    const id = h.length >= 8 ? Number(h.readBigUInt64LE(0)) : h.readUInt32LE(0)
    return Number.isSafeInteger(id) && id > 0 ? id : 0
  } catch { return 0 }
}

ipcMain.handle('player:status', () => ({
  available: !!Mpv.findMpv(),
  playing: !!mpvSession?.running,
  exe: Mpv.findMpv() || '',
}))

async function playerNetworkOptions(arg = {}) {
  // Archivos locales no pasan por WARP ni disparan auto-connect: no hay
  // tráfico de red que proteger y un player:open local no debe bloquearse
  // con un handshake de minutos.
  if (arg.localFile === true) return { ...arg, httpProxy: '' }
  // Host del recurso: LAN/loopback y hosts bypass (geo ligado a la IP
  // física — rtve/atresmedia/… → 403/492 por el túnel) van directos y,
  // sobre todo, SIN auto-conectar WARP: un player:open de una URL local
  // disparaba un handshake gool de ~3min bloqueando el IPC.
  let host = ''
  try { host = new URL(arg.url || '').hostname } catch {}
  const lan = isLanHost(host)
  const wantsDirect = lan || isAetherBypassHost(host)
    || arg.direct === true || arg.bypassVpn === true
  // Fail-closed (paridad con el clamp de Android): con el plano retenido
  // (routingHeld) o durante un connect, un bypass/direct saldría con la
  // IP real — se clampa al puerto muerto. La LAN es excepción real: el
  // tráfico local no expone la IP pública y CONNECT a privada moriría.
  const failClosed = (aetherState.routingHeld || aetherState.connecting) && !lan
  if (wantsDirect) {
    return { ...arg, httpProxy: failClosed ? aetherHttpProxyUrl() : '' }
  }
  return { ...arg, httpProxy: await ensureAetherHttpProxy() }
}

ipcMain.handle('player:open', async (e, arg = {}) => {
  const media = normalizeMpvMediaInput(arg.url)
  if (!media) return { status: 'error', error: 'URL no válida' }
  if (media.local && !isAuthorizedMpvLocalPath(media.url)) {
    return { status: 'error', error: 'archivo local no autorizado' }
  }
  const exe = Mpv.findMpv()
  if (!exe) return { status: 'unavailable', error: 'mpv no está instalado (instala el paquete mpv o vlc)' }
  const wid = mpvEmbedWid(e)
  console.log('[Mpv] IPC open', mpvLogTarget(media), 'prevSession:', !!mpvSession, 'running:', !!mpvSession?.running, 'wid:', wid || 'no')
  // Cerrar SIEMPRE la sesión anterior (viva o muriendo): un doble-open
  // (StrictMode, re-resolve rápido) dejaba dos mpv pegados al mismo --wid.
  // El cierre por reemplazo no es un cierre de usuario: emitirlo podía
  // desmontar la UI de la sesión NUEVA durante doble-open/zapping rápido.
  if (mpvSession) { try { mpvSession.close({ emitClosed: false }) } catch {} mpvSession = null }
  const session = new Mpv.MpvSession(exe, mpvSendToRenderer, () => {
    releaseMpvPowerSave(session)
    if (mpvSession === session) mpvSession = null
  })
  mpvSession = session
  let playOptions
  try {
    playOptions = await playerNetworkOptions({
      ...arg, url: media.url, localFile: media.local, wid,
      subtitles: authorizedMpvSubtitles(arg.subtitles),
    })
  } catch (err) {
    if (mpvSession === session) mpvSession = null
    return { status: 'error', error: String(err?.message || err), embedded: !!wid }
  }
  // Otro player:open pudo reemplazar esta sesión mientras se calculaban las
  // opciones de red (el handshake WARP puede tardar segundos). No spawnear
  // mpv en ese caso: quedaría huérfano aunque se cerrara después.
  if (mpvSession !== session) {
    try { session.close({ emitClosed: false }) } catch {}
    return { status: 'error', error: 'superseded', embedded: !!wid }
  }
  acquireMpvPowerSave(session)
  let r
  try {
    r = await session.open(playOptions)
  } catch (err) {
    try { session.close({ emitClosed: false }) } catch {}
    return { status: 'error', error: String(err?.message || err), embedded: !!wid }
  }
  // Race: un segundo player:open durante el await nos reemplazó — esta
  // sesión ya está cerrada/orphan, no devolver 'playing' al caller.
  if (mpvSession !== session) {
    try { session.close({ emitClosed: false }) } catch {}
    return { status: 'error', error: 'superseded', embedded: !!wid }
  }
  return { ...r, embedded: !!wid }
})
ipcMain.handle('player:switch', async (_e, arg = {}) => {
  const media = normalizeMpvMediaInput(arg.url)
  if (!media) return { status: 'error', error: 'URL no válida' }
  if (media.local && !isAuthorizedMpvLocalPath(media.url)) {
    return { status: 'error', error: 'archivo local no autorizado' }
  }
  const s = getMpv()
  console.log('[Mpv] IPC switch', mpvLogTarget(media), 'session:', !!s)
  if (!s) return { status: 'error', error: 'no hay sesión' }
  let playOptions
  try {
    playOptions = await playerNetworkOptions({
      ...arg, url: media.url, localFile: media.local,
      subtitles: authorizedMpvSubtitles(arg.subtitles),
    })
  } catch (err) {
    return { status: 'error', error: String(err?.message || err) }
  }
  if (mpvSession !== s || !s.running) return { status: 'error', error: 'sesión reemplazada' }
  const r = await s.switch(playOptions)
  if (mpvSession !== s || !s.running) return { status: 'error', error: 'sesión reemplazada' }
  if (r && r.embedded === undefined) r.embedded = !!s.embedWid
  return r
})
ipcMain.handle('player:pause', () => { getMpv()?.pause() })
ipcMain.handle('player:resume', () => { getMpv()?.resume() })
ipcMain.handle('player:seek', (_e, arg = {}) => { if (Number.isFinite(arg.sec)) getMpv()?.seek(arg.sec) })
ipcMain.handle('player:rate', (_e, arg = {}) => { if (Number.isFinite(arg.rate)) getMpv()?.setRate(arg.rate) })
ipcMain.handle('player:volume', (_e, arg = {}) => { if (Number.isFinite(arg.v)) getMpv()?.setVolume(arg.v) })
ipcMain.handle('player:mute', (_e, arg = {}) => { getMpv()?.setMute(arg.m) })
ipcMain.handle('player:text', (_e, arg = {}) => { getMpv()?.showText(arg.text) })
ipcMain.handle('player:sub-delay', (_e, arg = {}) => { if (Number.isFinite(arg.sec)) getMpv()?.setSubDelay(arg.sec) })
ipcMain.handle('player:sub-style', (_e, arg = {}) => { getMpv()?.setSubStyle(arg) })
ipcMain.handle('player:sub-off', () => { getMpv()?.subOff() })
ipcMain.handle('player:set-channels', (_e, arg = {}) => { getMpv()?.setChannels(arg.channels, arg.channelIndex) })
// Input y estado para el OSC cuando mpv está embebido en la ventana.
ipcMain.handle('player:mouse', (_e, arg = {}) => { getMpv()?.mouse(arg.x, arg.y) })
// Click con coordenadas: el par `mouse x y` + `keypress` puede llegar al OSC
// con la posición del evento anterior (colas de input distintas). `clickat`
// lleva las coordenadas en el mismo mensaje — hit-testing determinista.
ipcMain.handle('player:click', (_e, arg = {}) => { getMpv()?.oscPush('clickat', { x: arg.x, y: arg.y }) })
ipcMain.handle('player:key', (_e, arg = {}) => { getMpv()?.key(arg.name) })
ipcMain.handle('player:osc-state', (_e, arg = {}) => { getMpv()?.oscPush('state', arg) })
ipcMain.handle('player:osc-menu', (_e, arg = {}) => { getMpv()?.oscPush('menu', arg) })
ipcMain.handle('player:stop', () => { console.log('[Mpv] IPC stop, session:', !!mpvSession); const s = getMpv(); if (s) { s.close(); mpvSession = null } })

// Pickers nativos de archivo para paridad con Android: el renderer recibe la
// ruta absoluta en `uri` (mpv la acepta directamente tras la validación de
// player:open/_loadUrl). Si el usuario cancela se devuelve null.
const VIDEO_FILE_EXTENSIONS = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'ts', 'm2ts', 'mpg', 'mpeg', 'wmv', 'flv', '3gp', 'ogv', 'ogm', 'rmvb']
const SUBTITLE_FILE_EXTENSIONS = ['srt', 'vtt', 'ass', 'ssa', 'sub', 'idx']
async function pickNativeMediaFile({ title, extensions, typeName, multi = false }) {
  try {
    const r = await dialog.showOpenDialog({
      title,
      properties: ['openFile', ...(multi ? ['multiSelections'] : [])],
      filters: [
        { name: typeName, extensions },
        { name: 'Todos los archivos', extensions: ['*'] },
      ],
    })
    if (r.canceled || !r.filePaths?.[0]) return null
    const files = []
    for (const picked of (multi ? r.filePaths : [r.filePaths[0]])) {
      const filePath = Mpv.resolveLocalMediaPath(picked)
      if (!filePath) continue
      try {
        grantMpvLocalPath(filePath)
        const st = fs.statSync(filePath)
        files.push({ uri: filePath, path: filePath, name: path.basename(filePath), size: st.size })
      } catch { /* archivo ilegible — se omite */ }
    }
    if (!files.length) return null
    return multi ? { files } : files[0]
  } catch (e) {
    console.warn('[Mpv] picker de archivo falló:', e?.message || e)
    return null
  }
}
ipcMain.handle('player:pick-video', () => pickNativeMediaFile({
  title: 'Abrir vídeo',
  // Como el picker SAF de Android: vídeo y subtítulo pueden elegirse juntos.
  extensions: [...VIDEO_FILE_EXTENSIONS, ...SUBTITLE_FILE_EXTENSIONS],
  typeName: 'Vídeos y subtítulos',
  multi: true,
}))
ipcMain.handle('player:pick-subtitle', () => pickNativeMediaFile({
  title: 'Elegir subtítulos',
  extensions: SUBTITLE_FILE_EXTENSIONS,
  typeName: 'Subtítulos',
}))

// Búsqueda de subtítulos en el addon público de Stremio
// (opensubtitles-v3.strem.io): sin API key ni login, indexa por IMDB id.
// Película: /subtitles/movie/ttXXX.json — Serie: ttXXX:temp:epi. Se hace en
// el proceso principal para esquivar CORS del renderer.
ipcMain.handle('player:search-subs', async (_e, arg = {}) => {
  const { imdbId } = arg
  if (!imdbId || !/^tt\d+$/i.test(String(imdbId))) return { subs: [] }
  const season = Number(arg.season) || 0
  const episode = Number(arg.episode) || 0
  const isSeries = season > 0 && episode > 0
  const id = isSeries ? `${imdbId}:${season}:${episode}` : imdbId
  try {
    const res = await warpFetch(
      `https://opensubtitles-v3.strem.io/subtitles/${isSeries ? 'series' : 'movie'}/${id}.json`,
      { headers: { 'User-Agent': 'OctoStream' }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) return { subs: [] }
    const data = await res.json()
    const rank = (l) => (/^(spa|esp)/i.test(l) ? 0 : /^eng/i.test(l) ? 1 : 2)
    const subs = (data.subtitles || [])
      .map(s => ({
        id: s.id,
        lang: s.lang || '',
        name: s.subtitleFileName || s.movieReleaseName || 'Subtítulo',
        url: s.url || '',
      }))
      .filter(s => s.url && /^https?:/i.test(s.url))
      .sort((a, b) => rank(a.lang) - rank(b.lang))
      .slice(0, 60)
    return { subs }
  } catch { return { subs: [] } }
})

// Subtítulo externo (OpenSubtitles): la app pasa `url` (descarga en main,
// sin CORS y con decodificación CP1252 de subs antiguos) o `content` en
// texto. Se escribe a un temporal con la extensión real (srt/vtt) y se
// añade con sub-add — mpv no puede leer blob: URLs.
ipcMain.handle('player:add-sub', async (_e, arg = {}) => {
  const s = getMpv()
  if (!s) return { ok: false }
  try {
    let content = typeof arg.content === 'string' && arg.content ? arg.content : null
    if (!content && typeof arg.url === 'string') {
      // Subtítulo local/file:// (picker nativo): mpv lo lee directamente,
      // sin copiarlo a temporal ni tratarlo como URL remota.
      const localSub = Mpv.resolveLocalMediaPath(arg.url)
      if (localSub) {
        if (!isAuthorizedMpvLocalPath(localSub)) return { ok: false }
        s.addSubtitle(localSub, arg.label || 'Subtítulo', arg.lang || '')
        return { ok: true }
      }
      const u = new URL(arg.url)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false }
      // antiSsrf: sin esto un renderer comprometido pedía http://169.254.* o
      // IPs de la LAN y su respuesta se mostraba en pantalla como "subtítulo".
      const res = await warpFetch(u, {
        headers: { 'User-Agent': 'OctoStream' }, signal: AbortSignal.timeout(20000),
        antiSsrf: true,
      })
      if (!res.ok) return { ok: false }
      const buf = Buffer.from(await res.arrayBuffer())
      content = buf.toString('utf8')
      // Subs antiguos en CP1252: los caracteres rotos se detectan por el
      // marcador de sustitución UTF-8 y se re-decodifica.
      if (content.includes('�')) {
        content = new TextDecoder('windows-1252').decode(buf)
      }
    }
    if (!content) return { ok: false }
    const ext = /^\s*WEBVTT/i.test(content) ? 'vtt' : 'srt'
    const file = path.join(os.tmpdir(), `octo-sub-${Date.now()}.${ext}`)
    fs.writeFileSync(file, content, 'utf8')
    // Los temporales de subtítulos se acumulaban para siempre — mpv lee el
    // fichero en el momento del sub-add, así que barrer los antiguos (no el
    // recién escrito) en cada llamada.
    try {
      const cutoff = Date.now() - 3600000
      for (const f of fs.readdirSync(os.tmpdir())) {
        if (!/^octo-sub-\d+\.(srt|vtt)$/.test(f)) continue
        const ts = Number(f.slice(8, -4))
        if (ts > 0 && ts < cutoff) {
          try { fs.unlinkSync(path.join(os.tmpdir(), f)) } catch {}
        }
      }
    } catch {}
    s.addSubtitle(file, arg.label || 'Subtítulo', arg.lang || '')
    return { ok: true }
  } catch { return { ok: false } }
})

// ─── Backup automático de ajustes (paridad con Android) ─────────────────────
// El renderer envía el backup ya serializado como JSON string. Se escribe en
// Descargas/OctoStream/octostream-backup-YYYY-MM-DD.json con rename atómico;
// si Descargas no existe o no es escribible se prueba Documentos y userData.
function backupDateStamp() {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}
function backupBaseDirs() {
  const dirs = []
  for (const key of ['downloads', 'documents']) {
    try {
      const p = app.getPath(key)
      if (p && !dirs.includes(p)) dirs.push(p)
    } catch {}
  }
  try {
    const p = app.getPath('userData')
    if (p && !dirs.includes(p)) dirs.push(p)
  } catch {}
  return dirs
}
function pruneAutoBackups(dir, keep = 7) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter(ent => ent.isFile() && /^octostream-auto-\d{4}-\d{2}-\d{2}\.json$/i.test(ent.name))
      .map(ent => {
        const p = path.join(dir, ent.name)
        let mtimeMs = 0
        try { mtimeMs = fs.statSync(p).mtimeMs } catch { /* best-effort */ }
        return { path: p, mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
    for (const old of entries.slice(keep)) {
      try { fs.unlinkSync(old.path) } catch { /* best-effort */ }
    }
  } catch { /* la poda nunca debe impedir guardar la copia actual */ }
}

ipcMain.handle('backup:write', async (_e, json) => {
  if (typeof json !== 'string' || !json.trim()) {
    return { ok: false, saved: false, error: 'JSON requerido' }
  }
  // Cap defensivo: un renderer roto no debe llenar Descargas con un backup
  // infinito. Los ajustes reales son de lejos mucho menores.
  const MAX_BACKUP_BYTES = 64 * 1024 * 1024
  if (Buffer.byteLength(json, 'utf8') > MAX_BACKUP_BYTES) {
    return { ok: false, saved: false, error: 'backup demasiado grande' }
  }
  try { JSON.parse(json) } catch { return { ok: false, saved: false, error: 'JSON inválido' } }
  const filename = `octostream-auto-${backupDateStamp()}.json`
  let lastError = null
  for (const base of backupBaseDirs()) {
    const dir = path.join(base, 'OctoStream')
    const target = path.join(dir, filename)
    const tmp = path.join(dir, `.${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, json, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, target) // mismo directorio → reemplazo atómico
      pruneAutoBackups(dir, 7)
      return { ok: true, saved: true, path: target, filename }
    } catch (e) {
      lastError = e
      try { fs.unlinkSync(tmp) } catch {}
    }
  }
  return { ok: false, saved: false, error: String(lastError?.message || lastError || 'no writable backup dir') }
})

// ─── Update escritorio (paridad con appUpdater de Android) ───────────────────
// Mismo aviso + descarga in-app con progreso: Windows descarga y lanza el
// Setup NSIS; Linux AppImage se reemplaza a sí mismo (rename atómico — un
// binario en ejecución puede renombrarse, no sobrescribirse) y se relanza.
// Instalaciones pacman/dev (sin APPIMAGE) siguen abriendo la release en el
// navegador — pacman -U requiere root.
function pickUpdateAsset(assets) {
  const list = Array.isArray(assets) ? assets : []
  const find = (re) => list.find(a => re.test(a.name || '') && a.browser_download_url)
  if (process.platform === 'win32') return find(/Setup.*\.exe$/i)
  // AppImage solo puede auto-actualizarse cuando la app corre dentro de uno.
  // En Linux hay builds por arquitectura: nunca instalar un x86_64 en arm64
  // ni al revés. Si la release publica UN solo AppImage sin marca de arch,
  // se conserva el comportamiento anterior (asset genérico).
  if (process.platform === 'linux' && process.env.APPIMAGE) {
    const appImages = list.filter(a => /\.AppImage$/i.test(a.name || '') && a.browser_download_url)
    if (!appImages.length) return null
    const arm = process.arch === 'arm64'
    const x64 = process.arch === 'x64'
    const wanted = arm ? ['arm64', 'aarch64'] : ['x86_64', 'x64', 'amd64']
    const wrong = arm ? ['x86_64', 'x64', 'amd64'] : ['arm64', 'aarch64']
    const markRe = (m) => new RegExp(`(^|[^a-z0-9])${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i')
    const hasAny = (name, marks) => marks.some(m => markRe(m).test(name))
    const marked = (arm || x64) ? appImages.find(a => {
      const name = String(a.name || '').toLowerCase()
      return hasAny(name, wanted) && !hasAny(name, wrong)
    }) : null
    if (marked) return marked
    const unmarked = appImages.filter(a => {
      const name = String(a.name || '').toLowerCase()
      return !hasAny(name, wanted) && !hasAny(name, wrong)
    })
    return unmarked.length === 1 ? unmarked[0] : null
  }
  return null
}

// Estado del último check — el sha256 lo captura main de la API de GitHub
// (asset.digest o sidecar *.sha256), no el renderer: un renderer
// comprometido podía descargar una release VIEJA válida (sha256 correcto
// de un binario con bugs conocidos) e instalarla — downgrade attack.
let lastUpdateCheck = null // {downloadUrl, sha256}
// Paths que superaron la verificación de integridad — update:install
// solo acepta paths de este set (un .part cualquiera en temp no instala).
const verifiedInstallPaths = new Set()

ipcMain.handle('update:check', async () => {
  try {
    const resp = await warpFetch('https://api.github.com/repos/octostream-project/OctoStream/releases/latest', {
      headers: { 'User-Agent': 'OctoStream', 'Accept': 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000),
    })
    if (!resp.ok) return { available: false, error: `HTTP ${resp.status}` }
    const rel = await resp.json()
    const tag = String(rel.tag_name || '').replace(/^v/, '')
    const cur = String(app.getVersion() || '').replace(/^v/, '')
    const newer = tag.split('.').map(Number)
    const now = cur.split('.').map(Number)
    let isNewer = false
    for (let i = 0; i < Math.max(newer.length, now.length); i++) {
      const a = newer[i] || 0, b = now[i] || 0
      if (a > b) { isNewer = true; break }
      if (a < b) break
    }
    const asset = pickUpdateAsset(rel.assets)
    // sha256 del asset capturado en main: campo `digest` ("sha256:hex") de
    // la API o un sidecar `{name}.sha256` publicado junto al asset.
    let sha = ''
    if (asset?.digest && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
      sha = asset.digest.slice(7).toLowerCase()
    }
    const sidecar = (rel.assets || []).find(a => a.name === `${asset?.name}.sha256` && a.browser_download_url)
    if (!sha && asset && sidecar) {
      try {
        const r = await warpFetch(sidecar.browser_download_url, {
          headers: { 'User-Agent': 'OctoStream' }, signal: AbortSignal.timeout(8000),
        })
        const txt = r.ok ? (await r.text()).trim() : ''
        const m = txt.match(/^([0-9a-f]{64})\b/i)
        if (m) sha = m[1].toLowerCase()
      } catch { /* best-effort */ }
    }
    // Solo una release estrictamente más nueva queda autorizada para
    // descarga/instalación. En dev o si `latest` apunta a una versión vieja,
    // un sha256 válido de esa release antigua jamás debe servir para downgrade.
    lastUpdateCheck = asset && isNewer
      ? { downloadUrl: asset.browser_download_url, sha256: sha, version: rel.tag_name || tag }
      : null
    return {
      available: isNewer,
      version: rel.tag_name || tag,
      notes: String(rel.body || '').slice(0, 2000),
      url: rel.html_url || 'https://github.com/octostream-project/OctoStream/releases/latest',
      downloadUrl: asset ? asset.browser_download_url : null,
      downloadSize: asset ? asset.size || 0 : 0,
      downloadName: asset ? asset.name : '',
      sha256: sha || null,
    }
  } catch (err) {
    return { available: false, error: String(err?.message || err || 'network') }
  }
})
ipcMain.handle('update:open', (_e, arg) => {
  const url = typeof arg === 'string' ? arg : arg?.url
  if (url && /^https:\/\//i.test(url)) return shell.openExternal(url)
  return Promise.resolve()
})

// Descarga el asset de la release al directorio de destino (mismo filesystem
// que el AppImage para permitir rename atómico). Progreso → octo:update:progress.
ipcMain.handle('update:download', async (e, arg) => {
  const url = typeof arg === 'string' ? arg : arg?.url
  // sha256 SOLO del check capturado en main — el del renderer no se acepta:
  // un renderer comprometido podía descargar una release VIEJA válida
  // (sha256 correcto que él mismo conoce) e instalarla — downgrade attack.
  const expectedSha = (lastUpdateCheck && lastUpdateCheck.downloadUrl === url)
    ? lastUpdateCheck.sha256
    : ''
  // Restringir al repo del proyecto: "https://github.com/" a secas admitía
  // assets de CUALQUIER release público → binario arbitrario descargado.
  if (!url || !/^https:\/\/github\.com\/octostream-project\/OctoStream\//i.test(url)) {
    return { ok: false, error: 'url no permitida' }
  }
  // sha256 OBLIGATORIO: sin verificación de integridad, un renderer
  // comprometido podía descargar y ejecutar un binario manipulado.
  if (!expectedSha) return { ok: false, error: 'sha256 requerido' }
  try {
    const name = path.basename(new URL(url).pathname) || 'octostream-update.bin'
    // Linux AppImage: descargar junto al binario actual (mismo fs → rename).
    // Windows/dev: tempdir del sistema.
    const dir = process.platform === 'linux' && process.env.APPIMAGE
      ? path.dirname(process.env.APPIMAGE)
      : app.getPath('temp')
    const dest = path.join(dir, name + '.part')
    const resp = await warpFetch(url, { headers: { 'User-Agent': 'OctoStream' } })
    if (!resp.ok || !resp.body) return { ok: false, error: 'HTTP ' + resp.status }
    const total = Number(resp.headers.get('content-length')) || 0
    // Cap: un asset gigante llenaría el temp (ni el instalador NSIS ni el
    // AppImage pasan de ~300MB).
    const MAX_UPDATE_BYTES = 512 * 1024 * 1024
    if (total > MAX_UPDATE_BYTES) return { ok: false, error: 'asset demasiado grande' }
    const file = fs.createWriteStream(dest)
    let done = 0
    let lastSent = -1
    try {
      for await (const chunk of resp.body) {
        // Backpressure real: sin esperar `drain` un enlace rápido inflaba
        // el writeBuffer en memoria durante toda la descarga del update.
        if (!file.write(chunk)) {
          await new Promise((resolve, reject) => {
            const cleanup = () => {
              file.removeListener('drain', onDrain)
              file.removeListener('error', onError)
            }
            const onDrain = () => { cleanup(); resolve() }
            const onError = (err) => { cleanup(); reject(err) }
            file.once('drain', onDrain)
            file.once('error', onError)
          })
        }
        done += chunk.length
        if (done > MAX_UPDATE_BYTES) throw new Error('asset demasiado grande')
        const pct = total ? Math.round(done * 100 / total) : 0
        if (pct !== lastSent) {
          lastSent = pct
          try { e.sender.send('octo:update:progress', { percent: pct }) } catch { /* ventana cerrada */ }
        }
      }
    } catch (err) {
      file.destroy()
      try { fs.unlinkSync(dest) } catch { /* noop */ }
      return { ok: false, error: String(err.message || err) }
    }
    await new Promise((res, rej) => { file.end(res); file.on('error', rej) })
    // Integridad: el manifest publica sha256 por asset — sin match no
    // instalar nada (auto-update ejecuta el binario descargado).
    const got = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex')
    if (got !== expectedSha) {
      try { fs.unlinkSync(dest) } catch {}
      return { ok: false, error: 'sha256 mismatch: descarga corrupta o manipulada' }
    }
    // Solo los paths verificados pueden pasar por update:install.
    verifiedInstallPaths.add(dest)
    return { ok: true, path: dest, size: done }
  } catch (err) {
    return { ok: false, error: String(err.message || err) }
  }
})

// Lanza el instalador/nuevo binario y cierra la app:
// - Windows: Setup NSIS detached → quit (el asistente instala encima).
// - Linux AppImage: rename atómico sobre el AppImage actual → relanzar.
ipcMain.handle('update:install', async (_e, arg) => {
  const file = typeof arg === 'string' ? arg : arg?.path
  const allowDir = process.platform === 'linux' && process.env.APPIMAGE
    ? path.dirname(process.env.APPIMAGE)
    : app.getPath('temp')
  // path.resolve: el startsWith crudo aceptaba `temp\..\..\otro\x.part`.
  const resolved = file ? path.resolve(file) : ''
  if (!resolved || !resolved.startsWith(path.resolve(allowDir) + path.sep) || !resolved.endsWith('.part')) {
    return { ok: false, error: 'path no permitido' }
  }
  // Solo archivos que pasaron la verificación sha256 de update:download —
  // un .part cualquiera plantado en temp no es instalable.
  if (!verifiedInstallPaths.has(resolved)) {
    return { ok: false, error: 'descarga no verificada' }
  }
  try {
    if (!fs.existsSync(resolved)) return { ok: false, error: 'descarga no encontrada' }
    if (process.platform === 'win32') {
      const exe = resolved.replace(/\.part$/, '')
      try { fs.rmSync(exe, { force: true }) } catch { /* si existe de un update previo */ }
      fs.renameSync(resolved, exe)
      verifiedInstallPaths.delete(resolved)
      spawn(exe, [], { detached: true, stdio: 'ignore' }).unref()
      setTimeout(() => app.quit(), 800)
      return { ok: true }
    }
    if (process.platform === 'linux' && process.env.APPIMAGE) {
      const appImage = process.env.APPIMAGE
      fs.chmodSync(resolved, 0o755)
      // Un binario en ejecución puede renombrarse pero no sobrescribirse.
      let originalMoved = false
      try {
        fs.renameSync(appImage, appImage + '.old')
        originalMoved = true
      } catch { /* si no se movió, rename(2) aún puede reemplazarlo abajo */ }
      try {
        fs.renameSync(resolved, appImage)
      } catch (renameErr) {
        // Rollback: sin esto un fallo del segundo rename dejaba la app sin
        // binario en su ruta (el original ya estaba en .old).
        if (originalMoved) {
          try { fs.renameSync(appImage + '.old', appImage) } catch { /* best-effort */ }
        }
        throw renameErr
      }
      verifiedInstallPaths.delete(resolved)
      spawn(appImage, [], { detached: true, stdio: 'ignore' }).unref()
      setTimeout(() => app.quit(), 800)
      return { ok: true }
    }
    return { ok: false, manual: true }
  } catch (err) {
    return { ok: false, error: String(err.message || err) }
  }
})

// Limpieza del AppImage viejo tras una auto-actualización (rename → .old).
if (process.env.APPIMAGE) {
  try { fs.unlinkSync(process.env.APPIMAGE + '.old') } catch { /* no existe */ }
}

app.whenReady().then(async () => {
  startProxyServer()

  // Route renderer traffic through Aether/WARP SOCKS5 if present (anti-leak).
  // ANTES del check de Widevine: la descarga/telemetría del CDM contra
  // Google salía en claro con la IP real en cada arranque.
  await configureAetherProxy()

  if (components?.whenReady) {
    try {
      await components.whenReady([components.WIDEVINE_CDM_ID])
      console.log('[Widevine] ECS component status:', JSON.stringify(components.status()))
    } catch (error) {
      console.error('[Widevine] ECS component installation failed:', error?.message || error)
      if (error?.errors) console.error('[Widevine] Component errors:', JSON.stringify(error.errors))
    }
  } else {
    console.error('[Widevine] Castlabs ECS components API is unavailable')
  }

  // Denegar permisos sensibles a cualquier documento (incl. iframes de
  // embed): conceder 'media' permitía a un hoster pedir cámara/micrófono.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false)
  })

  // La inyección de Origin/Referer/UA vive en el listener de createWindow():
  // webRequest solo admite UN listener por evento y sesión, y la ventana usa
  // defaultSession — un listener aquí quedaría reemplazado (código muerto).

  createWindow()
})

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#0f172a',
    title: 'OctoStream',
    icon: path.join(__dirname, '..', 'dist', 'logo-symbol.png'),
    autoHideMenuBar: true, // sin barra de menú — misma apariencia que la app móvil
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })
  mainWindow = win
  win.on('closed', () => { if (mainWindow === win) mainWindow = null })

  win.on('enter-full-screen', () => win.webContents.send('win:fullscreen-changed', true))
  win.on('leave-full-screen', () => win.webContents.send('win:fullscreen-changed', false))

  win.webContents.setWindowOpenHandler(({ url, referrer }) => {
    const parsed = (() => { try { return new URL(url) } catch { return null } })()
    // Solo http(s): vlc:/mpv:/magnet: dejaban que cualquier contenido lanzara
    // handlers externos del SO con URLs arbitrarias (superficie de ataque
    // histórica de esos protocol handlers).
    const allowed = ['http:', 'https:']
    // window.open desde iframes de embeds de proveedores también llega a
    // este handler — sin el filtro de referrer un embed hostil abría el
    // navegador del usuario a dominios arbitrarios (spam/phishing). Solo
    // las páginas propias del renderer pueden abrir al exterior.
    const ref = (() => { try { return new URL(referrer || '') } catch { return null } })()
    const ownApp = ref && (
      (ref.hostname === '127.0.0.1' && ref.port === String(PROXY_PORT)) ||
      ref.protocol === 'file:' || ref.protocol === 'capacitor:' ||
      ref.protocol === 'devtools:'
    )
    if (parsed && allowed.includes(parsed.protocol) && ownApp) {
      shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    // El build empaquetado carga http://127.0.0.1:PROXY_PORT/app/ — sin
    // permitirlo las recargas/navegación same-origin quedan bloqueadas.
    // file:// solo dentro del propio directorio de la app — un file://
    // libre permitía navegar la ventana a C:/… o /etc/… con el preload
    // completo cargado en contexto.
    const appFilePrefix = 'file://' + app.getAppPath().replace(/\\/g, '/')
    // Comparar host/puerto PARSEADOS — un startsWith() sobre el string
    // crudo aceptaba `http://127.0.0.1:PORT@evil.com/` (la parte anterior
    // a @ es userinfo) y navegaba la ventana a un dominio atacante con
    // el preload completo cargado → todo el bridge IPC expuesto.
    const nu = (() => { try { return new URL(url) } catch { return null } })()
    const navOk = nu && (
      (!app.isPackaged && nu.protocol === 'http:' && nu.hostname === 'localhost' && nu.port === '5173') ||
      (nu.protocol === 'http:' && nu.hostname === '127.0.0.1' && nu.port === String(PROXY_PORT)) ||
      (nu.protocol === 'file:' && url.startsWith(appFilePrefix))
    )
    if (navOk) return
    event.preventDefault()
  })

  // Origen real de cada petición, capturado ANTES de reescribirlo abajo.
  // El ACAO que valida Chromium es contra el origen del iniciador
  // (localhost en dev, loopback del proxy en embeds), no contra el header
  // Origin que inyectamos para el servidor — por eso hay que recordarlo.
  const corsOriginByReq = new Map()
  const rememberOrigin = (id, headers) => {
    const o = headers['Origin'] || headers['origin'] || ''
    if (!o) return
    corsOriginByReq.set(id, o)
    if (corsOriginByReq.size > 500) corsOriginByReq.delete(corsOriginByReq.keys().next().value)
  }
  const isOwnAppReferrer = (ref) => (!app.isPackaged && ref.startsWith('http://localhost:5173'))
    || ref.startsWith(`http://127.0.0.1:${PROXY_PORT}`)
    || ref.startsWith('file://')
  const setHeaderPreserveCase = (headers, name, value) => {
    const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase()) || name
    headers[key] = value
  }
  const hasHeader = (headers, name) => Object.keys(headers).some(k => k.toLowerCase() === name.toLowerCase())
  const getHeader = (headers, name) => {
    const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase())
    return key ? headers[key] : ''
  }

  // Intercept requests to inject correct Origin/Referer and bypass CORS
  win.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
    const url = details.url || ''
    const headers = { ...details.requestHeaders }
    rememberOrigin(details.id, headers)
    // Referer prohibido en fetch(): los plugins lo envían como X-Octo-Referer
    // y aquí se materializa como Referer real (Android lo reenvía nativo).
    if (headers['X-Octo-Referer']) {
      headers['Referer'] = headers['X-Octo-Referer']
      delete headers['X-Octo-Referer']
    }
    // Cookie es forbidden header en el fetch renderer. Las sesiones que un
    // scrape de embed ya validó (cf_clearance, seriesly_session…) se inyectan
    // aquí directamente en la capa de red, SOLO para peticiones iniciadas por
    // la propia app. Un iframe/embed de terceros no recibe estas cookies aunque
    // pida el mismo host: referrer ajeno o vacío no entra en ownApp, evitando
    // usar la ventana como confused deputy autenticado.
    if (isOwnAppReferrer(details.referrer || '')) {
      const scraped = Embed.sessionHeadersForUrl(url)
      if (scraped?.cookies && !hasHeader(headers, 'cookie')) {
        setHeaderPreserveCase(headers, 'Cookie', scraped.cookies)
      }
      if (scraped?.userAgent) setHeaderPreserveCase(headers, 'User-Agent', scraped.userAgent)
    }
    // Inject correct Origin/Referer for known providers
    if (/atresplayer\.com|atresmedia\.com|atres-live/i.test(url)) {
      headers['Origin'] = 'https://www.atresplayer.com'
      headers['Referer'] = 'https://www.atresplayer.com/'
    } else if (/mediaset|widevine\.entitlement\.theplatform\.eu|doubleclick\.net\/ssai|dai\.google\.com/i.test(url)) {
      headers['Origin'] = 'https://www.mediasetinfinity.es'
      headers['Referer'] = 'https://www.mediasetinfinity.es/'
    } else if (/rtve\.es|rtvelivestream/i.test(url)) {
      headers['Origin'] = 'https://www.rtve.es'
      headers['Referer'] = 'https://www.rtve.es/'
    } else if (/tdtchannels\.com/i.test(url)) {
      headers['Referer'] = 'https://www.tdtchannels.com/'
    } else if (/tdtspain\.com/i.test(url)) {
      headers['Referer'] = 'https://www.tdtspain.com/'
    } else if (/dailymotion\.com|geo\.dailymotion/i.test(url)) {
      headers['Origin'] = 'https://geo.dailymotion.com'
      headers['Referer'] = 'https://geo.dailymotion.com/'
    }
    // Always set a user agent (case-insensitive: Chromium no garantiza el
    // casing de las claves en requestHeaders y un duplicado user-agent/
    // User-Agent invalida la firma de cf_clearance).
    const currentUa = getHeader(headers, 'user-agent')
    if (!currentUa || String(currentUa).includes('Electron')) {
      setHeaderPreserveCase(headers, 'User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36')
    }
    cb({ cancel: false, requestHeaders: headers })
  })

  // Strip CORS headers from responses so renderer can access them
  win.webContents.session.webRequest.onCompleted({ urls: ['https://widevine.entitlement.theplatform.eu/*'] }, (details) => {
    const licensePath = (() => { try { return new URL(details.url).pathname } catch { return '' } })()
    console.log('[Widevine] License HTTP response:', details.statusCode, licensePath)
  })

  win.webContents.session.webRequest.onErrorOccurred({ urls: ['https://widevine.entitlement.theplatform.eu/*'] }, (details) => {
    const licensePath = (() => { try { return new URL(details.url).pathname } catch { return '' } })()
    console.error('[Widevine] License network error:', details.error, licensePath)
  })

  win.webContents.session.webRequest.onHeadersReceived((details, cb) => {
    const headers = { ...details.responseHeaders }
    const url = details.url || ''
    // Solo la app necesita el bypass de CORS. Si se reescribe ACAO en TODAS las
    // respuestas de la sesión, un iframe de proveedor (no confiable) podría
    // leer respuestas cross-origin — incluidos hosts de la LAN del usuario.
    // Las peticiones iniciadas por iframes de terceros llevan referrer del
    // propio embed: esas conservan la política CORS original.
    // OJO: referrer vacío NO es evidencia de app-initiated — un iframe hostil
    // haría fetch(url, {referrerPolicy:'no-referrer'}) y obtendría ACAO:*
    // (lectura cross-origin de la LAN). Las fetches de la app siempre envían
    // Referer (strict-origin-when-cross-origin), así que se exige.
    const ref = details.referrer || ''
    const isSubFrame = details.resourceType === 'subFrame' || details.resourceType === 'subframe'
    const isAppInitiated =
      (!app.isPackaged && ref.startsWith('http://localhost:5173')) ||
      ref.startsWith(`http://127.0.0.1:${PROXY_PORT}`) ||
      ref.startsWith('file://')
    // Excepción: los iframes embed del player cargan con
    // referrerPolicy="no-referrer" (referrer vacío). Siguen necesitando el
    // strip de XFO/frame-ancestors, pero NO el rewrite de ACAO.
    if (!isAppInitiated && !(isSubFrame && !ref)) {
      cb({ cancel: false, responseHeaders: headers })
      return
    }
    if (isSubFrame) {
      for (const k of Object.keys(headers)) {
        if (/^x-frame-options$/i.test(k)) delete headers[k]
        if (/^content-security-policy/i.test(k)) {
          headers[k] = headers[k].map(v => v.replace(/frame-ancestors[^;]*(;|$)/gi, '')).filter(v => v.trim())
        }
      }
    }
    if (!isAppInitiated) {
      // subFrame no-referrer: strip aplicado, sin rewrite de CORS.
      cb({ cancel: false, responseHeaders: headers })
      return
    }
    // For Mediaset/DAI CDN streams (rawvod, link.api, doubleclick), echo the
    // REAL request origin so credentialed fetches (hdntl cookies) also pass.
    // El origen fijo mediasetinfinity.es rompía las llamadas propias de la app
    // (p.ej. el POST DAI a pubads.g.doubleclick.net desde localhost → CORS).
    const reqOrigin = corsOriginByReq.get(details.id)
    corsOriginByReq.delete(details.id)
    if (/rawvod\.mediaset|link\.api\.eu\.theplatform|dai\.google\.com|doubleclick\.net/i.test(url)) {
      headers['Access-Control-Allow-Origin'] = [reqOrigin || 'https://www.mediasetinfinity.es']
      headers['Access-Control-Allow-Credentials'] = ['true']
    } else {
      headers['Access-Control-Allow-Origin'] = [reqOrigin || '*']
    }
    headers['Access-Control-Allow-Methods'] = ['GET, POST, PUT, DELETE, OPTIONS']
    headers['Access-Control-Allow-Headers'] = ['*']
    // Remove lowercase duplicates
    delete headers['access-control-allow-origin']
    delete headers['access-control-allow-methods']
    delete headers['access-control-allow-headers']
    delete headers['access-control-allow-credentials']
    cb({ cancel: false, responseHeaders: headers })
  })

  const isDev = !app.isPackaged

  if (isDev) {
    win.loadURL('http://localhost:5173')
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadURL(`http://127.0.0.1:${PROXY_PORT}/app/`)
  }
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    // macOS: la app sigue viva tras window-all-closed pero el proxy se cerró —
    // sin reiniciarlo la ventana recreada carga contra un servidor muerto.
    if (!proxyServer) startProxyServer()
    createWindow()
  }
})

app.on('window-all-closed', () => {
  if (aetherState.proc) {
    try { aetherState.proc.kill('SIGKILL') } catch {}
    aetherState.proc = null
    aetherState.connected = false
  }
  if (proxyServer) {
    proxyServer.close()
    proxyServer = null
  }
  if (syncServer) {
    syncServer.stop().catch(() => {})
    syncServer = null
  }
  if (torrentEngine) {
    torrentEngine.stop().catch(() => {})
    torrentEngine = null
  }
  if (mpvSession) {
    try { mpvSession.close() } catch {}
    mpvSession = null
  }
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
