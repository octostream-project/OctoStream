import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  decodePlaybackUrl,
  directTypeForServer,
  mediaTypeFromUrl,
  isDefinitelyNonMediaUrl,
  dedupeDirectStreams,
  rewritePlayerHost,
  refererForServerUrl,
  resolveVariantGroup,
  mapLimit,
  sniffMediaType,
  streamxhdFactory,
} from './index.js'

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')

// Réplica del formato liveN.php: caracteres desordenados, cada uno como
// base64 del código decimal desplazado por la suma de hvKsF()+Txkth().
function packedHtml(varName, text) {
  const keyA = 52802
  const keyB = 780370
  const key = keyA + keyB
  const rows = [...text].map((ch, i) => [i, b64(String(ch.charCodeAt(0) + key))]).reverse()
  return `
    <script>
      var ${varName}="",JG=[],_s="noise";
      JG=${JSON.stringify(rows)};
      var k=hvKsF()+Txkth();
      JG.forEach(e=>${varName}+=String.fromCharCode(parseInt(atob(e[1]).replace(/\\D/g,''))-k))
      function hvKsF(){return ${keyA};}
      function Txkth(){return ${keyB};}
    </script>`
}

describe('decodePlaybackUrl', () => {
  it('decodifica el formato legacy playbackURL sin evaluar HTML', () => {
    const url = 'https://cdn.example.com/live/master.m3u8?token=abc'
    expect(decodePlaybackUrl(packedHtml('playbackURL', url))).toBe(url)
  })

  it('decodifica cdnpeerPayload JSON y extrae cfg.src', () => {
    const url = 'https://cdn.example.com/live/master.m3u8?token=def'
    const payload = JSON.stringify({ src: url, plugins: { swarmcloud: true } })
    expect(decodePlaybackUrl(packedHtml('cdnpeerPayload', payload))).toBe(url)
  })

  it('devuelve null si el formato cambia o no contiene una URL http', () => {
    expect(decodePlaybackUrl('<html>sin player</html>')).toBeNull()
    expect(decodePlaybackUrl(packedHtml('playbackURL', 'notaurl'))).toBeNull()
    expect(decodePlaybackUrl(packedHtml('cdnpeerPayload', '{"src":"javascript:bad"}'))).toBeNull()
    expect(decodePlaybackUrl(packedHtml('playbackURL', 'https://cdn.example.com/x.m3u8').replace(/JG=\[\[[^\]]+/, 'JG=[[0,"!!!"'))).toBeNull()
  })
})

describe('clasificación de directos', () => {
  it('reconoce HLS, DASH y progresivos por extensión', () => {
    expect(mediaTypeFromUrl('https://cdn.example.com/a/master.m3u8?token=x')).toBe('hls')
    expect(mediaTypeFromUrl('https://cdn.example.com/a/manifest.mpd?token=x')).toBe('dash')
    expect(mediaTypeFromUrl('https://cdn.example.com/a/video.mp4?token=x')).toBe('mp4')
    expect(mediaTypeFromUrl('https://cdn.example.com/a/video.webm')).toBe('mp4')
  })

  it('no deja que un parámetro ajeno reclasifique el path real', () => {
    expect(mediaTypeFromUrl('https://cdn.example.com/a/manifest.mpd?next=video.mp4')).toBe('dash')
    expect(mediaTypeFromUrl('https://cdn.example.com/a/video.mp4?next=manifest.m3u8')).toBe('mp4')
    expect(mediaTypeFromUrl('https://cdn.example.com/edge/playlist?next=video.mp4')).toBeNull()
    expect(mediaTypeFromUrl('https://cdn.example.com/edge/playlist?file=master.m3u8')).toBeNull()
  })

  it('reconoce tipos directos razonables del feed sin tratarlos como embed', () => {
    expect(directTypeForServer('https://cdn.example.com/x', 'hls')).toBe('hls')
    expect(directTypeForServer('https://cdn.example.com/x', 'dash')).toBe('dash')
    expect(directTypeForServer('https://cdn.example.com/x', 'mp4')).toBe('mp4')
    expect(directTypeForServer('https://cdn.example.com/x', 'application/dash+xml')).toBe('dash')
    expect(directTypeForServer('https://cdn.example.com/x', 'application/x-mpegURL')).toBe('hls')
    expect(directTypeForServer('https://cdn.example.com/x/manifest.mpd', 'iframe')).toBe('dash')
    expect(directTypeForServer('https://cdn.example.com/x/manifest.mpd', 'hls')).toBe('dash')
    expect(directTypeForServer('https://cdn.example.com/edge', 'direct')).toBe('unknown')
    expect(directTypeForServer('https://streamxhd1.com/live1.php?stream=x', 'iframe')).toBeNull()
  })

  it('marca rutas claramente estáticas o de tracking como no-media', () => {
    expect(isDefinitelyNonMediaUrl('https://cdn.example.com/pixel.gif')).toBe(true)
    expect(isDefinitelyNonMediaUrl('https://cdn.example.com/analytics/beacon')).toBe(true)
    expect(isDefinitelyNonMediaUrl('https://cdn.example.com/app.js')).toBe(true)
    expect(isDefinitelyNonMediaUrl('https://cdn.example.com/edge/playlist')).toBe(false)
  })
})

describe('sniffMediaType', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('detecta HLS extensionless por #EXTM3U', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('#EXTM3U\n#EXT-X-VERSION:3\n', {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    })))
    await expect(sniffMediaType('https://cdn.example.com/edge/playlist', {})).resolves.toBe('hls')
  })

  it('detecta DASH/MP4 extensionless y no los etiqueta HLS', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<?xml version="1.0"?><MPD type="static"></MPD>', { status: 200 })))
    await expect(sniffMediaType('https://cdn.example.com/edge/manifest', {})).resolves.toBe('dash')

    const ftyp = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(ftyp, { status: 200 })))
    await expect(sniffMediaType('https://cdn.example.com/edge/video', {})).resolves.toBe('mp4')
  })

  it('no promueve HTML/tracking aunque el servidor mienta el content-type', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><script>track()</script>', {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    })))
    await expect(sniffMediaType('https://cdn.example.com/edge/fake', {})).resolves.toBeNull()
  })
})

