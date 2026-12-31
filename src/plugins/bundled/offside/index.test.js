import { describe, it, expect } from 'vitest'
import { _unixMs, _waitShared, _offsideTest } from './index.js'

const HOUR = 3600 * 1000

describe('offside helpers estáticos', () => {
  it('normaliza tiempos UNIX en segundos y milisegundos sin NaN', () => {
    expect(_unixMs(1700000000)).toBe(1700000000000)
    expect(_unixMs(1700000000000)).toBe(1700000000000)
    expect(_unixMs('1700000000')).toBe(1700000000000)
    expect(_unixMs('basura')).toBeNull()
    expect(_unixMs(NaN)).toBeNull()
    expect(_unixMs(undefined)).toBeNull()
  })

  it('flattenEvents funde duplicados y deduplica URLs ignorando solo el hash', () => {
    const events = _offsideTest.flattenEvents({
      data: [{
        category: 'football',
        events: [
          {
            clean_slug: 'partido-x', home: 'A', away: 'B', time: 1700000000,
            sources: [{ name: 'uno', url: '/embed/aura/1#player=clappr' }],
          },
          {
            clean_slug: 'partido-x', home: 'A', away: 'B', time: 1700000000,
            sources: [
              { name: 'uno bis', url: '/embed/aura/1' },
              { name: 'query distinta', url: '/embed/aura/1?token=2' },
            ],
          },
        ],
      }],
    })
    expect(events).toHaveLength(1)
    expect(events[0].sources.map(s => s.url)).toEqual([
      '/embed/aura/1#player=clappr',
      '/embed/aura/1?token=2',
    ])
  })

  it('normalizeWave no genera wundefined y usa fallback estable nombre+fecha', () => {
    const input = {
      name: 'Team A vs Team B',
      starts_at: 1700000000,
      ends_at: 1700007200000,
      iframe: 'https://cdn.example/embed/main?src=1',
    }
    const a = _offsideTest.normalizeWave(input)
    const b = _offsideTest.normalizeWave({ ...input })
    expect(a.clean_slug).not.toBe('wundefined')
    expect(a.clean_slug).toMatch(/^w[a-z0-9]+$/)
    expect(a.clean_slug).toBe(b.clean_slug)
    expect(a.time).toBe(1700000000)
    expect(a.live_until).toBe(1700007200000)
    expect(_offsideTest.normalizeWave({ name: 'sin fecha', iframe: 'https://cdn.example/x' })).toBeNull()
  })

  it('mergeWaves conserva query distinta pero no duplica por hash', () => {
    const start = Math.floor((Date.now() - 30 * 60000) / 1000)
    const base = [{
      home: 'Team A', away: 'Team B', time: start, category: 'football',
      sources: [{ name: 'base', url: 'https://cdn.example/embed/main?src=1' }],
    }]
    const merged = _offsideTest.mergeWaves(base, {
      streams: [{
        category: 'Football',
        streams: [{
          uri_name: 'wave-1', name: 'Team A vs Team B', starts_at: start,
          iframe: 'https://cdn.example/embed/main?src=1',
          substreams: [{ iframe: 'https://cdn.example/embed/main?src=2', source_tag: 'SD' }],
        }],
      }],
    })
    expect(merged).toHaveLength(1)
    expect(merged[0].sources.map(s => s.url)).toEqual([
      'https://cdn.example/embed/main?src=1',
      'https://cdn.example/embed/main?src=2#player=clappr',
    ])
  })

  it('mergeWaves inicializa sources si el evento offside venía sin array', () => {
    const start = Math.floor(Date.now() / 1000)
    const merged = _offsideTest.mergeWaves(
      [{ home: 'Team A', away: 'Team B', time: start, category: 'football' }],
      { streams: [{ category: 'Football', streams: [{ uri_name: 'x', name: 'Team A vs Team B', starts_at: start, iframe: 'https://cdn.example/x' }] }] },
    )
    expect(merged[0].sources).toHaveLength(1)
    expect(merged[0].sources[0].url).toBe('https://cdn.example/x#player=clappr')
  })

  it('mergeWaves acota huérfanos sin ends_at a cuatro horas', () => {
    const mkWave = (suffix, startMs) => ({
      uri_name: `w-${suffix}`,
      name: `Solo ${suffix}`,
      starts_at: Math.floor(startMs / 1000),
      iframe: `https://cdn.example/${suffix}`,
    })
    const merged = _offsideTest.mergeWaves([], {
      streams: [{
        category: 'Football',
        streams: [
          mkWave('recent', Date.now() - HOUR),
          mkWave('old', Date.now() - 5 * HOUR),
        ],
      }],
    })
    expect(merged.map(e => e.clean_slug)).toEqual(['ww-recent'])
  })

  it('toItem aplica el techo de cuatro horas cuando live_until falta', () => {
    const mk = (startMs) => ({
      clean_slug: `e-${startMs}`, home: 'A', away: 'B', event: 'A vs B',
      category: 'football', time: Math.floor(startMs / 1000), event_stage: 'LIVE', sources: [],
    })
    expect(_offsideTest.toItem(mk(Date.now() - HOUR), 'offside-football')._isLive).toBe(true)
    expect(_offsideTest.toItem(mk(Date.now() - 5 * HOUR), 'offside-football')._isLive).toBe(false)
  })

  it('toItem acepta kickoff en milisegundos', () => {
    const kickoff = Date.now() + HOUR
    const item = _offsideTest.toItem({
      clean_slug: 'ms', home: 'A', away: 'B', event: 'A vs B', category: 'football', time: kickoff,
    }, 'offside-football')
    expect(item._matchDate).toBe(kickoff)
    expect(item._isLive).toBe(false)
  })

  it('_waitShared aborta al waiter sin cancelar la promesa compartida', async () => {
    let resolveShared
    const shared = new Promise(resolve => { resolveShared = resolve })
    const ctl1 = new AbortController()
    const ctl2 = new AbortController()
    const p1 = _waitShared(shared, ctl1.signal)
    const p2 = _waitShared(shared, ctl2.signal)
    ctl1.abort()
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    resolveShared('ok')
    await expect(p2).resolves.toBe('ok')
  })
})
