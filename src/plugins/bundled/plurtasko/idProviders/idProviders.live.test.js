// LIVE=1 — sondea los idProviders (plugins Nuvio portados) contra la red real.
import { describe, it, expect } from 'vitest'
import { movieboxStreams } from './moviebox.js'
import { vidriftStreams } from './vidrift.js'
import { embed69Streams } from './embed69.js'
import { xupalaceStreams } from './xupalace.js'

const LIVE = !!process.env.LIVE
const d = LIVE ? describe : describe.skip

d('idProviders live', () => {
  it('moviebox Pulp Fiction (tmdb 680)', async () => {
    const s = await movieboxStreams({ tmdbId: 680, mediaType: 'movie', name: 'Pulp Fiction', originalName: 'Pulp Fiction', englishName: 'Pulp Fiction', year: 1994 })
    console.log('[moviebox]', s.length, s.slice(0, 4).map(x => `${x.title} => ${x.url?.slice(0, 70)}`))
    expect(s.length).toBeGreaterThan(0)
    expect(s[0].url).toMatch(/^https?:/)
  }, 60000)

  it('vidrift Pulp Fiction (tmdb 680)', async () => {
    const s = await vidriftStreams({ tmdbId: 680, mediaType: 'movie' })
    console.log('[vidrift]', s.length, s.slice(0, 4).map(x => `${x.title} => ${x.url?.slice(0, 70)}`))
    expect(s.length).toBeGreaterThan(0)
  }, 60000)

  it('embed69 Pulp Fiction (imdb tt0137523)', async () => {
    const s = await embed69Streams({ imdbId: 'tt0137523', mediaType: 'movie' })
    console.log('[embed69]', s.length, s.slice(0, 4).map(x => `${x.name} ${x.lang} => ${x.url?.slice(0, 70)}`))
    expect(s.length).toBeGreaterThan(0)
    expect(s[0].streamType).toBe('embed')
  }, 30000)

  it('xupalace Pulp Fiction (imdb tt0137523)', async () => {
    const s = await xupalaceStreams({ imdbId: 'tt0137523', mediaType: 'movie' })
    console.log('[xupalace]', s.length, s.slice(0, 4).map(x => `${x.name} ${x.lang} => ${x.url?.slice(0, 70)}`))
    expect(s.length).toBeGreaterThan(0)
  }, 30000)
})
