// LIVE=1 — sondea zoowomaniacos.org (API server.php directa; el player
// va por solver si hiciera falta).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { zoowomaniacos } from './zoowomaniacos.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('zoowomaniacos live', () => {
  it('catalogo peliculas', async () => {
    const items = await zoowomaniacos.getCatalog({ id: 'zoowomaniacos-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].poster).toContain('/wp/wp-content/uploads/')
    console.log('items:', items.slice(0, 5).map(i => `${i.id} ${i.name} (${i.year})`).join(' | '))
  }, 90000)

  it('busqueda batman', async () => {
    const items = await zoowomaniacos.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    console.log('search:', items.slice(0, 5).map(i => i.name).join(' | '))
  }, 90000)

  it('meta + streams ok.ru directos', async () => {
    const items = await zoowomaniacos.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    const meta = await zoowomaniacos.getMeta({ id: items[0].id })
    expect(meta.name).toBeTruthy()
    const streams = await zoowomaniacos.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 120000)
})
