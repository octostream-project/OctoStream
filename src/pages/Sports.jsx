import { useEffect, useMemo, useRef, useState, memo } from 'react'
import { pluginManager } from '../plugins/manager.js'
import VideoPlayer from '../components/VideoPlayer.jsx'
import LogoLoader from '../components/LogoLoader.jsx'

import EmptyState from '../components/ui/EmptyState.jsx'
import Modal from '../components/ui/Modal.jsx'
import { useTranslation } from '../i18n/index.js'
import { Trophy, AlertCircle, ArrowLeft, Play, Goal, Dribbble, CircleDot, Gauge, Shield, Flag, Snowflake, Zap, Swords, Bike, Hand, CalendarDays, ChevronLeft, ChevronRight, Radio } from 'lucide-react'
import { CAL_LEAGUES, MARCA_TO_SOFA } from '../data/sportsLeagues.js'
import { fetchMarcaCalendar, MARCA_SLUGS } from '../utils/marcaLive.js'
import { fetchLigaFCalendar } from '../utils/ligafLive.js'
import { teamsMatch, teamsMatchFuzzy, leagueKey, normTeam } from '../utils/teamMatch.js'
import { enrichLogos, fetchLeagueEvents } from '../utils/sofascore.js'
import { fctvEmbedFallbacks, fctvLookupItem, fctvWarmupSitemap } from '../plugins/bundled/fctv/index.js'
import { sortLinks, isGenericLabel, rewriteToPlayer } from '../plugins/bundled/dlive/parse.js'
import { matchesForSportsView, preferFctvMatchDate } from '../utils/sportsMatch.js'

const SPORTS_PLUGIN = 'fctv'
const DLIVE_PLUGIN = 'dlive'
const OFFSIDE_PLUGIN = 'offside'
const MATCHORA_PLUGIN = 'matchora'
const SXHD_PLUGIN = 'streamxhd'

// Referer mínimo de un enlace scrapeado cuando la fuente no lo declara:
// el origen del documento del player (con slash, como envía un navegador).
const originReferer = (u) => {
  try {
    const origin = new URL(u).origin
    return origin && origin !== 'null' ? `${origin}/` : ''
  } catch { return '' }
}

// Un partido finalizado permanece 5 min marcado FINALIZADO en su liga y
// luego se retira de la lista. Se detecta por transición: era live en la
// carga anterior y ahora ya no lo está (la API lo quita o pierde el stream).
const FINISHED_LINGER_MS = 5 * 60 * 1000
const prevLiveItems = new Map()   // id → { catId, item }
const finishedMatches = new Map() // id → { at, catId, item }

// Snapshot en memoria por pestaña: al volver a un catálogo se pinta al
// instante con lo último conocido y se refresca en segundo plano (stale-
// while-revalidate). Los items ya llegan enriquecidos con escudos.
const catalogSnapshot = new Map() // catId → { items, ts }
const SNAPSHOT_TTL = 10 * 60 * 1000
const TRIED_STREAM_TTL_MS = 30 * 60 * 1000

// Marcador pegajoso por partido (pareja de equipos normalizada): el
// proveedor a veces devuelve el score en una pasada y lo omite en la
// siguiente — sin memoria la tarjeta lo mostraba unos segundos y lo
// perdía en el refresco silencioso de 60s.
const scoreMemory = new Map() // key → { score, ts }
const SCORE_MEM_TTL = 6 * 60 * 60 * 1000
const scoreKey = (i) => {
  const a = i._home?.name, b = i._away?.name
  if (!a || !b) return null
  // El par de equipos solo colisiona en ida/vuelta o competiciones paralelas;
  // la liga y el dÃ­a desambigÃºan sin romper pequeÃ±as diferencias de horario
  // entre proveedores.
  const day = i._matchDate ? new Date(i._matchDate).toISOString().slice(0, 10) : ''
  const lg = leagueKey(i._league?.name || '') || String(i._league?.name || '').toLowerCase()
  return [normTeam(a), normTeam(b)].sort().join('|') + `|${lg}|${day}`
}
const applyStickyScores = (list) => {
  const now = Date.now()
  for (const it of list) {
    const k = scoreKey(it)
    if (!k) continue
    if (it._score?.home != null && it._score?.away != null) {
      scoreMemory.set(k, { score: it._score, ts: now })
    } else {
      const mem = scoreMemory.get(k)
      if (mem && now - mem.ts < SCORE_MEM_TTL) it._score = mem.score
      else scoreMemory.delete(k)
    }
  }
  return list
}

// Mismo partido = mismo PAR de equipos, sin importar quién figura como local.
// FCTV usa el orden oficial del fixture pero DLive parsea "A vs B" del título
// — cuando el orden difiere, el merge no casaba y el partido salía dos veces
// (el mismo equipo aparecía en "dos partidos diferentes"). Si ambos traen
// fecha y difieren >6h son partidos distintos (ida/vuelta, doble jornada).
const WOMEN_RE = /femenin|feminine|women|ladies|liga f\b/i
const isWomen = (item) => WOMEN_RE.test(item._home?.name || '') ||
  WOMEN_RE.test(item._away?.name || '') || WOMEN_RE.test(item._league?.name || '')

// Filiales: "Athletic Bilbao B", "Real Madrid Castilla", "Barça Atlètic",
// "Bayern II", "U21/U23", "reserves" — compiten en otra liga y NO deben
// fundirse con el primer equipo aunque el nombre case por includes.
const B_TEAM_RE = /(?:\s|\-)b$|\breserv|\bu2[0-3]\b|\bjuvenil|\bcastilla\b|\batletic\b|\bii{1,2}\b|cantera/i
const isBTeam = (item) => B_TEAM_RE.test(item._home?.name || '') ||
  B_TEAM_RE.test(item._away?.name || '') || B_TEAM_RE.test(item._league?.name || '')

// DLive solo conoce la hora ("21:00") y le asigna la fecha de HOY aunque el
// partido sea mañana: la comparación por timestamp absoluto separaría un
// duplicado real. Por eso, cuando uno de los lados es DLive, se acepta
// también la misma hora circular (mod 24h). Entre fuentes con fecha real
// (FCTV, Marca) >6h sigue siendo partido distinto.
function closeInTime(a, b) {
  if (!a._matchDate || !b._matchDate) return true
  const H = 3600 * 1000, DAY = 24 * H
  const diff = Math.abs(a._matchDate - b._matchDate)
  if (diff <= 6 * H) return true
  if (a.pluginId !== DLIVE_PLUGIN && b.pluginId !== DLIVE_PLUGIN) return false
  const circ = Math.min(diff % DAY, DAY - (diff % DAY))
  return circ <= 3 * H
}

function sameMatchUncached(a, b) {
  const ah = a._home?.name, aa = a._away?.name, bh = b._home?.name, ba = b._away?.name
  if (!ah || !aa || !bh || !ba) return false
  // Descalificadores baratos primero: la mayor�a de los pares de un cat�logo
  // difieren en horario o categor�a y caen aqu� sin tocar strings ni el DP
  // de Levenshtein (el dedupe es O(n�) � este orden lo hace viable).
  if (!closeInTime(a, b)) return false
  if (isWomen(a) !== isWomen(b)) return false
  if (isBTeam(a) !== isBTeam(b)) return false
  const direct = teamsMatch(ah, bh) && teamsMatch(aa, ba)
  const swapped = teamsMatch(ah, ba) && teamsMatch(aa, bh)
  // Segundo nivel: ambos equipos casan con tolerancia a transliteración
  // ("Al Hazm"="Al-Hazem", "Quadisiya"="Qadisiya" — Levenshtein ≤2).
  const directF = teamsMatchFuzzy(ah, bh) && teamsMatchFuzzy(aa, ba)
  const swappedF = teamsMatchFuzzy(ah, ba) && teamsMatchFuzzy(aa, bh)
  if (!direct && !swapped && !directF && !swappedF) {
    // Fallback: las fuentes transliteran distinto al mismo equipo
    // ("Abou Qir Fertilizers SC" FCTV vs "Abu Qair Semad" DLive). Si un
    // equipo casa y liga+hora coinciden es el mismo partido — un club
    // solo disputa un encuentro por jornada dentro de su liga.
    const lk = (i) => leagueKey(i._league?.name || '')
    const oneTeam = teamsMatch(ah, bh) || teamsMatch(ah, ba) ||
      teamsMatch(aa, ba) || teamsMatch(aa, bh)
    if (!lk(a) || lk(a) !== lk(b) || !oneTeam) return false
  }
  // Horario y categoria ya validados al inicio - mismo partido.
  return true
}

// Memoización por ENTRADAS relevantes, no por objeto: mergeAll reconstruye
// copias en cada pintado progresivo, así que un WeakMap no servía. No se usa
// un índice por pairKey exacto porque la lógica admite substrings, orden
// local/visitante invertido, Levenshtein y el fallback de un solo equipo —
// cualquier índice de ese tipo dejaría fuera candidatos reales. La caché de
// pares elimina el coste repetido de regex/Levenshtein en cada repintado sin
// cambiar ni una sola decisión de matching.
const SAME_MATCH_CACHE_MAX = 12000
const sameMatchCache = new Map()
const matchInputKey = (i) => JSON.stringify([
  i._home?.name || '', i._away?.name || '', i._matchDate || 0,
  i.pluginId || '', i._league?.name || '',
])
export function sameMatch(a, b) {
  const ka = matchInputKey(a)
  const kb = matchInputKey(b)
  const key = ka < kb ? `${ka}\u001e${kb}` : `${kb}\u001e${ka}`
  const hit = sameMatchCache.get(key)
  if (hit !== undefined) return hit
  const out = sameMatchUncached(a, b)
  if (sameMatchCache.size >= SAME_MATCH_CACHE_MAX) sameMatchCache.clear()
  sameMatchCache.set(key, out)
  return out
}

// Índice de candidatos por horario. closeInTime es una condición necesaria
// de sameMatch, así que podemos descartar sin evaluar fuzzy/strings cualquier
// par que la incumpla. No se indexa por equipos: substrings, orden invertido,
// Levenshtein y fallback de un equipo harían incompleto un pairKey exacto.
const DAY_MS = 24 * 3600 * 1000
const MATCH_CLOCK_WINDOW_MS = 3 * 3600 * 1000
const MATCH_ABS_WINDOW_MS = 6 * 3600 * 1000
const todMs = (ts) => ((ts % DAY_MS) + DAY_MS) % DAY_MS
const lowerBound = (arr, value, key) => {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid][key] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}
const insertSorted = (arr, entry, key) => {
  arr.splice(lowerBound(arr, entry[key], key), 0, entry)
}
const collectRange = (arr, lo, hi, key, out) => {
  for (let i = lowerBound(arr, lo, key); i < arr.length && arr[i][key] <= hi; i++) out.add(arr[i].item)
}
const collectCircularRange = (arr, center, radius, out) => {
  const c = todMs(center)
  const lo = c - radius
  const hi = c + radius
  if (lo < 0) {
    collectRange(arr, lo + DAY_MS, DAY_MS - 1, 'tod', out)
    collectRange(arr, 0, hi, 'tod', out)
  } else if (hi >= DAY_MS) {
    collectRange(arr, lo, DAY_MS - 1, 'tod', out)
    collectRange(arr, 0, hi - DAY_MS, 'tod', out)
  } else {
    collectRange(arr, lo, hi, 'tod', out)
  }
}
export function createMatchCandidateIndex() {
  const groups = {
    non: { byTime: [], byTod: [] },
    dlive: { byTime: [], byTod: [] },
  }
  const undated = []
  const all = []
  const addToGroup = (g, item) => {
    const entry = { item, ts: item._matchDate, tod: todMs(item._matchDate) }
    insertSorted(g.byTime, entry, 'ts')
    insertSorted(g.byTod, entry, 'tod')
  }
  const collectGroup = (g, center, circular, out) => {
    collectRange(g.byTime, center - MATCH_ABS_WINDOW_MS, center + MATCH_ABS_WINDOW_MS, 'ts', out)
    if (circular) collectCircularRange(g.byTod, center, MATCH_CLOCK_WINDOW_MS, out)
  }
  return {
    add(item) {
      all.push(item)
      if (!item._matchDate) undated.push(item)
      else addToGroup(item.pluginId === DLIVE_PLUGIN ? groups.dlive : groups.non, item)
    },
    candidates(item) {
      if (!item._matchDate) return all.slice()
      const out = new Set(undated)
      const itemIsDlive = item.pluginId === DLIVE_PLUGIN
      // non↔non exige ventana absoluta de 6h. Si uno de los lados es DLive
      // también vale la hora circular (DLive fabrica "hoy" para partidos de
      // mañana), reproducida exactamente por el índice de hora-del-día.
      collectGroup(groups.non, item._matchDate, itemIsDlive, out)
      collectGroup(groups.dlive, item._matchDate, true, out)
      return [...out]
    },
  }
}

