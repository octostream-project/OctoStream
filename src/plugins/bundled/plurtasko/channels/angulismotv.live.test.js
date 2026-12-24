// LIVE=1 — sondea angulismotv.pages.dev (canales + agenda via datos.json).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { angulismotv } from './angulismotv.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('angulismotv live', () => {
  it('catalogo canales', async () => {
    const items = await angulismotv.getCatalog({ id: 'angulismo-canales', skip: 0, top: 50 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toContain('/transmision/?c=')
    expect(items[0].type).toBe('channel')
    console.log('canales:', items.map(i => i.name).join(' | '))
  }, 90000)

  it('catalogo agenda (eventos)', async () => {
    const items = await angulismotv.getCatalog({ id: 'angulismo-agenda', skip: 0, top: 50 })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].name).toBeTruthy()
    expect(items[0].id).toMatch(/^angulismotv:ev:/)
    console.log('eventos:', items.map(i => `${i.name}${i._isLive ? ' [LIVE]' : ''}`).join(' | '))
  }, 90000)

  it('streams de un canal (opciones → iframes embed)', async () => {
    const items = await angulismotv.getCatalog({ id: 'angulismo-canales', skip: 0, top: 50 })
    const streams = await angulismotv.getStreams({ id: items[0].id, type: 'channel' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    expect(streams[0].streamType).toBe('embed')
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 70)}`).join(' | '))
  }, 120000)

  it('streams de un evento + meta', async () => {
    const items = await angulismotv.getCatalog({ id: 'angulismo-agenda', skip: 0, top: 50 })
    const streams = await angulismotv.getStreams({ id: items[0].id, type: 'channel' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    const meta = await angulismotv.getMeta({ id: items[0].id, type: 'channel' })
    expect(meta.name).toBeTruthy()
    console.log('meta:', meta.name, '| streams:', streams.length)
  }, 120000)
})
