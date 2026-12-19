import { describe, it, expect } from 'vitest'
import { cinezo } from './cinezo.js'

const run = process.env.LIVE ? describe : describe.skip

run('cinezo live', () => {
  it('catalogo peliculas', async () => {
    const items = await cinezo.getCatalog({ id: 'cinezo-movies' })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].id).toMatch(/^cinezo:movie:\d+$/)
  }, 20000)

  it('catalogo kdrama', async () => {
    const items = await cinezo.getCatalog({ id: 'cinezo-kdrama' })
    expect(items.length).toBeGreaterThan(5)
    expect(items[0].type).toBe('series')
  }, 20000)

  it('meta tv episodios', async () => {
    const meta = await cinezo.getMeta({ id: 'cinezo:tv:296244' })
    expect(meta.episodes.length).toBeGreaterThan(3)
  }, 20000)

  it('streams movie embed', async () => {
    const streams = await cinezo.getStreams({ id: 'cinezo:movie:1003596' })
    expect(streams.length).toBe(1)
    expect(streams[0].url).toBe('https://player.cinezo.live/embed/movie/1003596')
  }, 10000)

  it('streams episodio embed', async () => {
    const streams = await cinezo.getStreams({ id: 'cinezo:tv:296244:1x3' })
    expect(streams[0].url).toBe('https://player.cinezo.live/embed/tv/296244/1/3')
  }, 10000)
})
