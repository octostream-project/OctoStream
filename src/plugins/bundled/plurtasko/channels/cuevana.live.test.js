// Test live de cuevana — red real, no corre en CI (LIVE=1)
import { describe, it, expect } from 'vitest'
import { cuevana } from './cuevana.js'

describe.skipIf(!process.env.LIVE)('cuevana live', () => {
  it('catalogo peliculas devuelve items con url/tmdb/year', async () => {
    const items = await cuevana.getCatalog({ id: 'cuevana-movies', skip: 0, top: 10 })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].url).toMatch(/ver-pelicula\//)
    expect(items[0].url).toMatch(/#tmdb-\d+/)
    expect(items[0].name.length).toBeGreaterThan(1)
  }, 20000)

  it('busqueda encuentra peliculas y series por titulo', async () => {
    const items = await cuevana.search({ query: 'matrix', type: 'movie' })
    expect(items.length).toBeGreaterThan(0)
    const hit = items.find(i => /^matrix$/i.test(i.name))
    expect(hit).toBeTruthy()
    expect(cuevana.extractId(hit.url)).toBe(603)
  }, 20000)

  it('getMeta serie devuelve episodios con season/episode', async () => {
    const items = await cuevana.search({ query: 'tulsa king', type: 'series' })
    const hit = items.find(i => /tulsa king/i.test(i.name)) || items[0]
    const meta = await cuevana.getMeta({ id: hit.id })
    expect(meta).toBeTruthy()
    expect(meta.episodes.length).toBeGreaterThan(3)
    expect(meta.episodes[0].season).toBe(1)
    expect(meta.episodes[0].id).toMatch(/^cuevana:ep:/)
  }, 25000)

  it('getStreams episodio resuelve embeds de hoster por idioma', async () => {
    const items = await cuevana.search({ query: 'tulsa king', type: 'series' })
    const hit = items.find(i => /tulsa king/i.test(i.name)) || items[0]
    const meta = await cuevana.getMeta({ id: hit.id })
    const streams = await cuevana.getStreams({ id: meta.episodes[0].id })
    expect(streams.length).toBeGreaterThan(0)
    expect(streams[0].url).toMatch(/^https?:\/\//)
    expect(streams[0].url).not.toMatch(/player\.cuevana3/)
    expect(streams.some(s => s.lang === 'Lat' || s.lang === 'Esp')).toBe(true)
  }, 40000)

  it('getStreams pelicula resuelve embeds', async () => {
    const items = await cuevana.search({ query: 'matrix', type: 'movie' })
    const hit = items.find(i => /^matrix$/i.test(i.name)) || items[0]
    const streams = await cuevana.getStreams({ id: hit.id })
    expect(streams.length).toBeGreaterThan(0)
  }, 40000)
})
