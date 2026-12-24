// LIVE=1 — sondea verpeliculasultra.com (DLE; directo o por solver externo).
// Solo películas — sin test de episodios.
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { verpeliculasultra } from './verpeliculasultra.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('verpeliculasultra live', () => {
  it('catalogo peliculas', async () => {
    const items = await verpeliculasultra.getCatalog({ id: 'verpeliculasultra-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toMatch(/verpeliculasultra\.com\/[a-z0-9-]+\/\d+-.+\.html/)
  }, 90000)

  it('paginacion catalogo', async () => {
    const items = await verpeliculasultra.getCatalog({ id: 'verpeliculasultra-movies', skip: 24, top: 10 })
    expect(items.length).toBeGreaterThan(3)
  }, 90000)

  it('busqueda batman', async () => {
    const items = await verpeliculasultra.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toMatch(/\.html$/)
  }, 90000)

  it('meta + streams con embed real', async () => {
    const items = await verpeliculasultra.search({ query: 'batman', type: 'movie' })
    const meta = await verpeliculasultra.getMeta({ id: items[0].id })
    expect(meta?.name).toBeTruthy()
    const streams = await verpeliculasultra.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 120000)
})