// Quita duplicados del mismo partido dentro de la lista final (pueden venir
// del propio FCTV con distinto matchId, o de DLive con nombres que casan por
// includes en un sentido pero no en el otro). Gana el primero —FCTV va antes
// que DLive—, heredando lo que el duplicado aporte (links DLive, escudos).
export function dedupeMatches(items) {
  const out = []
  const index = createMatchCandidateIndex()
  for (const item of items) {
    const dup = index.candidates(item).find(o => sameMatch(o, item))
    if (!dup) { out.push(item); index.add(item); continue }
    // El duplicado aporta sus links DLive al item que se queda (puede ser el
    // propio item DLive o un FCTV con _dliveItem ya asignado).
    const dItem = item.pluginId === DLIVE_PLUGIN ? item : item._dliveItem
    if (dItem) {
      if (!dup._dliveItem) {
        dup._dliveItem = dItem
      } else if (Array.isArray(dItem._links) && Array.isArray(dup._dliveItem._links)) {
        const urls = new Set(dup._dliveItem._links.map(l => l.url))
        for (const l of dItem._links) if (!urls.has(l.url)) dup._dliveItem._links.push(l)
      }
    }
    if (!dup._fctvItem) {
      // Si el duplicado ES el item FCTV, adjuntarlo él mismo (antes solo se
      // propagaba _fctvItem ya existente: cuando ganaba la tarjeta DLive la
      // fuente FCTV se perdía y el picker solo listaba DLive).
      const fItem = item.pluginId === DLIVE_PLUGIN ? item._fctvItem
        : (item.type === 'marca' ? item._fctvItem : item)
      if (fItem) dup._fctvItem = fItem
    }
    // Las fuentes auxiliares tampoco se pierden cuando el duplicado que se
    // descarta era quien las portaba.
    for (const key of ['_offsideItem', '_matchoraItem', '_sxhdItem']) {
      if (!dup[key] && item[key]) dup[key] = item[key]
    }
    const itemLive = item._isLive || item._dliveItem?._isLive || item._offsideItem?._isLive
      || item._matchoraItem?._isLive || item._sxhdItem?._isLive
    if (!dup._isLive && itemLive) dup._isLive = true
    for (const side of ['_home', '_away']) {
      if (dup[side] && !dup[side].logo && item[side]?.logo) dup[side].logo = item[side].logo
    }
    if (dup._league && !dup._league.logo && item._league?.logo) dup._league.logo = item._league.logo
    if (!dup._score && item._score) dup._score = item._score
  }
  return out
}

function trackFinished(merged, catId) {
  const now = Date.now()
  const liveIds = new Set()
  for (const i of merged) {
    if (i._isLive) { liveIds.add(i.id); prevLiveItems.set(i.id, { catId, item: i }) }
  }
  for (const [id, prev] of prevLiveItems) {
    if (prev.catId !== catId || liveIds.has(id)) continue
    if (!finishedMatches.has(id)) {
      // Si la API sigue listándolo (ya no live), conservar el objeto actual:
      // lleva el marcador final fresco.
      const cur = merged.find(i => i.id === id)
      // Si el catálogo primario falló en este refresco pero otro proveedor
      // sigue teniendo el mismo partido EN DIRECTO, no es un finalizado:
      // marcarlo inyectaba un ghost FINALIZADO sobre un partido en juego.
      const twinLive = merged.some(i => i.id !== id && i._isLive && sameMatch(i, prev.item))
      if (twinLive) continue
      // Un partido que aún no ha empezado no puede haber finalizado: el
      // proveedor lo marcó live antes de tiempo (FCTV lo lista ~5 min
      // antes del saque) y luego lo retiró. Vuelve a render normal con
      // su hora de inicio.
      const md = (cur || prev.item)._matchDate
      if (md && md > now) { prevLiveItems.delete(id); continue }
      finishedMatches.set(id, { at: now, catId, item: cur || prev.item })
    }
    prevLiveItems.delete(id)
  }
  for (const [id, f] of finishedMatches) {
    if (now - f.at > FINISHED_LINGER_MS) finishedMatches.delete(id)
  }
}

// Orden de ligas en la vista de categorías: españolas primero (LaLiga,
// Segunda, Copa del Rey), luego Champions y el resto de competiciones UEFA,
// después las grandes ligas europeas y por último el resto del mundo.
const LEAGUE_ORDER = [
  { re: /laliga ea|la liga|laliga|primera divisi/, not: /hyper|segunda|\b2\b|rfef|federac|women|femen/ },
  { re: /hypermotion|la ?liga 2|segunda divisi/, not: /federac|rfef|women|femen/ },
  { re: /liga f\b|liga femenina|primera divisi.*femen|femenina|femenino|copa de la reina|supercopa.*femen|spain.*women|women.*spain/ },
  { re: /primera (federaci|rfef)|1[aª]? ?federac|primer?a fed/, not: /femen|women/ },
  { re: /segunda (federaci|rfef)|2[aª]? ?federac/, not: /femen|women/ },
  { re: /tercera (federaci|rfef)|3[aª]? ?federac/, not: /femen|women/ },
  { re: /copa del rey|supercopa/, not: /femen/ },
  { re: /champions league/, not: /afc|caf|women|youth|qualif|asian|concacaf|oceania|\btwo\b/ },
  { re: /europa league/, not: /conference/ },
  { re: /conference league/ },
  { re: /premier league/, not: /russian|egyptian|ukrain|saudi|indian|scottish|women|reserve/ },
  { re: /\bserie a\b/, not: /brazil|ecuador|women|primavera/ },
  { re: /bundesliga/, not: /\b2\b|austria|women|liga 3/ },
  { re: /\bligue 1\b/, not: /women|reserve/ },
  { re: /eredivisie/ },
  { re: /primeira|liga portugal/ },
  { re: /fa cup|copa italia|coppa italia|dfb pokal|coupe de france/ },
  { re: /championship/ },
  { re: /brasileir|brazilian serie a|libertadores|sudamericana|argentin|liga mx|\bmls\b|saudi/ },
]
const leagueRank = (name) => {
  const n = String(name || '').toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
  const i = LEAGUE_ORDER.findIndex(r => r.re.test(n) && !(r.not && r.not.test(n)))
  return i === -1 ? LEAGUE_ORDER.length : i
}
const leagueGroupCmp = (a, b) => {
  const diff = leagueRank(a.name) - leagueRank(b.name)
  if (diff) return diff
  const aLive = a.items.some(i => i._isLive) ? 1 : 0
  const bLive = b.items.some(i => i._isLive) ? 1 : 0
  return bLive - aLive || a.name.localeCompare(b.name)
}

// Alias: nombre de liga Marca → regex sobre el nombre de liga FCTV
// normalizado, con exclusiones (p.ej. "Premier League" no debe casar con
// "Russian Premier League" ni "Serie A" con "Brazilian Serie A").
const MARCA_TO_FCTV = {
  'LaLiga EA Sports': { re: /\bla liga\b|\blaliga\b/, not: /hyper|segunda|\b2\b|rfef|federac|women/ },
  'LaLiga Hypermotion': { re: /hypermotion|la liga 2|laliga 2|segunda division/ },
  'Premier League': { re: /premier league/, not: /russian|egyptian|ukrain|saudi|indian|burundi|scottish|women|\b2\b|reserve/ },
  'Serie A': { re: /\bserie a\b/, not: /brazil|ecuador|women|primavera/ },
  'Bundesliga': { re: /bundesliga/, not: /\b2\b|austria|women|liga 3/ },
  'Ligue 1': { re: /\bligue 1\b/, not: /women|reserve/ },
  'Champions League': { re: /champions league/, not: /afc|caf|women|youth|qualif|two|asian|concacaf|oceania/ },
  'Europa League': { re: /europa league/, not: /conference/ },
  // Ligas extra (Sofascore): fundir los directos FCTV/DLive equivalentes en
  // su tarjeta. Los nombres llegan con tilde ("Federación") — regex tolerante.
  'Primera Federación': { re: /primera (rfef|federaci[oó]n)|1[aª]?\s*(rfef|federac)/, not: /femen|women/ },
  'Segunda Federación': { re: /segunda (rfef|federaci[oó]n)|2[aª]?\s*(rfef|federac)/, not: /femen|women/ },
  'Liga F': { re: /liga f\b|liga femenina|primera divisi[oó]n femenina|femenina/, not: /copa|supercopa|primera|segunda|tercera|juvenil/ },
  'Copa del Rey': { re: /copa del rey/, not: /femen|reina|women/ },
  'Supercopa de España': { re: /supercopa/, not: /femen|women/ },
}

// Comparación de nombres de equipo (Marca ↔ FCTV) en utils/teamMatch.js.

// Marca publica la hora en horario de España. Convertir ese wall-time a
// UTC con el offset de Europe/Madrid de la fecha — construirlo con
// `new Date(y,m,d,hh,mi)` lo interpretaba en la zona del dispositivo y en
// LATAM el partido quedaba desplazado 5-8h (bloqueado como "no empezado").
function madridDateTimeToUtc(year, month, day, hour, minute) {
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(guess))
    const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, +x.value]))
    return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess)
  } catch {
    return guess
  }
}

// Normaliza un partido del calendario de Marca al formato de tarjeta.
// date="DD/MM" time="HH:MM" sin año: se deduce del año de temporada.
function normalizeMarcaMatch(m, round, leagueSlug, idx) {
  let matchDate = 0
  if (m.ts) matchDate = m.ts
  else if (m.date) {
    const [dd, mm] = m.date.split('/').map(Number)
    const now = new Date()
    const seasonYear = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1
    const year = mm >= 7 ? seasonYear : seasonYear + 1
    const [hh, mi] = (m.time || '00:00').split(':').map(Number)
    matchDate = madridDateTimeToUtc(year, mm, dd, hh, mi)
  }
  let score = null
  if (m.result) {
    const [h, a] = m.result.split('-').map(Number)
    if (!isNaN(h) && !isNaN(a)) score = { home: h, away: a }
  }
  return {
    id: `marca-${leagueSlug}-j${round}-${m.home.id || m.home.name}-${m.away.id || m.away.name}-${idx}`,
    type: 'marca',
    name: `${m.home.name} vs ${m.away.name}`,
    _sofaSport: 'football',
    _home: { name: m.home.name, logo: m.home.logo },
    _away: { name: m.away.name, logo: m.away.logo },
    _score: score,
    _matchDate: matchDate,
    _isLive: !!m._live,
    _round: round,
    link: m.link,
    _idx: idx,
  }
}

// Eventos de Sofascore → misma forma {round, matches} que las jornadas del
// calendario Marca, así normalizeMarcaMatch y la fusión FCTV/DLive sirven
// igual. m.ts lleva el kickoff exacto y m._live el estado en directo.
// Las ligas del calendario (CAL_LEAGUES, MARCA_TO_SOFA) viven en
// data/sportsLeagues.js — las comparte el plan de carga en background.

function sofaToJornadas(events) {
  const byRound = new Map()
  for (const e of events) {
    if (!e.round) continue
    if (!byRound.has(e.round)) byRound.set(e.round, [])
    byRound.get(e.round).push({
      home: { name: e.home, logo: e.homeImg },
      away: { name: e.away, logo: e.awayImg },
      result: e.homeScore != null ? `${e.homeScore}-${e.awayScore}` : null,
      ts: e.ts,
      _live: e.status === 'inprogress',
      name: e.roundName,
    })
  }
  return [...byRound.entries()].sort((a, b) => a[0] - b[0])
    .map(([round, matches]) => ({
      round,
      name: matches[0].name || null,
      matches: matches.sort((a, b) => a.ts - b.ts),
    }))
}

