// Liga F (Primera División Femenina) calendar — public 365scores web API.
// Marca has no calendar page for it (futbol/liga-f/calendario.html is 404)
// and Sofascore challenges with 403 from many IPs; 365scores covers Liga F
// (competition id 6220, season 17) with real round numbers, scores and
// team crests. Returns the same {round, matches} shape as
// MARCA_LEAGUES[].jornadas so normalizeMarcaMatch and the FCTV/DLive
// fusion work unchanged.

import { httpGetJson } from './httpClient.js'

const COMPETITION_ID = 6220
const API = (kind) =>
  `https://webws.365scores.com/web/games/${kind}/?appTypeId=5&langId=1` +
  `&timezoneName=Europe%2FMadrid&userCountryId=103&competitions=${COMPETITION_ID}`
const CREST = (id) =>
  `https://imagecache.365scores.com/image/upload/f_png,w_64,h_64,c_limit,q_auto:eco,d_Competitors:default1.png/v3/Competitors/${id}`

const CACHE_TTL = 6 * 60 * 60 * 1000
// A jornada with games today still open: scores move in minutes — short
// cache so the card refreshes on the next pass.
const CACHE_TTL_LIVE = 10 * 60 * 1000
let cache = null // { ts, ttl, jornadas }

// statusGroup observed: 2 = Scheduled, 4 = Ended, 3 = in progress.
const STATUS_LIVE = 3

// 365scores suffija "(W)" a los clubes femeninos ("Athletic Bilbao (W)") —
// quitarlo para que el matcher de equipos case con FCTV/DLive/Sofascore.
const stripW = (name) => (name || '').replace(/\s*\(W\)\s*$/, '')

function toMatch(g) {
  const score = g.homeCompetitor?.score ?? -1
  const away = g.awayCompetitor?.score ?? -1
  const live = g.statusGroup === STATUS_LIVE
  return {
    home: { id: g.homeCompetitor?.id ?? 0, name: stripW(g.homeCompetitor?.name), logo: g.homeCompetitor?.id ? CREST(g.homeCompetitor.id) : '' },
    away: { id: g.awayCompetitor?.id ?? 0, name: stripW(g.awayCompetitor?.name), logo: g.awayCompetitor?.id ? CREST(g.awayCompetitor.id) : '' },
    // Live games carry the running score like a finished one; scheduled
    // games have score -1.
    result: score >= 0 && away >= 0 ? `${score}-${away}` : null,
    ts: g.startTime ? Date.parse(g.startTime) : 0,
    _live: live,
    link: null,
  }
}

function toJornadas(games) {
  const byRound = new Map()
  for (const g of games) {
    if (!g.roundNum) continue
    if (!byRound.has(g.roundNum)) byRound.set(g.roundNum, [])
    byRound.get(g.roundNum).push(toMatch(g))
  }
  return [...byRound.entries()].sort((a, b) => a[0] - b[0])
    .map(([round, matches]) => ({ round, matches: matches.sort((a, b) => a.ts - b.ts) }))
}

/**
 * Jornadas actuales de Liga F: las últimas terminadas (ventana /results/)
 * más la próxima de la ventana /fixtures/. Mismo shape que las jornadas
 * del calendario Marca; [] cuando la API no responde (el fallback
 * Sofascore cubre entonces).
 */
export async function fetchLigaFCalendar(signal) {
  if (cache && Date.now() - cache.ts < cache.ttl) return cache.jornadas
  const [res, fx] = await Promise.all([
    httpGetJson(API('results'), {}, signal).catch(() => null),
    httpGetJson(API('fixtures'), {}, signal).catch(() => null),
  ])
  const done = toJornadas(res?.games || []).filter(j => j.matches.some(m => m.result))
  const next = toJornadas(fx?.games || []).filter(j => j.matches.some(m => !m.result))
  // Paridad con el scrape de Marca: últimas 3 jugadas + la siguiente.
  const jornadas = [...done.slice(-3), ...(next.length ? [next[0]] : [])]
  if (!jornadas.length) return []
  const open = jornadas.some(j => j.matches.some(m => !m.result && m.ts && m.ts - Date.now() < 24 * 3600 * 1000))
    || jornadas.some(j => j.matches.some(m => m._live))
  cache = { ts: Date.now(), ttl: open ? CACHE_TTL_LIVE : CACHE_TTL, jornadas }
  return jornadas
}
