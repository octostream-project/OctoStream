// Auditoría en vivo de plurtasko pensada para correr DENTRO del WebView de
// la app (CapacitorHttp + túnel WARP reales — la resolución DNS/TLS sale por
// el egress del túnel, igual que en uso real).
//
// Uso: window.__plurtaskoAudit(4) → devuelve { report, results, serverStats }
// y deja el informe formateado en console.log. `report` es el texto plano
// (para copiar/recoger por CDP). No corre nada al importar: solo se expone
// la función.

import { CHANNELS, BLOCKED_SERVERS } from './index.js'
import { matchesQueryLoose } from './scraper.js'
import { resolveEmbedWithMeta } from './resolver.js'
import { isWarpConnected, getWarpDetails, checkIpLeak, waitForWarp } from '../../../utils/warpStatus.js'

const TIMEOUT = 25000
const withTimeout = (p, ms, label = '') => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms${label ? ' ' + label : ''}`)), ms)),
])
const T = (p, label) => withTimeout(p, TIMEOUT, label)

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase() } catch { return '' } }
// Mismo criterio que isBlockedStream de index.js: hostname + server/name.
const isBlocked = (u, srv = '', name = '') => {
  const host = hostOf(u)
  const serverLower = String(srv || name || '').toLowerCase()
  return BLOCKED_SERVERS.some(b => {
    const t = b.toLowerCase()
    return (host && (host === t || host.endsWith('.' + t) || host.startsWith(t)))
      || (serverLower && serverLower.includes(t))
  })
}

async function probeChannel(ch, itemsPerChannel) {
  const r = {
    id: ch.id, catalogs: [], catTotal: 0, searchQ: '', search: -1, noise: 0,
    items: [], err: '',
  }
  try {
    for (const cat of ch.catalogs || []) {
      try {
        const items = await T(ch.getCatalog({ id: cat.id, skip: 0, top: 8 }), `cat ${cat.id}`)
        r.catalogs.push(`${cat.id.split('-').pop()}:${items.length}`)
        r.catTotal += items.length
        if (!r.searchQ && items.length) {
          const words = String(items[0].title || items[0].name).replace(/[():'\-–.,]/g, ' ').split(/\s+/).filter(w => w.length > 4)
          r.searchQ = words[0] || ''
        }
        // tomar hasta itemsPerChannel items del primer catálogo con contenido
        if (r.items.length < itemsPerChannel && items.length) {
          for (const it of items.slice(0, itemsPerChannel - r.items.length)) r.items.push({ item: it })
        }
      } catch (e) { r.catalogs.push(`${cat.id.split('-').pop()}:ERR`) }
    }
    if (ch.search && r.searchQ) {
      try {
        const res = await T(ch.search({ query: r.searchQ, type: ch.types?.[0], originalName: '' }), 'search')
        r.search = res.length
        r.noise = res.filter(it => !matchesQueryLoose(r.searchQ, it.title || it.name)).length
      } catch (e) { r.err += ` search:${e.message}` }
    }
    // meta + streams por cada item (hasta itemsPerChannel)
    for (const slot of r.items) {
      try {
        const meta = ch.getMeta ? await T(ch.getMeta({ id: slot.item.id }), 'meta') : null
        slot.eps = meta?.episodes?.length || 0
        const sid = slot.eps ? meta.episodes[0].id : slot.item.id
        const ss = ch.getStreams ? await T(ch.getStreams({ id: sid }), 'streams') : []
        slot.streams = ss.length
        slot.srvs = ss.slice(0, 8).map(s => s.server || s.name)
        slot.urls = ss.map(s => s.url).filter(Boolean)
        const bad = ss.filter(s => !s.url || !s.name)
        if (bad.length) slot.err = `${bad.length}streamSinCampos`
        slot.blocked = ss.filter(s => isBlocked(s.url || '', s.server || s.name)).length
      } catch (e) { slot.err = e.message; slot.streams = -1 }
    }
  } catch (e) { r.err += ` ${e.message}` }
  return r
}

async function probeResolvers(embedByHost) {
  // Un embed real por host — misma filosofía que _auditSrv.
  const out = new Map()
  const hosts = [...embedByHost.entries()]
  const CONC = 4
  for (let i = 0; i < hosts.length; i += CONC) {
    await Promise.all(hosts.slice(i, i + CONC).map(async ([host, { url, chId }]) => {
      if (isBlocked(url, chId)) { out.set(host, { st: 'BLOCKED', chId }); return }
      if (/\.(?:torrent|magnet)(\?|$)|^magnet:/i.test(url)) { out.set(host, { st: 'TORRENT', chId }); return }
      try {
        const { url: direct } = await withTimeout(resolveEmbedWithMeta(url), 40000, host)
        // direct puede ser el Symbol DEAD_LINK (resolver detectó enlace muerto)
        if (typeof direct === 'symbol') { out.set(host, { st: 'DEAD', chId }); return }
        out.set(host, { st: direct ? 'OK' : 'FAIL', direct: (direct || '').slice(0, 90), chId })
      } catch (e) { out.set(host, { st: 'ERR', err: e.message, chId }) }
    }))
  }
  return out
}

export async function runPlurtaskoAudit(itemsPerChannel = 4) {
  const lines = []
  const log = (...a) => { const s = a.join(' '); lines.push(s); console.log(s) }

  await refreshWarpSafe()
  const warp = isWarpConnected()
  const details = await getWarpDetails().catch(() => null)
  const leak = await checkIpLeak().catch(() => null)
  log(`WARP: ${warp ? 'ON' : 'OFF'} ${details ? JSON.stringify(details).slice(0, 200) : ''}`)
  if (leak) log(`IP-LEAK: ${JSON.stringify(leak).slice(0, 200)}`)

  const live = CHANNELS.filter(ch => !ch.disabled)
  const results = []
  const CONC = 5
  for (let i = 0; i < live.length; i += CONC) {
    results.push(...await Promise.all(live.slice(i, i + CONC).map(ch =>
      probeChannel(ch, itemsPerChannel)
        .catch(e => ({ id: ch.id, err: String(e?.message || e), catalogs: [], catTotal: 0, search: -1, noise: 0, items: [] })))))
  }

  log('\n===== AUDITORÍA CANALES (móvil) =====')
  let ok = 0
  const embedByHost = new Map()
  for (const r of results) {
    const alive = r.catTotal > 0 || r.search > 0
    if (alive) ok++
    const itemStr = (r.items || []).map(s =>
      `eps:${s.eps ?? '-'} st:${s.streams ?? '-'}${s.blocked ? ` (${s.blocked}blk)` : ''}`).join(' | ')
    log(`${alive ? 'OK  ' : 'FAIL'} ${String(r.id).padEnd(22)} cat=[${(r.catalogs || []).join(',')}] q="${r.searchQ}" search=${r.search} noise=${r.noise}  items[${itemStr}]${r.err ? '  [' + r.err + ']' : ''}`)
    for (const s of r.items || []) {
      if (s.srvs?.length) log(`      srv: ${s.srvs.join(' | ')}`)
      for (const u of s.urls || []) {
        const h = hostOf(u)
        if (h && !embedByHost.has(h)) embedByHost.set(h, { url: u, chId: r.id })
      }
      if (s.err) log(`      item-err: ${s.err}`)
    }
  }
  log(`${ok}/${results.length} canales con contenido`)

  log('\n===== RESOLUCIÓN EMBEDS (1 por host) =====')
  const resolved = await probeResolvers(embedByHost)
  const groups = {}
  for (const [host, v] of [...resolved.entries()].sort()) {
    groups[v.st] = (groups[v.st] || 0) + 1
    log(`${v.st.padEnd(8)} ${host.padEnd(28)} [${v.chId}]${v.direct ? ' → ' + v.direct : ''}${v.err ? ' ' + v.err : ''}`)
  }
  log(`Resumen: ${Object.entries(groups).map(([k, v]) => `${k}:${v}`).join(' ')}`)

  const report = lines.join('\n')
  return { report, results, resolved: Object.fromEntries(resolved) }
}

async function refreshWarpSafe() {
  try {
    const { refreshWarpStatus } = await import('../../../utils/warpStatus.js')
    await refreshWarpStatus()
    await waitForWarp(8000).catch(() => {})
  } catch { /* sin warp — el audit igual corre y muestra el estado OFF */ }
}
