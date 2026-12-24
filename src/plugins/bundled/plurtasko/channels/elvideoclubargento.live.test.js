// LIVE=1 — sondea www.elvideoclubargento.com.ar (SPA estática ~4MB, sin CF
// → fetch directo). El catálogo entero viaja en `const MOVIES = [...]` del
// HTML raw — no hay fichas ni paginación server-side.
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { elvideoclubargento } from './elvideoclubargento.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('elvideoclubargento live', () => {
  it('catalogo', async () => {
    const items = await elvideoclubargento.getCatalog({ id: 'elvideoclubargento-catalogo', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toMatch(/^https?:/)
  }, 120000)

  it('ultimas subidas', async () => {
    const items = await elvideoclubargento.getCatalog({ id: 'elvideoclubargento-ultimas', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(3)
  }, 120000)

  it('busqueda', async () => {
    const items = await elvideoclubargento.search({ query: 'rojo', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].name).toBeTruthy()
  }, 120000)

  it('streams ok.ru videoembed', async () => {
    const items = await elvideoclubargento.search({ query: 'eternauta', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    const streams = await elvideoclubargento.getStreams({ id: items[0].id, type: 'movie' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    expect(streams[0].url).toMatch(/ok\.ru|drive/i)
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 70)}`).join(' | '))
  }, 180000)

  it('meta con sinopsis', async () => {
    const items = await elvideoclubargento.getCatalog({ id: 'elvideoclubargento-catalogo', skip: 0, top: 5 })
    const meta = await elvideoclubargento.getMeta({ id: items[0].id })
    expect(meta.name).toBeTruthy()
  }, 120000)
})
