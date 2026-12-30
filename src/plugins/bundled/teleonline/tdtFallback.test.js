import { describe, it, expect } from 'vitest'
import { teleonlineFactory } from './index.js'

const LIVE = !!process.env.LIVE

describe.runIf(LIVE)('teleonline → fallback TDT para tvup cbcs (live)', () => {
  const plugin = teleonlineFactory({ manifest: {} })

  it('Antena 3: anteponer fuente nativa HLS sobre el DASH cbcs', async () => {
    const list = await plugin.getCatalog({ id: 'teleonline-espana', top: 500 })
    const a3 = list.find(i => /antena ?3/i.test(i.name || i.title || ''))
    expect(a3, 'canal Antena 3 en catálogo España').toBeTruthy()
    const streams = await plugin.getStreams({ id: a3.id })
    expect(streams.length).toBeGreaterThan(0)
    console.log('streams:', streams.map(s => `${s.streamType}|${s.url.slice(0, 70)}`).join('\n'))
    // El primero debe ser una fuente nativa (HLS), no el mpd cbcs.
    expect(streams[0].streamType).not.toBe('dash')
    expect(streams[0].drm).toBeFalsy()
    // La resolución TDT y la reproducción deben usar la misma ruta: si WARP
    // está activo el token se firma y se reproduce por la misma IP de salida.
    // No se fuerza bypass físico — eso recreaba el HTTP 492 de Atresmedia.
    expect(streams[0].direct).not.toBe(true)
    expect(streams[0].bypassVpn).not.toBe(true)
  }, 90000)

  it('La Sexta: fallback idéntico', async () => {
    const list = await plugin.getCatalog({ id: 'teleonline-espana', top: 500 })
    const sexta = list.find(i => /sexta/i.test(i.name || i.title || ''))
    expect(sexta).toBeTruthy()
    const streams = await plugin.getStreams({ id: sexta.id })
    expect(streams[0]?.streamType).not.toBe('dash')
  }, 90000)
})
