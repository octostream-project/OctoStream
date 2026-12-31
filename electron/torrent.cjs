// Motor P2P para desktop â€” equivalente de jlibtorrent en Android
// (capacitor-plugins/torrent-engine) usando WebTorrent en el proceso
// principal: TCP/UDP/DHT/trackers + web seeds, y un servidor HTTP local
// con Range requests que el <video>/mpv lee como stream progresivo.
// Misma superficie que el plugin Capacitor: start/stop/status +
// eventos 'torrentProgress'.
'use strict'

const http = require('http')
const https = require('https')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { URL } = require('url')
const { spawn, spawnSync } = require('child_process')

const META_TIMEOUT_MS = 45000
const PROGRESS_MS = 1000
const crypto = require('crypto')

// peerId con formato qBittorrent (-qB4620- + 12 bytes random) en vez del
// -WWxxxx- de WebTorrent: el peer-id y el user-agent van a trackers y
// peers â€” el default identifica el cliente exacto.
function makePeerId() {
  return Buffer.concat([Buffer.from('-qB4620-'), crypto.randomBytes(12)]).toString('hex')
}
const SPOOF_UA = 'qBittorrent/4.6.2'

// â”€â”€ Port de pickTorrentEntries (src/utils/torrentPick.js) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const VIDEO_EXT = /\.(?:mkv|mp4|m4v|avi|wmv|mov|ts|webm|mpg|mpeg)$/i
// Vídeo O audio: naming de downloadHttp y listado de Descargas (una bajada
// "solo audio" no debe quedar invisible ni renombrada a .mp4). El picking de
// archivo dentro de un torrent sigue con VIDEO_EXT a secas.
const MEDIA_EXT = /\.(?:mkv|mp4|m4v|avi|wmv|mov|ts|webm|mpg|mpeg|m4a|aac|mp3|ogg|opus|weba|wav|flac)$/i
const SAMPLE_JUNK = /\b(?:sample|trailer|extra|bonus|deleted\.scene|behind\.the\.scenes)\b/i

function episodePatterns(season, episode) {
  const s = Number(season), e = Number(episode)
  if (!s || !e) return []
  return [
    new RegExp(`s0*${s}[ ._-]*e0*${e}(?!\\d)`, 'i'),
    new RegExp(`\\b${s}x0*${e}(?!\\d)`, 'i'),
    new RegExp(`season[ ._-]*0*${s}[ ._-]*episode[ ._-]*0*${e}(?!\\d)`, 'i'),
    ...(s === 1 ? [
      new RegExp(`\\b(?:ep(?:isode)?|cap(?:itulo)?)[ ._-]*0*${e}(?!\\d)`, 'i'),
      new RegExp(`\\b0*${e}(?!\\d)\\s*-\\s*`, 'i'),
    ] : []),
  ]
}

function pickFile(files, { season, episode } = {}) {
  const videos = files.filter(f => VIDEO_EXT.test(f.name || '') && !SAMPLE_JUNK.test(f.name || ''))
  if (!videos.length) return files.reduce((a, b) => (b.length > a.length ? b : a), files[0])
  const pats = episodePatterns(season, episode)
  if (pats.length) {
    const match = videos.filter(f => pats.some(p => p.test(f.name)))
    if (match.length) {
      match.sort((a, b) => b.length - a.length)
      return match[0]
    }
  }
  return videos.reduce((a, b) => (b.length > a.length ? b : a))
}

const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska',
  avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mov: 'video/quicktime',
  ts: 'video/mp2t', webm: 'video/webm', mpg: 'video/mpeg', mpeg: 'video/mpeg',
}

// â”€â”€ Fetch de .torrent (http/https con redirects) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Anti-SSRF: targets privados/loopback rechazados en CADA salto de redirect
// (una URL pÃºblica con 302 a 192.168.x/169.254.x era SSRF a la LAN). Main
// inyecta su validProxyTarget; este default cubre el uso standalone/bundle.
function resolveInsideRoot(root, relativePath) {
  const rel = String(relativePath || '')
  if (!rel || rel.includes('\0')) throw new Error('ruta de torrent inválida')
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(resolvedRoot, rel)
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error('ruta de torrent fuera del directorio de descargas')
  }
  return resolved
}

function defaultIsSafeTarget(rawUrl) {
  try {
    const t = new URL(rawUrl)
    if (t.protocol !== 'http:' && t.protocol !== 'https:') return false
    if (t.username || t.password) return false
    const host = t.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return !(host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || host === '::1'
      || host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.')
      || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      || /^f[cd]|^fe80:/i.test(host))
  } catch {
    return false
  }
}

// ─── ffmpeg para muxear descargas video-only+audio-only ────────────────────
// Localización sin depender de main.cjs: override explícito, binario
// empaquetado en resources/ffmpeg, build/ffmpeg en desarrollo y PATH solo
// como último fallback. El mux usa spawn directo con argv (sin shell).
function ffmpegExeName() {
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function ffmpegCandidates() {
  const exe = ffmpegExeName()
  const platArch = `${process.platform}-${process.arch}`
  const out = []
  if (process.env.OCTOSTREAM_FFMPEG) out.push(path.resolve(process.env.OCTOSTREAM_FFMPEG))
  // process.resourcesPath también existe en el binario Electron de desarrollo;
  // process.defaultApp lo distingue de una app empaquetada sin depender de main.
  if (process.resourcesPath && process.defaultApp !== true) {
    out.push(path.join(process.resourcesPath, 'ffmpeg', platArch, exe))
  }
  out.push(path.resolve(process.cwd(), 'build', 'ffmpeg', platArch, exe))
  return [...new Set(out)]
}

function ffmpegWorks(cmd) {
  try {
    const r = spawnSync(cmd, ['-hide_banner', '-version'], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 8000, windowsHide: true,
    })
    return r.status === 0 && /ffmpeg version/i.test(String(r.stdout || '') + String(r.stderr || ''))
  } catch {
    return false
  }
}

