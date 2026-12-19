// Test live cinecalidad — red real (LIVE=1)
import { describe, it, expect } from 'vitest'
import { cinecalidad } from './cinecalidad.js'

describe.skipIf(!process.env.LIVE)('cinecalidad live', () => {
  it('busqueda devuelve peliculas', async () => {
    const items = await cinecalidad.search({ query: 'matrix', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toMatch(/cinecalidad\.am/)
  }, 20000)

  it('getStreams pelicula devuelve embeds de hoster', async () => {
    const items = await cinecalidad.search({ query: 'corgi', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    const streams = await cinecalidad.getStreams({ id: items[0].id })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:\/\//)
    expect(streams[0].url).not.toMatch(/youtube/)
  }, 25000)
})
