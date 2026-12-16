// Sonda en vivo para los canales Alfa/Balandro nuevos — no corre en CI.
// Uso:  $env:TEMP='.tmpcache'; $env:LIVE='1'; npx vitest run src/plugins/bundled/plurtasko/_liveNew.test.js
import { describe, it } from 'vitest'
import { doramasmp4 } from './channels/doramasmp4.js'
import { estrenosanime } from './channels/estrenosanime.js'
import { ennovelas } from './channels/ennovelas.js'
import { verpelis } from './channels/verpelis.js'
import { doramasflix } from './channels/doramasflix.js'
import { seriesdonghua } from './channels/seriesdonghua.js'
import { mundodonghua } from './channels/mundodonghua.js'

const RUN = process.env.LIVE === '1'
const log = (...a) => console.log(...a)

async function exercise(ch, catId, searchQ) {
  const cat = await ch.getCatalog({ id: catId, skip: 0, top: 5 })
  log(`catalog(${catId}):`, cat.length, cat[0]?.name)
  cat.slice(0, 3).forEach(r => log('  -', r.type, r.name))
  const res = await ch.search({ query: searchQ })
  log(`search("${searchQ}"):` , res.length)
  res.slice(0, 3).forEach(r => log('  -', r.type, r.name))
  const item = cat[0] || res[0]
  if (!item) return
  const meta = await ch.getMeta({ id: item.id })
  log('meta:', meta?.name, '| eps:', meta?.episodes?.length ?? '—')
  const sid = meta?.episodes?.length ? meta.episodes[0].id : item.id
  const streams = await ch.getStreams({ id: sid })
  log('streams:', streams.length)
  streams.slice(0, 5).forEach(s => log('  >', s.name, '|', s.url?.slice(0, 90)))
}

describe.skipIf(!RUN)('live: canales nuevos alfa/balandro', () => {
  it('doramasmp4', async () => {
    await exercise(doramasmp4, 'doramasmp4-doramas', 'sacred')
    const latest = await doramasmp4.getLatestEpisodes({ top: 5 })
    log('latest:', latest.length, latest[0]?.name)
  }, 120000)

  it('estrenosanime', async () => {
    await exercise(estrenosanime, 'estrenosanime-ultimo', 'naruto')
    const latest = await estrenosanime.getLatestEpisodes({ top: 5 })
    log('latest:', latest.length, latest[0]?.name)
  }, 120000)

  it('ennovelas', async () => {
    await exercise(ennovelas, 'ennovelas-series', 'betty')
  }, 120000)

  it('verpelis', async () => {
    await exercise(verpelis, 'verpelis-movies', 'amor')
  }, 120000)

  it('verpelis series', async () => {
    const cat = await verpelis.getCatalog({ id: 'verpelis-series', skip: 0, top: 5 })
    log('verpelis series:', cat.length, cat[0]?.name)
    if (cat[0]) {
      const meta = await verpelis.getMeta({ id: cat[0].id })
      log('serie meta:', meta?.name, '| eps:', meta?.episodes?.length ?? '—')
      if (meta?.episodes?.length) {
        const ss = await verpelis.getStreams({ id: meta.episodes[0].id })
        log('ep streams:', ss.length)
        ss.slice(0, 4).forEach(s => log('  >', s.name, '|', s.url?.slice(0, 80)))
      }
    }
  }, 120000)

  it('doramasflix', async () => {
    await exercise(doramasflix, 'doramasflix-doramas', 'venganza')
    const latest = await doramasflix.getLatestEpisodes({ top: 5 })
    log('latest:', latest.length, latest[0]?.name)
    if (latest[0]) {
      const ss = await doramasflix.getStreams({ id: latest[0].id })
      log('latest ep streams:', ss.length)
      ss.slice(0, 4).forEach(s => log('  >', s.name, '|', s.url?.slice(0, 80)))
    }
  }, 120000)

  it('seriesdonghua', async () => {
    await exercise(seriesdonghua, 'seriesdonghua-all', 'combat continent')
    const latest = await seriesdonghua.getLatestEpisodes({ top: 5 })
    log('latest:', latest.length, latest[0]?.name)
  }, 120000)

  it('mundodonghua', async () => {
    await exercise(mundodonghua, 'mundodonghua-all', 'kiss')
    const latest = await mundodonghua.getLatestEpisodes({ top: 5 })
    log('latest:', latest.length, latest[0]?.name)
  }, 120000)
})
