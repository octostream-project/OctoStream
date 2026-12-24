// LIVE=1 — sondea cinehdplus.org (CF gestionado → por solver externo).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { cinehdplus } from './cinehdplus.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('cinehdplus live', () => {
  it('catalogo peliculas', async () => {
    const items = await cinehdplus.getCatalog({ id: 'cinehdplus-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toContain('/pelicula-')
    console.log('items:', items.slice(0, 5).map(i => i.name).join(' | '))
  }, 120000)

  it('catalogo series', async () => {
    const items = await cinehdplus.getCatalog({ id: 'cinehdplus-series', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toContain('/series-tv-')
  }, 120000)

  it('busqueda batman', async () => {
    const items = await cinehdplus.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    console.log('search:', items.slice(0, 5).map(i => i.name).join(' | '))
  }, 120000)

  it('streams embed player.php', async () => {
    const items = await cinehdplus.getCatalog({ id: 'cinehdplus-movies', skip: 0, top: 10 })
    const streams = await cinehdplus.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 70)}`).join(' | '))
  }, 180000)

  it('episodios de serie + stream', async () => {
    const items = await cinehdplus.getCatalog({ id: 'cinehdplus-series', skip: 0, top: 10 })
    const meta = await cinehdplus.getMeta({ id: items[0].id })
    expect(meta.episodes?.length).toBeGreaterThan(0)
    const streams = await cinehdplus.getStreams({ id: meta.episodes[0].id, type: 'series' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
  }, 240000)
})
