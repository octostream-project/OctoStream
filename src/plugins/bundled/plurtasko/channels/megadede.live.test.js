import { describe, it } from 'vitest'
import { writeFileSync } from 'fs'
import { megadede } from './megadede.js'
const out = []
const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); out.push(s); console.log(s) }
describe.skipIf(process.env.LIVE !== '1')('megadede', () => {
  it('sonda', async () => {
    const cat = await megadede.getCatalog({ id: 'megadede-movies', skip: 0, top: 5 })
    log('movies:', cat.length, '|', cat[0]?.name)
    const m = cat[0]
    if (m) {
      const st = await megadede.getStreams({ id: m.id })
      log('movie streams:', st.length, st.slice(0, 4).map(s => `${s.server}(${s.lang||'?'})`).join(','))
      if (st[0]) log('  url:', st[0].url?.slice(0, 90))
    }
    const scat = await megadede.getCatalog({ id: 'megadede-series', skip: 0, top: 3 })
    log('series:', scat.length, '|', scat[0]?.name)
    if (scat[0]) {
      const meta = await megadede.getMeta({ id: scat[0].id })
      log('serie meta:', meta?.name, '| eps:', meta?.episodes?.length)
      if (meta?.episodes?.[0]) {
        const st = await megadede.getStreams({ id: meta.episodes[0].id })
        log('ep streams:', st.length, st.slice(0, 4).map(x => `${x.server}(${x.lang||'?'})`).join(','))
      }
    }
    const found = await megadede.search({ query: 'batman' })
    log('search:', found.length, '|', found[0]?.name)
    writeFileSync('.tmpcache/md.txt', out.join('\n'))
  }, 180000)
})