function formatKickoff(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return `Hoy ${time}`
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${time}`
}

// Ventana "próximo a empezar": los partidos que arrancan en los próximos
// 20 min se muestran como EN DIRECTO aunque el proveedor aún no los marque
// — así sus canales/enlaces ya están visibles y scrapeados antes del saque.
const LIVE_EARLY_MS = 20 * 60 * 1000

// Icono del deporte cuando no hay escudo/foto (como hace la propia FCTV):
// por sportType numérico (FCTV) o slug de Sofascore (DLive). Marca es fútbol.
const SPORT_ICON_BY_TYPE = {
  1: Goal, 2: Dribbble, 3: CircleDot, 4: CircleDot, 6: CircleDot,
  7: Gauge, 8: Shield, 9: Shield, 10: Flag, 11: Snowflake,
  12: Zap, 13: CircleDot, 14: Swords, 15: Bike, 16: Hand,
}
const SPORT_ICON_BY_SLUG = {
  football: Goal, basketball: Dribbble, tennis: CircleDot, baseball: CircleDot,
  cricket: CircleDot, motorsport: Gauge, rugby: Shield,
  'american-football': Shield, 'aussie-rules': Flag, 'ice-hockey': Snowflake,
  badminton: Zap, volleyball: CircleDot, mma: Swords, cycling: Bike,
  handball: Hand,
}
const sportIconFor = (item) =>
  SPORT_ICON_BY_TYPE[item?._sportType]
  || SPORT_ICON_BY_SLUG[item?._sofaSport]
  || (item?.type === 'marca' ? Goal : Trophy)

// Escudo con cadena de respaldo: logo → logoAlt (parejas de dobles existen
// como "team" en Sofascore) → icono del deporte.
const TeamLogo = memo(function TeamLogo({ logo, logoAlt, Icon, iconClass = 'w-8 h-8' }) {
  const urls = useMemo(() => [logo, logoAlt].filter(Boolean), [logo, logoAlt])
  const [idx, setIdx] = useState(0)
  useEffect(() => setIdx(0), [logo, logoAlt])
  if (!urls.length || idx >= urls.length) {
    const I = Icon || Trophy
    return <I className={`${iconClass} text-dark-500`} aria-hidden="true" />
  }
  return (
    <img
      key={urls[idx]}
      src={urls[idx]}
      alt=""
      loading="lazy"
      onError={() => setIdx(i => i + 1)}
      className="max-w-full max-h-full object-contain"
    />
  )
})

// Tarjeta grande de partido: escudos de ambos equipos, marcador/hora y estado.
const MatchCard = memo(function MatchCard({ item, resolving, onPlay, liveLabel, finishedLabel, loadingLabel, initial }) {
  const home = item._home
  const away = item._away
  const score = item._score
  const hasScore = score?.home != null && score?.away != null
  const kickoff = formatKickoff(item._matchDate)
  // EN DIRECTO también si el saque es en ≤20 min (el proveedor suele
  // marcarlo live unos minutos tarde).
  const live = item._isLive
    || (item._matchDate && item._matchDate - Date.now() <= LIVE_EARLY_MS
        && item._matchDate - Date.now() > -LIVE_EARLY_MS)
  const SportIcon = sportIconFor(item)
  // Eventos sin equipos (sorteos, ceremonias — StreamXHD los trae con solo
  // title): la tarjeta vs los renderizaba "— vs —" con solo la hora.
  const noTeams = !home?.name && !away?.name
  // Un finalizado con kickoff en el futuro es un falso positivo (el proveedor
  // lo marcó live antes del saque): mostrar la hora, no FINALIZADO.
  // Con marcador ya es un resultado: FINALIZADO aunque la fecha sea la
  // fabricada "hoy" de DLive — el chip de hora engañaba ("ayer" → "Hoy").
  // Excepción: un live con marcador en juego (1-0) sigue siendo EN DIRECTO.
  const finished = (item._justFinished || (hasScore && !live))
    && (!item._matchDate || item._matchDate <= Date.now())

  const statusBlock = (
    <div className="flex flex-col items-center gap-1 flex-shrink-0 px-1">
      {hasScore ? (
        <span className="text-2xl font-bold text-white tabular-nums">
          {score.home} - {score.away}
        </span>
      ) : !noTeams ? (
        <span className="text-lg font-semibold text-dark-300">vs</span>
      ) : null}
      {live ? (
        <span className="flex items-center gap-1.5">
          <span className="text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/30 px-2 py-0.5 rounded-full">
            {liveLabel}
          </span>
          {kickoff && (
            <span className="text-xs text-dark-300 bg-dark-700/60 px-2 py-0.5 rounded-full tabular-nums">
              {kickoff}
            </span>
          )}
        </span>
      ) : finished ? (
        <span className="text-xs font-bold text-dark-300 bg-dark-700/80 border border-dark-600 px-2 py-0.5 rounded-full">
          {finishedLabel}
        </span>
      ) : kickoff ? (
        <span className="text-xs text-dark-300 bg-dark-700/60 px-2 py-0.5 rounded-full tabular-nums">
          {kickoff}
        </span>
      ) : null}
      <span className="flex items-center gap-1.5">
        {!finished && (item._fctvItem || item._dliveItem || item._sxhdItem || item.type !== 'marca') && (
          <Play size={14} className="text-primary-400" aria-label="Streams disponibles" />
        )}
      </span>
    </div>
  )

  return (
    <button
      type="button"
      tabIndex={0}
      data-tv-card
      data-match-id={item.id}
      {...(initial ? { 'data-tv-initial': true } : {})}
      onClick={() => { if (!finished) onPlay(item) }}
      disabled={resolving}
      className="card group p-4 flex flex-col items-center gap-3 text-center w-full disabled:opacity-60"
    >
      {noTeams ? (
        <div className="flex flex-col items-center gap-2 w-full">
          <div className="w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center">
            <TeamLogo logo={item.poster || item._league?.logo} Icon={SportIcon} />
          </div>
          <span className="text-sm font-medium text-white leading-tight line-clamp-2 break-words w-full">
            {item.title || item.name}
          </span>
          {item._league?.name && (
            <span className="text-xs text-dark-400 line-clamp-1">{item._league.name}</span>
          )}
          {statusBlock}
        </div>
      ) : (
      <div className="flex items-center justify-center gap-4 w-full">
        <div className="flex-1 flex flex-col items-center gap-2 min-w-0">
          <div className="w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center">
            <TeamLogo logo={home?.logo} logoAlt={home?.logoAlt} Icon={SportIcon} />
          </div>
          <span className="text-sm font-medium text-white leading-tight line-clamp-2 break-words w-full">
            {home?.name || '—'}
          </span>
        </div>

        {statusBlock}

        <div className="flex-1 flex flex-col items-center gap-2 min-w-0">
          <div className="w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center">
            <TeamLogo logo={away?.logo} logoAlt={away?.logoAlt} Icon={SportIcon} />
          </div>
          <span className="text-sm font-medium text-white leading-tight line-clamp-2 break-words w-full">
            {away?.name || '—'}
          </span>
        </div>
      </div>
      )}

      {resolving && (
        <span className="text-xs text-primary-400">{loadingLabel}</span>
      )}
    </button>
  )
})

// Tarjeta de categoría de liga: logo + nombre + nº de partidos.
const LeagueCard = memo(function LeagueCard({ group, onOpen, matchesLabel, liveLabel, initial }) {
  const liveCount = group.items.filter(i => i._isLive).length
  const isLiveAll = !!group.liveAll
  const GroupIcon = sportIconFor(group.items[0])
  return (
    <button
      type="button"
      tabIndex={0}
      data-tv-card
      {...(initial ? { 'data-tv-initial': true } : {})}
      onClick={() => onOpen(group)}
      className={`card group p-5 flex flex-col items-center gap-3 text-center w-full ${isLiveAll ? 'border border-red-500/40 bg-red-500/5' : ''}`}
    >
      <div className="w-20 h-20 sm:w-24 sm:h-24 flex items-center justify-center">
        {isLiveAll ? (
          <span className="relative flex w-10 h-10">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-60" />
            <span className="relative inline-flex rounded-full h-10 w-10 bg-red-500/80 items-center justify-center">
              <Play size={18} className="text-white fill-white translate-x-0.5" />
            </span>
          </span>
        ) : (
          <TeamLogo logo={group.logo} Icon={GroupIcon} iconClass="w-10 h-10" />
        )}
      </div>
      <span className="text-base font-semibold text-white leading-tight line-clamp-2 w-full">
        {group.name}
      </span>
      <span className="text-xs text-dark-400">
        {isLiveAll ? (
          <span className="text-red-400 font-bold">{liveCount} {liveLabel}</span>
        ) : (
          <>
            {group.items.length} {matchesLabel}
            {liveCount > 0 && <span className="text-red-400 font-bold"> · {liveCount} {liveLabel}</span>}
          </>
        )}
      </span>
    </button>
  )
})

export default function Sports() {
  const { t } = useTranslation()

  const [catalogs, setCatalogs] = useState([])
  const [activeCat, setActiveCat] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(null) // { stream, item }
  const [resolvingId, setResolvingId] = useState(null)
  const [selectedLeague, setSelectedLeague] = useState(null) // group | null
  const [matchView, setMatchView] = useState('all')
  const [dayOffset, setDayOffset] = useState(0)
  const [marcaResults, setMarcaResults] = useState(new Map()) // leagueSlug → [{home,away,homeScore,awayScore}]
  const [marcaLive, setMarcaLive] = useState(new Map()) // leagueSlug → jornadas[] (scrape runtime de marca.com)
  const [sitemapTick, setSitemapTick] = useState(0) // bump cuando el índice FCTV (sitemap) está listo
  const [streamPicker, setStreamPicker] = useState(null) // { item, streams }
  const playAbortRef = useRef(null)
  const playRequestRef = useRef(0)
  // Última liga abierta: al volver atrás, el foco regresa a su tarjeta.
  const lastLeagueRef = useRef(null)
  // Timestamp de apertura de liga: el WebView dispara `click` en keyup sobre el
  // elemento enfocado; sin guarda, el OK que abre la liga activa también la
  // primera tarjeta de partido recién enfocada.
  const leagueOpenedAtRef = useRef(0)
  const leagueClosedAtRef = useRef(0)
  const pickerOpenedAtRef = useRef(0)
  const pickerClosedAtRef = useRef(0)
  // Última tarjeta de partido pulsada: restaura el foco al cerrar el picker.
  const lastPickerItemRef = useRef(null)
  const openLeague = (group) => {
    // Click residual del Back que cerró la liga anterior.
    if (Date.now() - leagueClosedAtRef.current < 400) return
    lastLeagueRef.current = group.name
    leagueOpenedAtRef.current = Date.now()
    setMatchView('all')
    setDayOffset(0)
    setSelectedLeague(group)
  }

  useEffect(() => () => {
    playRequestRef.current++
    playAbortRef.current?.abort()
  }, [])

  // Back (TV/esc): cierra el picker de enlaces o vuelve a la lista de ligas.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Back' && e.key !== 'Escape') return
      if (streamPicker) {
        pickerClosedAtRef.current = Date.now()
        setStreamPicker(null)
        document.body.setAttribute('data-back-consumed', 'true')
      } else if (selectedLeague) {
        leagueClosedAtRef.current = Date.now()
        setSelectedLeague(null)
        document.body.setAttribute('data-back-consumed', 'true')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [streamPicker, selectedLeague])

  // Cuando llega el contenido, llevar el foco a la primera tarjeta (los
  // directos) si el foco quedó en un chip, en el nav o fuera del contenido.
  // No robarlo si el usuario ya navega dentro de la grid de ligas — ni en
  // el refresco silencioso de 60s (setItems con datos nuevos re-disparaba
  // el efecto y robaba el foco de los chips de liga/nav cada minuto).
  // Solo actúa en la transición vacío→con-datos.
  const prevItemsLenRef = useRef(0)
  useEffect(() => {
    const wasEmpty = prevItemsLenRef.current === 0
    prevItemsLenRef.current = items.length
    if (selectedLeague || !items.length || !wasEmpty) return
    const timer = setTimeout(() => {
      const initial = document.querySelector('main [data-tv-initial]')
      const ae = document.activeElement
      if (initial && !ae?.closest?.('[data-tv-grid]')) initial.focus()
    }, 250)
    return () => clearTimeout(timer)
  }, [items, selectedLeague])

  // Al abrir el picker de enlaces: inert en TODOS los hermanos de la cadena
  // de ancestros del modal (nav, contenido, etc.) para que ni la navegación
  // nativa del WebView ni tvNavigation puedan sacar el foco del modal; y foco
  // en la primera entrada. Al cerrarlo, se revierte y el foco vuelve a la
  // tarjeta de partido que lo abrió.
  useEffect(() => {
    if (!streamPicker) return
    const inerted = []
    const timer = setTimeout(() => {
      const modal = document.querySelector('[data-tv-modal]')
      if (!modal) return
      let el = modal
      while (el && el.parentElement && el !== document.body) {
        for (const sib of el.parentElement.children) {
          if (sib !== el && !sib.inert) { sib.inert = true; inerted.push(sib) }
        }
        el = el.parentElement
      }
      modal.querySelector('[data-tv-card]')?.focus()
    }, 60)
    return () => {
      clearTimeout(timer)
      for (const s of inerted) s.inert = false
      const id = lastPickerItemRef.current
      if (id) {
        lastPickerItemRef.current = null
        setTimeout(() => document.querySelector(`[data-match-id="${CSS.escape(id)}"]`)?.focus(), 60)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamPicker?.item]) // solo al abrir/cambiar de partido — no en cada lote de streams

  // Carga progresiva: si el foco quedó fuera de la lista (p.ej. en Cancelar
  // mientras el picker estaba vacío), moverlo al primer enlace al llegar el
  // primer stream; y si el elemento enfocado desapareció (embed→directo),
  // devolverlo al modal.
  const pickerHadStreamsRef = useRef(false)
  useEffect(() => {
    if (!streamPicker) { pickerHadStreamsRef.current = false; return }
    const modal = document.querySelector('[data-tv-modal]')
    if (!modal) return
    const had = pickerHadStreamsRef.current
    pickerHadStreamsRef.current = streamPicker.streams.length > 0
    const active = document.activeElement
    if (!modal.contains(active)) {
      modal.querySelector('[data-tv-card]')?.focus()
    } else if (!had && streamPicker.streams.length > 0 && !active?.closest('[data-tv-list]')) {
      modal.querySelector('[data-tv-list] [data-tv-card]')?.focus()
    }
  }, [streamPicker])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const all = await pluginManager.getAllCatalogs()
        const cats = all.filter(c => c.pluginId === SPORTS_PLUGIN)
        if (cancelled) return
        if (!cats.length) {
          setError(t('sports.no_plugin'))
          setLoading(false)
          return
        }
        setCatalogs(cats)
        setActiveCat(cats[0])
      } catch (e) {
        if (!cancelled) {
          setError(t('sports.load_error') + ': ' + (e?.message || 'unknown'))
          setLoading(false)
        }
      }
    }
    load()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!activeCat) return
    let cancelled = false
    const loadCtl = new AbortController()
    const loadSignal = loadCtl.signal
    // Sin solape: una pasada silenciosa lenta (>60s por red lenta o un
    // plugin con timeout largo) que termina tras la siguiente escribía
    // datos VIEJOS encima (setItems, snapshot y finishedMatches fantasma).
    // La generación además protege el setItems tardío de enrichLogos.
    let inFlight = false
    let loadGen = 0
    const load = async (silent = false) => {
      if (inFlight) return
      inFlight = true
      const myGen = ++loadGen
      try {
        // Vaciar antes de cargar: si no, la grid renderiza los grupos del
        // catálogo anterior (p.ej. ligas de fútbol en la pestaña Baloncesto).
        // En el refresco silencioso (60s) se conserva la lista para no parpadear.
        if (!silent) {
          const snap = catalogSnapshot.get(activeCat.id)
          if (snap && Date.now() - snap.ts < SNAPSHOT_TTL) {
            // Pintado instantáneo con datos stale; el fetch los reemplaza.
            setItems(snap.items)
            setError('')
          } else {
            setItems([])
            setLoading(true)
            setError('')
          }
        }
        // DLive cubre los mismos catálogos (fctv-X → dlive-X). Se carga en
        // paralelo y sus eventos se funden en los items FCTV por equipos; los
        // que no casan entran como items propios (más cobertura de ligas).
        // Pintado progresivo: FCTV aparece en cuanto llega; los items DLive
        // se funden/insertan cuando su catálogo resuelve, sin esperarlo.
        const dliveCat = activeCat.id.replace('fctv-', 'dlive-')
        const offsideCat = activeCat.id.replace('fctv-', 'offside-')
        const matchoraCat = activeCat.id.replace('fctv-', 'matchora-')
        const sxhdCat = activeCat.id.replace('fctv-', 'sxhd-')
        let fctvItems = null
        let dliveItems = []
        let offsideItems = []
        let matchoraItems = []
        let sxhdItems = []
        const mergeAll = () => {
          const merged = (fctvItems || []).map(i => ({ ...i, pluginId: activeCat.pluginId }))
          const matchIndex = createMatchCandidateIndex()
          for (const i of merged) matchIndex.add(i)
          const mergeCandidate = (candidate) => matchIndex.candidates(candidate).find(i => sameMatch(i, candidate))
          const addMerged = (item) => { merged.push(item); matchIndex.add(item) }
          for (const d of dliveItems) {
            const f = mergeCandidate(d)
            if (f) {
              f._dliveItem = d
              if (!f._isLive && d._isLive) f._isLive = true
              // Heredar escudos/logo de liga de DLive si FCTV no los tiene.
              for (const side of ['_home', '_away']) {
                if (f[side] && !f[side].logo && d[side]?.logo) f[side].logo = d[side].logo
              }
              if (f._league && !f._league.logo && d._league?.logo) f._league.logo = d._league.logo
            } else {
              addMerged({ ...d, pluginId: DLIVE_PLUGIN })
            }
          }
          // Offside se funde igual: adjunto al item equivalente si casa por
          // equipos, item propio si no (sus escudos/fecha real también
          // enriquecen tarjetas pobres de las otras fuentes).
          for (const o of offsideItems) {
            const f = mergeCandidate(o)
            if (f) {
              f._offsideItem = o
              if (!f._isLive && o._isLive) f._isLive = true
              for (const side of ['_home', '_away']) {
                if (f[side] && !f[side].logo && o[side]?.logo) f[side].logo = o[side].logo
              }
              if (f._league && !f._league.logo && o._league?.logo) f._league.logo = o._league.logo
              if (!f._score && o._score) f._score = o._score
            } else {
              addMerged({ ...o, pluginId: OFFSIDE_PLUGIN })
            }
          }
          // Matchora se funde igual: marcador/minuto en vivo y escudos
          // propios; lo que no casa entra como cobertura extra.
          for (const mo of matchoraItems) {
            const f = mergeCandidate(mo)
            if (f) {
              f._matchoraItem = mo
              if (!f._isLive && mo._isLive) f._isLive = true
              for (const side of ['_home', '_away']) {
                if (f[side] && !f[side].logo && mo[side]?.logo) f[side].logo = mo[side].logo
              }
              if (f._league && !f._league.logo && mo._league?.logo) f._league.logo = mo._league.logo
              if (!f._score && mo._score) f._score = mo._score
            } else {
              addMerged({ ...mo, pluginId: MATCHORA_PLUGIN })
            }
          }
          // StreamXHD se funde igual: sus servidores (live1/live2) son
          // fuentes embed extra; lo que no casa aporta cobertura propia.
          for (const sx of sxhdItems) {
            const f = mergeCandidate(sx)
            if (f) {
              f._sxhdItem = sx
              if (!f._isLive && sx._isLive) f._isLive = true
              for (const side of ['_home', '_away']) {
                if (f[side] && !f[side].logo && sx[side]?.logo) f[side].logo = sx[side].logo
              }
              if (f._league && !f._league.logo && sx._league?.logo) f._league.logo = sx._league.logo
            } else {
              addMerged({ ...sx, pluginId: SXHD_PLUGIN })
            }
          }
          // Matchora primero en las listas: es la fuente principal.
          // El sort es estable y va DESPUÉS de dedupeMatches — el item
          // primario del merge sigue siendo FCTV (metadatos/fecha correctos).
          const hasMo = (i) => i.pluginId === MATCHORA_PLUGIN || !!i._matchoraItem
          return applyStickyScores(dedupeMatches(merged))
            .sort((a, b) => (hasMo(b) ? 1 : 0) - (hasMo(a) ? 1 : 0))
        }
        const paint = () => {
          if (cancelled || fctvItems === null) return
          const merged = mergeAll()
          trackFinished(merged, activeCat.id)
          setItems(merged)
          catalogSnapshot.set(activeCat.id, { items: merged, ts: Date.now() })
          setLoading(false)
        }
        await Promise.all([
          pluginManager.getCatalogContent(activeCat.pluginId, activeCat.id, activeCat.type, 0, 500, loadSignal)
            .then(r => { fctvItems = r; paint() })
            .catch(() => { fctvItems = []; paint() }),
          pluginManager.getCatalogContent(DLIVE_PLUGIN, dliveCat, 'channel', 0, 500, loadSignal)
            .then(r => { dliveItems = r; paint() })
            .catch(() => { dliveItems = []; paint() }),
          pluginManager.getCatalogContent(OFFSIDE_PLUGIN, offsideCat, 'channel', 0, 500, loadSignal)
            .then(r => { offsideItems = r; paint() })
            .catch(() => { offsideItems = []; paint() }),
          pluginManager.getCatalogContent(MATCHORA_PLUGIN, matchoraCat, 'channel', 0, 500, loadSignal)
            .then(r => { matchoraItems = r; paint() })
            .catch(() => { matchoraItems = []; paint() }),
          pluginManager.getCatalogContent(SXHD_PLUGIN, sxhdCat, 'channel', 0, 500, loadSignal)
            .then(r => { sxhdItems = r; paint() })
            .catch(() => { sxhdItems = []; paint() }),
          // Índice sitemap de FCTV: /api/match/live va tras un challenge de
          // Cloudflare que no se puede resolver — los sitemaps del dominio
          // web publican los matchIds del mes. Al cargar, el re-render
          // adjunta _fctvItem a las tarjetas (enlaces FCTV junto a DLive).
          // La señal pertenece a ESTA pasada. Si el sitemap ya estaba en
          // vuelo (plan de carga en background), el plugin comparte esa
          // promise y no la cancela; si esta vista es quien lo inició, salir
          // de la pestaña sí corta la descarga por WARP.
          fctvWarmupSitemap(loadSignal).then(ok => {
            if (ok && !cancelled && !loadSignal.aborted) setSitemapTick(tk => tk + 1)
          }).catch(() => {}),
        ])
        // Enriquecimiento profundo de escudos: una sola pasada tras asentar
        // todas las fuentes, y nunca en el refresco silencioso de 60s (los
        // items persisten los logos entre cargas — repetirla era CPU+red
        // muertos cada minuto). Objetos nuevos para romper el memo.
        if (!silent && !cancelled) {
          const merged = mergeAll()
          enrichLogos(merged, loadSignal).then(() => {
            // Generación: si el intervalo ya corrió otra pasada, este
            // setItems restauraría el merge viejo encima del nuevo.
            if (!cancelled && myGen === loadGen) setItems(merged.map(i => ({ ...i })))
          }).catch(() => {})
        }
      } catch (e) {
        if (!cancelled) {
          setError(t('sports.load_error') + ': ' + (e?.message || 'unknown'))
          setLoading(false)
        }
      } finally {
        inFlight = false
      }
    }
    load()
    // Refresco silencioso cada 60s: actualiza marcadores, mete nuevos directos
    // y retira los finalizados cuando expira su periodo de gracia.
    const iv = setInterval(() => load(true), 60000)
    return () => { cancelled = true; loadCtl.abort(); clearInterval(iv) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCat])

  // Calendario en runtime: el fichero Marca empaquetado solo se regenera con
  // cada build, así que sus jornadas/resultados quedan desfasados en la app
  // instalada. Sofascore lo reconstruye (resultados de ayer incluidos) y se
  // refresca cada 6h; el fichero empaquetado queda como fallback offline.
  useEffect(() => {
    if (activeCat?.id !== 'fctv-football') return
    let cancelled = false
    const ctl = new AbortController()
    const refresh = async () => {
      const map = new Map()
      for (let i = 0; i < CAL_LEAGUES.length; i += 4) {
        await Promise.all(CAL_LEAGUES.slice(i, i + 4).map(async lg => {
          const res = await fetchLeagueEvents(MARCA_TO_SOFA[lg.name] || lg.name, 'football', ctl.signal, lg.utId || null)
          if (res.length) map.set(lg.slug, res)
        }))
        if (cancelled) return
      }
      // Fusión por slug, no sustitución: si una liga trae MENOS resultados
      // que la pasada anterior (Sofascore 403, página a medio jugar),
      // conserva los buenos — el mapa entero no parpadea al fallback.
      const nRes = (evs) => (evs || []).filter(e => e.homeScore != null).length
      if (!cancelled && map.size) setMarcaResults(prev => {
        const next = new Map(prev)
        for (const [slug, evs] of map) {
          if (nRes(evs) < nRes(prev.get(slug))) continue
          next.set(slug, evs)
        }
        return next
      })
    }
    refresh()
    // Jornadas reales desde marca.com (mismo scrape que el workflow CI): la
    // API de Sofascore challengea (403) desde muchas IPs y el fichero
    // empaquetado se queda congelado en la jornada del build.
    const refreshMarca = () => fetchMarcaCalendar(
      CAL_LEAGUES.filter(lg => MARCA_SLUGS.has(lg.slug)).map(lg => lg.slug), ctl.signal)
      .then(async m => {
        // Liga F has no Marca calendar page — its jornadas come from the
        // public 365scores API and ride the same live map.
        if (CAL_LEAGUES.some(lg => lg.slug === 'liga-f')) {
          const lf = await fetchLigaFCalendar(ctl.signal).catch(() => [])
          if (lf.length) m.set('liga-f', lf)
        }
        return m
      })
      .then(m => {
        if (cancelled || !m.size) return
        // Por slug: una pasada con menos resultados no pisa los anteriores.
        const nRes = (js) => (js || []).reduce((n, j) => n + j.matches.filter(mm => mm.result).length, 0)
        setMarcaLive(prev => {
          const next = new Map(prev)
          for (const [slug, js] of m) {
            if (nRes(js) < nRes(prev.get(slug))) continue
            next.set(slug, js)
          }
          return next
        })
      })
      .catch(() => {})
    refreshMarca()
    // Los resultados pueden caer cualquier minuto de la jornada: refresco
    // frecuente — las cachés internas (marcaLive adaptativa, Sofascore 1h)
    // son las que gobiernan las peticiones reales.
    const iv = setInterval(() => { refresh(); refreshMarca() }, 10 * 60 * 1000)
    return () => { cancelled = true; ctl.abort(); clearInterval(iv) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCat])

  // Agrupar por liga → secciones "La Liga", "Bundesliga", etc.
  const leagueGroups = useMemo(() => {
    const groups = new Map()
    const deadCdn = (u) => /\/logos\d*\.[a-z0-9-]+\.(cfd|ru)\//i.test(u || '')
    const catId = activeCat?.id
    for (const sourceItem of items) {
      // Si acaba de finalizar (<5 min) pero la API aún lo lista, se marca
      // FINALIZADO; al expirar sale del mapa y vuelve a render normal.
      // Copia: mutar el item compartido envenenaba el snapshot — al volver al
      // catálogo el objeto seguía con _isLive=false aunque el partido siguiese
      // en juego en otra fuente/refresco.
      let item = sourceItem
      const finished = finishedMatches.get(item.id)
      if (finished?.catId === catId) {
        // No es pegajoso contra la realidad: si cualquier refresco lo vuelve
        // a marcar EN DIRECTO (prÃ³rroga, proveedor que lo retirÃ³ por error),
        // el sello FINALIZADO se borra en vez de ocultarlo 5 minutos.
        if (sourceItem._isLive) finishedMatches.delete(item.id)
        else item = { ...sourceItem, _isLive: false, _justFinished: true }
      }
      const lname = item._league?.name || item.genre || t('sports.other')
      // leagueKey une "EGY Premier League" (DLive) con "Egyptian Premier
      // League" (FCTV) en el mismo grupo.
      const key = leagueKey(lname) || lname
      if (!groups.has(key)) {
        groups.set(key, { name: lname, logo: item._league?.logo || null, items: [], dliveName: item.pluginId === DLIVE_PLUGIN })
      }
      const g = groups.get(key)
      // Preferir el nombre FCTV ("Egyptian Premier League") sobre el de
      // DLive ("EGY Premier League") como nombre visible del grupo.
      if (g.dliveName && item.pluginId !== DLIVE_PLUGIN) {
        g.name = lname
        g.dliveName = false
      }
      // Preferir un logo que no sea del CDN muerto de FCTV (logos*.*.cfd).
      if (g.logo == null || (deadCdn(g.logo) && item._league?.logo && !deadCdn(item._league.logo))) {
        g.logo = item._league?.logo || g.logo
      }
      g.items.push(item)
    }
    // Inyectar partidos finalizados que la API ya no lista: siguen en su
    // liga con sello FINALIZADO durante 5 min.
    for (const [id, f] of finishedMatches) {
      if (f.catId !== catId) continue
      if (items.some(i => i.id === id)) continue
      if (items.some(i => i._isLive && sameMatch(i, f.item))) {
        finishedMatches.delete(id)
        continue
      }
      const ghost = { ...f.item, _isLive: false, _justFinished: true }
      const lname = ghost._league?.name || ghost.genre || t('sports.other')
      const key = leagueKey(lname) || lname
      if (!groups.has(key)) {
        groups.set(key, { name: lname, logo: ghost._league?.logo || null, items: [], dliveName: false })
      }
      groups.get(key).items.push(ghost)
    }
    // Ligas principales primero (orden LEAGUE_ORDER), luego con directos,
    // luego por nombre.
    return [...groups.values()].sort(leagueGroupCmp)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, activeCat])

  // Fuentes de enlaces de un partido: el propio item (FCTV/DLive), el item
  // FCTV equivalente para tarjetas de calendario Marca, y el evento DLive
  // fusionado (mismo partido en ambas fuentes → ambos enlaces en el picker).
  const sourcesOf = (item) => {
    const srcs = []
    if (item.type === 'marca') {
      const f = findFctvItem(item)
      if (f) {
        if (f.pluginId === DLIVE_PLUGIN) srcs.push(f)
        else {
          srcs.push(f)
          if (f._dliveItem) srcs.push(f._dliveItem)
        }
      }
      const dItem = item._dliveItem || items.find(i =>
        i !== item && i.pluginId === DLIVE_PLUGIN && sameMatch(i, item))
      if (dItem && !srcs.includes(dItem)) srcs.push(dItem)
      const oItem0 = item._offsideItem || items.find(i =>
        i !== item && i.pluginId === OFFSIDE_PLUGIN && sameMatch(i, item))
      if (oItem0 && !srcs.includes(oItem0)) srcs.push(oItem0)
      const mItem0 = item._matchoraItem || items.find(i =>
        i !== item && i.pluginId === MATCHORA_PLUGIN && sameMatch(i, item))
      if (mItem0 && !srcs.includes(mItem0)) srcs.push(mItem0)
      const sxItem0 = item._sxhdItem || items.find(i =>
        i !== item && i.pluginId === SXHD_PLUGIN && sameMatch(i, item))
      if (sxItem0 && !srcs.includes(sxItem0)) srcs.push(sxItem0)
    } else {
      srcs.push(item)
      // Si la tarjeta no heredó _dliveItem en la fusión (catálogo DLive
      // llegó vacío en aquella pasada), buscar su evento entre los items
      // cargados — sin él el partido solo ofrecía fuentes FCTV.
      const dItem = item._dliveItem || (item.pluginId !== DLIVE_PLUGIN &&
        items.find(i => i !== item && i.pluginId === DLIVE_PLUGIN && sameMatch(i, item)))
      if (dItem) srcs.push(dItem)
      // Offside: mismo criterio — fuentes embed de respaldo para el picker.
      const oItem = item._offsideItem || (item.pluginId !== OFFSIDE_PLUGIN &&
        items.find(i => i !== item && i.pluginId === OFFSIDE_PLUGIN && sameMatch(i, item)))
      if (oItem && !srcs.includes(oItem)) srcs.push(oItem)
      // Matchora: mismas fuentes embed de respaldo para el picker.
      const mItem = item._matchoraItem || (item.pluginId !== MATCHORA_PLUGIN &&
        items.find(i => i !== item && i.pluginId === MATCHORA_PLUGIN && sameMatch(i, item)))
      if (mItem && !srcs.includes(mItem)) srcs.push(mItem)
      // StreamXHD: idem — sus mirrors live1/live2 son respaldo extra.
      const sxItem = item._sxhdItem || (item.pluginId !== SXHD_PLUGIN &&
        items.find(i => i !== item && i.pluginId === SXHD_PLUGIN && sameMatch(i, item)))
      if (sxItem && !srcs.includes(sxItem)) srcs.push(sxItem)
      // Tarjeta solo-DLive: el equivalente FCTV puede venir adjunto de la
      // fusión (_fctvItem) — antes se ignoraba y solo se buscaba cuando
      // faltaba. Sin él el partido solo ofrecía fuentes DLive.
      if (item.pluginId === DLIVE_PLUGIN) {
        const f = item._fctvItem || fctvLookupItem(item)
        if (f && !srcs.includes(f)) srcs.push(f)
      }
    }
    return srcs
  }

  // FCTV primero dentro de cada tier: es la fuente reproducible con
  // garantías (relay nativo); DLive queda como respaldo — su CDN exige
  // pasar un Turnstile que solo completa en WebViews de Chrome stock.
  // Dentro de cada proveedor, castellano/latino primero — el autoplay
  // arranca en el idioma del usuario cuando el canal lo declara.
  const isDliveSrc = (s) => s._fctvItem?.pluginId === DLIVE_PLUGIN
  // Matchora es la fuente principal: sus embeds (player propio, pocos
  // intermediarios) van primero en el autoplay y el picker.
  const isMatchoraSrc = (s) => s._fctvItem?.pluginId === MATCHORA_PLUGIN
  // Proveedor real del stream para etiquetarlo en el picker/zapping: el
  // item origen viaja en _fctvItem (nombre histórico del campo — lo
  // rellenan todas las fuentes, no solo FCTV).
  const PROV_LABEL = { dlive: 'DLive', offside: 'Offside', matchora: 'Matchora', streamxhd: 'SXHD' }
  const provOf = (s) => PROV_LABEL[s._fctvItem?.pluginId] || 'FCTV'
  const langRank = (s) => s.lang === 'Esp' ? 0 : s.lang === 'Lat' ? 1 : !s.lang ? 2 : 3
  const esFirst = (list) => [...list].sort((a, b) => langRank(a) - langRank(b))
  // Los hls `_viaRelay` (familia dembed) compiten como hls normales: cuando
  // el edge está vivo el relay nativo sirve playlist+segmentos en ExoPlayer;
  // si el edge devuelve 403 (ventanas en que el proveedor cae — su propio
  // player falla igual), el reintento pesca la variante embed del mismo
  // canal vía triedStreams.
  const embTier = (s) => s.streamType === 'embed' || s.streamType === 'iframe'
  // Directos primero (menos latencia y sin resolución); los embeds quedan
  // como candidatos ocultos que deben convertirse en directo/relay. No hay
  // tier de WebView visible.
  const orderStreams = (list) => [
    ...esFirst(list.filter(s => isMatchoraSrc(s) && !embTier(s))),
    ...esFirst(list.filter(s => !isMatchoraSrc(s) && !isDliveSrc(s) && !embTier(s))),
    ...esFirst(list.filter(s => isDliveSrc(s) && !embTier(s))),
    ...esFirst(list.filter(s => isMatchoraSrc(s) && embTier(s))),
    ...esFirst(list.filter(s => isDliveSrc(s) && embTier(s))),
    ...esFirst(list.filter(s => !isMatchoraSrc(s) && !isDliveSrc(s) && embTier(s))),
  ]

  // Streams que ya FALLARON de verdad por partido: al volver a pulsar, el
  // autoplay salta al siguiente canal sin obligar al usuario a abrir la
  // lista — zapping autocurativo. No se marcan al elegirlos: abortar una
  // resolución o zapear antes del primer intento no puede vetar un canal
  // sano durante 30 min. Caducan porque un edge caído suele volver.
  const triedStreamsRef = useRef(new Map()) // itemId → Map(url → ts)
  const triedUrlsFor = (itemId, create = false) => {
    const now = Date.now()
    let urls = triedStreamsRef.current.get(itemId)
    if (urls) {
      for (const [url, ts] of urls) if (now - ts > TRIED_STREAM_TTL_MS) urls.delete(url)
      if (!urls.size) {
        triedStreamsRef.current.delete(itemId)
        urls = null
      }
    }
    if (!urls && create) {
      urls = new Map()
      triedStreamsRef.current.set(itemId, urls)
    }
    return urls || null
  }
  const markStreamTried = (itemId, url) => {
    triedUrlsFor(itemId, true)?.set(url, Date.now())
  }

  // Enlaces resueltos del partido en reproducción: alimentan el panel de
  // canales del player (zapping nativo) y la lista simplificada.
  const [channelList, setChannelList] = useState(null) // { item, streams }
  const channelListRef = useRef(null)
  channelListRef.current = channelList

  // Una fila por canal: los duplicados técnicos (backup "(alt)", "· Web 1/2/3",
  // embed+directo del mismo canal) se colapsan en la primera aparición — el
  // orden ya pone la mejor variante de cada canal primero.
  const channelBaseName = (n) => String(n || '')
    .replace(/\s*·\s*web\s*\d+.*$/i, '')
    .replace(/\s*\(alt\)\s*$/i, '')
    .replace(/\s*·\s*página.*$/i, '')
    .trim()
  const channelRowsOf = (streams) => {
    const seen = new Set()
    const rows = []
    for (const s of streams || []) {
      const key = `${channelBaseName(s.name)}|${provOf(s)}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push(s)
    }
    return rows
  }
  // Nombre de fila en el panel de zapping nativo: el OSD solo recibe texto
  // plano — sin etiqueta de proveedor no se distingue DLive de FCTV.
  const zapName = (r) =>
    `${channelBaseName(r.name) || r.name} · ${provOf(r)}`

  // Zapping nativo: el OSD del player muestra el panel "Canales" y emite el
  // zap con índice/nombre. Los streams deportivos son embeds/relay — un zap
  // necesita la cadena completa de resolución (no vale switchChannel de URL
  // simple), así que se reinicia la reproducción con el stream elegido.
  const handleZapChannel = (event) => {
    const cl = channelListRef.current
    if (!cl?.streams?.length) return
    const rows = channelRowsOf(cl.streams)
    let target = rows[event.index]
    if (target && event.name && zapName(target) !== event.name) {
      const byName = rows.find(r => zapName(r) === event.name)
      if (byName) target = byName
    }
    if (!target) return
    const item = cl.item
    setPlaying({ stream: target, item: target._fctvItem || item, startedAt: Date.now() })
  }

  // VideoPlayer pide otra fuente cuando el stream actual muere. En deportes
  // se respeta el canal que eligió el usuario: se prueban las demás
  // variantes del MISMO nombre (hls → relay → embed) marcándolas en
  // triedStreams; si no queda ninguna devuelve false → error y al cerrar
  // el player se abre el picker de canales.
  const handleRequestAlternative = (stream) => {
    const cl = channelListRef.current
    if (!cl?.streams?.length) return false
    const base = channelBaseName(stream?.name)
    const prov = provOf(stream)
    const variants = orderStreams(cl.streams.filter(s =>
      channelBaseName(s.name) === base && provOf(s) === prov))
    if (!variants.length) return false
    const id = cl.item.id
    // Este callback solo se invoca tras un fallo/stall real del stream que
    // suena. Aquí es donde se veta — no al elegirlo — así cancelar antes de
    // la primera reproducción no castiga el canal. En Electron `stream.url`
    // puede ser la media ya extraída; `_candidateUrl` conserva el candidato.
    const failedUrl = stream?._candidateUrl || stream?.url
    if (failedUrl) markStreamTried(id, failedUrl)
    const tried = triedUrlsFor(id)
    const next = variants.find(s => !tried?.has(s._candidateUrl || s.url))
    if (!next) return false
    setPlaying({ stream: next, item: next._fctvItem || cl.item, startedAt: Date.now() })
    return true
  }

  const handlePlay = async (item) => {
    // Ignorar el click residual del OK que abrió la liga o del Back que
    // cerró el picker anterior (keyup tras refocus).
    if (Date.now() - leagueOpenedAtRef.current < 400) return
    if (Date.now() - pickerClosedAtRef.current < 400) return
    // Partido aún no iniciado (>LIVE_EARLY_MS al saque): los proveedores
    // ya exponen streams/embeds "huecos" — el HLS muere y el embed abre
    // una página con player negro (FCTV sirve embeds del partido aunque
    // falten horas). No resolver nada; avisar con la hora de inicio.
    if (!item._isLive && item._matchDate
      && item._matchDate - Date.now() > LIVE_EARLY_MS) {
      setError(`${t('sports.not_started')} · ${formatKickoff(item._matchDate)}`)
      return
    }
    setError('')
    setResolvingId(item.id)

    playAbortRef.current?.abort()
    const ctrl = new AbortController()
    playAbortRef.current = ctrl
    const requestId = ++playRequestRef.current

    const srcs = sourcesOf(item)
    // Esperar solo a las fuentes primarias que SIGUEN pendientes. Si Matchora
    // resuelve vacío, el autoplay no debe quedarse rehén del resto de plugins
    // (~45s) cuando FCTV ya tiene hls vivo en el acumulado.
    let pendingPrimary = srcs.filter(s => s.pluginId === MATCHORA_PLUGIN).length
    const expectPrimary = () => pendingPrimary > 0
    const acc = []
    let started = false
    const startPlayback = (stream) => {
      started = true
      // Marca items resuelven el partido FCTV equivalente: reproducir con
      // los metadatos del item real para que el historial quede consistente.
      setPlaying({ stream, item: stream._fctvItem || item, startedAt: Date.now() })
    }
    // Autoplay en cuanto hay una buena opción: si el partido tiene fuente
    // DLive se espera a su lote (es la prioritaria); en cuanto llega —o
    // cuando ya terminaron todas las fuentes— arranca el mejor canal sin
    // enseñar ninguna lista intermedia.
    const tryAutoplay = (allDone) => {
      if (started || requestId !== playRequestRef.current || ctrl.signal.aborted) return
      const ordered = orderStreams(acc)
      if (!ordered.length) return
      if (!allDone && expectPrimary() && !ordered.some(isMatchoraSrc)) return
      const tried = triedUrlsFor(item.id)
      const pick = (tried && ordered.find(s => !tried.has(s._candidateUrl || s.url))) || ordered[0]
      startPlayback(pick)
    }
    const flush = () => {
      if (requestId !== playRequestRef.current || ctrl.signal.aborted) return
      setChannelList({ item, streams: orderStreams(acc) })
      tryAutoplay(false)
    }
    try {
      await Promise.all(srcs.map(src =>
        pluginManager.getStreams(src.type, src.id, src.name, ctrl.signal)
          .catch(() => [])
          .then(streams => {
            if (src.pluginId === MATCHORA_PLUGIN) pendingPrimary = Math.max(0, pendingPrimary - 1)
            let list = streams || []
            // Si la resolución falla (dominio rotado, timeout) pero la tarjeta
            // ya traía sus enlaces del schedule, ofrecerlos como embed — la
            // resolución headless/WebView los abre en el player.
            if (!list.length && src._links?.length) {
              let genericIdx = 0
              list = sortLinks(src._links).map(l => {
                const playerUrl = rewriteToPlayer(l.url)
                return {
                  name: isGenericLabel(l.label) ? `DLive · Enlace ${++genericIdx}` : `DLive ${l.label || 'Web'}`,
                  title: 'DLive · Web',
                  url: playerUrl,
                  // El CDN del player valida Referer aunque el schedule no
                  // lo serialice en _links: sin este fallback el embed caía
                  // en 403 antes de que el resolver pudiera capturar media.
                  referer: l.referer || originReferer(playerUrl) || originReferer(l.url) || undefined,
                  streamType: 'embed',
                  isLive: true,
                  _noCache: true,
                  _wvPlayback: /watch\.php|\/stream\/|watchextra|watchplus|\/plus\b|daddy\.php|premiumtv/i.test(playerUrl) || undefined,
                }
              })
            }
            // FCTV: si la resolución volvió vacía (timeout de la API, abort
            // del manager), los embeds se construyen solo con los metadatos
            // de la tarjeta — sin red. Una tarjeta FCTV no puede quedar
            // "sin enlaces" mientras exista su página de partido.
            if (!list.length && /^fctv:/.test(src.id || '')) {
              list = fctvEmbedFallbacks(src).map(s => ({ ...s, _noCache: true }))
            }
            // `_candidateUrl` sobrevive cuando el resolver Electron reescribe
            // `url` al medio extraído: al fallar hay que vetar el candidato
            // elegido (embed original), no la URL firmada efímera derivada.
            for (const s of list) acc.push({ ...s, _fctvItem: src, _candidateUrl: s.url })
            flush()
          })))
      if (requestId !== playRequestRef.current || ctrl.signal.aborted) return
      const final = orderStreams(acc)
      setChannelList(final.length ? { item, streams: final } : null)
      tryAutoplay(true)
      if (!final.length) setError(t('sports.no_stream'))
    } catch (e) {
      if (!ctrl.signal.aborted && requestId === playRequestRef.current) {
        setError(t('sports.load_error') + ': ' + (e?.message || 'error'))
      }
    } finally {
      if (requestId === playRequestRef.current) setResolvingId(null)
    }
  }

  const playStream = (stream, item) => {
    // Click residual del OK que abrió el picker (keyup tras refocus).
    if (Date.now() - pickerOpenedAtRef.current < 400) return
    setStreamPicker(null)
    setPlaying({ stream, item: stream._fctvItem || item, startedAt: Date.now() })
  }

  // Ligas Marca → mismo formato de grupo que las ligas FCTV, con _round por
  // partido para agrupar por jornada dentro del detalle. Los partidos FCTV de
  // la misma liga se funden EN la tarjeta de la jornada (live + enlaces) en
  // vez de duplicarse arriba; solo quedan sueltos los que no están en Marca.
  const marcaGroups = useMemo(() => {
    const used = new Set()
    const groups = CAL_LEAGUES.map(lg => {
      const rule = MARCA_TO_FCTV[lg.name] || { re: new RegExp(lg.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }
      // Solo grupos con items FCTV reclaman una liga Marca: una liga solo-DLive
      // ("RUS Premier League") no debe secuestrar la tarjeta de otra liga.
      // Los eventos DLive se fusionan igualmente por equipos más abajo.
      const fctvGroup = leagueGroups.find(g => {
        if (used.has(g.name) || !g.items.some(i => i.pluginId !== DLIVE_PLUGIN)) return false
        const n = g.name.toLowerCase()
        return rule.re.test(n) && !(rule.not && rule.not.test(n))
      })
      if (fctvGroup) used.add(fctvGroup.name)

      const claimedFctv = new Set()
      // Si Sofascore devolvió el calendario en runtime se usa ese (resultados
      // y fechas al día); el fichero Marca empaquetado es el fallback offline
      // y también si la liga está en off-season (pocas jornadas con datos).
      const sofaJornadas = marcaResults.get(lg.slug)
      const conv = sofaJornadas?.length ? sofaToJornadas(sofaJornadas) : null
      // Orden de fuentes para el calendario:
      // 1) scrape vivo de marca.com (jornada real de esta semana — la API de
      //    Sofascore challengea 403 desde muchas IPs),
      // 2) Sofascore si algún día responde,
      // 3) el fichero Marca empaquetado (fallback offline, puede quedar viejo).
      const liveJornadas = marcaLive.get(lg.slug)
      // La fuente con más resultados reales gana: el scrape de Marca ganaba
      // siempre que tuviera jornadas (aunque fueran la próxima, sin jugar)
      // y tapaba los marcadores que Sofascore ya había pintado → flash.
      const nResults = (js) => (js || []).reduce((n, j) =>
        n + j.matches.filter(m => m.result || m.homeScore != null).length, 0)
      const hasMatches = (js) => js?.some(j => j.matches.length)
      const jornadasSrc = !hasMatches(liveJornadas) && !hasMatches(conv) ? lg.jornadas
        : nResults(liveJornadas) >= nResults(conv) ? liveJornadas || conv || lg.jornadas
        : conv
      const jornadas = jornadasSrc.map(j => ({
        round: j.round,
        name: j.name || null,
        items: j.matches.map((m, i) => {
          const item = normalizeMarcaMatch(m, j.round, lg.slug, i)
          // La tarjeta se reconstruye en cada render: si la fuente elegida
          // pierde el resultado en una pasada, la memoria pegajosa lo
          // repone (misma clave por pareja de equipos que el catálogo).
          applyStickyScores([item])
          // Contexto de liga para los matchers: sin él una tarjeta de Liga F
          // ("Real Madrid") podría fundirse con el partido masculino.
          item._league = { name: lg.name, logo: lg.logo || null }
          let f = fctvGroup?.items.find(fi => sameMatch(fi, item))
          // Sin item FCTV en el catálogo (la API de directos va tras un
          // challenge de Cloudflare): buscar el matchId en el índice del
          // sitemap — sus streams se resuelven por endpoints sin protección.
          if (!f) f = fctvLookupItem(item)
          let d = null
          // El match puede venir de un item DLive colgado en el grupo FCTV.
          if (f?.pluginId === DLIVE_PLUGIN) { d = f; f = null }
          if (f) {
            claimedFctv.add(f.id)
            item._fctvItem = f
            item._isLive = f._isLive
            if (f._justFinished) item._justFinished = true
            if (!item._score && f._score) item._score = f._score
            // FCTV es la fuente autoritativa: sobrescribe también una fecha
            // Marca/DLive que parezca válida pero sea la hora de hoy fabricada.
            item._matchDate = preferFctvMatchDate(f._matchDate, item._matchDate)
            for (const side of ['_home', '_away']) {
              if (item[side] && !item[side].logo && f[side]?.logo) item[side].logo = f[side].logo
            }
            d = d || f._dliveItem || null
          }
          // DLive puede tener el partido aunque FCTV no: buscar también un
          // evento DLive suelto (cualquier grupo) que case por equipos.
          if (!d) {
            d = items.find(di => di.pluginId === DLIVE_PLUGIN && !claimedFctv.has(di.id) &&
              sameMatch(di, item))
          }
          if (d) {
            claimedFctv.add(d.id)
            item._dliveItem = d
            if (d._isLive) item._isLive = true
            if (d._justFinished) item._justFinished = true
            for (const side of ['_home', '_away']) {
              if (item[side] && !item[side].logo && d[side]?.logo) item[side].logo = d[side].logo
            }
          }
          // El marcador también llega vía f._score (item FCTV fusionado):
          // si en la próxima pasada FCTV lo omite, la memoria lo repone y
          // la tarjeta no se desplaza a EN DIRECTO al perder su score.
          applyStickyScores([item])
          return item
        }),
      }))
      // Los partidos en directo SALEN de su jornada y se mueven a la sección
      // EN DIRECTO (con la tarjeta de escudos fusionada). Los FCTV en directo
      // sin tarjeta de calendario también van ahí; los que no están en directo
      // ni en la jornada se descartan (evita duplicados sin escudos).
      // Solo se mueve a EN DIRECTO lo que puede estar jugándose ahora:
      // fecha pasada/en ≤20 min o sin fecha. Un partido con kickoff futuro
      // NO sale aunque el proveedor lo marque live por error — la flag
      // parpadea y vaciaba jornadas enteras.
      const hasResult = (i) => i._score?.home != null && i._score?.away != null
      const nowMovable = Date.now()
      // Mismo criterio de "en juego" que el badge de la tarjeta: flag del
      // proveedor o saque dentro de la ventana de +-20 min. Un marcador en
      // vivo NO es un resultado final — hasResult solo excluye finalizados
      // (flag caida), no partidos en juego con score (antes un 1-0 en juego
      // mostraba el badge EN DIRECTO pero nunca salia a la seccion).
      const inPlayWindow = (i) => i._matchDate
        && i._matchDate - nowMovable <= LIVE_EARLY_MS
        && i._matchDate - nowMovable > -LIVE_EARLY_MS
      const movable = (i) => (i._isLive || i._justFinished || inPlayWindow(i))
        && (i._isLive || !hasResult(i))
        && (!i._matchDate || i._matchDate <= nowMovable + LIVE_EARLY_MS)
      const liveItems = dedupeMatches([
        ...jornadas.flatMap(j => j.items).filter(movable),
        ...(fctvGroup?.items || []).filter(fi => !claimedFctv.has(fi.id) && (fi._isLive || fi._justFinished)),
      ])
      // Espejo del criterio: lo inamovible se queda en su jornada aunque la
      // flag live del proveedor oscile.
      jornadas.forEach(j => { j.items = j.items.filter(i => !movable(i)) })
      // Jornada en curso: la primera (en orden) que tiene algún partido sin
      // terminar (kickoff en el futuro o en las últimas 3h — los que están en
      // juego se movieron a liveItems pero su ronda sigue siendo la actual).
      const now = Date.now()
      let currentRound = null
      const allRounds = [
        ...jornadas.map(j => ({ round: j.round, items: j.items })),
        ...(liveItems.length ? [{ round: liveItems[0]._round, items: liveItems }] : []),
      ].sort((a, b) => a.round - b.round)
      for (const j of allRounds) {
        if (j.items.some(i => !i._matchDate || i._matchDate > now - 3 * 3600e3)) {
          currentRound = j.round
          break
        }
      }
      if (currentRound == null && allRounds.length) {
        currentRound = allRounds[allRounds.length - 1].round
      }
      const group = {
        name: lg.name,
        logo: lg.logo || fctvGroup?.logo || null,
        marca: true,
        liveItems,
        currentRound,
        items: [...liveItems, ...jornadas.flatMap(j => j.items)],
        jornadas,
      }
      // Sin datos no se muestra tarjeta: liberar el grupo FCTV reclamado para
      // que sus partidos sigan apareciendo como liga propia.
      if (!group.items.length && fctvGroup) used.delete(fctvGroup.name)
      return group
    })
    // Mismo orden que el resto de ligas: españolas → Champions/UEFA →
    // grandes ligas europeas → resto. Las ligas extra (solo-Sofascore) sin
    // datos —offline u off-season— no muestran tarjeta vacía.
    groups.sort(leagueGroupCmp)
    return { groups: groups.filter(g => g.items.length), usedNames: used }
    // sitemapTick: re-ejecutar cuando el índice sitemap de FCTV termine de
    // cargar — adjunta _fctvItem a tarjetas que antes quedaban sin enlaces.
  }, [leagueGroups, marcaResults, marcaLive, sitemapTick])

  // Ligas FCTV no cubiertas por el calendario Marca (solo en catálogo fútbol).
  const extraFctvGroups = useMemo(
    () => leagueGroups.filter(g => !marcaGroups.usedNames.has(g.name)),
    [leagueGroups, marcaGroups])

  // Localiza el item FCTV equivalente a un partido del calendario (para sacar
  // sus enlaces de stream al seleccionarlo). Si el catálogo está vacío por
  // el challenge de Cloudflare, el índice del sitemap cubre el hueco.
  const findFctvItem = (marcaItem) => marcaItem._fctvItem || items.find(i =>
    i !== marcaItem && i.pluginId === SPORTS_PLUGIN && sameMatch(i, marcaItem))
    || fctvLookupItem(marcaItem)

  // Grupo fijo "EN DIRECTO": todos los partidos en emisión de cualquier liga,
  // siempre el primero de la parrilla. Los eventos con fuente DLive van antes
  // que los demás — sus canales emiten 24/7, así que siempre hay algo que ver
  // aunque FCTV aún no haya arrancado el partido.
  const liveAllGroup = useMemo(() => {
    const pool = []
    if (activeCat?.id === 'fctv-football') {
      for (const g of marcaGroups.groups) pool.push(...(g.liveItems || []))
      for (const g of extraFctvGroups) pool.push(...g.items)
    } else {
      for (const g of leagueGroups) pool.push(...g.items)
    }
    const hasDlive = (i) => i.pluginId === DLIVE_PLUGIN || !!i._dliveItem
    const lives = dedupeMatches(pool.filter(i => i._isLive))
      .sort((a, b) =>
        (hasDlive(b) ? 1 : 0) - (hasDlive(a) ? 1 : 0) ||
        leagueRank(a._league?.name || a.genre || '') - leagueRank(b._league?.name || b.genre || '') ||
        (a._matchDate || 0) - (b._matchDate || 0))
    return lives.length ? { name: t('sports.live'), logo: null, items: lives, liveAll: true } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueGroups, marcaGroups, extraFctvGroups, activeCat])

  // La liga seleccionada se re-resuelve contra los grupos actuales: el refresco
  // silencioso reconstruye los objetos y la referencia guardada queda obsoleta
  // (un finalizado no desaparecería nunca del detalle). Si la liga ya no
  // existe, volver a la parrilla.
  const allGroups = [
    ...(liveAllGroup ? [liveAllGroup] : []),
    ...(activeCat?.id === 'fctv-football' ? [...marcaGroups.groups, ...extraFctvGroups] : leagueGroups),
  ]
  const activeLeague = selectedLeague
    ? allGroups.find(g => g.name === selectedLeague.name) || null
    : null
  useEffect(() => {
    if (selectedLeague && items.length > 0 && !activeLeague) setSelectedLeague(null)
  }, [selectedLeague, allGroups, activeLeague, items.length])

  const viewingDay = new Date()
  viewingDay.setDate(viewingDay.getDate() + dayOffset)
  const dayStart = new Date(viewingDay.getFullYear(), viewingDay.getMonth(), viewingDay.getDate()).getTime()
  const dayEnd = dayStart + 24 * 60 * 60 * 1000
  const dayLabel = dayOffset === 0
    ? 'Hoy'
    : viewingDay.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })
  const markedResult = (i) => i._score?.home != null && i._score?.away != null

  // En "Todos" conservamos la vista compacta (últimas jornadas + próxima).
  // Las otras pestañas recorren todos los partidos que entregó la fuente y
  // filtran por estado/día, sin depender de una sola jornada seleccionada.
  const visibleJornadas = activeLeague?.marca ? (() => {
    const source = activeLeague.jornadas
    if (matchView !== 'all') {
      return source.map(j => ({
        ...j,
        items: matchesForSportsView(j.items, matchView, dayStart, dayEnd),
      })).filter(j => j.items.length)
    }
    const list = source.filter(j => j.items.length)
    if (!list.length) return []
    const now = Date.now()
    const datesOf = (j) => [
      ...j.items.map(i => i._matchDate || 0),
      ...activeLeague.liveItems.filter(i => i._round === j.round).map(i => i._matchDate || 0),
    ].filter(Boolean)
    const lastPlayed = (j) => Math.max(0, ...datesOf(j).filter(d => d <= now))
    const nextKick = (j) => Math.min(Infinity, ...datesOf(j).filter(d => d > now - 3 * 3600e3))
    const previous = [...list].reverse().filter(j => lastPlayed(j) > 0
      || j.items.some(markedResult)).slice(0, 2)
    const next = list.reduce((best, j) => {
      const t = nextKick(j), b = nextKick(best)
      return t < b || (t === b && lastPlayed(j) > lastPlayed(best)) ? j : best
    }, list[0])
    const out = [...previous].sort((a, b) => a.round - b.round)
    if (next && !out.includes(next)) out.push(next)
    return out
  })() : []
  const liveSource = activeLeague?.marca
    ? activeLeague.liveItems
    : activeLeague?.items || []
  const visibleLiveItems = activeLeague?.marca
    ? matchView === 'all' ? activeLeague.liveItems
      : matchesForSportsView(liveSource, matchView, dayStart, dayEnd)
    : []
  // Partidos visibles en ligas sin calendario.
  const visibleFlatItems = activeLeague && !activeLeague.marca
    ? matchView === 'all'
      ? activeLeague.items.filter(i =>
          i._isLive || i._justFinished || !i._matchDate || i._matchDate > Date.now() - 3 * 3600e3)
      : matchesForSportsView(activeLeague.items, matchView, dayStart, dayEnd)
    : []
  const visibleCount = activeLeague?.marca
    ? visibleLiveItems.length + visibleJornadas.reduce((n, j) => n + j.items.length, 0)
    : visibleFlatItems.length

  // Al abrir una liga de calendario: bajar directo a la primera jornada
  // visible (la anterior en juego o la siguiente). Sin directos se hace
  // scroll; con directos la sección EN DIRECTO ya está arriba.
  useEffect(() => {
    if (!selectedLeague) return
    const g = allGroups.find(g => g.name === selectedLeague.name)
    if (!g?.marca || g.liveItems?.length) return
    const t = setTimeout(() => {
      document.querySelector('[id^=sports-jrnd-]')
        ?.scrollIntoView({ block: 'start' })
    }, 80)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeague])

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <LogoLoader size={80} />
        <p className="text-white/70 text-sm">{t('sports.loading')}</p>
      </div>
    )
  }

  return (
    <div className="p-4 lg:p-6">
      {playing && (() => {
        // Panel de canales en el OSD nativo: una entrada por canal real
        // (sin duplicados técnicos). El zap reinicia la reproducción con
        // el stream elegido — handleZapChannel.
        const rows = channelList?.streams?.length > 1 ? channelRowsOf(channelList.streams) : null
        const currentChannelIndex = rows
          ? rows.findIndex(r => channelBaseName(r.name) === channelBaseName(playing.stream.name)
              && provOf(r) === provOf(playing.stream))
          : -1
        return (
          <VideoPlayer
            mode="live"
            stream={playing.stream}
            title={playing.item.title || playing.item.name}
            meta={{ id: playing.item.id, type: 'live', name: playing.item.name, poster: playing.item.poster || '' }}
            channels={rows ? rows.map(r => ({ name: zapName(r) })) : null}
            channelIndex={currentChannelIndex}
            onZapChannel={handleZapChannel}
            onRequestAlternative={handleRequestAlternative}
            onClose={() => {
              playRequestRef.current++
              playAbortRef.current?.abort()
              // Los deportes en directo no se guardan en historial: no son
              // reanudables y ensucian "Continuar viendo".
              setPlaying(null)
              // Si el partido tiene enlaces cargados, abrir el picker de
              // canales al cerrar el player — zap rápido a otra fuente del
              // mismo partido sin volver a resolver. Si se cerró todo bien
              // igualmente sirve para cambiar de canal.
              const cl = channelListRef.current
              if (cl?.streams?.length) {
                lastPickerItemRef.current = cl.item.id
                pickerOpenedAtRef.current = Date.now()
                setStreamPicker({ item: cl.item, streams: cl.streams })
              }
            }}
          />
        )
      })()}

      

      <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Trophy size={24} className="text-primary-400" />
        <h1 className="text-xl font-bold text-white">{t('sports.title')}</h1>
      </div>

      {catalogs.length > 1 && (
        <div data-tv-row className="flex gap-2 overflow-x-auto pb-1">
          {catalogs.map(cat => (
            <button
              key={cat.id}
              type="button"
              tabIndex={0}
              data-tv-card
              onClick={() => {
                setActiveCat(cat)
                setSelectedLeague(null)
                setMatchView('all')
                setDayOffset(0)
                lastLeagueRef.current = null
              }}
              className={`flex-shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                activeCat?.id === cat.id
                  ? 'bg-primary-600 text-white'
                  : 'bg-dark-800 text-dark-300 hover:text-white'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm">
          <AlertCircle size={18} />
          {error}
        </div>
      )}

      {!error && items.length === 0 && !loading && (
        <EmptyState icon={Trophy} minH="min-h-[30vh]">{t('sports.empty')}</EmptyState>
      )}

      {activeLeague ? (
        // Nivel 2: partidos de la liga seleccionada
        <section className="space-y-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              tabIndex={0}
              data-tv-card
              onClick={() => setSelectedLeague(null)}
              className="btn-ghost p-2 rounded-lg"
              aria-label={t('common.back')}
            >
              <ArrowLeft size={22} />
            </button>
            {activeLeague.logo && (
              <img src={activeLeague.logo} alt="" loading="lazy" onError={e => { e.currentTarget.style.display = 'none' }} className="w-8 h-8 object-contain" />
            )}
            <h2 className="text-lg font-semibold text-white/90">{activeLeague.name}</h2>
            <span className="text-xs text-dark-500">{visibleCount}</span>
          </div>
          <div data-tv-row className="flex gap-2 overflow-x-auto pb-1">
            {[
              ['all', 'Todos'],
              ['live', 'En directo'],
              ['today', 'Hoy'],
              ['results', 'Resultados'],
              ['upcoming', 'Próximos'],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                tabIndex={0}
                data-tv-card
                aria-pressed={matchView === id}
                onClick={() => {
                  setMatchView(id)
                  setDayOffset(0)
                }}
                className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium ${
                  matchView === id
                    ? 'bg-primary-600 text-white'
                    : 'bg-dark-800 text-dark-300 hover:text-white'
                }`}
              >
                {id === 'live' && <Radio size={15} />}
                {label}
              </button>
            ))}
          </div>
          {matchView !== 'all' && matchView !== 'live' && (
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                tabIndex={0}
                data-tv-card
                aria-label="Día anterior"
                onClick={() => setDayOffset(offset => offset - 1)}
                className="btn-ghost p-2 rounded-lg"
              >
                <ChevronLeft size={20} />
              </button>
              <span className="min-w-32 text-center text-sm font-medium text-white">
                <CalendarDays size={15} className="inline mr-1.5 text-primary-400" />
                {dayLabel}
              </span>
              <button
                type="button"
                tabIndex={0}
                data-tv-card
                aria-label="Día siguiente"
                onClick={() => setDayOffset(offset => offset + 1)}
                className="btn-ghost p-2 rounded-lg"
              >
                <ChevronRight size={20} />
              </button>
            </div>
          )}
          {visibleCount === 0 && (
            <p role="status" className="text-center text-sm text-dark-400 py-8">
              {matchView === 'live'
                ? 'No hay partidos en directo en esta liga.'
                : `No hay partidos para ${dayLabel.toLowerCase()} en esta vista.`}
            </p>
          )}
          {activeLeague.marca ? (
            // Liga de calendario: partidos en directo arriba (tarjetas con
            // escudos movidas desde su jornada), luego las jornadas.
            <>
              {visibleLiveItems.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-medium text-red-400">{t('sports.live')}</h3>
                  <div data-tv-grid className="sports-card-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                    {visibleLiveItems.map((item, i) => (
                      <MatchCard
                        key={item.id}
                        item={item}
                        resolving={resolvingId === item.id}
                        onPlay={handlePlay}
                        liveLabel={t('sports.live')}
                        finishedLabel={t('sports.finished')}
                        loadingLabel={t('sports.loading')}
                        initial={i === 0}
                      />
                    ))}
                  </div>
                </div>
              )}
              {visibleJornadas.map((j, ji) => {
                // Foco inicial en la primera tarjeta de la primera jornada
                // visible (la anterior si se muestra, si no la siguiente).
                const isCurrent = j === visibleJornadas[0]
                return (
                <div key={j.round} id={`sports-jrnd-${j.round}`} className="space-y-3 scroll-mt-4">
                  <h3 className="text-sm font-medium text-dark-300">{j.name || `Jornada ${j.round}`}</h3>
                  <div data-tv-grid className="sports-card-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                    {j.items.map((item, i) => (
                      <MatchCard
                        key={item.id}
                        item={item}
                        resolving={resolvingId === item.id}
                        onPlay={handlePlay}
                        liveLabel={t('sports.live')}
                        finishedLabel={t('sports.finished')}
                        loadingLabel={t('sports.loading')}
                        initial={visibleLiveItems.length === 0 && isCurrent && i === 0}
                      />
                    ))}
                  </div>
                </div>
                )
              })}
            </>
          ) : (
            <div data-tv-grid className="sports-card-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {(() => {
                const firstLive = visibleFlatItems.findIndex(i => i._isLive)
                return visibleFlatItems.map((item, i) => (
                  <MatchCard
                    key={item.id}
                    item={item}
                    resolving={resolvingId === item.id}
                    onPlay={handlePlay}
                    liveLabel={t('sports.live')}
                    finishedLabel={t('sports.finished')}
                    loadingLabel={t('sports.loading')}
                    initial={i === (firstLive >= 0 ? firstLive : 0)}
                  />
                ))
              })()}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Nivel 1: "EN DIRECTO" fijo arriba (si hay emisiones), luego las
              ligas — en fútbol, las de calendario (Marca) fusionadas con sus
              directos FCTV/DLive más las ligas sin calendario. */}
          <div data-tv-grid className="sports-league-grid grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {allGroups.map((group, i) => (
              <LeagueCard
                key={group.name}
                group={group}
                onOpen={openLeague}
                matchesLabel={t('sports.matches')}
                liveLabel={t('sports.live')}
                initial={lastLeagueRef.current ? group.name === lastLeagueRef.current : i === 0}
              />
            ))}
          </div>
        </>
      )}
      </div>

      {/* Nivel 3: enlaces/streams del partido */}
      {streamPicker && (
        <Modal
          onClose={() => { pickerClosedAtRef.current = Date.now(); setStreamPicker(null) }}
          labelledBy="stream-picker-title"
          className="max-h-[80vh] overflow-y-auto space-y-3"
        >
            <h3 id="stream-picker-title" className="text-base font-semibold text-white leading-tight">
              {streamPicker.item.title || streamPicker.item.name}
            </h3>
            <p className="text-xs text-dark-400">{streamPicker.item.description}</p>
            <div data-tv-list className="space-y-2">
              {(() => {
                const baseName = channelBaseName
                return channelRowsOf(streamPicker.streams).map((s, i) => {
                  const current = playing?.stream?.url === s.url
                  const provider = provOf(s)
                  const quality = s.quality && !/^(auto|live)$/i.test(s.quality) ? s.quality : null
                  return (
                    <button
                      key={i}
                      type="button"
                      tabIndex={0}
                      data-tv-card
                      onClick={() => playStream(s, streamPicker.item)}
                      className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-left transition-colors ${
                        current ? 'bg-primary-600/30 border border-primary-500/50' : 'bg-dark-800 hover:bg-dark-700'
                      }`}
                    >
                      <Play size={16} className={`flex-shrink-0 ${current ? 'text-primary-300' : 'text-primary-400'}`} />
                      <div className="flex-1 min-w-0">
                        <span className="block text-sm font-medium text-white truncate">{baseName(s.name) || s.name}</span>
                        <span className="block text-xs text-dark-400 truncate">
                          {provider}{quality ? ` · ${quality}` : ''}{current ? ' · reproduciendo' : ''}
                        </span>
                      </div>
                    </button>
                  )
                })
              })()}
            </div>
            <button
              type="button"
              tabIndex={0}
              data-tv-card
              onClick={() => { pickerClosedAtRef.current = Date.now(); setStreamPicker(null) }}
              className="w-full px-4 py-2.5 rounded-lg bg-dark-800 text-dark-300 text-sm hover:text-white transition-colors"
            >
              {t('common.cancel')}
            </button>
        </Modal>
      )}
    </div>
  )
}
