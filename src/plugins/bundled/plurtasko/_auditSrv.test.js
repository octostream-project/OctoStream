// Resolución en vivo de servidores raros — CHANNEL_AUDIT=1.
import { describe, it } from 'vitest'
import { resolveEmbedWithMeta } from './resolver.js'
import { doramasmp4 } from './channels/doramasmp4.js'
import { seriesdonghua } from './channels/seriesdonghua.js'
import { mundodonghua } from './channels/mundodonghua.js'
import { doramasflix } from './channels/doramasflix.js'
import { verpelis } from './channels/verpelis.js'
import { flizzmovies } from './channels/flizzmovies.js'
import { latanime } from './channels/latanime.js'
import { estrenosanime } from './channels/estrenosanime.js'
import { seriesyonkissx } from './channels/seriesyonkissx.js'

const RUN = process.env.CHANNEL_AUDIT === '1'
const log = (...a) => console.log(...a)

const collected = new Map() // hostpattern -> url (primera aparición)
async function collectStreams(ch, label) {
  try {
    const cat = await ch.getCatalog({ id: ch.catalogs[0].id, skip: 0, top: 6 })
    for (const it of cat.slice(0, 4)) {
      try {
        const meta = await ch.getMeta({ id: it.id })
        const sid = meta?.episodes?.length ? meta.episodes[0].id : it.id
        for (const s of await ch.getStreams({ id: sid })) {
          const host = new URL(s.url).hostname.replace(/^www\./, '').split('.')[0]
          if (!collected.has(host)) collected.set(host, s.url)
        }
      } catch { /* item sin streams o caido: se salta y sigue el barrido */ }
    }
  } catch (e) { log(label, 'collect failed:', e.message?.slice(0, 60)) }
}

describe.skipIf(!RUN)('resolución servidores', () => {
  it('recolecta y resuelve', async () => {
    for (const [ch, label] of [
      [doramasmp4, 'doramasmp4'], [seriesdonghua, 'sdh'], [mundodonghua, 'mdh'],
      [doramasflix, 'dflix'], [verpelis, 'verpelis'], [flizzmovies, 'flizz'],
      [latanime, 'latanime'], [estrenosanime, 'eanime'], [seriesyonkissx, 'yonkis'],
    ]) await collectStreams(ch, label)

    log('\n===== RESOLUCIÓN POR HOST =====')
    for (const [host, url] of collected) {
      const t0 = Date.now()
      const { url: direct } = await resolveEmbedWithMeta(url).catch(e => ({ url: '', e }))
      const s = typeof direct === 'string' ? direct : JSON.stringify(direct)
      log(`${host.padEnd(22)} ${s ? 'RESUELVE ' + s.slice(0, 80) : 'FALLO'} (${((Date.now() - t0) / 1000).toFixed(1)}s)  src: ${url.slice(0, 70)}`)
    }
  }, 10 * 60 * 1000)
})
