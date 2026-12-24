// LIVE=1 — sondea verpeliculasonline.net (DooPlay; CF gestionado → solver).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { verpeliculasonline } from './verpeliculasonline.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('verpeliculasonline live', () => {
  it('catalogo peliculas', async () => {
    const items = await verpeliculasonline.getCatalog({ id: 'verpeliculasonline-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toContain('/pelicula/')
  }, 90000)

  it('streams con embed real', async () => {
    const items = await verpeliculasonline.getCatalog({ id: 'verpeliculasonline-movies', skip: 0, top: 5 })
    expect(items.length).toBeGreaterThan(0)
    const streams = await verpeliculasonline.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 240000)
})