function resolveFfmpeg() {
  for (const candidate of ffmpegCandidates()) {
    try {
      if (fs.existsSync(candidate) && ffmpegWorks(candidate)) return candidate
    } catch { /* probar el siguiente */ }
  }
  // Fallback opcional al ffmpeg del PATH del sistema.
  const exe = ffmpegExeName()
  for (const cmd of process.platform === 'win32' ? [exe, 'ffmpeg'] : [exe]) {
    if (ffmpegWorks(cmd)) return cmd
  }
  return null
}

function muxWithFfmpeg(ffmpeg, videoPath, audioPath, outPath, state) {
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner', '-nostdin', '-y',
      '-i', videoPath,
      '-i', audioPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c', 'copy',
      '-movflags', '+faststart',
      '-f', 'mp4',
      outPath,
    ]
    let proc
    try {
      proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    } catch (e) {
      reject(e)
      return
    }
    if (state) state.ffmpeg = proc
    let err = ''
    proc.stderr.on('data', c => {
      err += c.toString()
      if (err.length > 8192) err = err.slice(-8192)
    })
    proc.on('error', (e) => {
      if (state && state.ffmpeg === proc) state.ffmpeg = null
      reject(e)
    })
    proc.on('exit', (code, signal) => {
      if (state && state.ffmpeg === proc) state.ffmpeg = null
      if (state?.cancel) {
        reject(new Error('descarga cancelada'))
        return
      }
      if (code === 0) {
        try {
          if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
            resolve()
            return
          }
        } catch { /* cae al error genérico */ }
        reject(new Error('ffmpeg terminó sin producir el mp4 de salida'))
      } else {
        reject(new Error(`ffmpeg exit ${code || signal}: ${err.trim().split('\n').slice(-3).join(' ') || 'error de muxado'}`))
      }
    })
  })
}

// agents: {httpAgent, httpsAgent} de WARP â€” sin agente la descarga del
// .torrent saldrÃ­a directa con la IP real.
function fetchTorrentFile(url, depth = 0, agents = null, isSafeTarget = defaultIsSafeTarget, lookup = undefined) {
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('demasiados redirects'))
    let u
    try { u = new URL(url) } catch { return reject(new Error('URL invÃ¡lida')) }
    if (!isSafeTarget(u.href)) return reject(new Error('target no permitido'))
    const lib = u.protocol === 'https:' ? https : http
    const agent = agents ? (u.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent) : undefined
    const req = lib.get({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      headers: { 'User-Agent': 'OctoStream/1.0', Accept: 'application/x-bittorrent,application/octet-stream,*/*' },
      agent,
      // DNS-rebinding: sin agente (conexiÃ³n directa) la IP resuelta tambiÃ©n
      // se valida â€” un dominio pÃºblico que apunte a IP interna queda fuera.
      lookup: agent ? undefined : lookup,
      timeout: 20000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        const loc = res.headers.location
        return resolve(fetchTorrentFile(loc.startsWith('http') ? loc : new URL(loc, url).href, depth + 1, agents, isSafeTarget, lookup))
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)) }
      // Cap de tamaÃ±o: la URL viene de plugins/scrapers â€” un body gigante
      // agotarÃ­a la memoria del proceso principal. Un .torrent/metainfo
      // legÃ­timo nunca pasa de unos pocos MB.
      const chunks = []
      let bytes = 0
      res.on('data', (c) => {
        bytes += c.length
        if (bytes > 16 * 1024 * 1024) { req.destroy(new Error('response too large')); return }
        chunks.push(c)
      })
      res.on('end', () => resolve(Buffer.concat(chunks)))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

function dirKey(p) {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function isInsideDir(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target))
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function headersForRedirect(headers, fromUrl, toUrl) {
  try {
    if (new URL(fromUrl).origin === new URL(toUrl).origin) return headers
  } catch { return headers }
  return Object.fromEntries(Object.entries(headers || {})
    .filter(([k]) => !/^(authorization|proxy-authorization|cookie)$/i.test(k)))
}

class TorrentEngine {
  constructor({ sendEvent, downloadDir, offlineDir, downloadRoots, socksAddr, httpAgent, httpsAgent, agentFor, isSafeTarget, lookup } = {}) {
    this.sendEvent = typeof sendEvent === 'function' ? sendEvent : () => {}
    this.downloadDir = downloadDir || path.join(os.tmpdir(), 'octostream-torrent')
    // Descargas offline: persistente (no temp). Main pasa ~/Downloads/OctoStream.
    this.offlineDir = offlineDir || path.join(os.homedir(), 'Downloads', 'OctoStream')
    this.downloadRoots = []
    this.setDownloadRoots(Array.isArray(downloadRoots) && downloadRoots.length ? downloadRoots : [this.offlineDir])
    // socksAddr: () => {host, port} del SOCKS5 de aether â€” peers y trackers
    // salen por el tÃºnel; con WARP caÃ­do el puerto estÃ¡ muerto (fail-closed).
    this.socksAddr = typeof socksAddr === 'function' ? socksAddr : () => ({ host: '127.0.0.1', port: 1819 })
    this.httpAgent = httpAgent
    this.httpsAgent = httpsAgent
    // Selector por URL (el de main cubre bypass LAN/host): las descargas
    // http progresivas sin flag `direct` iban SIEMPRE por la IP física —
    // fuga real y, peor, las firmas resueltas por el túnel daban 403.
    this.agentFor = typeof agentFor === 'function' ? agentFor
      : (u) => (u && u.protocol === 'https:' ? this.httpsAgent : this.httpAgent)
    // Anti-SSRF inyectado por main (validProxyTarget/safeLookup) â€” el
    // default local cubre standalone y el bundle empaquetado.
    this.isSafeTarget = typeof isSafeTarget === 'function' ? isSafeTarget : defaultIsSafeTarget
    this.lookup = lookup
    this.client = null
    this.torrent = null
    this.file = null
    this.server = null
    this.timer = null
    this.state = 'idle'
    this.httpReq = null
    this.httpPair = null
  }

