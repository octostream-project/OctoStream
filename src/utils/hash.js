// MD5 + HMAC-MD5 puro JS (síncrono). Necesario para firmar peticiones a
// APIs tipo MovieBox/aoneroom donde no hay node:crypto (WebView, bundle).
// Implementación estándar RFC 1321 sobre strings UTF-8.

const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21]

const K = new Int32Array(64)
for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296)

const M = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  1, 6, 11, 0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12,
  5, 8, 11, 14, 1, 4, 7, 10, 13, 0, 3, 6, 9, 12, 15, 2,
  0, 7, 14, 5, 12, 3, 10, 1, 8, 15, 6, 13, 4, 11, 2, 9,
]

function utf8Bytes(str) {
  const out = []
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const c2 = str.charCodeAt(i + 1)
      if (c2 >= 0xdc00 && c2 <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00); i++ }
    }
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
  }
  return out
}

// MD5 sobre un array de bytes → array de 16 bytes.
function md5Bytes(input) {
  const len = input.length
  const bitLen = len * 8
  const padded = input.slice()
  padded.push(0x80)
  while (padded.length % 64 !== 56) padded.push(0)
  for (let i = 0; i < 8; i++) padded.push((bitLen / Math.pow(2, i * 8)) & 0xff)

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476
  for (let off = 0; off < padded.length; off += 64) {
    const w = new Int32Array(16)
    for (let i = 0; i < 16; i++) {
      w[i] = padded[off + i * 4] | (padded[off + i * 4 + 1] << 8) |
        (padded[off + i * 4 + 2] << 16) | (padded[off + i * 4 + 3] << 24)
    }
    let A = a0, B = b0, C = c0, D = d0
    for (let i = 0; i < 64; i++) {
      let f, g = M[i]
      const q = i >> 4
      if (q === 0) f = (B & C) | (~B & D)
      else if (q === 1) f = (D & B) | (~D & C)
      else if (q === 2) f = B ^ C ^ D
      else f = C ^ (B | ~D)
      const tmp = D
      D = C
      C = B
      B = (B + (((A + f + K[i] + w[g]) | 0) << S[i] | ((A + f + K[i] + w[g]) >>> (32 - S[i])))) | 0
      A = tmp
    }
    a0 = (a0 + A) | 0
    b0 = (b0 + B) | 0
    c0 = (c0 + C) | 0
    d0 = (d0 + D) | 0
  }
  const out = new Array(16)
  const words = [a0, b0, c0, d0]
  for (let i = 0; i < 4; i++) {
    out[i * 4] = words[i] & 0xff
    out[i * 4 + 1] = (words[i] >>> 8) & 0xff
    out[i * 4 + 2] = (words[i] >>> 16) & 0xff
    out[i * 4 + 3] = (words[i] >>> 24) & 0xff
  }
  return out
}

function toHex(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += (bytes[i] >>> 4).toString(16) + (bytes[i] & 0xf).toString(16)
  return s
}

export function md5Hex(str) {
  return toHex(md5Bytes(utf8Bytes(String(str))))
}

// HMAC-MD5: key puede ser string UTF-8 o array de bytes. Devuelve base64.
export function hmacMd5Base64(message, key) {
  let keyBytes = Array.isArray(key) || key instanceof Uint8Array ? Array.from(key) : utf8Bytes(String(key))
  if (keyBytes.length > 64) keyBytes = md5Bytes(keyBytes)
  while (keyBytes.length < 64) keyBytes.push(0)
  const ipad = keyBytes.map(b => b ^ 0x36)
  const opad = keyBytes.map(b => b ^ 0x5c)
  const inner = md5Bytes(ipad.concat(utf8Bytes(String(message))))
  const outer = md5Bytes(opad.concat(inner))
  let bin = ''
  for (const b of outer) bin += String.fromCharCode(b)
  return btoa(bin)
}

export function base64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
