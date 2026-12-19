import { describe, it } from 'vitest'
import fs from 'node:fs'
import { resolveEmbedWithMeta } from './resolver.js'
const RUN = process.env.LIVE === '1'
const OUT = '.tmpcache/embed-results.txt'
const log = (...a) => fs.appendFileSync(OUT, a.join(' ') + '\n')
const collected = new Map()
async function collect(ch, label) {
  try {
    const cat = await ch.getCatalog({ id: ch.catalogs[0].id, skip: 0, top: 5 })
    for (const it of (cat || []).slice(0, 4)) {
      try {
        const meta = await ch.getMeta({ id: it.id })
        const sid = meta?.episodes?.length ? meta.episodes[0].id : it.id
        for (const s of await ch.getStreams({ id: sid })) {
          let h
          try { h = new URL(s.url).hostname.replace(/^www\./, '') } catch { continue }
          if (!collected.has(h)) { collected.set(h, s.url); log('EMBED', label, h, s.url.slice(0, 85)) }
        }
      } catch (e) { log('ITEM-ERR', label, (e.message || '').slice(0, 60)) }
    }
  } catch (e) { log('COLLECT-FAIL', label, (e.message || '').slice(0, 70)) }
}
describe.skipIf(!RUN)('embeds vivos + resolución', () => {
  it('recolecta y resuelve', async () => {
    fs.writeFileSync(OUT, '')
    for (const name of ['verpelis','estrenosanime','doramasmp4','ennovelas','tubepelis','pelisforte','subtituladas','mundodonghua']) {
      try {
        const ch = (await import(`./channels/${name}.js`))[name]
        if (ch?.getCatalog) await collect(ch, name)
      } catch (e) { log('IMPORT-ERR', name, (e.message || '').slice(0, 60)) }
    }
    log('===== RESOLUCIÓN =====')
    for (const [h, u] of collected) {
      const t0 = Date.now()
      try {
        const { url } = await resolveEmbedWithMeta(u)
        const s = typeof url === 'string' ? url : JSON.stringify(url)
        log(`${h.padEnd(28)} ${s ? 'OK  ' + s.slice(0, 75) : 'FALLO'} (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      } catch (e) {
        log(`${h.padEnd(28)} ERR ${(e.message || '').slice(0, 55)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      }
    }
    log('FIN')
  }, 8 * 60 * 1000)
})
