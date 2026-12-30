import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCipheriv, createHash } from 'node:crypto'

vi.mock('./http.js', () => ({
  fetchHtml: vi.fn().mockResolvedValue(''),
  postHtml: vi.fn().mockResolvedValue(''),
  postJson: vi.fn().mockResolvedValue(null),
  hostOf: (u) => { try { return new URL(u).host } catch { return '' } },
}))

const { fetchHtml, postHtml, postJson } = await import('./http.js')
const { resolveEmbed, resolveEmbedWithMeta, isResolvable, listResolvers, DEAD_LINK } = await import('./resolver.js')

beforeEach(() => {
  vi.clearAllMocks()
  fetchHtml.mockResolvedValue('')
  postHtml.mockResolvedValue('')
  postJson.mockResolvedValue(null)
})

describe('resolver domain coverage', () => {
  it('matches new host domains to a resolver', () => {
    for (const url of [
      'https://dood.re/e/abc123',
      'https://playmogo.com/e/abc123',
      'https://vidhidepro.com/v/abc123',
      'https://vidhidefast.com/e/abc123',
      'https://emturbovid.com/t/abc123',
      'https://bysefujedu.com/e/abc123',
      'https://vidara.to/e/abc123',
      'https://vidsonic.net/e/abc123',
      'https://streamplay.to/embed-abc123.html',
      'https://powvideo.org/embed-abc123.html',
      'https://vudeo.io/embed-abc123.html',
      'https://wolfstream.tv/e/abc123',
      'https://vgembed.com/e/abc123',
    ]) {
      expect(isResolvable(url), url).toBe(true)
    }
  })

  it('lists the new resolvers', () => {
    const names = listResolvers()
    for (const name of ['vidara', 'vidsonic', 'streamplay', 'powvideo', 'vudeo', 'wolfstream', 'vidguard']) {
      expect(names).toContain(name)
    }
  })
})

describe('vidara resolver', () => {
  it('posts to /api/stream and returns streaming_url', async () => {
    postJson.mockResolvedValue({
      streaming_url: 'https://cdn.example.com/hls/master.m3u8?token=abc',
    })
    const out = await resolveEmbed('https://vidara.to/e/0b0ee7cf268c')
    expect(postJson).toHaveBeenCalledWith(
      'https://vidara.to/api/stream',
      { filecode: '0b0ee7cf268c', device: 'web' },
      expect.anything(),
      expect.objectContaining({ Referer: 'https://vidara.to/e/0b0ee7cf268c' }),
    )
    expect(out).toBe('https://cdn.example.com/hls/master.m3u8?token=abc')
  })
})

describe('vidsonic resolver', () => {
  it('decodes the hex-pipe reversed URL', async () => {
    // 'https://x.test/v.mp4' → reverse → hex pairs joined with |
    const url = 'https://cdn.example.com/v/abc.mp4'
    const reversed = url.split('').reverse().join('')
    const hex = reversed.split('').map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('|')
    fetchHtml.mockResolvedValue(`<script>const _0x1 = '${hex}';</script>`)
    const out = await resolveEmbed('https://vidsonic.net/e/aSqOEMhmdaJ7')
    expect(out).toBe(url)
  })

  it('decodes chunked hex into a root-relative mp4 and absolutizes it', async () => {
    // Forma servida actualmente: '/uploads/id.mp4' invertida y cortada en
    // grupos hex de varios bytes, no necesariamente un byte por grupo.
    const path = '/uploads/Rgc57REPpdag.mp4'
    const reversedHex = path.split('').reverse().join('')
      .split('').map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    const chunks = reversedHex.match(/.{1,10}/g).join('|')
    fetchHtml.mockResolvedValue(`<script>const _0x1 = '${chunks}';</script>`)
    const out = await resolveEmbed('https://vidsonic.net/e/Rgc57REPpdag')
    expect(out).toBe('https://vidsonic.net/uploads/Rgc57REPpdag.mp4')
  })
})

