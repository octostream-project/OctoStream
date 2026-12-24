// LIVE=1 — sondea fuegocine.com (CF gestionado → por solver externo).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { fuegocine } from './fuegocine.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('fuegocine live', () => {
  it('catalogo peliculas', async () => {
    const items = await fuegocine.getCatalog({ id: 'fuegocine-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toContain('/movies/details/')
  }, 90000)

  it('busqueda batman', async () => {
    const items = await fuegocine.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toContain('/movies/details/')
  }, 90000)

  it('streams con embed real', async () => {
    const items = await fuegocine.search({ query: 'batman', type: 'movie' })
    const streams = await fuegocine.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 120000)

  it('episodios de serie + stream', async () => {
    const items = await fuegocine.search({ query: 'visionquest', type: 'series' })
    expect(items.length).toBeGreaterThan(0)
    const meta = await fuegocine.getMeta({ id: items[0].id })
    expect(meta.episodes?.length).toBeGreaterThan(3)
    const streams = await fuegocine.getStreams({ id: meta.episodes[0].id, type: 'series' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
  }, 180000)
})
