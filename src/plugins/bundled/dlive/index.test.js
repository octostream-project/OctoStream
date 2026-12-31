// Tests de los helpers internos de resolución DLive y de la cadena dembed
// con red mockeada. No tocan hosts reales.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../utils/httpClient.js', async (importOriginal) => {
  const orig = await importOriginal()
  return {
    ...orig,
    httpGetTextRedirectChecked: vi.fn(),
  }
})

const { httpGetTextRedirectChecked } = await import('../../../utils/httpClient.js')
const {
  resolveDembedChain,
  uniqueResolutionLinks,
  dedupeStreams,
  waitForSharedPromise,
} = await import('./index.js')
const { dliveGetTextRedirectChecked } = await import('./resolvechain.js')

const page = (url, data, finalUrl = url) => ({ data, headers: {}, finalUrl })

beforeEach(() => {
  httpGetTextRedirectChecked.mockReset()
})

describe('resolveDembedChain', () => {
  it('extrae thatframe aunque src vaya antes que id y haya iframes de ads', async () => {
    httpGetTextRedirectChecked.mockImplementation(async (url) => {
      if (url.includes('player.test/stream/')) {
        return page(url, `
          <iframe src="https://ads.example/pop"></iframe>
          <iframe width="100%" src="https://dembed.example/premiumtv/daddy.php?id=61" data-x="1" id="thatframe"></iframe>
        `)
      }
      if (url.includes('dembed.example')) {
        return page(url, `<script>
          const SRC = "https://edge.example/premium61/index.m3u8";
          const EDGE = "https://edge.example";
          const CHANNEL = "premium61";
        </script>`)
      }
      return page(url, '')
    })

    const r = await resolveDembedChain('https://player.test/stream/stream-61.php', null)
    expect(r).toMatchObject({
      url: 'https://edge.example/premium61/index.m3u8',
      edge: 'https://edge.example',
      slug: 'premium61',
      referer: 'https://dembed.example/premiumtv/daddy.php?id=61',
    })
  })

  it('rechaza un thatframe a loopback sin emitir el fetch del embed', async () => {
    httpGetTextRedirectChecked.mockImplementation(async (url) => page(
      url,
      '<iframe id="thatframe" src="http://127.0.0.1:8765/pair"></iframe>',
    ))
    const r = await resolveDembedChain('https://player.test/stream/stream-61.php', null)
    expect(r).toBeNull()
    expect(httpGetTextRedirectChecked).toHaveBeenCalledTimes(1)
  })

  it('resuelve iframes relativos y Referer contra la URL final tras redirect', async () => {
    const calls = []
    httpGetTextRedirectChecked.mockImplementation(async (url, headers) => {
      calls.push({ url, headers })
      if (url === 'https://player.test/stream/stream-61.php') {
        return page(url, '<iframe id="thatframe" src="/embed/61"></iframe>',
          'https://cdn-player.test/final/stream-61.php')
      }
      if (url === 'https://cdn-player.test/embed/61') {
        return page(url, `<script>
          const SRC = "https://edge.example/premium61/index.m3u8";
          const EDGE = "https://edge.example";
          const CHANNEL = "premium61";
        </script>`)
      }
      return page(url, '')
    })

    const r = await resolveDembedChain('https://player.test/stream/stream-61.php', null)
    expect(r).toBeTruthy()
    expect(calls[1].url).toBe('https://cdn-player.test/embed/61')
    expect(calls[1].headers.Referer).toBe('https://cdn-player.test/final/stream-61.php')
  })
})

describe('uniqueResolutionLinks / dedupeStreams', () => {
  it('deduplica watch.php y stream-N.php que apuntan al mismo player', () => {
    const links = uniqueResolutionLinks([
      { label: 'A', url: 'https://x.test/watch.php?id=61' },
      { label: 'A dup', url: 'https://x.test/stream/stream-61.php' },
      { label: 'B', url: 'https://x.test/watch.php?id=62' },
    ])
    expect(links.map((l) => l.label)).toEqual(['A', 'B'])
  })

  it('deduplica streams por URL conservando el primero y completando metadata', () => {
    const first = { url: 'https://cdn.test/a/index.m3u8', title: 'Directo' }
    const dup = { url: 'https://cdn.test/a/index.m3u8#frag', title: 'Alt', quality: '1080p' }
    const other = { url: 'https://cdn.test/b/index.m3u8', title: 'Otro' }
    const out = dedupeStreams([first, dup, other])
    expect(out).toHaveLength(2)
    expect(out[0]).toBe(first)
    expect(out[0].quality).toBe('1080p')
  })
})

describe('pool de red DLive', () => {
  it('no abre más de 12 peticiones simultáneas y rellena huecos al terminar', async () => {
    const resolvers = []
    httpGetTextRedirectChecked.mockImplementation((url) => new Promise((resolve) => {
      resolvers.push(() => resolve(page(url, 'ok')))
    }))
    const pending = Array.from({ length: 13 }, (_, i) =>
      dliveGetTextRedirectChecked(`https://cdn.test/${i}`, {}, null, () => true, 5))

    await vi.waitFor(() => expect(httpGetTextRedirectChecked).toHaveBeenCalledTimes(12))
    expect(resolvers).toHaveLength(12)

    resolvers.shift()()
    await vi.waitFor(() => expect(httpGetTextRedirectChecked).toHaveBeenCalledTimes(13))
    expect(resolvers).toHaveLength(12)
    while (resolvers.length) resolvers.shift()()

    const out = await Promise.all(pending)
    expect(out).toHaveLength(13)
    expect(out.every(r => r.data === 'ok')).toBe(true)
  })
})

describe('waitForSharedPromise', () => {
  function testSignal() {
    const listeners = new Set()
    return {
      aborted: false,
      reason: null,
      addEventListener(type, fn) { if (type === 'abort') listeners.add(fn) },
      removeEventListener(type, fn) { listeners.delete(fn) },
      listenerCount() { return listeners.size },
      abort() {
        this.aborted = true
        this.reason = new Error('aborted')
        for (const fn of [...listeners]) fn()
      },
    }
  }

  it('elimina el listener cuando la promesa compartida resuelve', async () => {
    const signal = testSignal()
    let resolveShared
    const shared = new Promise((resolve) => { resolveShared = resolve })
    const waiting = waitForSharedPromise(shared, signal)
    expect(signal.listenerCount()).toBe(1)
    resolveShared('done')
    await expect(waiting).resolves.toBe('done')
    expect(signal.listenerCount()).toBe(0)
  })

  it('rechaza al abortar y también limpia el listener', async () => {
    const signal = testSignal()
    const waiting = waitForSharedPromise(new Promise(() => {}), signal)
    const assertion = expect(waiting).rejects.toThrow('aborted')
    expect(signal.listenerCount()).toBe(1)
    signal.abort()
    await assertion
    expect(signal.listenerCount()).toBe(0)
  })
})
