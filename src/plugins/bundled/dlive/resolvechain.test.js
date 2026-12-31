// Tests del port del resolver Lunatic16 — extractores puros con fixtures
// artesanales. La cadena de red no se testa aquí (depende de hosts vivos).

import { describe, it, expect } from 'vitest'
import {
  extractEmbedUrl,
  extractIframeSrcById,
  extractInnerFrameUrl,
  decryptEconfig,
  extractPlayableFromHtml,
  htmlMayContainPlayable,
  channelIdFromUrl,
  playerPageUrl,
} from './resolvechain.js'

describe('extractEmbedUrl', () => {
  it('extrae iframe thatframe', () => {
    const html = '<html><body><iframe id="thatframe" src="https://waterera.net/e/abc123"></iframe></body></html>'
    expect(extractEmbedUrl(html)).toBe('https://waterera.net/e/abc123')
  })
  it('thatframe con atributos en orden inverso', () => {
    const html = '<iframe src="https://x.net/e/1" id="thatframe" width="100%">'
    expect(extractEmbedUrl(html)).toBe('https://x.net/e/1')
  })
  it('cae al último iframe clase video si no hay thatframe', () => {
    const html = '<iframe class="video-player" src="https://a.net/1"></iframe><iframe class="video" src="https://b.net/2"></iframe>'
    expect(extractEmbedUrl(html)).toBe('https://b.net/2')
  })
  it('thatframe con atributos intermedios y comillas simples', () => {
    const html = `<iframe width="100%" src='https://x.net/e/2?a=1&amp;b=2' data-x="1" id="thatframe" height="100%"></iframe>`
    expect(extractIframeSrcById(html, 'thatframe')).toBe('https://x.net/e/2?a=1&b=2')
    expect(extractEmbedUrl(html)).toBe('https://x.net/e/2?a=1&b=2')
  })
  it('no confunde un iframe de ads con thatframe', () => {
    const html = '<iframe src="https://ads.net/pop"></iframe><iframe width="1" id="thatframe" data-y="2" src="https://player.net/e/9"></iframe>'
    expect(extractIframeSrcById(html, 'thatframe')).toBe('https://player.net/e/9')
  })
  it('null sin iframes', () => {
    expect(extractEmbedUrl('<div>no frames</div>')).toBeNull()
  })
})

describe('extractInnerFrameUrl', () => {
  it('extrae primer iframe absoluto', () => {
    expect(extractInnerFrameUrl('<iframe src="https://cdn.net/embed/x"></iframe>', 'https://a.net/'))
      .toBe('https://cdn.net/embed/x')
  })
  it('resuelve relativos contra base', () => {
    expect(extractInnerFrameUrl('<iframe src="/e/x1"></iframe>', 'https://a.net/p/page'))
      .toBe('https://a.net/e/x1')
  })
  it('rechaza expresiones JS y esquemas raros', () => {
    expect(extractInnerFrameUrl('<iframe src="javascript:alert(1)">', 'https://a.net/')).toBeNull()
    expect(extractInnerFrameUrl('<iframe src="\'+window.x+\'">', 'https://a.net/')).toBeNull()
  })
})

describe('decryptEconfig', () => {
  // Fixture generada por inversión del algoritmo y verificada round-trip
  const FIXTURE = 'VFhaWGhWelZyV2xobmRXSlVUakZQUkRsc1VGUkZNMDE2VlRKUFJHc3lUVVJCWlhsWEtlbVJJU214WlZ6Rm1aRmhLYzBscWIybGhTRkl3WTBoTk5reDVPV3BhYVV4WERTbmROYmtGcFQyMWFhR0pJVG14TVEwcG1ZMGRHYTBscWIybEpiakE5UnpSWDFXbGhvYUdKWVFuTmFVelZxWWpJd2RtSkhiREphVXpsb1dXMU5lRTFx'
  it('descifra config tiestep', () => {
    const cfg = decryptEconfig(FIXTURE)
    expect(cfg).toBeTruthy()
    expect(cfg.stream_url).toBe('https://cdn.example.com/live/abc123/index.m3u8?e=1735689600')
  })
  it('null con basura', () => {
    expect(decryptEconfig('')).toBeNull()
    expect(decryptEconfig('aaaa')).toBeNull()
    expect(decryptEconfig(null)).toBeNull()
  })
})

