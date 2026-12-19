import { describe, it, expect } from 'vitest'
import { dramahood } from './dramahood.js'

const run = process.env.LIVE ? describe : describe.skip

run('dramahood live', () => {
  it('catalogo reciente', async () => {
    const items = await dramahood.getCatalog({ id: 'dramahood-recent' })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].poster).toMatch(/^https:/)
  }, 20000)

  it('busqueda hearthunt agrupa por serie', async () => {
    const items = await dramahood.search({ query: 'hearthunt' })
    expect(items.length).toBeGreaterThan(0)
    expect(items.length).toBeLessThan(4)
    expect(items[0].name).toMatch(/hearthunt/i)
  }, 20000)

  it('meta episodios', async () => {
    const meta = await dramahood.getMeta({ id: 'dramahood:the-melody-of-love' })
    expect(meta.episodes.length).toBeGreaterThan(10)
  }, 20000)

  it('streams vidnest', async () => {
    const streams = await dramahood.getStreams({ id: 'dramahood:hearthunt:ep1' })
    expect(streams.length).toBe(1)
    expect(streams[0].url).toMatch(/vidnest\.fun\/tv\/\d+\/\d+\/\d+/)
  }, 20000)
})
