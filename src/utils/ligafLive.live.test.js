// Sonda live del calendario Liga F vía 365scores — jornadas reales.
// LIVE=1 npx vitest run src/utils/ligafLive.live.test.js
import { describe, it, expect } from 'vitest'
import { fetchLigaFCalendar } from './ligafLive.js'

const LIVE = !!process.env.LIVE

describe.skipIf(!LIVE)('ligafLive live', () => {
  it('devuelve jornadas con equipos, resultados y escudos', async () => {
    const js = await fetchLigaFCalendar()
    console.log(`jornadas: ${js.length} -> ${js.map(j => `J${j.round}(${j.matches.length})`).join(', ')}`)
    for (const m of (js[0]?.matches || []).slice(0, 3)) {
      console.log(`  ${m.home.name} ${m.result ?? '—'} ${m.away.name} ts:${new Date(m.ts).toISOString()} logo:${!!m.home.logo}`)
    }
    expect(js.length).toBeGreaterThan(0)
    const all = js.flatMap(j => j.matches)
    expect(all.every(m => m.home.name && m.away.name)).toBe(true)
    expect(all.some(m => m.result)).toBe(true)
    expect(all.every(m => m.ts > 0)).toBe(true)
  }, 30000)
})
