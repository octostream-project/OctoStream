// Guarda SSRF compartida por http.js, resolver.js e index.js.
// URL apta para fetch interno: solo http(s) a hosts públicos. Las páginas
// hostiles controlan los redirects JS que seguimos (location.href=...) —
// sin esto un embed podía redirigir a 127.0.0.1:PORT (el propio proxy
// Aether), a la LAN (sync :8765) o a link-local → SSRF desde el WebView.
export function isFetchableUrl(u) {
  try {
    const p = new URL(u)
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return false
    let h = p.hostname.toLowerCase().replace(/\.+$/, '') // 'localhost.'/'..' FQDN
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
    if (h === 'localhost' || h === '::1' || h === '::' || h.endsWith('.localhost')
      || h.endsWith('.internal') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home')
      || h.endsWith('.home.arpa') || h === 'home.arpa' || h.endsWith('.corp')
      // DNS wildcard→loopback conocidos (nip.io, sslip.io, lvh.me…)
      || h === 'nip.io' || h.endsWith('.nip.io') || h === 'sslip.io'
      || h.endsWith('.sslip.io') || h === 'lvh.me'
      || h.endsWith('.lvh.me') || h === 'localtest.me' || h.endsWith('.localtest.me')) return false
    if (h.includes(':')) {
      // Expandir a 8 hextetos — las formas extendidas eludían los regex:
      // '0:0:0:0:0:0:7f00:1' (v4-compat), '::ffff:0:7f00:1', NAT64 sin '::'.
      const expandV6 = (addr) => {
        let a = addr
        if (a.includes('.')) {
          const tail = a.split(':').pop()
          const dec = tail.split('.').map(Number)
          if (dec.length !== 4 || !dec.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return null
          a = a.slice(0, a.length - tail.length)
            + ((dec[0] << 8) | dec[1]).toString(16) + ':' + ((dec[2] << 8) | dec[3]).toString(16)
        }
        const sides = a.split('::')
        if (sides.length > 2) return null
        const left = sides[0] ? sides[0].split(':').filter(Boolean) : []
        const right = sides.length === 2 ? (sides[1] ? sides[1].split(':').filter(Boolean) : []) : []
        const fill = 8 - left.length - right.length
        if (fill < 0 || (sides.length === 1 && left.length !== 8)) return null
        const hex = [...left, ...Array(fill).fill('0'), ...right]
        return hex.length === 8 && hex.every(x => /^[0-9a-f]{1,4}$/i.test(x))
          ? hex.map(x => parseInt(x, 16)) : null
      }
      const hex = expandV6(h)
      if (hex) {
        // Multicast ff00::/8 y reservados
        if (hex[0] >> 8 === 0xff || hex[0] === 0) return false
        if ((hex[0] >> 8) >= 0xfc) return false // ULA fc00::/7
        if ((hex[0] & 0xffc0) === 0xfe80) return false // link-local + site-local
        if (hex[0] === 0x2001 && hex[1] === 0) return false // Teredo
        // NAT64 64:ff9b::/96 y 64:ff9b:1::/48 (RFC 8215 local-use)
        const nat64 = (hex[0] === 0x64 && hex[1] === 0xff9b)
        const v4embed = hex.slice(0, 5).every(x => x === 0)
          && (hex[5] === 0xffff || hex[5] === 0) // mapped / v4-compatible
        const sixToFour = hex[0] === 0x2002
        let dec = null
        if (v4embed || nat64) dec = [hex[6] >> 8, hex[6] & 0xff, hex[7] >> 8, hex[7] & 0xff]
        else if (sixToFour) dec = [hex[1] >> 8, hex[1] & 0xff, hex[2] >> 8, hex[2] & 0xff]
        if (dec) {
          const [a, b] = dec
          // v4-compat puro (::/96) y NAT64: cualquier v4 embebido va al
          // pool del traductor — con la familia embebida, rechazar todo lo
          // no inequívocamente público (0.x, RFC1918, CGNAT, bench, mcast).
          if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
            || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
            || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
            || a >= 224) return false
        }
        return true // IPv6 pública
      }
      return false
    }
    const v4 = h.split('.')
    if (v4.length === 4 && v4.every(o => /^\d+$/.test(o))) {
      const [a, b] = v4.map(Number)
      if (a === 0 || a === 10 || a === 127 || a === 169 && b === 254
        || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31
        || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19)
        || a === 192 && b === 0 || a >= 224) return false
    }
    return true
  } catch { return false }
}
