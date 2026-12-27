// LIVE=1 — sondea wolfmax4k.com (sin CF en páginas — directo).
import { describe, it, expect } from 'vitest'
import { wolfmax4k } from './wolfmax4k.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

d('wolfmax4k live', () => {
  it('catalogo peliculas', async () => {
    const items = await wolfmax4k.getCatalog({ id: 'wolfmax4k-peliculas', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toMatch(/wolfmax4k\.com\/pelicula\//)
    console.log('items:', items.slice(0, 4).map(i => i.name).join(' | '))
  }, 60000)

  it('catalogo pagina 2 via api/catalogo', async () => {
    const items = await wolfmax4k.getCatalog({ id: 'wolfmax4k-peliculas', skip: 24, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toMatch(/wolfmax4k\.com\/pelicula\//)
  }, 60000)

  it('busqueda batman', async () => {
    const items = await wolfmax4k.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toMatch(/wolfmax4k\.com\/(pelicula|serie|documental|animacion|telenovela)\//)
    console.log('search:', items.slice(0, 5).map(i => `${i.type}:${i.name}`).join(' | '))
  }, 60000)

  it('streams de pelicula → gateway /descarga/ embed', async () => {
    const items = await wolfmax4k.getCatalog({ id: 'wolfmax4k-peliculas', skip: 0, top: 5 })
    const meta = await wolfmax4k.getMeta({ id: items[0].id })
    expect(meta.title).toBeTruthy()
    const streams = await wolfmax4k.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0].url).toMatch(/wolfmax4k\.com\/descarga\/pelicula\/[a-z0-9]+/)
    console.log('streams:', streams.map(s => s.name + ' => ' + s.url).join(' | '))
  }, 90000)

  it('serie → episodios + gateway /descarga/serie/', async () => {
    const items = await wolfmax4k.getCatalog({ id: 'wolfmax4k-series', skip: 0, top: 5 })
    const meta = await wolfmax4k.getMeta({ id: items[0].id })
    expect(meta.episodes?.length).toBeGreaterThan(0)
    console.log('eps:', meta.episodes.slice(0, 4).map(e => e.name).join(' | '))
    const streams = await wolfmax4k.getStreams({ id: meta.episodes[0].id, type: 'series' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/wolfmax4k\.com\/descarga\/serie\/[a-z0-9]+/)
  }, 90000)
})
