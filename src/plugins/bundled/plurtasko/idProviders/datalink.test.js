import { describe, it, expect } from 'vitest'
import { parseDataLinkPage, dataLinkKeyBytes, decryptLink, dataLinkToStreams } from './datalink.js'

// Construye una página dataLink real: cifra las URLs con AES-256-CBC usando
// clave = sha256(challenge+salt), como hace el servidor de embed69/xupalace.
async function makePage({ challenge = 'c1h2a3l4', salt = 's1a2l3t4', sections }) {
  const keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + salt)))
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt'])
  const enc = async (plain) => {
    const iv = crypto.getRandomValues(new Uint8Array(16))
    const ct = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-CBC', iv }, key, new TextEncoder().encode(plain)))
    const packed = new Uint8Array(16 + ct.length)
    packed.set(iv); packed.set(ct, 16)
    return btoa(String.fromCharCode(...packed))
  }
  const parts = []
  for (const sec of sections) {
    const embeds = []
    for (const e of sec.embeds) embeds.push({ servername: e.server, link: await enc(e.url), type: 'video' })
    parts.push({ file_id: 1, video_language: sec.lang, sortedEmbeds: embeds, downloadEmbeds: [] })
  }
  return `<html><body><script>
    let dataLink = ${JSON.stringify(parts)};
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
  </script></body></html>`
}

describe('datalink (embed69/xupalace)', () => {
  it('parsea dataLink + challenge/salt de la página', async () => {
    const html = await makePage({ sections: [{ lang: 'LAT', embeds: [{ server: 'voe', url: 'https://voe.sx/e/abc' }] }] })
    const page = parseDataLinkPage(html)
    expect(page).toBeTruthy()
    expect(page.challenge).toBe('c1h2a3l4')
    expect(page.salt).toBe('s1a2l3t4')
    expect(page.dataLink[0].video_language).toBe('LAT')
  })

  it('devuelve null sin dataLink o sin challenge', () => {
    expect(parseDataLinkPage('<html>no datalink</html>')).toBeNull()
    expect(parseDataLinkPage('let dataLink = [{"a":1}];')).toBeNull()
  })

  it('descifra los links y emite LAT, ESP y SUB con sus etiquetas', async () => {
    const html = await makePage({
      sections: [
        { lang: 'LAT', embeds: [{ server: 'voe', url: 'https://voe.sx/e/abc' }, { server: 'streamwish', url: 'https://hglink.to/e/xyz' }] },
        { lang: 'ESP', embeds: [{ server: 'voe', url: 'https://voe.sx/e/es1' }] },
        { lang: 'SUB', embeds: [{ server: 'voe', url: 'https://voe.sx/e/sub1' }] },
      ],
    })
    const page = parseDataLinkPage(html)
    const keyBytes = await dataLinkKeyBytes(page.challenge, page.salt)
    const streams = await dataLinkToStreams(page.dataLink, keyBytes, { name: 'Embed69', host: 'https://embed69.org' })
    expect(streams.map((s) => [s.lang, s.url])).toEqual([
      ['LAT', 'https://voe.sx/e/abc'],
      ['LAT', 'https://hglink.to/e/xyz'],
      ['ESP', 'https://voe.sx/e/es1'],
      ['SUB', 'https://voe.sx/e/sub1'],
    ])
    expect(streams.map((s) => s.name)).toEqual([
      'Embed69 Latino',
      'Embed69 Latino',
      'Embed69 Castellano',
      'Embed69 VOSE',
    ])
    expect(streams[0].streamType).toBe('embed')
  })

  it('emite ESP y SUB cuando no hay sección LAT', async () => {
    const html = await makePage({
      sections: [
        { lang: 'ESP', embeds: [{ server: 'voe', url: 'https://voe.sx/e/es1' }] },
        { lang: 'SUB', embeds: [{ server: 'voe', url: 'https://voe.sx/e/sub1' }] },
      ],
    })
    const page = parseDataLinkPage(html)
    const streams = await dataLinkToStreams(page.dataLink, await dataLinkKeyBytes(page.challenge, page.salt), { name: 'XuPalace' })
    expect(streams.length).toBe(2)
    expect(streams[0].lang).toBe('ESP')
    expect(streams[0].name).toBe('XuPalace Castellano')
    expect(streams[1].lang).toBe('SUB')
    expect(streams[1].name).toBe('XuPalace VOSE')
  })

  it('no duplica la misma URL aunque aparezca en varios idiomas', async () => {
    const html = await makePage({
      sections: [
        { lang: 'LAT', embeds: [{ server: 'voe', url: 'https://voe.sx/e/shared' }] },
        { lang: 'ESP', embeds: [{ server: 'streamwish', url: 'https://voe.sx/e/shared' }, { server: 'voe', url: 'https://voe.sx/e/es-only' }] },
      ],
    })
    const page = parseDataLinkPage(html)
    const streams = await dataLinkToStreams(page.dataLink, await dataLinkKeyBytes(page.challenge, page.salt), { name: 'Embed69' })
    expect(streams.map((s) => s.url)).toEqual(['https://voe.sx/e/shared', 'https://voe.sx/e/es-only'])
    expect(streams.map((s) => s.lang)).toEqual(['LAT', 'ESP'])
  })

  it('omite embeds download y links que no descifran', async () => {
    const html = await makePage({
      sections: [{ lang: 'LAT', embeds: [{ server: 'download', url: 'https://x.example/d' }, { server: 'voe', url: 'https://voe.sx/e/ok' }] }],
    })
    const page = parseDataLinkPage(html)
    const streams = await dataLinkToStreams(page.dataLink, await dataLinkKeyBytes(page.challenge, page.salt), { name: 'Embed69' })
    expect(streams.length).toBe(1)
    expect(streams[0].url).toBe('https://voe.sx/e/ok')
  })

  it('decryptLink devuelve null con clave incorrecta', async () => {
    const html = await makePage({ sections: [{ lang: 'LAT', embeds: [{ server: 'voe', url: 'https://voe.sx/e/abc' }] }] })
    const page = parseDataLinkPage(html)
    const wrongKey = await dataLinkKeyBytes('otro', 'challenge')
    expect(await decryptLink(page.dataLink[0].sortedEmbeds[0].link, wrongKey)).toBeNull()
  })
})
