// LIVE=1 — sondea detodopeliculas (DooPlay, bloqueo 403 bot).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { detodopeliculas } from './detodopeliculas.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// El sitio da 403 plano a bots: para la sonda en PC se usa el solver
// externo (WebView solo existe en Android). Pasar FLARESOLVERR_URL.
// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('detodopeliculas live', () => {
  it('catalogo peliculas', async () => {
    const items = await detodopeliculas.getCatalog({ id: 'detodopeliculas-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
  }, 60000)

  it('busqueda batman', async () => {
    const items = await detodopeliculas.search({ query: 'batman', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toContain('/pelicula/')
  }, 60000)

  it('streams con embed real', async () => {
    const items = await detodopeliculas.search({ query: 'batman', type: 'movie' })
    const streams = await detodopeliculas.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 60)}`).join(' | '))
  }, 90000)

  it('episodios de serie + stream', async () => {
    const items = await detodopeliculas.search({ query: 'chapulin', type: 'series' })
    expect(items.length).toBeGreaterThan(0)
    const meta = await detodopeliculas.getMeta({ id: items[0].id })
    expect(meta.episodes?.length).toBeGreaterThan(3)
    const streams = await detodopeliculas.getStreams({ id: meta.episodes[0].id, type: 'series' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
  }, 180000)
})
