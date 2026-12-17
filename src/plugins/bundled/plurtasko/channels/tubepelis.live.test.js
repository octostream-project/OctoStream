import { describe, it, expect } from 'vitest'
import { tubepelis } from './tubepelis.js'

const run = process.env.LIVE ? describe : describe.skip

run('tubepelis live', () => {
  it('catalogo estrenos', async () => {
    const items = await tubepelis.getCatalog({ id: 'tubepelis-estrenos' })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].name).toBeTruthy()
    expect(items[0].poster).toMatch(/^https?:/)
  }, 20000)

  it('busqueda batman', async () => {
    const items = await tubepelis.search({ query: 'batman' })
    expect(items.length).toBeGreaterThan(2)
    expect(items.some(i => /batman/i.test(i.name))).toBe(true)
  }, 20000)

  it('streams decodifican hoster real', async () => {
    const items = await tubepelis.search({ query: 'batman' })
    const streams = await tubepelis.getStreams({ id: items[0].id })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:\/\//)
    expect(streams[0].url).not.toMatch(/tubepelis\.com/)
  }, 20000)
})
