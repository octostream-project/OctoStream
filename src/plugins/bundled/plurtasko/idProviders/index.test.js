import { describe, it, expect, vi } from 'vitest'

// Providers mockeados: el orquestador solo se testea con stubs — cada
// provider tiene su propio live test para la red real.
vi.mock('./moviebox.js', () => ({ movieboxStreams: vi.fn() }))
vi.mock('./vidrift.js', () => ({ vidriftStreams: vi.fn() }))
vi.mock('./embed69.js', () => ({ embed69Streams: vi.fn() }))
vi.mock('./xupalace.js', () => ({ xupalaceStreams: vi.fn() }))

import { movieboxStreams } from './moviebox.js'
import { vidriftStreams } from './vidrift.js'
import { embed69Streams } from './embed69.js'
import { xupalaceStreams } from './xupalace.js'
import { idProviderStreams } from './index.js'

const args = { tmdbId: 680, mediaType: 'movie', imdbIdPromise: Promise.resolve('tt0137523'), name: 'Pulp Fiction', year: 1994 }

describe('idProviderStreams', () => {
  it('devuelve [] sin tmdbId', async () => {
    expect(await idProviderStreams({})).toEqual([])
    expect(movieboxStreams).not.toHaveBeenCalled()
  })

  it('junta resultados y dedupes urls entre providers', async () => {
    movieboxStreams.mockResolvedValue([{ url: 'https://cdn/a.mp4' }])
    vidriftStreams.mockResolvedValue([{ url: 'https://vdrift/b.m3u8' }])
    embed69Streams.mockResolvedValue([{ url: 'https://voe.sx/e/1' }])
    xupalaceStreams.mockResolvedValue([{ url: 'https://voe.sx/e/1' }, { url: 'https://hglink.to/e/2' }])
    const groups = await idProviderStreams(args)
    const byId = Object.fromEntries(groups.map(g => [g.id, g.streams]))
    expect(byId.moviebox.length).toBe(1)
    // xupalace duplicó el embed de embed69 → solo queda el nuevo
    const dupOwner = byId.embed69.length ? 'embed69' : 'xupalace'
    expect(byId.embed69.length + byId.xupalace.length).toBe(2)
    expect(['embed69', 'xupalace']).toContain(dupOwner)
  })

  it('un provider que lanza no tumba al resto', async () => {
    movieboxStreams.mockRejectedValue(new Error('boom'))
    vidriftStreams.mockResolvedValue([{ url: 'https://vdrift/b.m3u8' }])
    embed69Streams.mockResolvedValue([])
    xupalaceStreams.mockResolvedValue([])
    const groups = await idProviderStreams(args)
    expect(groups.some(g => g.id === 'vidrift')).toBe(true)
    expect(groups.some(g => g.id === 'moviebox')).toBe(false)
  })

  it('los providers imdb no corren sin imdbId', async () => {
    movieboxStreams.mockResolvedValue([])
    vidriftStreams.mockResolvedValue([])
    embed69Streams.mockClear(); xupalaceStreams.mockClear()
    await idProviderStreams({ ...args, imdbIdPromise: Promise.resolve(null) })
    expect(embed69Streams).not.toHaveBeenCalled()
    expect(xupalaceStreams).not.toHaveBeenCalled()
    expect(movieboxStreams).toHaveBeenCalled()
  })

  it('respeta abort previo', async () => {
    movieboxStreams.mockClear()
    const ctrl = new AbortController()
    ctrl.abort()
    expect(await idProviderStreams({ ...args, signal: ctrl.signal })).toEqual([])
    expect(movieboxStreams).not.toHaveBeenCalled()
  })
})
