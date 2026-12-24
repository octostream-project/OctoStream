// LIVE=1 — sondea streamxhd.com (agenda + stream-ids → embeds live1.php).
import { describe, it, expect } from 'vitest'
import { setItemSync } from '../../../../utils/storage.js'
import { sxhdtv } from './streamxhd.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

// localStorage no existe en node — setItemSync cae al espejo en memoria.
if (process.env.FLARESOLVERR_URL) {
  setItemSync('octostream_flaresolverr_url', process.env.FLARESOLVERR_URL)
}

d('streamxhd live', () => {
  it('catalogo canales (stream-ids dedupados)', async () => {
    const items = await sxhdtv.getCatalog({ id: 'sxhdtv-canales', skip: 0, top: 50 })
    expect(items.length).toBeGreaterThan(3)
    expect(items[0].name).toBeTruthy()
    expect(items[0].url).toMatch(/live1\.php\?stream=/)
    expect(items[0].type).toBe('channel')
    console.log('canales:', items.map(i => i.name).join(' | '))
  }, 90000)

  it('catalogo agenda (eventos)', async () => {
    const items = await sxhdtv.getCatalog({ id: 'sxhdtv-agenda', skip: 0, top: 50 })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].name).toBeTruthy()
    expect(items[0].type).toBe('channel')
    expect(items[0].id).toMatch(/^sxhdtv:ev:/)
    console.log('eventos:', items.map(i => `${i.name}${i._isLive ? ' [LIVE]' : ''}`).join(' | '))
  }, 90000)

  it('streams de un canal (embed live1 + mirror live2)', async () => {
    const items = await sxhdtv.getCatalog({ id: 'sxhdtv-canales', skip: 0, top: 50 })
    const streams = await sxhdtv.getStreams({ id: items[0].id, type: 'channel' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0].referer).toContain('streamxhd.com')
    console.log('streams:', streams.map(s => `${s.name} => ${s.url.slice(0, 70)}`).join(' | '))
  }, 120000)

  it('streams de un evento (item sxhdtv:ev:)', async () => {
    const items = await sxhdtv.getCatalog({ id: 'sxhdtv-agenda', skip: 0, top: 50 })
    const streams = await sxhdtv.getStreams({ id: items[0].id, type: 'channel' })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:/)
    const meta = await sxhdtv.getMeta({ id: items[0].id, type: 'channel' })
    expect(meta.name).toBeTruthy()
    console.log('meta:', meta.name, '| streams:', streams.map(s => s.url.slice(-30)).join(' | '))
  }, 120000)
})