  _agents() {
    return (this.httpAgent || this.httpsAgent)
      ? { httpAgent: this.httpAgent, httpsAgent: this.httpsAgent }
      : null
  }

  async _getClient() {
    if (!this.client) {
      const { default: WebTorrent } = await import('webtorrent')
      const socks = this.socksAddr()
      // El shim de peers (inyectado en el bundle) lee la direcciÃ³n del
      // proxy de aquÃ­; en dev sin bundle peers van directos (ver AGENTS.md).
      globalThis.__OCTO_SOCKS__ = socks
      this.client = new WebTorrent({
        maxConns: 80,
        peerId: makePeerId(),
        userAgent: SPOOF_UA,
        // UDP no cabe por el SOCKS TCP de aether: DHT/LSD/uTP off.
        // webSeeds off: webconn usa fetch directo â€” filtrarÃ­a la IP real.
        dht: false, lsd: false, utp: false, webSeeds: false,
        tracker: {
          userAgent: SPOOF_UA,
          // OpciÃ³n nativa de bittorrent-tracker: trackers HTTP por los
          // agentes WARP; trackers UDP por SOCKS5 UDP-associate (si aether
          // no lo soporta fallan a salvo, nunca caen a directo con type 5).
          proxyOpts: {
            httpAgent: this.httpAgent,
            httpsAgent: this.httpsAgent,
            socksProxy: { proxy: { host: socks.host, port: socks.port, type: 5 } },
          },
        },
      })
    }
    return this.client
  }

  _progress() {
    const t = this.torrent
    const ev = {
      state: this.state,
      progress: this.file ? (this.file.length ? Math.min(1, this.file.downloaded / this.file.length) : 0) : 0,
      downloadRate: t ? t.downloadSpeed : 0,
      uploadRate: t ? t.uploadSpeed : 0,
      peers: t ? t.numPeers : 0,
      seeds: t ? t.numPeers : 0, // webtorrent no distingue seed de peer
      totalDone: this.file ? this.file.downloaded : 0,
      totalSize: this.file ? this.file.length : 0,
      fileName: this.file ? this.file.name : '',
    }
    this.lastStatus = ev
    this.sendEvent('torrentProgress', ev)
  }

  _addTorrent(client, source, { deselect = true, path: addPath, strategy = 'sequential' } = {}) {
    return new Promise((resolve, reject) => {
      // Al expirar hay que destruir el torrent â€” sin deselect en start() el
      // torrent seguÃ­a bajando TODAS las piezas en background para siempre
      // (this.torrent nunca se asignÃ³ â†’ stop() no lo alcanzaba).
      const to = setTimeout(() => {
        try { t?.destroy() } catch { /* no-op */ }
        reject(new Error('Timeout buscando metadata del torrent (45s) â€” puede no tener seeds'))
      }, META_TIMEOUT_MS)
      let t
      try {
        t = client.add(source, { path: addPath || this.downloadDir, deselect, strategy })
      } catch (e) {
        clearTimeout(to)
        return reject(e)
      }
      // Si el torrent ya estaba aÃ±adido (reuse desde listFiles), 'ready' puede
      // no volver a disparar â€” comprobar el flag.
      if (t.ready) { clearTimeout(to); return resolve(t) }
      t.once('ready', () => { clearTimeout(to); resolve(t) })
      t.once('error', (e) => { clearTimeout(to); reject(e instanceof Error ? e : new Error(String(e))) })
    })
  }

  // Lista los archivos de vÃ­deo sin descargar (deselect). El torrent queda
  // vivo en this.metaTorrent para que start() lo reutilice â€” sin esto el
  // picker de archivos pagaba el fetch de metadata del magnet dos veces.
  async listFiles({ url } = {}) {
    if (!url || typeof url !== 'string') throw new Error('URL de torrent vacÃ­a')
    if (!/^magnet:/i.test(url) && !/^https?:\/\//i.test(url)) {
      throw new Error('Solo magnet: o URL http(s) de .torrent')
    }
    const client = await this._getClient()
    if (this.metaTorrent && this.metaUrl !== url) {
      try { await new Promise(r => this.metaTorrent.destroy(r)) } catch { /* no-op */ }
      this.metaTorrent = null
    }
    let torrent = this.metaUrl === url && !this.metaTorrent?.destroyed ? this.metaTorrent : null
    if (!torrent) {
      let source = url
      if (!/^magnet:/i.test(url)) source = await fetchTorrentFile(url, 0, this._agents(), this.isSafeTarget, this.lookup)
      torrent = await this._addTorrent(client, source, { deselect: true })
    }
    this.metaTorrent = torrent
    this.metaUrl = url
    return {
      files: torrent.files.map((f, i) => ({ index: i, name: f.path || f.name, size: f.length })),
      infoHash: torrent.infoHash,
      numFiles: torrent.files.length,
    }
  }

