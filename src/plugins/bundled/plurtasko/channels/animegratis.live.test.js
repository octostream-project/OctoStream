// Sonda en vivo — requiere red: $env:LIVE='1'; npx vitest run .../animegratis.live.test.js
import { describe, it, expect } from 'vitest'
import { animegratis } from './animegratis.js'

const RUN = process.env.LIVE === '1'

describe.skipIf(!RUN)('live: animegratis', () => {
  it('search + meta episodios + streams por idioma', async () => {
    const res = await animegratis.search({ query: 'one piece' })
    console.log('search:', res.length, res.slice(0, 3).map(r => `${r.name} [${r.type}]`))
    expect(res.length).toBeGreaterThan(0)

    const serie = res.find(r => r.type !== 'movie') || res[0]
    const meta = await animegratis.getMeta({ id: serie.id })
    console.log('meta:', meta?.name, 'eps:', meta?.episodes?.length)
    expect(meta?.episodes?.length).toBeGreaterThan(0)

    const ep = meta.episodes[0]
    const streams = await animegratis.getStreams({ id: ep.id, season: 1, episode: 1 })
    const byLang = {}
    for (const s of streams) byLang[s.lang || '?'] = (byLang[s.lang || '?'] || 0) + 1
    console.log('streams:', streams.length, 'por idioma:', JSON.stringify(byLang))
    console.log('muestra:', streams.slice(0, 5).map(s => `${s.server} [${s.lang}] ${s.url.substring(0, 60)}`))
    expect(streams.length).toBeGreaterThan(0)
  }, 90000)

  it('catálogo devuelve items', async () => {
    const cat = await animegratis.getCatalog({ skip: 0, top: 10 })
    console.log('catalogo:', cat.length, cat[0]?.name)
    expect(cat.length).toBeGreaterThan(0)
  }, 30000)

  it('episodio solo-sub (dandivine) produce streams VOSE', async () => {
    const streams = await animegratis.getStreams({ id: 'animegratis:https://animegratis.net/anime/juuou-mujin-dandivine/episodio-8' })
    console.log('streams dandivine:', streams.length, streams.slice(0, 4).map(s => `${s.server} [${s.lang}]`))
    expect(streams.length).toBeGreaterThan(0)
  }, 60000)
})
