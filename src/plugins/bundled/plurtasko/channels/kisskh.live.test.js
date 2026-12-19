import { describe, it, expect } from 'vitest'
import { kisskh } from './kisskh.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

d('kisskh live', () => {
  it('catalogo populares', async () => {
    const items = await kisskh.getCatalog({ id: 'kisskh-popular', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
  }, 30000)

  it('busqueda queen', async () => {
    const items = await kisskh.search({ query: 'queen', type: 'series' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].id).toMatch(/^kisskh:\d+$/)
  }, 30000)

  it('meta con episodios', async () => {
    const meta = await kisskh.getMeta({ id: 'kisskh:10826' })
    expect(meta.name).toBeTruthy()
    expect(meta.episodes.length).toBeGreaterThan(10)
  }, 30000)

  it('streams emite watch embed', async () => {
    const meta = await kisskh.getMeta({ id: 'kisskh:10826' })
    const streams = await kisskh.getStreams({ id: meta.episodes[0].id })
    expect(streams.length).toBe(1)
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0].url).toContain('kisskh.co/Drama/')
    expect(streams[0].url).toContain('ep=')
    console.log('watch url:', streams[0].url)
  }, 30000)
})
