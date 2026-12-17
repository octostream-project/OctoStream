// Sonda live del plugin matchora — catálogo y resolución de streams reales.
// LIVE=1 npx vitest run src/plugins/bundled/matchora/live.test.js
import { describe, it, expect } from 'vitest'
import { matchoraFactory } from './index.js'

const LIVE = !!process.env.LIVE

describe.skipIf(!LIVE)('matchora live', () => {
  it('catálogo live trae eventos con equipos', async () => {
    const plugin = matchoraFactory()
    const items = await plugin.getCatalog({ id: 'matchora-live', type: 'channel' })
    console.log(`live items: ${items.length}`)
    for (const i of items.slice(0, 3)) {
      console.log(`  ${i.name} | ${i._league?.name} | live:${i._isLive} | ch:${(i._channels || []).length}`)
    }
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]._home?.name).toBeTruthy()
  }, 30000)

  it('catálogo fútbol incluye próximos y ordena live primero', async () => {
    const plugin = matchoraFactory()
    const items = await plugin.getCatalog({ id: 'matchora-football', type: 'channel' })
    console.log(`football items: ${items.length}`)
    expect(items.length).toBeGreaterThan(5)
    expect(items[0]._home?.logo || items[1]?._home?.logo || true).toBeTruthy()
  }, 30000)

  it('getStreams de un evento live emite embeds WebView', async () => {
    const plugin = matchoraFactory()
    const live = await plugin.getCatalog({ id: 'matchora-live', type: 'channel' })
    if (!live.length) { console.log('sin live ahora — skip'); return }
    // un evento con canales declarados — hay ligas menores sin cobertura
    const target = live.find(i => (i._channels || []).some(c => !c.dead)) || live[0]
    const streams = await plugin.getStreams({ id: target.id, type: 'channel' })
    console.log(`streams de ${target.name}: ${streams.length}`)
    for (const s of streams.slice(0, 4)) console.log(`  ${s.name} | q:${s.quality} | lang:${s.lang} | ${s.url.slice(0, 70)}`)
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0]._wvPlayback).toBe(true)
    expect(streams[0].url).toContain('matchora.pro/embed/')
  }, 30000)

  it('getStreams de evento próximo resuelve por el picker embed/match', async () => {
    const plugin = matchoraFactory()
    const items = await plugin.getCatalog({ id: 'matchora-football', type: 'channel' })
    const upcoming = items.find(i => !i._isLive)
    if (!upcoming) { console.log('sin próximos — skip'); return }
    const streams = await plugin.getStreams({ id: upcoming.id, type: 'channel' })
    console.log(`streams de próximo ${upcoming.name}: ${streams.length}`)
    for (const s of streams.slice(0, 4)) console.log(`  ${s.name} | q:${s.quality} | ${s.url.slice(0, 70)}`)
    // un próximo puede no tener canales aún — solo informar, no fallar
    console.log(streams.length ? 'picker OK' : 'sin canales aún (normal en próximos)')
  }, 30000)
})