  async start({ url, season, episode, fileIndex } = {}) {
    // Reutilizar el torrent de listFiles (si el usuario eligiÃ³ archivo):
    // stop() lo destruirÃ­a â€” guardarlo antes.
    const reuse = (this.metaTorrent && this.metaUrl === url) ? this.metaTorrent : null
    if (reuse) {
      this.metaTorrent = null
      this.metaUrl = null
    }
    await this.stop()
    if (!url || typeof url !== 'string') throw new Error('URL de torrent vacÃ­a')
    if (!/^magnet:/i.test(url) && !/^https?:\/\//i.test(url)) {
      throw new Error('Solo magnet: o URL http(s) de .torrent')
    }

    const client = await this._getClient()
    this.state = 'connecting'
    this._progress()
    this.timer = setInterval(() => this._progress(), PROGRESS_MS)

    let torrent
    if (reuse && !reuse.destroyed) {
      torrent = reuse
    } else {
      let source = url
      if (!/^magnet:/i.test(url)) {
        const buf = await fetchTorrentFile(url, 0, this._agents(), this.isSafeTarget, this.lookup)
        source = buf
      }
      torrent = await this._addTorrent(client, source)
    }

    this.torrent = torrent
    this.state = 'metadata'

    const file = (fileIndex != null && torrent.files[fileIndex])
      ? torrent.files[fileIndex]
      : pickFile(torrent.files, { season, episode })
    if (!file) throw new Error('El torrent no contiene archivos')
    this.file = file
    // Prioriza este archivo y sus piezas bajo demanda; los demÃ¡s no se bajan.
    torrent.files.forEach(f => { try { f.deselect() } catch { /* no-op */ } })
    file.select()

    await this._serve()
    this.state = 'downloading'
    this._progress()

    const fileIdx = torrent.files.indexOf(file)
    return {
      url: `http://127.0.0.1:${this.server.address().port}/stream`,
      fileName: file.name,
      sizeBytes: file.length,
      infoHash: torrent.infoHash,
      fileIndex: fileIdx,
      numFiles: torrent.files.length,
    }
  }