describe('vimeos resolver', () => {
  it('submits the pg_challenge form and extracts the playback-guard HLS URL', async () => {
    fetchHtml.mockResolvedValueOnce(`
      <form id="playback" action="/embed-abc.html" method="post">
        <input type="hidden" name="op" value="embed">
        <input type="hidden" name="file_code" value="abc">
        <input type="hidden" name="pg_challenge" value="pg1.token">
        <input type="hidden" name="pg_credential" value="cred">
      </form>`)
    postHtml.mockResolvedValueOnce(`<script>window.xvsPlayback = XVSPlaybackGuard.create({"url":"https://p3.vimeos.zip/hls2/master.m3u8?pg=token","credential":"${'c'.repeat(64)}"});</script>`)
    const out = await resolveEmbedWithMeta('https://vimeos.net/embed-abc.html')
    expect(postHtml).toHaveBeenCalledWith(
      'https://vimeos.net/embed-abc.html',
      expect.stringContaining('pg_challenge=pg1.token'),
      expect.anything(),
      expect.objectContaining({ Referer: 'https://vimeos.net/embed-abc.html' }),
    )
    expect(out.url).toBe('https://p3.vimeos.zip/hls2/master.m3u8?pg=token')
    expect(out.meta.mediaHeaders).toEqual(expect.objectContaining({
      'X-XVS-Playback': 'c'.repeat(64),
      Referer: 'https://vimeos.net/embed-abc.html',
      Origin: 'https://vimeos.net',
    }))
  })
})

describe('streamasia resolver', () => {
  it('unwraps the player iframe src API and validates the HLS body', async () => {
    const apiPath = '/api/tg-stream?bot=248&vid=vid_j8222ao7'
    const player = `/player/?src=${encodeURIComponent(apiPath)}&title=x`
    fetchHtml
      .mockResolvedValueOnce(`<html><iframe src="${player.replace(/&/g, '&amp;')}"></iframe></html>`)
      .mockResolvedValueOnce('#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvariant\n')
    const out = await resolveEmbedWithMeta('https://streamasia.live/e/vid_j8222ao7')
    expect(out.url).toBe('https://streamasia.live/api/tg-stream?bot=248&vid=vid_j8222ao7')
    expect(out.meta.mediaStreamType).toBe('hls')
  })
})

describe('voe application/json decode', () => {
  // Encode a config object through the inverse of the VOE pipeline:
  // JSON → btoa → reverse → shift+3 → btoa → insert junk pairs → rot13
  const encodeVoe = (obj) => {
    const b64_1 = btoa(JSON.stringify(obj))
    const shifted = [...b64_1.split('').reverse().join('')]
      .map(c => String.fromCharCode(c.charCodeAt(0) + 3)).join('')
    let junked = btoa(shifted)
    const junk = ['@$', '^^', '~@', '%?', '*~', '!!', '#&']
    junked = junked.replace(/(.{5})/g, (m, g, i) => g + junk[i % junk.length])
    const rot13 = [...junked].map(c => {
      const x = c.charCodeAt(0)
      if (x >= 65 && x <= 90) return String.fromCharCode((x - 65 + 13) % 26 + 65)
      if (x >= 97 && x <= 122) return String.fromCharCode((x - 97 + 13) % 26 + 97)
      return c
    }).join('')
    return `<script type="application/json">["${rot13}"]</script>`
  }

  it('decodes the new array-format payload', async () => {
    const { extractVoeSourceFromHtml } = await import('./resolver.js')
    const html = encodeVoe({ source: 'https://cdn.x.com/v/master.m3u8?t=abc', file_code: 'xyz' })
    expect(extractVoeSourceFromHtml(html)).toBe('https://cdn.x.com/v/master.m3u8?t=abc')
  })

  it('falls back to direct_access_url when source is missing', async () => {
    const { extractVoeSourceFromHtml } = await import('./resolver.js')
    const html = encodeVoe({ direct_access_url: 'https://cdn.x.com/v/dl.mp4', file_code: 'xyz' })
    expect(extractVoeSourceFromHtml(html)).toBe('https://cdn.x.com/v/dl.mp4')
  })
})

describe('packed-js generic hosts', () => {
  it('extracts sources from streamplay page', async () => {
    fetchHtml.mockResolvedValue('<script>sources:[{file:"https://cdn.x.com/a/master.m3u8"}]</script>')
    const out = await resolveEmbed('https://streamplay.to/embed-abc123.html')
    expect(out).toBe('https://cdn.x.com/a/master.m3u8')
  })

  it('returns DEAD_LINK for 404/dead pages', async () => {
    fetchHtml.mockResolvedValue('<html><title>404 Not Found</title></html>')
    const out = await resolveEmbed('https://powvideo.org/embed-dead.html')
    expect(out).toBe(DEAD_LINK)
  })

  it('uqload: decodes packed jwplayer setup to the m3u8 file', async () => {
    // p.a.c.k.e.r block: 0→'v', 1→'"<m3u8 url>"' decodes to
    // jwplayer(v).setup({sources:[{file:"https://cdn.test/v.m3u8"}]})
    fetchHtml.mockResolvedValue(
      `<script>eval(function(p,a,c,k,e,d){}('jwplayer(0).setup({sources:[{file:1}]})',10,2,'v|"https://cdn.test/v.m3u8"'.split('|'),0,{}))</script>`,
    )
    const out = await resolveEmbed('https://uqload.is/embed-abc123.html')
    expect(out).toBe('https://cdn.test/v.m3u8')
  })
})

