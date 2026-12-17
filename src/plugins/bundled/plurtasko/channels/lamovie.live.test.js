// LIVE=1 npx vitest run src/plugins/bundled/plurtasko/channels/lamovie.live.test.js
import { describe, it, expect } from 'vitest'
import { lamovie } from './lamovie.js'

const LIVE = !!process.env.LIVE

describe.skipIf(!LIVE)('lamovie live', () => {
  it('catálogo películas', async () => {
    const items = await lamovie.getCatalog({ id: 'lamovie-movies' })
    console.log('pelis:', items.length)
    for (const i of items.slice(0, 3)) console.log(' ', i.name, '|', i.year, '|', i.poster ? 'poster' : 'sin poster')
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].name).toBeTruthy()
  }, 30000)

  it('catálogo series y anime', async () => {
    const series = await lamovie.getCatalog({ id: 'lamovie-series' })
    const anime = await lamovie.getCatalog({ id: 'lamovie-animes' })
    console.log('series:', series.length, '| anime:', anime.length)
    expect(series.length).toBeGreaterThan(3)
    expect(anime.length).toBeGreaterThan(3)
    expect(anime[0].type).toBe('anime')
  }, 30000)

  it('búsqueda de película', async () => {
    const items = await lamovie.search({ query: 'batman' })
    console.log('batman:', items.length, items.slice(0, 2).map(i => i.name).join(' | '))
    expect(items.length).toBeGreaterThan(0)
  }, 30000)

  it('meta de serie trae episodios', async () => {
    const series = await lamovie.search({ query: 'sin senos', type: 'series' })
    if (!series.length) { console.log('sin resultados — skip'); return }
    const meta = await lamovie.getMeta({ id: series[0].id })
    console.log('episodios:', meta?.episodes?.length, '| primero:', meta?.episodes?.[0]?.name?.slice(0, 50))
    expect(meta.episodes.length).toBeGreaterThan(0)
  }, 40000)

  it('streams de película', async () => {
    const items = await lamovie.search({ query: 'batman ninja' })
    if (!items.length) { console.log('sin resultados — skip'); return }
    const streams = await lamovie.getStreams({ id: items[0].id })
    console.log('streams:', streams.length)
    for (const s of streams.slice(0, 3)) console.log(' ', s.name, '|', s.quality, '|', s.url.slice(0, 60))
    expect(streams.length).toBeGreaterThan(0)
  }, 30000)

  it('streams de episodio', async () => {
    const series = await lamovie.search({ query: 'sin senos', type: 'series' })
    if (!series.length) { console.log('sin resultados — skip'); return }
    const meta = await lamovie.getMeta({ id: series[0].id })
    const ep = meta?.episodes?.[0]
    if (!ep) { console.log('sin episodios — skip'); return }
    const streams = await lamovie.getStreams({ id: ep.id })
    console.log('streams ep:', streams.length, '| primero:', streams[0]?.url?.slice(0, 60))
    expect(streams.length).toBeGreaterThan(0)
  }, 40000)
})
