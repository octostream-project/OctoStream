// Sonda en vivo — requiere red: $env:LIVE='1'; npx vitest run .../pasateatorrent.live.test.js
import { describe, it, expect } from 'vitest'
import { pasateatorrent } from './pasateatorrent.js'

const RUN = process.env.LIVE === '1'

describe.skipIf(!RUN)('live: pasateatorrent', () => {
  it('catalogo peliculas', async () => {
    const items = await pasateatorrent.getCatalog({ id: 'pasateatorrent-movies' })
    console.log('pelis:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
  }, 60000)

  it('película: .torrent rows', async () => {
    const items = await pasateatorrent.search({ query: 'matrix', type: 'movie' })
    console.log('search:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
    const streams = await pasateatorrent.getStreams({ id: items[0].id })
    console.log('streams:', streams.length, streams.map(s => `${s.quality} ${s.url.slice(0, 60)}`))
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/\.torrent/i)
  }, 90000)

  it('serie: meta episodios + stream filtrado', async () => {
    const items = await pasateatorrent.search({ query: 'reacher', type: 'series' })
    const serie = items.find(r => r.type === 'series')
    console.log('serie:', serie?.name, serie?.id)
    expect(serie).toBeTruthy()
    const meta = await pasateatorrent.getMeta({ id: serie.id })
    console.log('meta:', meta?.name, 'eps:', meta?.episodes?.length, meta?.episodes?.slice(0, 3).map(e => `${e.season}x${e.episode}`))
    expect(meta?.episodes?.length).toBeGreaterThan(0)
    const ep = meta.episodes[0]
    const streams = await pasateatorrent.getStreams({ id: serie.id, season: ep.season, episode: ep.episode })
    console.log('streams:', streams.length, streams[0]?.url?.slice(0, 70))
    expect(streams.length).toBeGreaterThan(0)
  }, 90000)
})
