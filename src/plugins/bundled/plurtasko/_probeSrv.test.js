// Sonda viva de resolvers — LIVE=1.
import { describe, it } from 'vitest'
import { resolveEmbedWithMeta } from './resolver.js'

const RUN = process.env.LIVE === '1'
const URLS = [
  'https://wishonly.site/e/4ihupegt08mc',
  'https://jwplayerhls.com/e/ot7d0acd0ct3',
  'https://vidmoly.me/embed-15e4ac1yvzfm.html',
  'https://voe.sx/e/q1hvet1drcpe',
  'https://voe.sx/e/s6kw3qgchq62',
]

describe.skipIf(!RUN)('resolvers en vivo', () => {
  it('resuelve muestras', async () => {
    for (const u of URLS) {
      const t0 = Date.now()
      try {
        const { url } = await resolveEmbedWithMeta(u)
        const s = typeof url === 'string' ? url : JSON.stringify(url)
        console.log(`${u.slice(8, 48).padEnd(42)} ${s ? 'OK  ' + s.slice(0, 75) : 'FALLO'} (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      } catch (e) {
        console.log(`${u.slice(8, 48).padEnd(42)} ERR ${e.message?.slice(0, 60)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      }
    }
  }, 5 * 60 * 1000)
})
