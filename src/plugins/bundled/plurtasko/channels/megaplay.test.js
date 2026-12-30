import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock del cliente HTTP: ani.zip devuelve mappings según la query.
vi.mock('../../../../utils/httpClient.js', () => ({
  httpGetJson: vi.fn(async (url) => {
    if (url.includes('kitsu_id=42840')) return { mappings: { anilist_id: 114468, mal_id: 40202 } }
    if (url.includes('mal_id=5114')) return { mappings: { anilist_id: 21, mal_id: 5114 } }
    if (url.includes('kitsu_id=999')) return { mappings: {} }
    return null
  }),
}))

const { megaplayStreams } = await import('./megaplay.js')

describe('megaplayStreams', () => {
  beforeEach(() => vi.clearAllMocks())

  it('resuelve ids kitsu → embeds ani sub/dub', async () => {
    const streams = await megaplayStreams({ id: 'anilist-anime-k42840', episode: 3 })
    expect(streams).toHaveLength(2)
    expect(streams[0].url).toBe('https://megaplay.buzz/stream/ani/114468/3/sub')
    expect(streams[1].url).toBe('https://megaplay.buzz/stream/ani/114468/3/dub')
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0].server).toBe('megaplay')
  })

  it('resuelve legacy mal id → embeds ani via ani.zip', async () => {
    const streams = await megaplayStreams({ id: 'anilist-anime-5114', episode: 1 })
    expect(streams[0].url).toBe('https://megaplay.buzz/stream/ani/21/1/sub')
  })

  it('cae al endpoint /mal/ si ani.zip no trae anilist_id', async () => {
    const streams = await megaplayStreams({ id: 'jikan-anime-9999', episode: 5 })
    expect(streams[0].url).toBe('https://megaplay.buzz/stream/mal/9999/5/sub')
  })

  it('episodio ausente → ep 1 (películas)', async () => {
    const streams = await megaplayStreams({ id: 'anilist-anime-5114' })
    expect(streams[0].url).toContain('/1/sub')
  })

  it('convierte temporada/episodio TMDB a episodio absoluto sin contar especiales', async () => {
    const streams = await megaplayStreams({
      id: 'anilist-anime-5114',
      season: 2,
      episode: 1,
      seasonsList: [
        { seasonNumber: 0, episodeCount: 4 },
        { seasonNumber: 1, episodeCount: 25 },
      ],
    })
    expect(streams[0].url).toBe('https://megaplay.buzz/stream/ani/21/26/sub')
  })

  it('ids ajenos devuelven vacío', async () => {
    expect(await megaplayStreams({ id: 'tmdb-movie-550' })).toEqual([])
    expect(await megaplayStreams({ id: 'jkanime:anime:naruto' })).toEqual([])
    expect(await megaplayStreams({ id: null })).toEqual([])
  })

  it('kitsu sin mappings → vacío', async () => {
    expect(await megaplayStreams({ id: 'anilist-anime-k999', episode: 1 })).toEqual([])
  })
})