  _serve() {
    return new Promise((resolve, reject) => {
      const file = this.file
      const srv = http.createServer((req, res) => {
        if (!req.url.startsWith('/stream')) {
          res.writeHead(404); res.end('Not found'); return
        }
        const total = file.length
        const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
        let start = 0, end = total - 1
        let status = 200
        if (range && (range[1] || range[2])) {
          if (range[1]) start = parseInt(range[1], 10)
          if (range[2]) end = Math.min(parseInt(range[2], 10), total - 1)
          // RFC 7233: "bytes=-N" pide los ÃšLTIMOS N bytes, no los primeros.
          if (!range[1]) { start = Math.max(0, total - parseInt(range[2], 10)); end = total - 1 }
          status = 206
        }
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` })
          res.end()
          return
        }
        const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || ''
        res.writeHead(status, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
          // Sin CORS: solo loopback, pero '*' dejaba que cualquier web abierta
          // en el navegador leyera el contenido del stream por fetch.
          'Cache-Control': 'no-store',
        })
        if (req.method === 'HEAD') { res.end(); return }
        const stream = file.createReadStream({ start, end })
        stream.on('error', (e) => { try { res.destroy(e) } catch { /* cerrado */ } })
        res.on('close', () => { try { stream.destroy() } catch { /* no-op */ } })
        stream.pipe(res)
      })
      srv.once('error', reject)
      // Solo loopback â€” el stream va firmado por nada; no se expone a la LAN.
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv
        resolve()
      })
    })
  }

  // Descarga offline: misma superficie que el plugin Android â€” baja el
  // archivo elegido a offlineDir y el progreso sale por 'torrentProgress'.
  // Comparte el slot del motor con start().
  async download({ url, season, episode, fileIndex } = {}) {
    const metadata = this.metaUrl === url && this.metaTorrent?.ready && !this.metaTorrent.destroyed
      ? this.metaTorrent.torrentFile : null
    await this.stop()
    if (!url || typeof url !== 'string') throw new Error('URL de torrent vacÃ­a')
    if (!/^magnet:/i.test(url) && !/^https?:\/\//i.test(url)) {
      throw new Error('Solo magnet: o URL http(s) de .torrent')
    }
    const client = await this._getClient()
    let source = metadata || url
    if (!metadata && !/^magnet:/i.test(url)) source = await fetchTorrentFile(url, 0, this._agents(), this.isSafeTarget, this.lookup)
    const torrent = await this._addTorrent(client, source, { deselect: true, path: this.offlineDir, strategy: 'rarest' })
    this.offlineTorrent = torrent
    // file.path viene de metadata remota del torrent. WebTorrent normaliza
    // gran parte, pero no hay que delegar la contención: validar TODAS las
    // rutas antes de seleccionar nada (un ".." escribiría fuera de offlineDir).
    try {
      for (const f of torrent.files || []) resolveInsideRoot(this.offlineDir, f.path || f.name)
    } catch (e) {
      try { await new Promise(r => torrent.destroy({ destroyStore: true }, r)) } catch { /* no-op */ }
      if (this.offlineTorrent === torrent) this.offlineTorrent = null
      throw e
    }
    const file = (fileIndex != null && torrent.files[fileIndex])
      ? torrent.files[fileIndex]
      : pickFile(torrent.files, { season, episode })
    if (!file) throw new Error('El torrent no contiene archivos')
    torrent.files.forEach(f => { try { f.deselect() } catch { /* no-op */ } })
    file.select()

    this.torrent = torrent
    this.file = file
    this.state = 'downloading'
    this._progress()
    this.timer = setInterval(() => {
      if (this.file && this.file.downloaded >= this.file.length) this.state = 'finished'
      this._progress()
    }, PROGRESS_MS)

    return {
      name: file.path || file.name,
      path: resolveInsideRoot(this.offlineDir, file.path || file.name),
      sizeBytes: file.length,
      infoHash: torrent.infoHash,
      fileIndex: torrent.files.indexOf(file),
      complete: file.downloaded >= file.length,
    }
  }

  _walkVideos(dir, root, out) {
    let children
    try { children = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const c of children) {
      const p = path.join(dir, c.name)
      if (c.isDirectory()) { this._walkVideos(p, root, out); continue }
      if (!MEDIA_EXT.test(c.name)) continue
      let size = 0
      try { size = fs.statSync(p).size } catch { continue }
      if (size <= 0) continue
      out.push({ name: path.relative(root, p), path: p, size })
    }
  }

  // Carpeta de descarga elegida por el usuario (main persiste el path).
  setOfflineDir(dir) {
    if (dir && typeof dir === 'string') {
      this.offlineDir = dir
      this.setDownloadRoots(this.downloadRoots)
    }
    return { path: this.offlineDir }
  }

  // Paridad con downloadRoots() de Android: la raiz activa primero y las
  // raices historicas despues; asi las descargas de carpetas anteriores
  // siguen visibles/borrables al cambiar la ubicacion.
  setDownloadRoots(roots) {
    const out = []
    const seen = new Set()
    for (const p of [this.offlineDir, ...(Array.isArray(roots) ? roots : [])]) {
      if (!p || typeof p !== 'string') continue
      const resolved = path.resolve(p)
      const key = dirKey(resolved)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(resolved)
    }
    this.downloadRoots = out.length ? out : [path.resolve(this.offlineDir)]
  }

  listDownloads() {
    const files = []
    const seen = new Set()
    for (const root of this.downloadRoots) {
      const rootFiles = []
      this._walkVideos(root, root, rootFiles)
      for (const f of rootFiles) {
        const key = dirKey(f.path)
        if (seen.has(key)) continue
        seen.add(key)
        files.push(f)
      }
    }
    return { files }
  }

  _abortHttpPair(state) {
    if (!state) return
    state.cancel = true
    for (const req of state.reqs || []) { try { req.destroy() } catch { /* no-op */ } }
    for (const res of state.resps || []) { try { res.destroy() } catch { /* no-op */ } }
    if (state.ffmpeg) { try { state.ffmpeg.kill('SIGKILL') } catch { /* no-op */ } }
  }

  // Abre una respuesta HTTP siguiendo redirects manualmente. Cada salto
  // revalida target SSRF y recalcula agente/lookup exactamente como la
  // descarga progresiva simple; la respuesta queda registrada en `state`
  // para que stop() pueda cancelar la pareja video+audio.
  _openHttpResponse(startUrl, headers, direct, state, { allow416 = false } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (ok, value) => {
        if (settled) return
        settled = true
        if (ok) resolve(value)
        else reject(value)
      }
      const hop = (current, depth, hopHeaders = headers) => {
        if (state?.cancel) return finish(false, new Error('descarga cancelada'))
        if (depth > 5) return finish(false, new Error('demasiados redirects'))
        let u
        try { u = new URL(current) } catch { return finish(false, new Error('URL inválida')) }
        if (!this.isSafeTarget(u.href)) return finish(false, new Error('target no permitido'))
        const lib = u.protocol === 'https:' ? https : http
        const agent = direct === true ? undefined : this.agentFor(u)
        let gotResponse = false
        let req
        try {
          req = lib.get({
            hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search,
            headers: { 'User-Agent': 'OctoStream/1.0', ...hopHeaders },
            agent,
            // Con proxy CONNECT el DNS lo resuelve el proxy; sin proxy se usa
            // el lookup anti-rebinding inyectado por main.
            lookup: agent ? undefined : this.lookup,
            timeout: 30000,
          }, (r) => {
            gotResponse = true
            try { state?.reqs.delete(req) } catch { /* no-op */ }
            if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
              r.resume()
              const loc = r.headers.location
              const nextUrl = loc.startsWith('http') ? loc : new URL(loc, current).href
              // Como en fetch/warpFetch: cookies y autorización no cruzan de
              // origen en redirects — un CDN hostil no debe cosecharlas.
              return hop(nextUrl, depth + 1, headersForRedirect(hopHeaders, current, nextUrl))
            }
            if (allow416 && r.statusCode === 416) {
              r.resume()
              return finish(true, { res: null, statusCode: 416 })
            }
            if (r.statusCode < 200 || r.statusCode >= 300) {
              r.resume()
              const e = new Error(`HTTP ${r.statusCode}`)
              e.statusCode = r.statusCode
              return finish(false, e)
            }
            try { state?.resps.add(r) } catch { /* no-op */ }
            finish(true, { res: r, statusCode: r.statusCode })
          })
        } catch (e) {
          return finish(false, e)
        }
        try { state?.reqs.add(req) } catch { /* no-op */ }
        req.on('timeout', () => req.destroy(new Error('timeout')))
        req.on('error', (e) => {
          try { state?.reqs.delete(req) } catch { /* no-op */ }
          finish(false, e)
        })
        req.on('close', () => {
          try { state?.reqs.delete(req) } catch { /* no-op */ }
          if (!gotResponse) finish(false, new Error(state?.cancel ? 'descarga cancelada' : 'conexión cerrada'))
        })
      }
      hop(startUrl, 0)
    })
  }

  _pipeHttpResponse(res, partPath, flags, state, onBytes) {
    return new Promise((resolve, reject) => {
      let settled = false
      let ended = false
      let written = 0
      const ws = fs.createWriteStream(partPath, { flags })
      const untrack = () => { try { state?.resps.delete(res) } catch { /* no-op */ } }
      const fail = (e) => {
        if (settled) return
        settled = true
        untrack()
        try { ws.destroy() } catch { /* no-op */ }
        try { res.destroy() } catch { /* no-op */ }
        reject(e)
      }
      ws.on('error', fail)
      res.on('error', fail)
      res.on('data', (c) => {
        written += c.length
        try { onBytes?.(c.length) } catch { /* la telemetría no rompe la descarga */ }
      })
      res.on('end', () => { ended = true })
      ws.on('finish', () => {
        if (settled) return
        settled = true
        untrack()
        resolve(written)
      })
      res.on('close', () => {
        untrack()
        // close llega tras end y puede adelantar al flush final del fichero;
        // solo es fallo si el stream remoto no terminó limpiamente.
        if (!settled && !ended) {
          fail(new Error(state?.cancel ? 'descarga cancelada' : 'conexión cerrada antes de completar la descarga'))
        }
      })
      res.pipe(ws)
    })
  }

  // Baja una URL a disco con reanudación Range ante cortes de googlevideo.
  // Devuelve bytes escritos y tamaño total conocido (o estimado al cerrar).
  async _fetchHttpToFile({ url, partPath, headers, direct, state, onProgress }) {
    // Range lo controla la reanudación; un Range del origen convertiría la
    // descarga en un fragmento y falsearía el mp4 final.
    const baseHeaders = {}
    for (const [k, v] of Object.entries(headers || {})) {
      if (String(k).toLowerCase() !== 'range') baseHeaders[k] = v
    }
    let done = 0
    let total = 0
    let lastErr = null
    for (let attempt = 0; attempt < 8; attempt++) {
      if (state?.cancel) throw new Error('descarga cancelada')
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, Math.min(1200 * attempt, 6000)))
        if (state?.cancel) throw new Error('descarga cancelada')
      }
      // La verdad de cara a Range está en disco: si el write stream falló a
      // mitad de flush no queremos saltarnos bytes nunca escritos.
      try { done = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0 } catch { done = 0 }
      try {
        const reqHeaders = { ...baseHeaders }
        if (done > 0) reqHeaders.Range = `bytes=${done}-`
        const opened = await this._openHttpResponse(url, reqHeaders, direct, state, { allow416: true })
        if (opened.statusCode === 416) {
          if (total > 0 && done >= total) return { bytes: done, total }
          const e = new Error('HTTP 416')
          e.statusCode = 416
          throw e
        }
        const res = opened.res
        const resumed = opened.statusCode === 206 && done > 0
        if (!resumed) done = 0
        const len = Number(res.headers['content-length'] || 0)
        if (len > 0) total = resumed ? done + len : len
        await this._pipeHttpResponse(res, partPath, resumed ? 'a' : 'w', state, (n) => {
          done += n
          onProgress?.({ done, total })
        })
        if (total > 0 && done < total) {
          throw new Error(`descarga incompleta: ${done} de ${total}`)
        }
        if (total <= 0) total = done
        onProgress?.({ done, total, complete: true })
        return { bytes: done, total }
      } catch (e) {
        lastErr = e
        if (state?.cancel || /cancelada/.test(String(e?.message || ''))) throw e
        if (e?.code === 'ENOSPC' || e?.code === 'EDQUOT') throw e
        // 4xx definitivos (403 de firma caducada, 404…) no mejoran reintentando.
        if (e?.statusCode >= 400 && e?.statusCode < 500 && e.statusCode !== 408 && e.statusCode !== 429) throw e
      }
    }
    throw lastErr || new Error('descarga incompleta tras reintentos')
  }

  // Pareja video-only+audio-only (YouTube): descarga ambos a .part en
  // paralelo, reparte la barra (85% vídeo, 12% audio, 3% mux) y muxea sin
  // recodificar con ffmpeg. Nunca renombra un vídeo sin audio como completo.
  async _downloadHttpPair({ url, audioUrl, out, fname, safeHeaders, direct, emit }) {
    const videoPart = out + '.video.part'
    const audioPart = out + '.audio.part'
    const muxTmp = out + '.mux.part'
    const state = { cancel: false, reqs: new Set(), resps: new Set(), ffmpeg: null }
    this.httpPair = state
    let finished = false
    try {
      for (const p of [videoPart, audioPart, muxTmp]) {
        try { fs.rmSync(p, { force: true }) } catch { /* no-op */ }
      }
      // Fallar antes de gastar GBs: sin ffmpeg no hay forma segura de entregar
      // el mp4 con audio y un vídeo mudo NO cuenta como descarga completada.
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        throw new Error('ffmpeg no encontrado: ejecuta node scripts/fetch-ffmpeg.mjs o instala ffmpeg para descargar este vídeo con audio')
      }

      this.state = 'downloading'
      emit('downloading', 0, 0, 0, 0)
      const tracks = {
        video: { done: 0, total: 0 },
        audio: { done: 0, total: 0 },
      }
      let lastEmit = 0
      let lastBytes = 0
      const aggregate = (force = false) => {
        const now = Date.now()
        if (!force && now - lastEmit < 1000) return
        const bytesDone = tracks.video.done + tracks.audio.done
        const rate = lastEmit ? Math.round((bytesDone - lastBytes) * 1000 / Math.max(now - lastEmit, 1)) : 0
        lastEmit = now
        lastBytes = bytesDone
        const frac = t => (t.total > 0 ? Math.min(t.done / t.total, 1) : 0)
        const progress = Math.min(0.85 * frac(tracks.video) + 0.12 * frac(tracks.audio), 0.97)
        const knownTotal = (tracks.video.total || 0) + (tracks.audio.total || 0)
        emit('downloading', progress, bytesDone, Math.max(knownTotal, bytesDone), rate)
      }
      const videoPromise = this._fetchHttpToFile({
        url, partPath: videoPart, headers: safeHeaders, direct, state,
        onProgress: ({ done, total }) => {
          tracks.video.done = done
          if (total > 0) tracks.video.total = total
          aggregate(false)
        },
      })
      const audioPromise = this._fetchHttpToFile({
        url: audioUrl, partPath: audioPart, headers: safeHeaders, direct, state,
        onProgress: ({ done, total }) => {
          tracks.audio.done = done
          if (total > 0) tracks.audio.total = total
          aggregate(false)
        },
      })
      let videoRes
      let audioRes
      try {
        ;[videoRes, audioRes] = await Promise.all([videoPromise, audioPromise])
      } catch (e) {
        // Cortar el hermano que siga bajando y esperar a que ambos cierren
        // antes de borrar temporales/propagar el error.
        this._abortHttpPair(state)
        await Promise.allSettled([videoPromise, audioPromise])
        throw e
      }
      tracks.video.done = videoRes.bytes
      tracks.video.total = Math.max(videoRes.total, videoRes.bytes)
      tracks.audio.done = audioRes.bytes
      tracks.audio.total = Math.max(audioRes.total, audioRes.bytes)
      aggregate(true)

      const totalBytes = tracks.video.total + tracks.audio.total
      emit('downloading', 0.97, totalBytes, totalBytes, 0)
      if (state.cancel) throw new Error('descarga cancelada')
      await muxWithFfmpeg(ffmpeg, videoPart, audioPart, muxTmp, state)
      if (state.cancel) throw new Error('descarga cancelada')
      try { fs.rmSync(out, { force: true }) } catch { /* no-op */ }
      fs.renameSync(muxTmp, out)
      const outSize = fs.statSync(out).size
      finished = true
      this.state = 'finished'
      emit('finished', 1, outSize, Math.max(outSize, totalBytes), 0)
      return { name: fname, path: out, sizeBytes: outSize, complete: false }
    } finally {
      if (this.httpPair === state) this.httpPair = null
      for (const p of [videoPart, audioPart]) {
        try { fs.rmSync(p, { force: true }) } catch { /* no-op */ }
      }
      if (!finished) {
        try { fs.rmSync(muxTmp, { force: true }) } catch { /* no-op */ }
      }
    }
  }

  // Descarga directa http(s): vÃ­deo progresivo (mp4/mkv) o pareja
  // video-only+audio-only cuando llega audioUrl (YouTube). Mismo directorio
  // y eventos 'torrentProgress' que la descarga torrent.
  async downloadHttp({ url, name, headers, direct, audioUrl } = {}) {
    if (!url || !/^https?:\/\//i.test(url)) throw new Error('url http(s) requerida')
    if (audioUrl != null) {
      if (!/^https?:\/\//i.test(audioUrl)) throw new Error('audioUrl http(s) requerida')
      try {
        // Validación SSRF inicial de la pista de audio; cada redirect se
        // revalida además en _openHttpResponse.
        if (!this.isSafeTarget(new URL(audioUrl).href)) throw new Error('target no permitido')
      } catch (e) {
        if (/target no permitido/.test(e?.message || '')) throw e
        throw new Error('audioUrl inválida')
      }
    }
    await this.stop()
    fs.mkdirSync(this.offlineDir, { recursive: true })

    const sanitize = (s) => (s || '').replace(/[\\/:*?"<>|]/g, ' ').trim().replace(/\s+/g, ' ')
    const baseOf = (u) => {
      try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || '') } catch { return '' }
    }
    let fname = sanitize(name) || sanitize(baseOf(url)) || 'video'
    const urlExt = (baseOf(url).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()
    const nameExt = (fname.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()
    if (!nameExt || !MEDIA_EXT.test('x.' + nameExt)) {
      fname = fname.replace(/\.[^.]*$/, '') + '.' + (urlExt && MEDIA_EXT.test('x.' + urlExt) ? urlExt : 'mp4')
    }
    if (audioUrl) {
      // La pareja separada solo tiene salida válida como mp4 muxeado.
      fname = fname.replace(/\.[^.]*$/, '') + '.mp4'
    }
    let out = path.join(this.offlineDir, fname)
    let part = out + '.part'
    const root = path.resolve(this.offlineDir)
    if (!path.resolve(out).startsWith(root + path.sep)) throw new Error('ruta fuera del directorio de descargas')

    const emit = (state, progress, done, total, rate) => {
      const ev = {
        state, progress, downloadRate: rate || 0, uploadRate: 0, peers: 0, seeds: 0,
        totalDone: done, totalSize: total, fileName: fname,
      }
      this.lastStatus = ev
      this.sendEvent('torrentProgress', ev)
    }

    // Headers del renderer (vienen del stream scrapeado): solo los que un
    // CDN legÃ­timo puede necesitar â€” Host/Authorization inyectables
    // permitÃ­an forgery contra el target.
    // Range NO es una cabecera aceptable del renderer: un 206 parcial se
    // guardaría como si fuera el archivo completo. El resume interno es la
    // única fuente legítima de Range.
    const HDR_OK = new Set(['user-agent', 'referer', 'cookie', 'accept', 'accept-language', 'origin'])
    const safeHeaders = {}
    for (const [k, v] of Object.entries(headers || {})) {
      if (HDR_OK.has(String(k).toLowerCase()) && typeof v === 'string' && !/[\r\n]/.test(v)) safeHeaders[k] = v
    }

    const claimUniqueOutput = () => {
      if (!fs.existsSync(out)) return
      const ext = path.extname(fname)
      const stem = fname.slice(0, fname.length - ext.length)
      for (let i = 2; i < 1000; i++) {
        const candidate = `${stem} (${i})${ext}`
        const candidateOut = path.join(this.offlineDir, candidate)
        if (!fs.existsSync(candidateOut)) {
          fname = candidate
          out = candidateOut
          part = out + '.part'
          return
        }
      }
      throw new Error('no hay nombre de descarga libre')
    }

    if (audioUrl) {
      claimUniqueOutput()
      // Un final existente solo se sustituye tras un mux correcto (dentro de
      // _downloadHttpPair): un fallo de red/ffmpeg no debe borrar la copia buena.
      return await this._downloadHttpPair({ url, audioUrl, out, fname, safeHeaders, direct, emit })
    }

    const res = await new Promise((resolve, reject) => {
      const hop = (current, depth, hopHeaders = safeHeaders) => {
        if (depth > 5) return reject(new Error('demasiados redirects'))
        let u
        try { u = new URL(current) } catch { return reject(new Error('URL invÃ¡lida')) }
        if (!this.isSafeTarget(u.href)) return reject(new Error('target no permitido'))
        const lib = u.protocol === 'https:' ? https : http
        // `direct` (bypassVpn/firma ligada a IP física, p.ej. googlevideo)
        // baja por la red física; el resto por los agentes WARP — antes la
        // descarga salía siempre directa y un URL resuelto vía túnel daba
        // 403 + fuga de IP. Se re-evalúa EN CADA salto de redirect.
        const agent = direct === true ? undefined : this.agentFor(u)
        const req = lib.get({
          hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
          path: u.pathname + u.search,
          headers: { 'User-Agent': 'OctoStream/1.0', ...hopHeaders },
          agent,
          // Con agente (proxy CONNECT) el DNS lo resuelve el proxy — el
          // lookup local pinharía el connect a una IP stale del target.
          lookup: agent ? undefined : this.lookup,
          timeout: 30000,
        }, (r) => {
          if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
            r.resume()
            const loc = r.headers.location
            const nextUrl = loc.startsWith('http') ? loc : new URL(loc, current).href
            return hop(nextUrl, depth + 1, headersForRedirect(hopHeaders, current, nextUrl))
          }
          if (r.statusCode < 200 || r.statusCode >= 300) {
            r.resume()
            return reject(new Error(`HTTP ${r.statusCode}`))
          }
          resolve(r)
        })
        req.on('timeout', () => req.destroy(new Error('timeout')))
        req.on('error', reject)
        this.httpReq = req
      }
      hop(url, 0)
    })

    this.httpReq = null
    this.httpRes = res
    const total = Number(res.headers['content-length'] || 0)
    const stat = fs.existsSync(out) ? fs.statSync(out) : null
    if (stat && total > 0 && stat.size === total) {
      res.resume()
      return { name: fname, path: out, sizeBytes: stat.size, complete: true }
    }
    if (stat) {
      // Dos vídeos con el mismo nombre NO son el mismo archivo: antes se
      // borraba el completado anterior. Si el tamaño no confirma que es la
      // misma descarga, elegir un nombre libre en vez de sobrescribirlo.
      try { claimUniqueOutput() } catch (e) { res.resume(); throw e }
    }
    try { fs.rmSync(part, { force: true }) } catch { /* no-op */ }

    emit('downloading', 0, 0, total, 0)
    this.state = 'downloading'

    const done = await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(part)
      let bytes = 0, lastEmit = 0, lastBytes = 0
      res.on('data', (c) => {
        bytes += c.length
        const now = Date.now()
        if (now - lastEmit >= 1000) {
          emit('downloading', total ? Math.min(bytes / total, 1) : 0, bytes, total,
            Math.round((bytes - lastBytes) * 1000 / Math.max(now - lastEmit, 1)))
          lastEmit = now; lastBytes = bytes
        }
      })
      res.on('error', (e) => { ws.destroy(); reject(e) })
      ws.on('error', reject)
      ws.on('finish', () => resolve(bytes))
      res.pipe(ws)
    })
    this.httpRes = null
    if (total > 0 && done < total) {
      try { fs.rmSync(part, { force: true }) } catch { /* no-op */ }
      throw new Error(`descarga incompleta: ${done} de ${total}`)
    }
    fs.renameSync(part, out)
    this.state = 'finished'
    emit('finished', 1, done, Math.max(total, done), 0)
    return { name: fname, path: out, sizeBytes: done, complete: false }
  }

  deleteDownload({ path: p } = {}) {
    if (!p || typeof p !== 'string') throw new Error('path requerido')
    const target = path.resolve(p)
    const root = this.downloadRoots.find(r => isInsideDir(r, target))
    if (!root) throw new Error('ruta fuera del directorio de descargas')
    let deleted = false
    try { deleted = fs.existsSync(target) && (fs.rmSync(target), true) } catch { /* no-op */ }
    // Limpiar carpetas vacias del pack sin salir de la raiz que autorizo el borrado.
    let parent = path.dirname(target)
    while (isInsideDir(root, parent)) {
      try { if (fs.readdirSync(parent).length) break; fs.rmdirSync(parent) } catch { break }
      parent = path.dirname(parent)
    }
    return { deleted }
  }

  async stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    if (this.httpReq) { try { this.httpReq.destroy() } catch { /* no-op */ } this.httpReq = null }
    if (this.httpRes) { try { this.httpRes.destroy() } catch { /* no-op */ } this.httpRes = null }
    if (this.httpPair) {
      const pair = this.httpPair
      this.httpPair = null
      this._abortHttpPair(pair)
    }
    if (this.server) {
      const s = this.server
      this.server = null
      await new Promise(r => s.close(r))
    }
    if (this.torrent) {
      const t = this.torrent
      this.torrent = null
      this.file = null
      const destroyStore = t !== this.offlineTorrent
      this.offlineTorrent = null
      await new Promise(r => t.destroy({ destroyStore }, r))
    }
    // Torrent "sÃ³lo metadata" dejado por un listFiles cuyo start nunca llegÃ³.
    if (this.metaTorrent) {
      const m = this.metaTorrent
      this.metaTorrent = null
      this.metaUrl = null
      try { await new Promise(r => m.destroy(r)) } catch { /* no-op */ }
    }
    // Limpia el directorio de descarga si quedÃ³.
    try { fs.rmSync(this.downloadDir, { recursive: true, force: true }) } catch { /* best-effort */ }
    this.state = 'idle'
  }

  status() {
    return this.lastStatus || {
      state: this.state, progress: 0, downloadRate: 0, uploadRate: 0,
      peers: 0, seeds: 0, totalDone: 0, totalSize: 0, fileName: '',
    }
  }
}

module.exports = { TorrentEngine }