describe('generic media URL recognition', () => {
  it('treats .mpd (DASH) URLs as direct media', async () => {
    expect(isResolvable('https://cdn.example.com/manifest.mpd')).toBe(true)
    const out = await resolveEmbed('https://cdn.example.com/m/manifest.mpd?tok=1')
    expect(out).toBe('https://cdn.example.com/m/manifest.mpd?tok=1')
    expect(fetchHtml).not.toHaveBeenCalled()
  })

  it('treats media URLs ending in a #fragment as direct', async () => {
    const out = await resolveEmbed('https://cdn.example.com/v/clip.mp4#t=30')
    expect(out).toBe('https://cdn.example.com/v/clip.mp4#t=30')
    expect(fetchHtml).not.toHaveBeenCalled()
  })

  it('does not treat extension-like path segments as direct', async () => {
    fetchHtml.mockResolvedValue('<html><body>nothing</body></html>')
    const out = await resolveEmbed('https://unknown-cdn.test/v.mp4/seg')
    expect(out).toBe('')
  })
})

describe('generic fallback extraction', () => {
  const PAGE = 'https://unknown-cdn.test/e/abc123'

  it('resolves a plain <video src> mpd to an absolute URL', async () => {
    fetchHtml.mockResolvedValue('<html><body><video src="/media/manifest.mpd"></video></body></html>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('https://unknown-cdn.test/media/manifest.mpd')
  })

  it('resolves a plain <source src> webm', async () => {
    fetchHtml.mockResolvedValue('<html><video><source src="https://cdn2.example.com/v/movie.webm"></video></html>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('https://cdn2.example.com/v/movie.webm')
  })

  it('finds a loose .mpd URL anywhere in the page', async () => {
    fetchHtml.mockResolvedValue('<html><script>var f = "https://cdn2.example.com/dash/index.mpd?x=1";</script></html>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('https://cdn2.example.com/dash/index.mpd?x=1')
  })

  it('does not return the page itself when a source points back to it', async () => {
    fetchHtml.mockResolvedValue(`<html><video><source src="${PAGE}"></video></html>`)
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('')
  })

  it('does not return a self-referencing iframe as a direct stream', async () => {
    fetchHtml.mockResolvedValue(`<html><body><iframe src="${PAGE}"></iframe></body></html>`)
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('')
    expect(fetchHtml).toHaveBeenCalledTimes(1)
  })

  it('ignores iframe embeds on hosts with no resolver', async () => {
    fetchHtml.mockResolvedValue('<html><iframe src="https://other-unknown.test/embed/xyz"></iframe></html>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('')
    expect(fetchHtml).toHaveBeenCalledTimes(1)
  })

  it('follows an iframe to a host with a resolver and resolves it', async () => {
    fetchHtml
      .mockResolvedValueOnce('<html><iframe src="https://streamplay.to/embed-nested1.html"></iframe></html>')
      .mockResolvedValueOnce('<script>sources:[{file:"https://cdn.x.com/nested/master.m3u8"}]</script>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('https://cdn.x.com/nested/master.m3u8')
    expect(fetchHtml).toHaveBeenCalledTimes(2)
  })

  it('drops media URLs that fail the SSRF gate', async () => {
    fetchHtml.mockResolvedValue('<html><video><source src="http://127.0.0.1:8765/v.mp4"></video></html>')
    const out = await resolveEmbed(PAGE)
    expect(out).toBe('')
  })

  it('recognizes an extensionless HLS playlist body as direct media', async () => {
    const playlistUrl = 'https://cdn.example.test/redirector.php?slug=abc'
    fetchHtml.mockResolvedValue('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:10,\nsegment.ts\n')
    const out = await resolveEmbedWithMeta(playlistUrl)
    expect(out.url).toBe(playlistUrl)
    expect(out.meta.mediaStreamType).toBe('hls')
  })

  it('recognizes an extensionless DASH MPD body as direct media', async () => {
    const mpdUrl = 'https://cdn.example.test/manifest.php?id=abc'
    fetchHtml.mockResolvedValue('<?xml version="1.0"?><MPD type="static"><Period></Period></MPD>')
    const out = await resolveEmbedWithMeta(mpdUrl)
    expect(out.url).toBe(mpdUrl)
    expect(out.meta.mediaStreamType).toBe('dash')
  })
})

describe('doodstream resolver', () => {
  it('assembles pass_md5 link with dcplaytoken and ms expiry', async () => {
    const page = `<script>window.dcplaytoken = {"token":"AbCdEf123"};
      $.get('/pass_md5/abc/123', function(data){})</script>`
    fetchHtml
      .mockResolvedValueOnce(page) // embed page
      .mockResolvedValueOnce('https://cdn.dood.test/video/xyz/') // pass_md5 response
    const out = await resolveEmbed('https://dood.re/e/abc123')
    // expiry must be milliseconds (Date.now()), not seconds � Alfa: int(time*1000)
    const m = out.match(/expiry=(\d+)/)
    expect(out).toMatch(/token=AbCdEf123/)
    expect(m).toBeTruthy()
    expect(m[1].length).toBe(13)
    expect(out.startsWith('https://cdn.dood.test/video/xyz/')).toBe(true)
  })

  it('returns X-Amz signed pass_md5 responses as-is', async () => {
    const page = `<script>window.dcplaytoken = {"token":"t1"};
      $.get('/pass_md5/x/y', cb)</script>`
    fetchHtml
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce('https://cdn.dood.test/v.mp4?X-Amz-Signature=abc')
    const out = await resolveEmbed('https://dood.re/e/xyz')
    expect(out).toBe('https://cdn.dood.test/v.mp4?X-Amz-Signature=abc')
  })

  it('marks extensionless pass_md5 URLs as progressive media metadata', async () => {
    const page = `<script>window.dcplaytoken = {"token":"AbCdEf123"};
      $.get('/pass_md5/abc/123', function(data){})</script>`
    fetchHtml
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce('https://cdn.dood.test/video/xyz/')
    const out = await resolveEmbedWithMeta('https://dood.re/e/abc123')
    expect(out.url).toContain('https://cdn.dood.test/video/xyz/')
    expect(out.meta.mediaStreamType).toBe('mp4')
  })
})

describe('vidnest resolver', () => {
  const secret = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2'
  const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const encryptV2 = (obj, nonce) => {
    const key = createHash('sha256').update(`${nonce}|${secret}`, 'utf8').digest()
    const iv = Buffer.alloc(12, 7)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()])
    return b64url(Buffer.concat([iv, body, cipher.getAuthTag()]))
  }

  it('decrypts the promox v2 AES-GCM payload and returns direct HLS', async () => {
    const hls = 'https://cdn.example.test/hls/master.m3u8'
    fetchHtml.mockImplementation(async (url) => {
      if (!url.includes('promox.vidnest.fun/primesrc/movie/324857')) return ''
      const nonce = new URL(url).searchParams.get('_n')
      return JSON.stringify({
        v: 2,
        d: encryptV2({ status: 'success', sources: [{ url: hls, type: 'hls', quality: 'auto' }] }, nonce),
      })
    })
    const out = await resolveEmbedWithMeta('https://vidnest.fun/movie/324857')
    expect(out.url).toBe(hls)
    expect(out.meta.mediaStreamType).toBe('hls')
    expect(out.meta.mediaHeaders?.Referer).toBe('https://vidnest.fun/')
  })

  it('uses tv season/episode in the promox endpoint', async () => {
    fetchHtml.mockImplementation(async (url) => {
      if (!url.includes('promox.vidnest.fun/primesrc/tv/94997/2/5')) return ''
      const nonce = new URL(url).searchParams.get('_n')
      return JSON.stringify({
        v: 2,
        d: encryptV2({ streams: [{ url: 'https://cdn.example.test/ep.mp4', type: 'mp4' }] }, nonce),
      })
    })
    const out = await resolveEmbedWithMeta('https://vidnest.fun/tv/94997/2/5')
    expect(out.url).toBe('https://cdn.example.test/ep.mp4')
    expect(out.meta.mediaStreamType).toBe('mp4')
  })
})