describe('extractPlayableFromHtml — familias sync', () => {
  it('tiestep: window._econfig', async () => {
    const FIXTURE = 'VFhaWGhWelZyV2xobmRXSlVUakZQUkRsc1VGUkZNMDE2VlRKUFJHc3lUVVJCWlhsWEtlbVJJU214WlZ6Rm1aRmhLYzBscWIybGhTRkl3WTBoTk5reDVPV3BhYVV4WERTbmROYmtGcFQyMWFhR0pJVG14TVEwcG1ZMGRHYTBscWIybEpiakE5UnpSWDFXbGhvYUdKWVFuTmFVelZxWWpJd2RtSkhiREphVXpsb1dXMU5lRTFx'
    const html = `<script>window._econfig = '${FIXTURE}';</script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('tiestep')
    expect(r?.url).toContain('.m3u8')
  })

  it('epiembeds: array XOR _grNN', async () => {
    const plain = 'var url = "https://cdn.x.net/premium1/index.m3u8?token=abc";'
    const xor = 42, sub = 7
    const nums = [...plain].map((c) => ((c.charCodeAt(0) + sub) & 255) ^ xor).join(',')
    const html = `<script>var _gr1=[${nums}],_mz1=${xor},_mz2=${sub};</script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('epiembeds')
    expect(r?.url).toBe('https://cdn.x.net/premium1/index.m3u8?token=abc')
  })

  it('livelive24: source webm en claro', async () => {
    const html = '<video><source src="https://hub.x.net/tok/cod/61/webm/" type="video/webm"></video>'
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('livelive24')
    expect(r?.mime).toBe('video/webm')
  })

  it('wideiptv: streamUrl escapada', async () => {
    const html = '<script>streamUrl: "https:\\/\\/cdn.y.net\\/live\\/ch1\\/index.m3u8?token=zz"</script>'
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('wideiptv')
    expect(r?.url).toBe('https://cdn.y.net/live/ch1/index.m3u8?token=zz')
  })

  it('daddy3: atob directo', async () => {
    const url = 'https://secure.z.net/three/secure/0123456789abcdef0123456789abcdef/61/premium1/index.m3u8'
    const html = `<script>var x = atob('${btoa(url)}');</script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('daddy3')
    expect(r?.url).toBe(url)
  })

  it('cdnlivetv: chunks base64 concatenados', async () => {
    const url = 'https://cdn.live.tv/hls/ch9/index.m3u8?token=tt'
    // dos chunks: la concatenación de sus decodes da la url
    const half = Math.ceil(url.length / 2)
    const c1 = btoa(url.slice(0, half)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const c2 = btoa(url.slice(half)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const html = `<script>
      function _d(s){return atob(s)}
      var _a='${c1}';var _b='${c2}';
      var _u=_d(_a)+_d(_b);
      var _p2pMode=0;
    </script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('cdnlivetv')
    expect(r?.url).toBe(url)
  })

  it('igniteandship: player.load con array + span', async () => {
    const base = 'https://ign.x.net/live/'
    const rest = 'ch5/index.m3u8'
    const chars = [...base].map((c) => `"${c}"`).join(',')
    const html = `<script>
      player.load({source: getSrc()});
      function getSrc() {
        var s = document.getElementById("tail").textContent;
        return([${chars}].join('')+s);
      }
    </script><span id="tail">${rest}</span>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('ignite')
    expect(r?.url).toBe(base + rest)
  })

  it('dembed: terna SRC/EDGE/CHANNEL del mismo host', async () => {
    const html = `<script>
      const SRC = "https://edge.x.top/premium61/index.m3u8";
      const EDGE = "https://edge.x.top";
      const CHANNEL = "premium61";
    </script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('dembed')
    expect(r?.slug).toBe('premium61')
  })

  it('dembed: rechaza si SRC y EDGE son hosts distintos', async () => {
    const html = `<script>
      const SRC = "https://otro.net/premium61/index.m3u8";
      const EDGE = "https://edge.x.top";
      const CHANNEL = "premium61";
    </script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).not.toBe('dembed')
  })

  it('hub: ENCRYPTED_CONFIG AES-CBC', async () => {
    // cifra un config con WebCrypto para verificar el descifrado end-to-end
    const config = JSON.stringify({
      baseUrl: 'https://hub.x.net', streamId: '61',
      initialToken: 'tok', initialCode: 'cod',
    })
    const key = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const ck = await globalThis.crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['encrypt'])
    const cipher = await globalThis.crypto.subtle.encrypt({ name: 'AES-CBC', iv }, ck, new TextEncoder().encode(config))
    const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
    const html = `<script>const ENCRYPTED_CONFIG = {
      cipher: '${b64(cipher)}',
      key: '${b64(key)}',
      iv: '${b64(iv)}'
    };</script>`
    const r = await extractPlayableFromHtml(html, 'https://x.net/', null)
    expect(r?.family).toBe('hub')
    expect(r?.url).toBe('https://hub.x.net/tok/cod/61/webm/')
    expect(r?.mime).toBe('video/webm')
  })
})

describe('htmlMayContainPlayable', () => {
  it('detecta marcadores de familia', () => {
    expect(htmlMayContainPlayable('window._econfig = "x"')).toBe(true)
    expect(htmlMayContainPlayable('ENCRYPTED_CONFIG')).toBe(true)
    expect(htmlMayContainPlayable('PP = "abc"')).toBe(true)
    expect(htmlMayContainPlayable('<html>sin nada</html>')).toBe(false)
  })
})

describe('channelIdFromUrl / playerPageUrl', () => {
  it('extrae id de stream-N.php', () => {
    expect(channelIdFromUrl('https://thedaddy.li/stream/stream-61.php')).toBe(61)
  })
  it('extrae id de watch.php?id=N', () => {
    expect(channelIdFromUrl('https://thedaddy.li/watch.php?id=123')).toBe(123)
  })
  it('acepta ids hex de watchlivelive', () => {
    expect(channelIdFromUrl('https://thedaddy.li/watchlivelive.php?id=abc123def')).toBe('abc123def')
  })
  it('playerPageUrl construye la ruta', () => {
    expect(playerPageUrl('https://thedaddy.li', 'cast', 61)).toBe('https://thedaddy.li/cast/stream-61.php')
  })
})

// ─── Integración de la cadena con red mockeada ──────────────────────────────

import { vi } from 'vitest'

vi.mock('../../../utils/httpClient.js', async (importOriginal) => {
  const orig = await importOriginal()
  return {
    ...orig,
    httpGetTextRedirectChecked: vi.fn(),
  }
})

const { httpGetTextRedirectChecked } = await import('../../../utils/httpClient.js')
const { resolveChannelStream } = await import('./resolvechain.js')
const mockPage = (url, data) => ({ data, headers: {}, finalUrl: url })

describe('resolveChannelStream — cadena cast completa (mock)', () => {
  it('cast → waterera iframe → window._econfig → HLS directo', async () => {
    const ECONFIG = 'VFhaWGhWelZyV2xobmRXSlVUakZQUkRsc1VGUkZNMDE2VlRKUFJHc3lUVVJCWlhsWEtlbVJJU214WlZ6Rm1aRmhLYzBscWIybGhTRkl3WTBoTk5reDVPV3BhYVV4WERTbmROYmtGcFQyMWFhR0pJVG14TVEwcG1ZMGRHYTBscWIybEpiakE5UnpSWDFXbGhvYUdKWVFuTmFVelZxWWpJd2RtSkhiREphVXpsb1dXMU5lRTFx'
    httpGetTextRedirectChecked.mockImplementation(async (url) => {
      if (url.includes('/cast/stream-61.php')) {
        return mockPage(url, '<html><iframe id="thatframe" src="https://waterera.net/e/abc"></iframe></html>')
      }
      if (url.includes('waterera.net')) {
        return mockPage(url, `<html><script>window._econfig = '${ECONFIG}';</script></html>`)
      }
      // las demás rutas: páginas sin iframe extraíble
      return mockPage(url, '<html>adware</html>')
    })
    const r = await resolveChannelStream('https://thedaddy.li', 61, null)
    expect(r).toBeTruthy()
    expect(r.family).toBe('tiestep')
    expect(r.url).toContain('.m3u8')
    expect(r.referer).toContain('waterera.net')
  })

  it('devuelve null cuando ninguna ruta produce playable', async () => {
    httpGetTextRedirectChecked.mockImplementation(async (url) => mockPage(url, '<html>solo anuncios</html>'))
    const r = await resolveChannelStream('https://thedaddy.li', 61, null)
    expect(r).toBeNull()
  })

  it('dembed queda como fallback si no hay familia viva', async () => {
    httpGetTextRedirectChecked.mockImplementation(async (url) => {
      if (url.includes('/stream/stream-61.php')) {
        return mockPage(url, '<html><iframe id="thatframe" src="https://dembed.st/premiumtv/daddy.php?id=61"></iframe></html>')
      }
      if (url.includes('dembed.st')) {
        return mockPage(url, `<script>
          const SRC = "https://dembed.st/premium61/index.m3u8";
          const EDGE = "https://dembed.st";
          const CHANNEL = "premium61";
        </script>`)
      }
      return mockPage(url, '<html>nada</html>')
    })
    const r = await resolveChannelStream('https://thedaddy.li', 61, null)
    expect(r?.family).toBe('dembed')
  })

  it('iframe anidado intermedio se sigue hasta el playable', async () => {
    const ECONFIG = 'VFhaWGhWelZyV2xobmRXSlVUakZQUkRsc1VGUkZNMDE2VlRKUFJHc3lUVVJCWlhsWEtlbVJJU214WlZ6Rm1aRmhLYzBscWIybGhTRkl3WTBoTk5reDVPV3BhYVV4WERTbmROYmtGcFQyMWFhR0pJVG14TVEwcG1ZMGRHYTBscWIybEpiakE5UnpSWDFXbGhvYUdKWVFuTmFVelZxWWpJd2RtSkhiREphVXpsb1dXMU5lRTFx'
    httpGetTextRedirectChecked.mockImplementation(async (url) => {
      if (url.includes('/cast/stream-61.php')) {
        return mockPage(url, '<iframe id="thatframe" src="https://waterera.net/e/abc">')
      }
      if (url.includes('waterera.net')) {
        return mockPage(url, '<html><iframe src="https://tossequip.net/embed/deep"></iframe></html>')
      }
      if (url.includes('tossequip.net')) {
        return mockPage(url, `<script>window._econfig = '${ECONFIG}';</script>`)
      }
      return mockPage(url, '<html>x</html>')
    })
    const r = await resolveChannelStream('https://thedaddy.li', 61, null)
    expect(r?.family).toBe('tiestep')
    expect(r?.referer).toContain('tossequip.net')
  })
})
