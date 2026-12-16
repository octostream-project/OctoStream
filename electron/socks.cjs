// Handshake SOCKS5 (RFC 1928, sin auth) compartido: los agentes WARP de
// main.cjs y el shim de peers WebTorrent lo usan. Node no soporta SOCKS de
// serie — CONNECT mínimo y TLS por encima para https.
'use strict'
const net = require('net')

function socksHandshake(host, port, cb, proxyHost = '127.0.0.1', proxyPort = 1819) {
  const sock = net.connect(proxyPort, proxyHost)
  let done = false
  const fail = (e) => {
    if (done) return
    done = true
    try { sock.destroy() } catch {}
    cb(e)
  }
  const succeed = () => {
    if (done) return
    done = true
    sock.setTimeout(0) // desarmar el timer del handshake — ahora es del agente
    sock.removeAllListeners('error')
    sock.removeAllListeners('timeout')
    sock.removeAllListeners('data')
    cb(null, sock)
  }
  sock.setTimeout(15000, () => fail(new Error('socks5 timeout')))
  sock.once('error', fail)
  sock.once('connect', () => {
    // Saludo: ver 5, 1 método, sin auth.
    sock.write(Buffer.from([0x05, 0x01, 0x00]))
    sock.once('data', (greet) => {
      if (greet.length < 2 || greet[0] !== 0x05 || greet[1] !== 0x00) {
        return fail(new Error('socks5 greeting rejected'))
      }
      sock.write(connectRequest(host, port))
      let buf = Buffer.alloc(0)
      const onReply = (d) => {
        buf = Buffer.concat([buf, d])
        if (buf.length < 4) return
        if (buf[0] !== 0x05) return fail(new Error('socks5: bad reply version'))
        if (buf[1] !== 0x00) return fail(new Error('socks5 connect failed: ' + buf[1]))
        // Esperar a que llegue el reply completo según atyp.
        const need = buf[3] === 0x01 ? 10 : buf[3] === 0x03 ? 5 + buf[4] + 2 : buf[3] === 0x04 ? 22 : 10
        if (buf.length < need) return
        succeed()
      }
      sock.on('data', onReply)
    })
  })
}

// CONNECT request: IPv4 literal en forma atyp=0x01; dominios (e IPv6, que
// llega como string) en forma dominio — el DNS lo resuelve el túnel.
function connectRequest(host, port) {
  const portB = Buffer.from([port >> 8, port & 0xff])
  if (net.isIPv4(host)) {
    const ip = Buffer.from(host.split('.').map(Number))
    return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01]), ip, portB])
  }
  const hostBuf = Buffer.from(host, 'ascii')
  return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portB])
}

module.exports = { socksHandshake, connectRequest }
