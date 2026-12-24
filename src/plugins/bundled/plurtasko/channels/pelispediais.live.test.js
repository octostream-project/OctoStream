// LIVE=1 — sondea pelispedia.is (torofilm; directo o por solver externo).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { pelispediais } from './pelispediais.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('pelispediais live', () => {
  it('catalogo peliculas', async () => {
    const items = await pelispediais.getCatalog({ id: 'pelispediais-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toContain('/pelicula/')
  }, 90000)

  it('catalogo series', async () => {
    const items = await pelispediais.getCatalog({ id: 'pelispediais-series', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toContain('/serie/')
  }, 90000)

  it('busqueda batman', async () => {
    const items = await pelispediais.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toMatch(/pelispedia\.is\/(pelicula|serie)\//)
  }, 90000)

  it('streams con embed real', async () => {
    const items = await pelispediais.search({ query: 'batman', type: 'movie' })
    const streams = await pelispediais.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 180000)

  it('episodios de serie + stream', async () => {
    const items = await pelispediais.getCatalog({ id: 'pelispediais-series', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(0)
    // Iterar fichas hasta encontrar una con episodios publicados.
    let meta = null
    for (const it of items) {
      meta = await pelispediais.getMeta({ id: it.id })
      if (meta?.episodes?.length) break
    }
    expect(meta?.episodes?.length).toBeGreaterThan(0)
    const streams = await pelispediais.getStreams({ id: meta.episodes[0].id, type: 'series' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
  }, 240000)
})