describe('resolveVariantGroup', () => {
  it('no descarga live2 cuando live1 ya descifra un directo válido', async () => {
    const calls = []
    const out = await resolveVariantGroup([
      { url: 'https://streamxhd1.com/live1.php?stream=x' },
      { url: 'https://streamxhd1.com/live2.php?stream=x' },
    ], null, async (url) => {
      calls.push(url)
      return { url: 'https://cdn.example.com/x.m3u8?token=1', type: 'hls' }
    })
    expect(calls).toEqual(['https://streamxhd1.com/live1.php?stream=x'])
    expect(out).toHaveLength(2)
    expect(out[0].direct.type).toBe('hls')
    expect(out[1]).toMatchObject({ url: 'https://streamxhd1.com/live2.php?stream=x', direct: null })
  })

  it('prueba la segunda variante si la primera falla y conserva ambas si ninguna descifra', async () => {
    const calls = []
    const variants = [
      { url: 'live1' },
      { url: 'live2' },
    ]
    const fallback = await resolveVariantGroup(variants, null, async (url) => {
      calls.push(url)
      return null
    })
    expect(calls).toEqual(['live1', 'live2'])
    expect(fallback.map(x => x.url)).toEqual(['live1', 'live2'])
    expect(fallback.every(x => x.direct === null)).toBe(true)
  })
})

describe('dedupeDirectStreams', () => {
  it('deduplica solo URLs directas exactas y conserva tokens distintos', () => {
    const streams = [
      { url: 'https://cdn.example.com/a/master.m3u8?token=1', streamType: 'hls' },
      { url: 'https://cdn.example.com/a/master.m3u8?token=1', streamType: 'hls' },
      { url: 'https://cdn.example.com/a/master.m3u8?token=2', streamType: 'hls' },
      { url: 'https://cdn.example.com/a/master.m3u8?TOKEN=2', streamType: 'hls' },
      { url: 'https://cdn.example.com/a/manifest.mpd?token=1', streamType: 'dash' },
      { url: 'https://cdn.example.com/a/manifest.mpd?token=1', streamType: 'dash' },
      { url: 'https://embed.example.com/x', streamType: 'embed' },
      { url: 'https://embed.example.com/x', streamType: 'embed' },
    ]
    const out = dedupeDirectStreams(streams)
    expect(out.filter(s => s.streamType === 'hls')).toHaveLength(3)
    expect(out.filter(s => s.streamType === 'dash')).toHaveLength(1)
    expect(out.filter(s => s.streamType === 'embed')).toHaveLength(2)
    expect(out.map(s => s.url)).toContain('https://cdn.example.com/a/master.m3u8?token=2')
  })
})

describe('refererForServerUrl', () => {
  it('usa el mirror padre para iframes/CDNs de terceros y el propio origen en liveN oficial', () => {
    expect(refererForServerUrl('https://embed.example.com/player.php?id=1', 'https://streamxhd.click'))
      .toBe('https://streamxhd.click/')
    expect(refererForServerUrl('https://cdn-example.net/video.mp4', 'https://streamxhd.st'))
      .toBe('https://streamxhd.st/')
    expect(refererForServerUrl('https://streamxhd.st/live1.php?stream=x', 'https://streamxhd.click'))
      .toBe('https://streamxhd.st/')
  })
})

