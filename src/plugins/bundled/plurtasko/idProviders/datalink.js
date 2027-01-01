// Helper compartido por los sitios del backend "embed69" (embed69.org,
// xupalace.org — mismo motor: el HTML embebe `let dataLink = [...]` con
// embeds cifrados por idioma y la clave AES es
//   SHA-256(LINK_CHALLENGE + LINK_SALT)   (ambas constantes inline)
//   link = base64( IV(16) || AES-256-CBC(url) )

const LANG_ORDER = ['LAT', 'ESP', 'SUB']
const LANG_TAG = { LAT: 'LAT', ESP: 'ESP', SUB: 'SUB' }
const LANG_NAME = { LAT: 'Latino', ESP: 'Castellano', SUB: 'VOSE' }

export function parseDataLinkPage(html) {
  const dl = html.match(/let\s+dataLink\s*=\s*(\[.+?\]);/s)?.[1]
    || html.match(/dataLink\s*=\s*(\[.+?\]);/s)?.[1]
  if (!dl) return null
  let dataLink
  try { dataLink = JSON.parse(dl) } catch { return null }
  if (!Array.isArray(dataLink) || !dataLink.length) return null
  const challenge = html.match(/LINK_CHALLENGE\s*=\s*'([^']+)'/)?.[1]
  const salt = html.match(/LINK_SALT\s*=\s*'([^']+)'/)?.[1]
  if (!challenge || !salt) return null
  return { dataLink, challenge, salt }
}

export async function dataLinkKeyBytes(challenge, salt) {
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + salt)))
}

export async function decryptLink(b64, keyBytes) {
  try {
    const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt'])
    const dec = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: raw.slice(0, 16) }, key, raw.slice(16))
    return new TextDecoder().decode(dec).replace(/`/g, '').trim() || null
  } catch { return null }
}

// dataLink → streams embed de todos los idiomas disponibles (LAT→ESP→SUB).
export async function dataLinkToStreams(dataLink, keyBytes, { name, host }) {
  const out = []
  const seenUrls = new Set()
  const sections = new Map(dataLink.map((d) => [d.video_language, d]))
  for (const lang of LANG_ORDER) {
    const sec = sections.get(lang)
    if (!sec) continue
    for (const e of sec.sortedEmbeds || []) {
      if (e.servername === 'download' || !e.link) continue
      const plain = await decryptLink(e.link, keyBytes)
      if (!plain || !/^https?:\/\//.test(plain) || seenUrls.has(plain)) continue
      seenUrls.add(plain)
      out.push({
        name: `${name} ${LANG_NAME[lang] || lang}`,
        url: plain,
        streamType: 'embed',
        server: e.servername,
        lang: LANG_TAG[lang] || 'ESP',
        referer: host ? `${host}/` : undefined,
        quality: 'HD',
        pluginName: name,
        pluginId: 'plurtasko',
      })
    }
  }
  return out
}
