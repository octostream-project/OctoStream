import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../utils/httpClient.js', () => ({
  httpGetJson: vi.fn(),
  httpGetText: vi.fn(),
}))

import { httpGetJson, httpGetText } from '../../../../utils/httpClient.js'
import { vidriftStreams } from './vidrift.js'

const MASTER_ENGLISH = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Original",LANGUAGE="en",URI="eng.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="aud"
video.m3u8
`

describe('vidriftStreams language handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    httpGetJson.mockImplementation(async (url) => {
      if (url.includes('/api/boot/')) {
        return {
          meta: {
            bigbangUrl: 'https://cdn.example/bigbang/master.m3u8',
            playbackToken: 'token',
            orionStreams: [
              { url: 'https://cdn.example/orion/lat.m3u8', name: 'Latin American Spanish', provider: 'orion', type: 'hls' },
            ],
          },
        }
      }
      return { streams: [] }
    })
    httpGetText.mockResolvedValue(MASTER_ENGLISH)
  })

  it('conserva el audio original etiquetado como Eng aunque exista un dub español', async () => {
    const streams = await vidriftStreams({ tmdbId: 1434, mediaType: 'tv', season: 1, episode: 1 })

    const bigbang = streams.find(s => s.url.includes('bigbang'))
    const orion = streams.find(s => s.url.includes('orion'))
    expect(bigbang).toBeTruthy()
    expect(bigbang.lang).toBe('Eng')
    expect(bigbang.quality).toBe('1080p')
    expect(bigbang.server).toBe('BigBang')
    expect(orion?.lang).toBe('LAT')
    expect(orion?.server).toBe('Orion')
    expect(streams).toHaveLength(2)
    expect(streams[0].lang).toBe('LAT')
  })
})
