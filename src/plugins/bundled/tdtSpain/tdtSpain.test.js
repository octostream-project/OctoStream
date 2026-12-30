import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

const localStorageMock = {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
}
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, configurable: true })

vi.mock('./http.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchJson: vi.fn(),
    fetchText: vi.fn(),
  }
})

import { unproxied, RTVE_HLS_FALLBACK } from './constants.js'
import { getRtveHls, getU7d } from './data.js'
import { fetchU7dDay } from './search.js'
import { fetchJson, fetchText } from './http.js'

const oldWindow = globalThis.window

beforeEach(() => {
  vi.clearAllMocks()
  localStorageMock.getItem.mockReturnValue(null)
  globalThis.window = {
    octostream: { proxyUrl: 'http://127.0.0.1:8765/proxy?token=sesion' },
  }
})

afterAll(() => {
  if (oldWindow === undefined) delete globalThis.window
  else globalThis.window = oldWindow
})

describe('tdtSpain unproxied', () => {
  it('solo desenvuelve URLs del proxy local de la sesión', () => {
    const inner = 'https://cdn.example.com/live.m3u8?token=abc'
    const wrapped = `http://127.0.0.1:8765/proxy?token=otro&url=${encodeURIComponent(inner)}`
    expect(unproxied(wrapped)).toBe(inner)

    const foreign = `https://evil.example/proxy?url=${encodeURIComponent(inner)}`
    expect(unproxied(foreign)).toBe(foreign)
  })

  it('no desenvuelve objetivos LAN/loopback aunque vengan dentro del proxy propio', () => {
    const lan = 'http://192.168.1.20/admin.m3u8'
    const wrapped = `http://127.0.0.1:8765/proxy?url=${encodeURIComponent(lan)}`
    expect(unproxied(wrapped)).toBe(wrapped)
  })
})

describe('tdtSpain data cache', () => {
  it('una URL no RTVE cierra el EXTINF y no contamina el canal anterior', async () => {
    fetchText.mockResolvedValue([
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="La1.TV" tvg-name="La 1",La 1',
      'https://cdn.example.com/not-rtve.m3u8',
      'https://ztnr.rtve.es/no-debe-heredarse.m3u8',
    ].join('\n'))

    const result = await getRtveHls({})

    expect(result['La1.TV']).toBe(RTVE_HLS_FALLBACK['La1.TV'])
    expect(Object.values(result)).not.toContain('https://ztnr.rtve.es/no-debe-heredarse.m3u8')
  })

  it('comparte la carga RTVE en curso entre llamadas concurrentes', async () => {
    let release
    fetchText.mockImplementation(() => new Promise(resolve => { release = resolve }))
    const cache = {}
    const first = getRtveHls(cache)
    const second = getRtveHls(cache)
    expect(fetchText).toHaveBeenCalledTimes(1)
    release('#EXTM3U\n')
    await expect(first).resolves.toBe(await second)
  })

  it('conserva U7D stale ante un fallo transitorio de red', async () => {
    const stale = { U7dConf: { channel: { idchannel: 'Canal' } } }
    fetchJson.mockRejectedValue(new Error('network down'))
    const cache = { u7d: stale, u7dTs: 0 }

    const result = await getU7d(cache)

    expect(result.u7d).toBe(stale)
    expect(cache.u7d).toBe(stale)
  })

  it('acepta entry como objeto suelto en el feed U7D', async () => {
    fetchJson.mockResolvedValue({
      entry: {
        listings: [{
          'mediasetlisting$epgTitle': 'Programa',
          startTime: 1000,
          endTime: 2000,
          program: { guid: 'g1', 'mediasetprogram$hasVod': true },
        }],
      },
    })

    const listings = await fetchU7dDay(`test-${Date.now()}`, 0)

    expect(listings).toHaveLength(1)
    expect(listings[0]).toMatchObject({ title: 'Programa', guid: 'g1', hasVod: true })
  })
})
