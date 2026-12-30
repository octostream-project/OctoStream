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

class TorrentEngine {
  constructor({ sendEvent, downloadDir, offlineDir, socksAddr, httpAgent, httpsAgent, agentFor, isSafeTarget, lookup } = {}) {
    this.sendEvent = typeof sendEvent === 'function' ? sendEvent : () => {}
    this.downloadDir = downloadDir || path.join(os.tmpdir(), 'octostream-torrent')
    // Descargas offline: persistente (no temp). Main pasa ~/Downloads/OctoStream.
    this.offlineDir = offlineDir || path.join(os.homedir(), 'Downloads', 'OctoStream')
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
      path: path.join(this.offlineDir, file.path || file.name),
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
    if (dir && typeof dir === 'string') this.offlineDir = dir
    return { path: this.offlineDir }
  }

  listDownloads() {
    const files = []
    this._walkVideos(this.offlineDir, this.offlineDir, files)
    return { files }
  }

  // Descarga directa http(s): vÃ­deo progresivo (mp4/mkv). Mismo
  // directorio y eventos 'torrentProgress' que la descarga torrent.
  async downloadHttp({ url, name, headers, direct } = {}) {
    if (!url || !/^https?:\/\//i.test(url)) throw new Error('url http(s) requerida')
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
    const out = path.join(this.offlineDir, fname)
    const part = out + '.part'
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
    const HDR_OK = new Set(['user-agent', 'referer', 'cookie', 'accept', 'accept-language', 'range', 'origin'])
    const safeHeaders = {}
    for (const [k, v] of Object.entries(headers || {})) {
      if (HDR_OK.has(String(k).toLowerCase()) && typeof v === 'string' && !/[\r\n]/.test(v)) safeHeaders[k] = v
    }

    const res = await new Promise((resolve, reject) => {
      const hop = (current, depth) => {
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
          headers: { 'User-Agent': 'OctoStream/1.0', ...safeHeaders },
          agent,
          // Con agente (proxy CONNECT) el DNS lo resuelve el proxy — el
          // lookup local pinharía el connect a una IP stale del target.
          lookup: agent ? undefined : this.lookup,
          timeout: 30000,
        }, (r) => {
          if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
            r.resume()
            const loc = r.headers.location
            return hop(loc.startsWith('http') ? loc : new URL(loc, current).href, depth + 1)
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
    try { fs.rmSync(out, { force: true }); fs.rmSync(part, { force: true }) } catch { /* no-op */ }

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
    const root = path.resolve(this.offlineDir)
    const target = path.resolve(p)
    if (!target.startsWith(root + path.sep)) throw new Error('ruta fuera del directorio de descargas')
    let deleted = false
    try { deleted = fs.existsSync(target) && (fs.rmSync(target), true) } catch { /* no-op */ }
    // Limpiar carpetas vacÃ­as del pack.
    let parent = path.dirname(target)
    while (parent !== root && parent.startsWith(root)) {
      try { if (fs.readdirSync(parent).length) break; fs.rmdirSync(parent) } catch { break }
      parent = path.dirname(parent)
    }
    return { deleted }
  }

  async stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    if (this.httpReq) { try { this.httpReq.destroy() } catch { /* no-op */ } this.httpReq = null }
    if (this.httpRes) { try { this.httpRes.destroy() } catch { /* no-op */ } this.httpRes = null }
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
