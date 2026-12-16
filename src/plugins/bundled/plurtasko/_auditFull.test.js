// Auditoría profunda en vivo — SOLO con CHANNEL_AUDIT=1.
// Por canal: todos los catálogos, búsqueda con título real (mide ruido),
// meta + streams del primer item, campos necesarios para la UI.
// Agrega resumen por servidor para cazar resolvers caídos.
import { describe, it } from 'vitest'
import { CHANNELS } from './index.js'
import { matchesQueryLoose } from './scraper.js'

const RUN = process.env.CHANNEL_AUDIT === '1'
const log = (...a) => console.log(...a)
const TIMEOUT = 25000

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms)),
])
const T = (p) => withTimeout(p, TIMEOUT)

const serverStats = new Map() // server -> {channels:Set, count}
const bump = (srv, chId) => {
  const s = serverStats.get(srv) || { channels: new Set(), count: 0 }
  s.channels.add(chId); s.count++; serverStats.set(srv, s)
}

async function probe(ch) {
  const r = { id: ch.id, catalogs: [], catTotal: 0, searchQ: '', search: -1, noise: 0, eps: 0, streams: 0, srvs: [], err: '' }
  try {
    // todos los catálogos
    for (const cat of ch.catalogs || []) {
      try {
        const items = await T(ch.getCatalog({ id: cat.id, skip: 0, top: 8 }))
        r.catalogs.push(`${cat.id.split('-').pop()}:${items.length}`)
        r.catTotal += items.length
        if (!r.searchQ && items.length) {
          // query = primera palabra significativa del primer título
          const words = String(items[0].title || items[0].name).replace(/[():'\-–.,]/g, ' ').split(/\s+/).filter(w => w.length > 4)
          r.searchQ = words[0] || ''
        }
        r.firstItem = r.firstItem || items[0]
      } catch (e) { r.catalogs.push(`${cat.id.split('-').pop()}:ERR`) }
    }
    // búsqueda con título real del catálogo → mide ruido
    if (ch.search && r.searchQ) {
      try {
        const items = await T(ch.search({ query: r.searchQ, type: ch.types?.[0], originalName: '' }))
        r.search = items.length
        r.noise = items.filter(it => !matchesQueryLoose(r.searchQ, it.title || it.name)).length
      } catch (e) { r.err += ` search:${e.message}` }
    }
    // meta + streams del primer item
    if (r.firstItem && ch.getMeta) {
      try {
        const meta = await T(ch.getMeta({ id: r.firstItem.id }))
        r.eps = meta?.episodes?.length || 0
        const sid = meta?.episodes?.length ? meta.episodes[0].id : r.firstItem.id
        if (ch.getStreams) {
          const ss = await T(ch.getStreams({ id: sid }))
          r.streams = ss.length
          // campos necesarios para render + click en la UI
          const bad = ss.filter(s => !s.url || !s.name)
          if (bad.length) r.err += ` ${bad.length}streamSinCampos`
          for (const s of ss) { r.srvs.push(s.server || s.name); bump(s.server || s.name, ch.id) }
        }
      } catch (e) { r.err += ` meta/streams:${e.message}` }
    }
  } catch (e) { r.err += ` ${e.message}` }
  return r
}

describe.skipIf(!RUN)('auditoría profunda plurtasko', () => {
  it('catálogos + búsqueda + streams + servidores', async () => {
    const live = CHANNELS.filter(ch => !ch.disabled)
    const results = []
    const CONC = 6
    for (let i = 0; i < live.length; i += CONC) {
      results.push(...await Promise.all(live.slice(i, i + CONC).map(ch =>
        probe(ch).catch(e => ({ id: ch.id, err: String(e?.message || e), catalogs: [], catTotal: 0, search: -1, noise: 0, eps: 0, streams: 0, srvs: [] })))))
    }

    log('\n===== AUDITORÍA CANALES =====')
    let ok = 0
    for (const r of results) {
      const alive = r.catTotal > 0 || r.search > 0
      if (alive) ok++
      log(`${alive ? 'OK  ' : 'FAIL'} ${String(r.id).padEnd(22)} cat=[${(r.catalogs || []).join(',')}] q="${r.searchQ}" search=${r.search} noise=${r.noise} eps=${r.eps} streams=${r.streams}${r.err ? '  [' + r.err + ']' : ''}`)
      if (r.srvs?.length) log('      srv:', r.srvs.slice(0, 8).join(' | '))
    }
    log(`${ok}/${results.length} canales con contenido`)

    log('\n===== SERVIDORES EMITIDOS =====')
    for (const [srv, s] of [...serverStats.entries()].sort((a, b) => b[1].count - a[1].count)) {
      log(`${String(srv).padEnd(20)} ×${s.count}  [${[...s.channels].slice(0, 6).join(',')}]`)
    }
  }, 15 * 60 * 1000)
})
