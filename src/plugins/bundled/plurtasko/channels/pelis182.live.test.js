// LIVE=1 — sondea pelis182.net.
import { describe, it, expect } from 'vitest'
import { pelis182 } from './pelis182.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

d('pelis182 live', () => {
  it('catalogo peliculas', async () => {
    const items = await pelis182.getCatalog({ id: 'pelis182-peliculas', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toContain('pelis182.net')
  }, 30000)

  it('busqueda avatar', async () => {
    const items = await pelis182.search({ query: 'avatar' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].name).toBeTruthy()
  }, 30000)

  it('streams pelicula → m3u8 directo', async () => {
    const items = await pelis182.search({ query: 'avatar el camino' })
    const movie = items.find(i => i.type === 'movie') || items[0]
    const streams = await pelis182.getStreams({ id: movie.id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    const hls = streams.find(s => s.streamType === 'hls')
    expect(hls?.url || streams[0].url).toMatch(/^https?:/)
  }, 60000)
})
