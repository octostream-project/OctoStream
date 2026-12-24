// Sonda en vivo — requiere red: $env:LIVE='1'; npx vitest run .../pelispediamov.live.test.js
import { describe, it, expect } from 'vitest'
import { pelispediamov } from './pelispediamov.js'

const RUN = process.env.LIVE === '1'

describe.skipIf(!RUN)('live: pelispediamov', () => {
  it('catalogo peliculas', async () => {
    const items = await pelispediamov.getCatalog({ id: 'pelispediamov-movies' })
    console.log('pelis:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].type).toBe('movie')
  }, 60000)

  it('busqueda + película streams (vidurl/embed69)', async () => {
    const items = await pelispediamov.search({ query: 'matrix', type: 'movie' })
    console.log('search:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
    const streams = await pelispediamov.getStreams({ id: items[0].id })
    console.log('streams:', streams.length, streams[0]?.url?.slice(0, 60))
    expect(streams.length).toBeGreaterThan(0)
  }, 90000)

  it('serie: episodios + streams via /api/episodio', async () => {
    const items = await pelispediamov.search({ query: 'breaking bad', type: 'series' })
    const serie = items.find(r => r.type !== 'movie')
    console.log('serie:', serie?.name, serie?.id)
    expect(serie).toBeTruthy()
    const meta = await pelispediamov.getMeta({ id: serie.id })
    console.log('meta:', meta?.name, 'eps:', meta?.episodes?.length)
    expect(meta?.episodes?.length).toBeGreaterThan(0)
    const ep = meta.episodes[0]
    const streams = await pelispediamov.getStreams({ id: ep.id, season: ep.season, episode: ep.episode })
    console.log('streams:', streams.length, streams[0]?.url?.slice(0, 60))
    expect(streams.length).toBeGreaterThan(0)
  }, 90000)
})