describe('rewritePlayerHost', () => {
  it('reescribe cualquier mirror oficial de liveN.php al mirror activo', () => {
    expect(rewritePlayerHost('https://streamxhd1.com/live1.php?stream=x', 'https://streamxhd.click'))
      .toBe('https://streamxhd.click/live1.php?stream=x')
    expect(rewritePlayerHost('https://streamxhd.click/live2.php?stream=x', 'https://streamxhd.st'))
      .toBe('https://streamxhd.st/live2.php?stream=x')
    expect(rewritePlayerHost('https://streamxhd.st/live7.php?stream=x', 'https://streamxhd1.com'))
      .toBe('https://streamxhd1.com/live7.php?stream=x')
  })

  it('no reescribe hosts externos ni rutas que no sean liveN.php', () => {
    expect(rewritePlayerHost('https://embed.example.com/live1.php?stream=x', 'https://streamxhd.st'))
      .toBe('https://embed.example.com/live1.php?stream=x')
    expect(rewritePlayerHost('https://streamxhd.click/eventos.json', 'https://streamxhd.st'))
      .toBe('https://streamxhd.click/eventos.json')
  })
})

describe('mapLimit', () => {
  it('mantiene la concurrencia por debajo del cap', async () => {
    let active = 0
    let maxActive = 0
    const out = await mapLimit(Array.from({ length: 15 }, (_, i) => i), 6, async (n) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 3))
      active--
      return n * 2
    })
    expect(maxActive).toBeLessThanOrEqual(6)
    expect(out).toHaveLength(15)
    expect(out[14]).toBe(28)
  })
})

describe('getStreams integración ligera', () => {
  it('no pide live2 si live1 descifra, emite fallback embed y respeta directos DASH', async () => {
    const hls = 'https://cdn.example.com/live/master.m3u8?token=live1'
    const requested = []
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      requested.push(u)
      if (u.includes('/eventos.json')) {
        const feed = {
          sports: [{
            id: 'football', name: 'Football', leagues: [{
              name: 'La Liga', events: [{
                title: 'A vs B', league: 'La Liga', time: '2099-01-01T20:00:00Z', status: 'live',
                servers: [
                  { name: 'Main', url: '/live1.php?stream=x', type: 'iframe', active: true },
                  { name: 'Dash', url: 'https://cdn.example.com/dash/manifest.mpd?token=dash', type: 'embed', active: true },
                  { name: 'External', url: 'https://embed.example.com/player.php?id=9', type: 'iframe', active: true },
                  { name: 'Edge', url: 'https://cdn.example.com/edge/playlist', type: 'direct', active: true },
                ],
              }],
            }],
          }],
        }
        return new Response(JSON.stringify(feed), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (u.includes('/live1.php')) return new Response(packedHtml('cdnpeerPayload', JSON.stringify({ src: hls })), { status: 200 })
      if (u === 'https://cdn.example.com/edge/playlist') return new Response('#EXTM3U\n#EXT-X-VERSION:3\n', { status: 200 })
      if (u.includes('/live2.php')) throw new Error('live2 no debía descargarse')
      throw new Error(`fetch inesperado: ${u}`)
    }))
    try {
      const plugin = streamxhdFactory()
      const streams = await plugin.getStreams({ id: 'sxhd:football:la-liga:a-vs-b' })
      expect(requested.some(u => u.includes('/live2.php'))).toBe(false)
      expect(streams[0]).toMatchObject({ url: hls, streamType: 'hls', referer: 'https://streamxhd1.com/' })
      expect(streams.some(s => s.streamType === 'embed' && s.url.includes('/live2.php'))).toBe(true)
      const dash = streams.find(s => s.streamType === 'dash')
      expect(dash).toMatchObject({
        url: 'https://cdn.example.com/dash/manifest.mpd?token=dash',
        referer: 'https://streamxhd1.com/',
      })
      const edge = streams.find(s => s.url === 'https://cdn.example.com/edge/playlist')
      expect(edge).toMatchObject({ streamType: 'hls', referer: 'https://streamxhd1.com/' })
      const external = streams.find(s => s.url === 'https://embed.example.com/player.php?id=9')
      expect(external).toMatchObject({ streamType: 'embed', referer: 'https://streamxhd1.com/' })
      expect(requested.some(u => u.includes('embed.example.com/player.php'))).toBe(false)

      // Un redirect del player oficial hacia loopback/LAN se bloquea por hop:
      // el evento conserva sus embeds fallback en vez de emitir un directo.
      vi.stubGlobal('fetch', vi.fn(async (url) => {
        const u = String(url)
        if (u.includes('/live1.php') || u.includes('/live2.php')) {
          return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8765/evil' } })
        }
        throw new Error(`fetch inesperado tras redirect: ${u}`)
      }))
      const redirected = await plugin.getStreams({ id: 'sxhd:football:la-liga:a-vs-b' })
      expect(redirected.some(s => s.streamType === 'hls' && s.url === hls)).toBe(false)
      expect(redirected.some(s => s.streamType === 'embed' && s.url.includes('/live1.php'))).toBe(true)
      expect(redirected.some(s => s.streamType === 'embed' && s.url.includes('/live2.php'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
