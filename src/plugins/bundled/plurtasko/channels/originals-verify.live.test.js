// Verificacion live de los canales preexistentes pelispedia/doramasyt — red real (LIVE=1)
import { describe, it, expect } from 'vitest'
import { pelispediais as pelispedia } from './pelispediais.js'
import { doramasyt } from './doramasyt.js'

describe.skipIf(!process.env.LIVE)('pelispedia (original) live', () => {
  it('busca peliculas', async () => {
    const items = await pelispedia.search({ query: 'matrix', type: 'movie' })
    console.log('pelispedia search matrix:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
  }, 20000)

  it('resuelve streams de una pelicula', async () => {
    const items = await pelispedia.search({ query: 'matrix', type: 'movie' })
    const streams = await pelispedia.getStreams({ id: items[0].id })
    console.log('pelispedia streams:', streams.length, streams[0]?.url?.slice(0, 70))
    expect(streams.length).toBeGreaterThan(0)
  }, 30000)
})

describe.skipIf(!process.env.LIVE)('doramasyt (original) live', () => {
  it('busca doramas', async () => {
    const items = await doramasyt.search({ query: 'study group' })
    console.log('doramasyt search:', items.length, items[0]?.name)
    expect(items.length).toBeGreaterThan(0)
  }, 20000)

  it('meta + streams de episodio', async () => {
    const items = await doramasyt.search({ query: 'study group' })
    const meta = await doramasyt.getMeta({ id: items[0].id })
    console.log('doramasyt meta eps:', meta?.episodes?.length)
    expect(meta?.episodes?.length).toBeGreaterThan(0)
    const streams = await doramasyt.getStreams({ id: meta.episodes[0].id })
    console.log('doramasyt streams:', streams.length, streams[0]?.url?.slice(0, 70))
    expect(streams.length).toBeGreaterThan(0)
  }, 40000)
})
