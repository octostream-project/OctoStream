// Test live de kissasian — red real, no corre en CI (LIVE=1)
import { describe, it, expect } from 'vitest'
import { kissasian } from './kissasian.js'

describe.skipIf(!process.env.LIVE)('kissasian live', () => {
  it('catalogo popular devuelve items con url/poster', async () => {
    const items = await kissasian.getCatalog({ id: 'kissasian-popular', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].url).toMatch(/kissasian\.com\.gr\/series\//)
    expect(items[0].name.length).toBeGreaterThan(2)
  }, 20000)

  it('busqueda encuentra series por titulo', async () => {
    const items = await kissasian.search({ query: 'revenged love', type: 'series' })
    expect(items.length).toBeGreaterThan(0)
    const hit = items.find(i => /revenged/i.test(i.name))
    expect(hit).toBeTruthy()
    expect(hit.url).toBeTruthy()
  }, 20000)

  it('getMeta devuelve episodios numerados', async () => {
    const items = await kissasian.search({ query: 'revenged love', type: 'series' })
    const hit = items.find(i => /revenged/i.test(i.name)) || items[0]
    const meta = await kissasian.getMeta({ id: hit.id })
    expect(meta).toBeTruthy()
    expect(meta.episodes.length).toBeGreaterThan(0)
    expect(meta.episodes[0].id).toMatch(/^kissasian:ep:/)
  }, 25000)

  it('getStreams resuelve m3u8 directo', async () => {
    const items = await kissasian.search({ query: 'revenged love', type: 'series' })
    const hit = items.find(i => /revenged/i.test(i.name)) || items[0]
    const meta = await kissasian.getMeta({ id: hit.id })
    const streams = await kissasian.getStreams({ id: meta.episodes[0].id })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/\.m3u8/)
    expect(streams[0].streamType).toBe('hls')
  }, 25000)
})
