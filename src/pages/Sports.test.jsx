import { describe, it, expect } from 'vitest'
import { createMatchCandidateIndex, dedupeMatches, sameMatch } from './Sports.jsx'

const match = (over = {}) => ({
  id: over.id || `m-${Math.random()}`,
  pluginId: 'fctv',
  type: 'channel',
  name: 'Real Madrid vs Barcelona',
  _home: { name: 'Real Madrid' },
  _away: { name: 'Barcelona' },
  _league: { name: 'LaLiga' },
  _matchDate: 0,
  ...over,
})

describe('Sports match merge index', () => {
  it('keeps DLive circular-clock candidates across a fabricated date', () => {
    const t0 = Date.UTC(2026, 0, 10, 21, 0)
    const fctv = match({ id: 'f', _matchDate: t0 + 24 * 3600e3 })
    const dlive = match({ id: 'd', pluginId: 'dlive', _matchDate: t0 })
    expect(sameMatch(fctv, dlive)).toBe(true)

    const index = createMatchCandidateIndex()
    index.add(fctv)
    expect(index.candidates(dlive)).toContain(fctv)
    expect(dedupeMatches([fctv, dlive])).toHaveLength(1)
  })

  it('excludes non-DLive matches outside the absolute six-hour window', () => {
    const t0 = Date.UTC(2026, 0, 10, 21, 0)
    const first = match({ id: 'first', _matchDate: t0 })
    const far = match({ id: 'far', _matchDate: t0 + 12 * 3600e3 })
    const index = createMatchCandidateIndex()
    index.add(first)

    expect(sameMatch(first, far)).toBe(false)
    expect(index.candidates(far)).not.toContain(first)
    expect(dedupeMatches([first, far])).toHaveLength(2)
  })

  it('always considers undated items because closeInTime accepts them', () => {
    const dated = match({ id: 'dated', _matchDate: Date.UTC(2026, 0, 10, 21, 0) })
    const undated = match({ id: 'undated', _matchDate: 0 })
    const index = createMatchCandidateIndex()
    index.add(dated)

    expect(index.candidates(undated)).toContain(dated)
    expect(dedupeMatches([dated, undated])).toHaveLength(1)
  })

  it('preserves the fuzzy transliteration path', () => {
    const a = match({
      _home: { name: 'Al Hazm' }, _away: { name: 'Quadisiya' },
      _matchDate: Date.UTC(2026, 0, 10, 21, 0),
    })
    const b = match({
      _home: { name: 'Al-Hazem' }, _away: { name: 'Qadisiya' },
      _matchDate: Date.UTC(2026, 0, 10, 21, 30),
    })
    expect(sameMatch(a, b)).toBe(true)
    expect(dedupeMatches([a, b])).toHaveLength(1)
  })

  it('never drops a candidate accepted by the original closeInTime gate', () => {
    // closeInTime es condición necesaria de sameMatch. Esta propiedad cubre
    // medianoche, ventanas de 3/6h y el caso circular DLive sin depender de
    // una muestra de partidos reales.
    const closeGate = (a, b) => {
      if (!a._matchDate || !b._matchDate) return true
      const H = 3600e3, DAY = 24 * H
      const diff = Math.abs(a._matchDate - b._matchDate)
      if (diff <= 6 * H) return true
      if (a.pluginId !== 'dlive' && b.pluginId !== 'dlive') return false
      const circ = Math.min(diff % DAY, DAY - (diff % DAY))
      return circ <= 3 * H
    }
    let seed = 42
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 0xffffffff
    const plugins = ['fctv', 'dlive', 'offside', 'matchora', 'streamxhd']
    const base = Date.UTC(2026, 0, 10)
    const items = Array.from({ length: 120 }, (_, i) => match({
      id: `p-${i}`,
      pluginId: plugins[i % plugins.length],
      _matchDate: rnd() < 0.15 ? 0 : base + Math.floor(rnd() * 96) * 3600e3 + Math.floor(rnd() * 60) * 60e3,
    }))

    const index = createMatchCandidateIndex()
    for (const it of items) index.add(it)
    for (const query of items) {
      const got = new Set(index.candidates(query))
      for (const old of items) {
        if (old !== query && closeGate(old, query)) expect(got.has(old)).toBe(true)
      }
    }
  })
})
