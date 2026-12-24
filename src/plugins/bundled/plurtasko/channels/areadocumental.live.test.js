// LIVE=1 — sondea www.area-documental.com (sin CF → fetch directo; el
// solver queda como fallback de http.js si el sitio lo activa).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { areadocumental } from './areadocumental.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('areadocumental live', () => {
  it('catalogo novedades', async () => {
    const items = await areadocumental.getCatalog({ id: 'areadocumental-novedades', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toContain('/player.php?titulo=')
  }, 90000)

  it('catalogo genero historia', async () => {
    const items = await areadocumental.getCatalog({ id: 'areadocumental-historia', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].url).toContain('/player.php?titulo=')
  }, 90000)

  it('busqueda', async () => {
    const items = await areadocumental.search({ query: 'planeta', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toContain('/player.php?titulo=')
  }, 90000)

  it('streams mp4 directo', async () => {
    const items = await areadocumental.search({ query: 'moctezuma', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    const streams = await areadocumental.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    expect(streams[0].url).toMatch(/\.mp4|video\.php/i)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 80)}`).join(' | '))
    console.log('subs:', JSON.stringify(streams[0].subtitles || []))
  }, 120000)
})
