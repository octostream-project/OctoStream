// Shim de net.connect para peers salientes de WebTorrent — se inyecta en
// el bundle (scripts/bundle-torrent.mjs reescribe `net.connect(opts)` de
// webtorrent/lib/torrent.js por `octoSocksConnect(opts)`). Las conexiones
// a peers van por el SOCKS5 de aether: sin esto el swarm vería la IP real.
// LAN/loopback salen directos; con el túnel caído el proxy es un puerto
// muerto → fail-closed, igual que el resto de la app.
'use strict'
const net = require('net')
const { Duplex } = require('stream')
const { connectRequest } = require('./socks.cjs')

const DEFAULT_PROXY = { host: '127.0.0.1', port: 1819 }

function proxyAddr() {
  const p = globalThis.__OCTO_SOCKS__
  return p && p.host && p.port ? p : DEFAULT_PROXY
}

// Misma idea que isLanHost de main.cjs / nonProxyHosts de Android.
function isLocalHost(host) {
  return /^(localhost|0\.0\.0\.0|127\.|::1|\[?::1\]?|fe80:|169\.254\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host || '')
}

// Duplex que emula un net.Socket ya conectado al peer: abre TCP al proxy,
// hace el handshake SOCKS5 y solo entonces emite 'connect' y empieza a
// bombear datos. Los writes que lleguen antes quedan en cola.
class SocksPeerConn extends Duplex {
  constructor(host, port) {
    super()
    this.remoteAddress = host
    this.remotePort = port
    this.connected = false
    this._ready = false
    this._outbox = []
    const proxy = proxyAddr()
    this._sock = net.connect(proxy.port, proxy.host)
    this._sock.setTimeout(15000, () => this._fail(new Error('socks5 timeout')))
    this._sock.once('error', (e) => this._fail(e))
    this._sock.once('close', (hadErr) => {
      this.push(null)
      this.emit('close', hadErr)
    })
    this._sock.once('connect', () => this._handshake())
  }

  _fail(err) {
    if (this._failed) return
    this._failed = true
    try { this._sock.destroy() } catch {}
    this.emit('error', err)
  }

  _handshake() {
    const s = this._sock
    s.write(Buffer.from([0x05, 0x01, 0x00])) // saludo NOAUTH
    s.once('data', (greet) => {
      if (greet.length < 2 || greet[0] !== 0x05 || greet[1] !== 0x00) {
        return this._fail(new Error('socks5 greeting rejected'))
      }
      s.write(connectRequest(this.remoteAddress, this.remotePort))
      let buf = Buffer.alloc(0)
      const onReply = (d) => {
        buf = Buffer.concat([buf, d])
        if (buf.length < 4) return
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return this._fail(new Error('socks5 connect failed: ' + buf[1]))
        }
        const need = buf[3] === 0x01 ? 10 : buf[3] === 0x03 ? 5 + buf[4] + 2 : buf[3] === 0x04 ? 22 : 10
        if (buf.length < need) return
        const rest = buf.slice(need)
        s.removeListener('data', onReply)
        s.setTimeout(0)
        this._ready = true
        this.connected = true
        if (rest.length) this.push(rest)
        s.on('data', (d2) => this.push(d2))
        s.on('end', () => this.push(null))
        s.on('error', (e) => this._fail(e))
        for (const c of this._outbox) s.write(c)
        this._outbox.length = 0
        this.emit('connect')
      }
      s.on('data', onReply)
    })
  }

  _read() {}
  _write(chunk, _enc, cb) {
    if (this._ready) this._sock.write(chunk, cb)
    else { this._outbox.push(chunk); cb() }
  }
  _final(cb) {
    if (this._ready) this._sock.end()
    cb()
  }
  _destroy(err, cb) {
    try { this._sock.destroy() } catch {}
    cb(err)
  }

  setTimeout(ms, cb) { this._sock.setTimeout(ms, cb); return this }
  setNoDelay(v) { this._sock.setNoDelay(v); return this }
  setKeepAlive(v, d) { this._sock.setKeepAlive(v, d); return this }
  unref() { this._sock.unref(); return this }
  ref() { this._sock.ref(); return this }
  address() { return this._sock.address() }
}

function connect(opts) {
  const host = opts && (opts.host || opts.hostname)
  if (!host || isLocalHost(host)) return net.connect(opts)
  return new SocksPeerConn(host, +opts.port)
}

module.exports = { connect }
