// Sonda en vivo — requiere red: $env:LIVE='1'; npx vitest run .../elitetorrent.live.test.js
import { describe, it, expect } from 'vitest'
import { elitetorrent } from './elitetorrent.js'

const RUN = process.env.LIVE === '1'

describe.skipIf(!RUN)('live: elitetorrent', () => {
  it('catalogo peliculas', async () => {
    const items = await elitetorrent.getCatalog({ id: 'elitetorrent-movies' })
    console.log('pelis:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
  }, 60000)

  it('película: acortame → magnet/.torrent', async () => {
    const items = await elitetorrent.search({ query: 'matrix', type: 'movie' })
    console.log('search:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
    const streams = await elitetorrent.getStreams({ id: items[0].id })
    console.log('streams:', streams.length, streams.map(s => s.url.slice(0, 60)))
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/magnet:|\.torrent/i)
  }, 90000)

  it('serie: meta episodio + stream', async () => {
    const items = await elitetorrent.search({ query: 'peaky blinders', type: 'series' })
    const serie = items.find(r => r.type === 'series')
    console.log('serie:', serie?.name, serie?.id)
    expect(serie).toBeTruthy()
    const meta = await elitetorrent.getMeta({ id: serie.id })
    console.log('meta:', meta?.name, 'eps:', meta?.episodes)
    expect(meta?.episodes?.length).toBeGreaterThan(0)
    const streams = await elitetorrent.getStreams({ id: serie.id, season: meta.episodes[0].season, episode: meta.episodes[0].episode })
    console.log('streams:', streams.length, streams[0]?.url?.slice(0, 60))
    expect(streams.length).toBeGreaterThan(0)
  }, 90000)
})
