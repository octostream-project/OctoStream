// LIVE=1 — sondea subtituladas (DooPlay VOSE).
import { describe, it, expect } from 'vitest'
import { subtituladas } from './subtituladas.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

d('subtituladas live', () => {
  it('catalogo peliculas', async () => {
    const items = await subtituladas.getCatalog({ id: 'subtituladas-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
  }, 30000)

  it('busqueda batman', async () => {
    const items = await subtituladas.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toContain('/pelicula/')
  }, 30000)

  it('streams con embed real', async () => {
    const items = await subtituladas.search({ query: 'batman', type: 'movie' })
    const streams = await subtituladas.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 60000)
})
