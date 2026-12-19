import { describe, it, expect } from 'vitest'
import { pelisforte } from './pelisforte.js'

const run = process.env.LIVE ? describe : describe.skip

run('pelisforte live', () => {
  it('catalogo peliculas', async () => {
    const items = await pelisforte.getCatalog({ id: 'pelisforte-movies' })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].type).toBe('movie')
  }, 20000)

  it('catalogo series', async () => {
    const items = await pelisforte.getCatalog({ id: 'pelisforte-series' })
    expect(items.length).toBeGreaterThan(2)
    expect(items[0].type).toBe('series')
  }, 20000)

  it('busqueda batman', async () => {
    const items = await pelisforte.search({ query: 'batman' })
    expect(items.length).toBeGreaterThan(2)
    expect(items.some(i => /batman/i.test(i.name))).toBe(true)
  }, 20000)

  it('meta episodios serie', async () => {
    const meta = await pelisforte.getMeta({ id: 'pelisforte:serie:chespirito-sin-querer-queriendo' })
    expect(meta.episodes.length).toBeGreaterThan(3)
    expect(meta.episodes[0].season).toBe(1)
  }, 20000)

  it('streams pelicula con idiomas', async () => {
    const streams = await pelisforte.getStreams({ id: 'pelisforte:movie:clayface-2026-1793563380' })
    expect(streams.length).toBeGreaterThan(2)
    expect(streams[0].url).toMatch(/mp4\.nu\/r\.php/)
    expect(streams.some(s => s.lang === 'LAT')).toBe(true)
  }, 20000)

  it('streams episodio', async () => {
    const streams = await pelisforte.getStreams({ id: 'pelisforte:ep:chespirito-sin-querer-queriendo-1x1' })
    expect(streams.length).toBeGreaterThan(0)
  }, 20000)
})
