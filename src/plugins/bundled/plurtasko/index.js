// Plurtasko bundled plugin for OctoStream.
// Aggregates multiple channel implementations (hdfull, animeflvone, etc.)
// into a single OctoStream plugin. Each channel handles its own scraping logic.
//
// This plugin is "completely external" in the sense that it is loaded via an
// external manifest but its implementation is bundled in the app (no remote
// server required). It uses CapacitorHttp on Android to bypass CORS.

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { withCancelTimeout, safeFetchJson } from '../../utils.js'

// Solo host para logs: las URLs de embed/debrid llevan tokens en el query.
const hostOf = (u) => { try { return new URL(u).host } catch { return 'unknown' } }

import { getTmdbApiKey } from '../../builtIn/tmdb.js'
import { resolveEmbedWithMeta, resolveEmbed69All, probeM3u8Quality, DEAD_LINK } from './resolver.js'
import { fetchHtml } from './http.js'
import { detectLangFromText, normalizeLang, extractQualityFromUrl, extractQualityFromText } from './meta.js'
import { isAlldebridSupported, debridAvailable } from '../alldebrid.js'

// AllDebrid es el único servicio debrid configurado. Debrid solo existe
// con ruta VPS (todo debrid por VPS): sin él no se producen ni se
// desbloquean fuentes debrid.
const anyDebridEnabled = () => debridAvailable()
import { inferStreamType } from '../../../utils/streamType.js'
import { animeflvone } from './channels/animeflvone.js'
import { animeyt } from './channels/animeyt.js'
import { monoschinos } from './channels/monoschinos.js'
import { pelispedia } from './channels/pelispedia.js'
import { pelisplushd } from './channels/pelisplushd.js'
import { repelishd } from './channels/repelishd.js'
import { repelis28 } from './channels/repelis28.js'
import { poseidonhd2 } from './channels/poseidonhd2.js'
import { sololatino } from './channels/sololatino.js'
import { animeav1 } from './channels/animeav1.js'
import { hdfull, hasHdfullCredentials } from './channels/hdfull.js'
import { dixmax, hasDixmaxCredentials } from './channels/dixmax.js'
import { entrepeliculasyseries } from './channels/entrepeliculasyseries.js'
import { serieskao } from './channels/serieskao.js'
import { flizzmovies } from './channels/flizzmovies.js'
import { pelisgratishd } from './channels/pelisgratishd.js'
import { gnulatv } from './channels/gnulatv.js'
import { seriesyonkissx } from './channels/seriesyonkissx.js'
import { doramaexpress } from './channels/doramaexpress.js'
import { doramasyt } from './channels/doramasyt.js'
import { tioanime } from './channels/tioanime.js'
import { latanime } from './channels/latanime.js'
import { jkanime } from './channels/jkanime.js'
import { animegratis } from './channels/animegratis.js'
import { dontorrent } from './channels/dontorrent.js'
import { grantorrent } from './channels/grantorrent.js'
import { subtorrents } from './channels/subtorrents.js'
import { bloghorror } from './channels/bloghorror.js'
import { torrentio } from './channels/torrentio.js'
import { estrenoscinesaa } from './channels/estrenoscinesaa.js'
import { cinemitas } from './channels/cinemitas.js'
import { pelispanda } from './channels/pelispanda.js'
import { magistv24 } from './channels/magistv24.js'
import { documaniatv } from './channels/documaniatv.js'
import { aiostreams, aiostreamsConfig, applyDebridAvailability } from './channels/aiostreams.js'
import { getItemSync } from '../../../utils/storage.js'

// Registry of all available channels.
// doramedplay excluido: el sitio pasó a ser 100% VIP (páginas de contenido
// redirigen a /vip/); catálogo y búsqueda siguen públicos pero no hay streams.
const CHANNELS = [hdfull, dixmax, animegratis, animeflvone, animeyt, monoschinos, pelispedia, pelisplushd, repelishd, animeav1, entrepeliculasyseries, serieskao, flizzmovies, pelisgratishd, gnulatv, seriesyonkissx, doramaexpress, doramasyt, tioanime, jkanime, dontorrent, grantorrent, subtorrents, bloghorror, estrenoscinesaa, cinemitas, pelispanda, magistv24, documaniatv, latanime, repelis28, poseidonhd2]

// Canales caídos (auditoría feb/2026): fuera del registro activo para que no
// consuman tiempo de búsqueda ni devuelvan errores al usuario. Se conserva el
// código para reactivarlos cuando el sitio reviva:
// - gnulatv: todos los TLDs conocidos (gnulahd.nu, gnula.nu, ww3/ww4…) muertos.
// - doramaexpress: 503 directo; por proxy responde a veces (~8-20s) pero
//   queda por encima del timeout por canal → entradas sin streams.
// - entrepeliculasyseries: .nz y .to sin respuesta, .mx/.store/.in muertos.
// - pelisgratishd: .zip DNS-poisoned en ES; la búsqueda responde por proxy
//   pero las páginas internas devuelven 0 streams — entradas muertas.
// - pelisplushd: .to 301→.la; .la corta TLS desde ES (bloqueo judicial).
// - grantorrent: .zip/.foo/.mov/.net/.one sin DNS; los .lol/.wf actuales
//   son dominios aparcados (parklogic).
// RepelisHD se reactivó migrando a CineHDPlus (cinehdplus.work + playlatinsrc).
// gnulatv y pelisgratishd re-habilitados dic/2026: auditados en vivo por el
// túnel WARP — gnulatv migró su búsqueda a wp-json/gnrd/v1/search (canal
// reescrito; 8 streams verificados en Duna) y pelisgratishd produce 9
// streams embed69 reales por ficha.
const DEAD_CHANNEL_IDS = new Set(['doramaexpress', 'entrepeliculasyseries', 'pelisplushd',
  // sololatino re-habilitado dic/2026: sus players embed69 vuelven a resolver
  // (12 streams verificados por el túnel WARP del Pixel) tras el fix de
  // LINK_CHALLENGE/LINK_SALT en resolver.js — antes exigía CSRF y daba 0.
  // Auditoría nov/2026 (3 fichas por canal):
  // - pelispedia: catálogo y búsqueda timeout >25s — sitio caído/colgado.
  //   Re-habilitado dic/2026: catálogo+búsqueda+streams verificados en vivo.
  // - bloghorror: mismo timeout en catálogo y búsqueda — sitio caído.
  // grantorrent y repelishd re-habilitados (27-11-2026): Alfa confirma dominios
  // vivos grantorrent.zip y cinehdplus.surf — la auditoría desde el Pixel decide.
  'bloghorror',
  // Auditoría dic/2026 desde Kali:
  // - animeyt: vvw.animeyt.one NXDOMAIN global (8.8.8.8 también); .es→animeytx.net
  //   y animeytx.com están aparcados — sin dominio vivo conocido.
  'animeyt'])

// Canales torrent: se desactivan con el ajuste "Búsquedas torrent" de
// Settings (octostream_torrent_search). Apagado = no se consultan los sitios
// de torrents ni se emiten streams .torrent/magnet.
const TORRENT_CHANNEL_IDS = new Set(['dontorrent', 'grantorrent', 'subtorrents', 'bloghorror', 'pelispanda'])
const torrentSearchEnabled = () => getItemSync('octostream_torrent_search') !== 'false'
// Canales que fallan repetidamente en esta sesión (sitio caído en caliente):
// se excluyen de activeChannels() sin reiniciar la app. Umbral alto para no
// matar un canal por un timeout aislado.
const sessionDeadChannels = new Set()
const channelErrorCounts = new Map()
const noteChannelError = (id) => {
  const n = (channelErrorCounts.get(id) || 0) + 1
  channelErrorCounts.set(id, n)
  if (n >= 5) sessionDeadChannels.add(id)
}
const activeChannels = () => {
  const alive = CHANNELS.filter(ch => !DEAD_CHANNEL_IDS.has(ch.id) && !sessionDeadChannels.has(ch.id))
  return torrentSearchEnabled()
    ? alive
    : alive.filter(ch => !TORRENT_CHANNEL_IDS.has(ch.id))
}

// Extract TMDB numeric ID from a meta id like "tmdb-movie-12345" or "tmdb-series-67890"
function extractTmdbId(id) {
  const m = id?.match(/^tmdb-(?:movie|series)-(\d+)$/)
  return m ? parseInt(m[1], 10) : null
}

// Fetch IMDb ID from TMDB external_ids endpoint.
// Returns "tt0111161" or null. Cached for 10 minutes (los `null` por fallo
// transitorio también expiran en vez de persistir toda la sesión).
const imdbIdCache = new Map()
const IMDB_CACHE_TTL = 10 * 60 * 1000
async function fetchImdbId(tmdbId, isMovie) {
  if (!tmdbId) return null
  const cacheKey = `${tmdbId}:${isMovie ? 'm' : 's'}`
  const cached = imdbIdCache.get(cacheKey)
  if (cached && (Date.now() - cached.ts < IMDB_CACHE_TTL)) return cached.value

  try {
    const apiKey = getTmdbApiKey()
    const endpoint = isMovie ? `/movie/${tmdbId}/external_ids` : `/tv/${tmdbId}/external_ids`
    const url = `https://api.themoviedb.org/3${endpoint}?api_key=${apiKey}`
    // httpClient: timeout por defecto + gate VPN/WARP en nativo.
    const data = await safeFetchJson(url)
    if (!data) { imdbIdCache.set(cacheKey, { value: null, ts: Date.now() }); return null }
    const imdbId = data.imdb_id || null
    imdbIdCache.set(cacheKey, { value: imdbId, ts: Date.now() })
    // Prune cache
    if (imdbIdCache.size > 100) {
      const first = imdbIdCache.keys().next().value
      imdbIdCache.delete(first)
    }
    return imdbId
  } catch {
    imdbIdCache.set(cacheKey, { value: null, ts: Date.now() })
    return null
  }
}

// Extract IMDb ID from an embed69/vidurl URL like ".../vidurl/tt0111161/"
function extractImdbFromUrl(url) {
  if (!url) return null
  const m = url.match(/\/vidurl\/(tt\d+)\b/)
  return m ? m[1] : null
}

// detectLangFromText, normalizeLang, extractQualityFromUrl y
// extractQualityFromText viven en ./meta.js (compartido con resolver.js,
// que captura metadatos de las páginas de embed durante la resolución).

// Prefiere etiquetas específicas (1080P, 720P, 4K, CAM) sobre genéricas
// (HD/SD), que solo se usan si no hay nada más preciso.
function pickQuality(...candidates) {
  let generic = ''
  for (const q of candidates) {
    if (!q) continue
    if (q === 'HD' || q === 'SD') { if (!generic) generic = q; continue }
    return q
  }
  return generic
}

// Ensure every stream has quality, lang, and a descriptive name.
// Called as a post-processing step on all resolved streams.
function normalizeStream(s, defaultLang) {
  const quality = pickQuality(s.quality, extractQualityFromText(s.title), extractQualityFromUrl(s.url)) || 'HD'
  // Lang priority: explicit field → name → title → filename in the URL.
  // Unknown falls back to the channel's defaultLang (sites that only serve
  // one language — e.g. anime subtitled or Spanish torrents) or stays ''.
  let lang = normalizeLang(s.lang)
  if (!lang) lang = detectLangFromText(s.name)
  if (!lang) lang = detectLangFromText(s.title)
  if (!lang && s.url) {
    try {
      const path = decodeURIComponent(new URL(s.url).pathname.split('/').pop() || '')
      lang = detectLangFromText(path)
    } catch { /* ignorado */ }
  }
  if (!lang) lang = normalizeLang(defaultLang)
  const server = s.server || 'Unknown'
  // Build name: "Server (Lang) Quality" - e.g. "Streamwish (Lat) 1080P".
  // Canales con título de release real (AIOStreams: nombre del torrent)
  // lo usan como base — el servidor queda solo en `server`.
  const base = s.releaseTitle || server
  const name = `${base}${lang ? ` (${lang})` : ''} ${quality}`.trim()
  return { ...s, quality, lang, server, name }
}

// Validate a channel search result by TMDB/IMDb ID when the channel exposes it.
// Returns true if the result matches, false if it doesn't, null if no ID available.
function validateById(channel, resultUrl, tmdbId, imdbId) {
  // embed69/vidurl URLs contain IMDb IDs
  const urlImdb = extractImdbFromUrl(resultUrl)
  if (urlImdb) {
    if (imdbId && urlImdb === imdbId) return true
    if (imdbId && urlImdb !== imdbId) return false
    return null
  }
  // Channels with extractId method (e.g. poseidonhd with numeric TMDB IDs)
  if (channel.extractId && typeof channel.extractId === 'function') {
    const extractedId = channel.extractId(resultUrl)
    if (extractedId && tmdbId) {
      return extractedId === tmdbId
    }
  }
  return null
}

// Virtual catalog id: merges "últimos episodios" from every channel that
// implements getLatestEpisodes (jkanime, animeav1, latanime…).
const LATEST_EPISODES_CATALOG_ID = 'plurtasko-latest-anime'
const LATEST_SERIES_CATALOG_ID = 'plurtasko-latest-series'

// Build a flat catalog list from all channels.
function buildCatalogs() {
  const catalogs = []
  for (const ch of activeChannels()) {
    for (const cat of ch.catalogs || []) {
      catalogs.push(cat)
    }
  }
  catalogs.push({ id: LATEST_EPISODES_CATALOG_ID, name: 'Últimos episodios', type: CONTENT_TYPES.ANIME })
  catalogs.push({ id: LATEST_SERIES_CATALOG_ID, name: 'Últimos episodios', type: CONTENT_TYPES.SERIES })
  return catalogs
}

// Merge each channel's latest-episodes list round-robin, deduping the same
// episode published on several sites by normalized title + episode number.
const normLatestKey = (title, ep) =>
  `${(title || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(castellano|latino|subtitulado|vose|espanol|english|japones)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()}#${ep || ''}`

async function latestEpisodesCatalog({ top = 20, type } = {}) {
  const sources = await Promise.allSettled(
    activeChannels()
      .filter(ch => typeof ch.getLatestEpisodes === 'function' && (!type || ch.types.includes(type)))
      .map(ch => ch.getLatestEpisodes({ top }))
  )
  const lists = sources.filter(r => r.status === 'fulfilled').map(r => r.value || [])
  const seen = new Set()
  const merged = []
  for (let i = 0; merged.length < top; i++) {
    let added = false
    for (const list of lists) {
      const item = list[i]
      if (!item) continue
      if (type && item.type && item.type !== type) continue
      const key = normLatestKey(item.title, item.episode)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(item)
      added = true
    }
    if (!added) break
  }
  return merged
}

// Normalize a title for comparison: lowercase, strip articles, punctuation, accents.
function normalizeTitle(s) {
  if (!s) return ''
  return s.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip accents
    .replace(/^(the|el|la|los|las|un|una|unos|unas|a|an)\s+/i, '') // strip articles
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Check if two titles are similar enough to be the same movie/show.
function isTitleMatch(itemName, targetName) {
  const a = normalizeTitle(itemName)
  const b = normalizeTitle(targetName)
  if (!a || !b) return false
  // Exact match after normalization (best case)
  if (a === b) return true
  const wordsA = a.split(/\s+/).filter(w => w.length >= 4)
  const wordsB = b.split(/\s+/).filter(w => w.length >= 4)
  // Single-word titles must match exactly to avoid false positives
  // (e.g. "Reacher" must NOT match "Preacher" even though it's a substring).
  // Ojo: mirar el nº real de palabras — "one punch man" solo aporta "punch"
  // al filtro de ≥4 letras y quedaba descartado como mono-palabra, así que
  // jamás matcheaba la página de temporada "one punch man 3".
  if (a.split(/\s+/).length <= 1 || b.split(/\s+/).length <= 1) return false
  // Contains check: only if the shorter title is at least 80% of the longer one
  // This prevents "Matrix Revolutions" from matching "Matrix"
  const shorter = a.length < b.length ? a : b
  const longer = a.length < b.length ? b : a
  if (longer.includes(shorter) && shorter.length >= longer.length * 0.8) return true
  // Word overlap check: require ALL significant words to match
  // (not just one, which caused false positives like "Reacher" matching "Preacher: Season 1")
  if (wordsA.length > 0 && wordsB.length > 0) {
    const shared = wordsA.every(w => wordsB.includes(w)) || wordsB.every(w => wordsA.includes(w))
    if (shared) return true
  }
  return false
}

// Puntuación de relevancia título↔query (0-100) para ordenar y filtrar los
// resultados de los canales. Las búsquedas de los sitios devuelven matches
// difusos verbatim ("Reacher" → "Preacher", "Dune" → "The Dunes"): sin
// scoring el picker/UI muestra títulos que no tienen relación.
// Se compara por palabras completas, no substring (" preacher " NO contiene
// " reacher ").
export function titleRelevance(query, title) {
  const q = normalizeTitle(query)
  const t = normalizeTitle(title)
  if (!q || !t) return 0
  if (q === t) return 100
  const qPad = ` ${q} `
  const tPad = ` ${t} `
  // Contiene la query como palabra(s) completa(s): "naruto" en "naruto shippuden".
  if (tPad.includes(qPad)) return 80 + Math.round(10 * q.length / t.length)
  // La query contiene el título completo ("naruto shippuden castellano" buscado
  // como "naruto shippuden castellano latino" — más corto = peor).
  if (qPad.includes(tPad)) return 70 + Math.round(10 * t.length / q.length)
  const qTok = new Set(q.split(' '))
  const tTok = new Set(t.split(' '))
  let shared = 0
  for (const w of qTok) if (tTok.has(w)) shared++
  return Math.round(50 * shared / qTok.size)
}

// Ordena los resultados por relevancia y descarta los que no comparten
// ninguna palabra con la query — pero solo cuando existe al menos un match
// bueno (>=60). Si ningún canal encontró nada cercano, se devuelve lo que
// haya: preferible mostrar resultados flojos a una lista vacía.
export function rankSearchResults(query, items) {
  if (!items?.length) return items || []
  if (items.length === 1) return items
  const scored = items.map(it => ({
    it,
    score: Math.max(
      titleRelevance(query, it.name),
      titleRelevance(query, it.title),
    ),
  }))
  scored.sort((a, b) => b.score - a.score)
  const hasGood = scored.some(s => s.score >= 60)
  const seen = new Set()
  const out = []
  for (const s of scored) {
    if (hasGood && s.score === 0) continue
    const key = s.it.id || s.it.url || `${s.it.name}:${s.it.type}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s.it)
  }
  return out
}

// Marcador de temporada/part dentro del propio título: "3rd Season",
// "Season 2", "Temporada 3", "Part 2", romanos finales ("Edgerunners II").
// Los sitios de anime indexan cada temporada como entrada aparte — el
// marcador permite distinguir "Kusuriya 3rd Season" de la página vieja.
// Devuelve el número, 'final', o null si el título no lleva marcador.
export function titleSeasonMarker(s) {
  const t = normalizeTitle(s)
  if (!t) return null
  let m = t.match(/\b(\d+)(?:st|nd|rd|th)?\s+season\b/)
       || t.match(/\bseason\s*(\d+)\b/)
       || t.match(/\b(\d+)\s*temporada\b/)
       || t.match(/\btemporada\s*(\d+)\b/)
  if (m) return Number(m[1])
  m = t.match(/\bpart\s*(\d+)\b/) || t.match(/\bparte\s*(\d+)\b/)
  if (m) return Number(m[1])
  if (/\b(final|last)\s+season\b/.test(t) || /\btemporada\s+final\b/.test(t)) return 'final'
  m = t.match(/\b(ii|iii|iv|v|vi|vii|viii|ix)\s*$/)
  if (m) return { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9 }[m[1]]
  // Número pelado al final ("One Punch Man 3", "Naruto 2") — las webs de
  // anime marcan así la mayoría de las temporadas. No años ni 3+ dígitos
  // (episodios/resoluciones), no el primer título de franquicia sin número.
  m = t.match(/\b(\d{1,2})$/)
  if (m && !/^(19|20)\d{2}$/.test(m[1]) && Number(m[1]) > 1) return Number(m[1])
  return null
}

// Palabras genéricas que no identifican contenido: se excluyen del chequeo
// de "palabra común" del fallback. Sin esto "Ao no Hako 2nd Season" aceptaba
// "Edens Zero 2nd Season" (comparten "2nd"/"season") y reproducía otro anime.
const GENERIC_TITLE_WORD = /^(?:\d.*|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i

function significantWords(s) {
  return (s || '').toLowerCase().split(/\s+/).filter(w => w.length >= 3 && !GENERIC_TITLE_WORD.test(w))
}

// Año de un resultado de canal: it.year si el canal lo expone, o un año
// "(2019)"/"2019" extraído del nombre/título del resultado.
function yearOfItem(it) {
  if (Number.isInteger(it?.year)) return it.year
  const s = `${it?.name || ''} ${it?.title || ''}`
  const m = s.match(/\b(19\d{2}|20\d{2})\b/)
  return m ? parseInt(m[1], 10) : null
}

// Filtro blando por año para desambiguar remakes con el mismo título
// ("Llamada perdida" 2003 JP vs 2008 US): descarta resultados con año
// claramente distinto solo cuando queda al menos un candidato compatible.
// Si todos difieren (o ninguno trae año) se conserva la lista — el dato
// del sitio puede estar mal y es preferible un match dudoso a ninguno.
function softYearFilter(items, wantedYear) {
  if (wantedYear == null || !items || items.length < 2) return items || []
  const ok = items.filter(it => {
    // Páginas por temporada ("One Punch Man 3" — 2025): su año es el de la
    // temporada, no el de la serie (TMDB manda el del estreno, 2015) — el
    // filtro las mataría injustamente.
    if (titleSeasonMarker(it.name) != null || titleSeasonMarker(it.title) != null) return true
    const y = yearOfItem(it)
    return y == null || Math.abs(y - wantedYear) <= 1
  })
  return ok.length > 0 ? ok : items
}

// Año publicado en la ficha de una página de canal. Los sitios indexan
// varias pelis homónimas ("Hansel y Gretel" existe de 2002, 2007, 2013 y
// 2020) sin año en el listado de búsqueda — la página de cada entrada sí
// lo declara ("Año: 2020", releaseDate JSON-LD, "(2007)" en el <title>).
export function extractPageYear(html) {
  if (!html || typeof html !== 'string') return null
  const raw = html.length > 600000 ? html.slice(0, 600000) : html
  // Ojo: datePublished NO se usa — en schema.org de páginas de noticias es
  // la fecha de publicación del artículo, no la del estreno de la película.
  let m = raw.match(/"(?:releaseDate|first_air_date|release_date)"\s*:\s*"?\s*(19\d{2}|20\d{2})/i)
       || raw.match(/<title>[^<]*\((19\d{2}|20\d{2})\)[^<]*<\/title>/i)
       || raw.match(/<[^>]+class="[^"]*\byear\b[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*(19\d{2}|20\d{2})/i)
  if (m) return parseInt(m[1], 10)
  const plain = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  m = plain.match(/(?:año|estreno|year|año de estreno)\s*[:\-–]?\s*(19\d{2}|20\d{2})/i)
    || plain.match(/(?:released|premiere|estrenada?)[^0-9]{0,30}(19\d{2}|20\d{2})/i)
  return m ? parseInt(m[1], 10) : null
}

// Caché del año leído de cada página (los episodios de una misma serie
// comparten ficha — sin caché se repetiría la descarga por capítulo).
const pageYearCache = new Map()
const PAGE_YEAR_TTL = 30 * 60 * 1000
async function pageYearOf(url) {
  if (!url) return null
  const cached = pageYearCache.get(url)
  if (cached && Date.now() - cached.ts < PAGE_YEAR_TTL) return cached.year
  let year = null
  try {
    year = extractPageYear(await fetchHtml(url))
  } catch {
    // Página inalcanzable: sin dato de año, se conserva el match.
  }
  if (pageYearCache.size > 300) pageYearCache.delete(pageYearCache.keys().next().value)
  pageYearCache.set(url, { year, ts: Date.now() })
  return year
}

// Find the channel that owns a given catalog id.
function channelForCatalog(catalogId) {
  for (const ch of activeChannels()) {
    if (ch.catalogs?.some(c => c.id === catalogId)) return ch
  }
  return null
}

// Extract channel id from a meta/stream id like "hdfull:https://..."
function channelForId(id) {
  if (typeof id !== 'string' || !id.includes(':') || id.length > 4096) return null
  const separator = id.indexOf(':')
  const prefix = id.slice(0, separator)
  const payload = id.slice(separator + 1)
  const channel = activeChannels().find(ch => ch.id === prefix) || null
  if (!channel || !payload || /[\u0000-\u001f]/.test(payload)) return null
  if (!/^https?:\/\//i.test(payload)) return channel
  try {
    const url = new URL(payload)
    const host = url.hostname.toLowerCase()
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.localhost')) return null
    if (/^(?:127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host)) return null
    const match = host.match(/^(172)\.(\d+)\./)
    if (match && Number(match[2]) >= 16 && Number(match[2]) <= 31) return null
    return channel
  } catch {
    return null
  }
}

function isEpisodicType(type) {
  return type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.ANIME || type === CONTENT_TYPES.DORAMA
}

function withSeasonsList(meta) {
  if (!meta || !isEpisodicType(meta.type) || meta.seasonsList?.length || !meta.episodes?.length) return meta
  const counts = new Map()
  for (const episode of meta.episodes) {
    const seasonNumber = Number(episode.season) || 1
    counts.set(seasonNumber, (counts.get(seasonNumber) || 0) + 1)
  }
  return {
    ...meta,
    seasonsList: [...counts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([seasonNumber, episodeCount]) => ({
        id: `${meta.id}:season:${seasonNumber}`,
        seasonNumber,
        episodeCount,
        name: `Temporada ${seasonNumber}`,
      })),
  }
}

function findProviderEpisode(episodes, season, episode, seasonsList) {
  if (!Array.isArray(episodes) || !episodes.length) return null
  let match = episodes.find(item => Number(item.season) === Number(season) && Number(item.episode) === Number(episode))
  if (!match && seasonsList && Number(season) > 1) {
    let absolute = Number(episode) || 1
    for (const item of seasonsList) {
      if (Number(item.seasonNumber) < Number(season)) absolute += Number(item.episodeCount) || 0
    }
    match = episodes.find(item => Number(item.episode) === absolute)
  }
  if (!match && Number(season) > 1 && episodes.every(item => (Number(item.season) || 1) === 1) &&
      (!seasonsList || seasonsList.length <= 1)) {
    match = episodes.find(item => Number(item.episode) === Number(episode))
  }
  return match || null
}

// Servers that are known to crash the app or be unresolvable server-side.
// These are filtered out to prevent the native WebView from loading pages
// that cause the app to exit (e.g. Doodstream's aggressive popups/redirects).
const BLOCKED_SERVERS = [
  // Supervideo returns 403 server-side
  'supervideo', 'supervideo.cc',
  // Dropstream has captcha on every page (Cloudflare Turnstile — imposible
  // resolver ni en WebView headless). Sin TLD para cubrir dominios rotados.
  'dropstream', 'dr0pstream',
  // Mega embed shows "preview not available" in WebView
  'mega.nz', 'mega.',
  // YouTube: trailers, "pelicula completa", "full movie" - not real streams
  'youtube.com', 'youtu.be', 'youtube-nocookie.com',
  // Trailer servers
  'trailer',
  // Dead/parked domains — every link on these hosts is dead
  'wolfstream',
  // Auditoría 2025: hosts muertos o sin resolver funcional — no aportan nada
  // en el picker y solo añaden ruido/espera.
  'byse',            // bysefujedu/bysesukior/byseweb/bysexo/byses.org — dominios caídos
  'vidsonic',        // la página cambió de formato, el resolver no extrae
  'rpmvid',          // player propio de flizzmovies sin resolver
  'upnshare', 'uns.bio', // animeav1 — sin resolver
  'vimeos',          // vimeos.net — sin resolver
  'la.movie', 'lamovie', // enlaces muertos
  'mediafire',     // página de descarga, no stream
  'ok.ru', 'okru', // sin resolver ni soporte debrid — embed que no carga
  // PowVideo/StreamPlay sirven reCAPTCHA en TODOS los embeds (form + token):
  // sin cuenta debrid son enlaces captcha garantizados. Debrid los desbloquea
  // directo — se mantienen visibles solo cuando hay cuenta configurada.
  'powvideo', 'powwideo', 'powvldeo', 'povwideo',
  'streamplay', 'stape.fun', 'watchadsontape',
]

// Hosts que SÓLO sirven con debrid (file hosts: 1fichier, rapidgator…).
// Sin cuenta activa son páginas de descarga/captcha, nunca un stream —
// se ocultan por completo; con debrid pasan y se desbloquean.
const DEBRID_ONLY_HOSTS = [
  '1fichier', 'rapidgator', 'turbobit', 'hitfile',
  'katfile', 'filefactory', 'file.al', 'filedot', 'filespace', 'filerio',
  'filezip', 'prefiles', 'alfafile', 'simfileshare', 'world-files',
  'plustream', 'embedsito', 'uploadfox', 'xupalace', 'up2box', 'ddownload',
  'mega.nz', 'nitroflare', 'wupfile', 'drop.download', 'bigfile',
]

// Servers that may be unlocked through debrid.
// When a debrid account is configured, these are NOT filtered out.
// Host candidates that debrid may support.
const DEBRID_UNLOCKABLE = [
  // Voe — resolver JS propio (port ResolveURL), no necesita debrid pero se
  // mantiene aquí para que el filtro no lo descarte cuando hay cuenta.
  'voe.sx', 'voe-unblock', 'voeunblock', 'eugenemakedraw', 'morencius',
  // Mixdrop (debrid)
  'mixdrop.co', 'mixdrop.to', 'mixdrop.sx', 'mixdrop.ag', 'mixdrop.bz',
  // Streamtape (debrid)
  'streamtape.com', 'streamtape.to',
  // Upstream — resolver JS propio.
  'upstream.to',
  // Doodstream NO está: sin soporte debrid —
  // va por el resolver propio (port AniWorld).
  // Mega (debrid)
  'mega.nz', 'mega.',
  // 1fichier (debrid)
  '1fichier',
  // Rapidgator (debrid)
  'rapidgator',
  // Turbobit (debrid)
  'turbobit',
  // Hitfile (debrid)
  'hitfile',
  // File hosts (debrid)
  'katfile.com', 'filefactory', 'file.al', 'filedot', 'filespace',
  'filerio', 'filezip', 'prefiles', 'alfafile', 'simfileshare', 'world-files',
]

// Cache of search results by title+type+season+episode (5 min TTL)
const searchCache = new Map()
const SEARCH_CACHE_TTL = 5 * 60 * 1000

function getCachedSearch(key) {
  const entry = searchCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts > SEARCH_CACHE_TTL) {
    searchCache.delete(key)
    return null
  }
  return entry.streams
}

function setCachedSearch(key, streams) {
  searchCache.set(key, { streams, ts: Date.now() })
  // Prune old entries
  if (searchCache.size > 50) {
    const now = Date.now()
    for (const [k, v] of searchCache) {
      if (now - v.ts > SEARCH_CACHE_TTL) searchCache.delete(k)
    }
  }
}

// Resolve embed streams to direct playable URLs.
// On Android TV (low memory), we limit resolution to avoid OOM:
// - Direct streams (mp4/hls) are kept as-is
// - Embed streams are kept as embed for the native WebView to handle
// - Only embed69 URLs are expanded (they contain multiple servers)
function normalizeStreamForPlayback(stream) {
  const url = String(stream?.url || '')
  const lowerUrl = url.toLowerCase()
  const server = String(stream?.server || '').toLowerCase().trim()
  const isHls = /\.m3u8(?:$|[?#])|\/master(?:\.m3u8)?(?:$|[?#])|\/hls(?:\/|[?#])/i.test(url)
  const isFile = /\.(?:mp4|mkv|webm)(?:$|[?#])/i.test(url)
    || /videoplayback|\/(?:c1|um|jk)\.php(?:[?#]|$)/i.test(url)

  // Some channels emit an actual media URL with streamType=embed. URL wins.
  if (isHls || isFile) return { ...stream, streamType: isHls ? 'hls' : 'mp4' }

  // morencius /embed pages are Vidhide pages, not Voe pages.
  if (/morencius/i.test(lowerUrl) && /\/embed\//i.test(lowerUrl)) {
    return { ...stream, server: 'vidhide', name: String(stream.name || '').replace(/voe/i, 'vidhide') }
  }

  // A server labelled "directo" is intended for native playback.
  if (server === 'directo' && /^https?:\/\//i.test(url)) {
    return { ...stream, streamType: 'mp4' }
  }

  return stream
}

// Dedupe torrent streams: the same .torrent often appears via mirrors or
// repeated across a channel's pages. Key = provider + release (magnet btih
// infohash or decoded .torrent filename) — the provider stays in the key so
// the same release listed by two torrent sites shows one entry per site
// (the user picks the source); only true repeats within a site collapse.
// Debrid-resolved variants dedupe by originalUrl.
export function dedupeTorrentStreams(streams) {
  const pos = new Map()
  const keyOf = (s) => {
    const src = String(s.originalUrl || s.url || '')
    const site = String(s.server || '').toLowerCase()
    const btih = src.match(/btih:([a-zA-Z0-9]{32,40})/i)?.[1].toLowerCase()
    if (btih) return site + '|btih:' + btih
    try { return site + '|' + decodeURIComponent(src.split('/').pop() || '').toLowerCase().replace(/[?#].*$/, '').trim() }
    catch { return site + '|' + src.toLowerCase() }
  }
  const out = []
  for (const s of streams) {
    const src = String(s.originalUrl || s.url || '')
    const isTorrent = s.streamType === 'torrent' || s.streamType === 'usenet' || /magnet:|\.torrent/i.test(src)
    if (!isTorrent) { out.push(s); continue }
    const key = keyOf(s)
    if (!key) { out.push(s); continue }
    const prev = pos.get(key)
    if (prev === undefined) { pos.set(key, out.length); out.push(s); continue }
    // Prefer the debrid-resolved variant (direct mp4/hls) over the raw torrent.
    const prevIsResolved = !/\.torrent|magnet:/i.test(String(out[prev].url || ''))
    const curIsResolved = !/\.torrent|magnet:/i.test(String(s.url || ''))
    if (curIsResolved && !prevIsResolved) out[prev] = s
  }

  // Propagación de seeds por infoHash: las webs de torrent no publican el
  // dato y el scrape HTTP de trackers está muerto, pero Torrentio/
  // AIOStreams sí lo traen (MejorTorrent, Wolfmax4k…). Si el mismo btih
  // aparece en otro canal (pelispanda, dontorrent…), le copiamos el count
  // para que la ficha muestre 👤N en todos los enlaces del mismo release.
  const hashOf = (s) => s._infoHash?.toLowerCase()
    || String(s.originalUrl || s.url || '').match(/btih:([a-zA-Z0-9]{32,40})/i)?.[1]?.toLowerCase()
    || ''
  const seedsByHash = new Map()
  for (const s of out) {
    const h = hashOf(s)
    if (h && s.seeds > 0 && (seedsByHash.get(h) || 0) < s.seeds) seedsByHash.set(h, s.seeds)
  }
  if (!seedsByHash.size) return out
  return out.map(s => {
    if (s.seeds > 0) return s
    const n = seedsByHash.get(hashOf(s))
    return n ? { ...s, seeds: n } : s
  })
}

async function resolveStreams(streams, onBatch, context = {}) {
  if (!streams || !streams.length) return []

  // Filter out blocked servers that crash the app
  const debridActive = await anyDebridEnabled()
  const normalizedStreams = streams.map(normalizeStreamForPlayback)
  const isBlockedStream = (url, server, name) => {
    const urlLower = (url || '').toLowerCase()
    const serverLower = (server || '').toLowerCase()
    const nameLower = (name || '').toLowerCase()
    // Check if this server is debrid-unlockable
    const isDebridUnlockable = DEBRID_UNLOCKABLE.some(b => urlLower.includes(b) || serverLower.includes(b))
    // Filter blocked servers/hosts (unless debrid can unlock them)
    if (BLOCKED_SERVERS.some(b => urlLower.includes(b) || serverLower.includes(b))) {
      if (debridActive && isDebridUnlockable) {
        // Keep it - debrid will unlock it
      } else {
        return true
      }
    }
    // Hosts exclusivos de debrid (1fichier y demás file hosts): sin cuenta
    // activa no son reproducibles — se ocultan en vez de dar enlaces muertos.
    if (!debridActive && DEBRID_ONLY_HOSTS.some(b => urlLower.includes(b) || serverLower.includes(b))) {
      return true
    }
    // Filter YouTube trailers, "pelicula completa", "full movie" by name
    if (/youtube|trailer|pelicula completa|full movie|pelicula\s*completa/i.test(nameLower)) return true
    return false
  }
  const filtered = normalizedStreams.filter(s => !isBlockedStream(s.url, s.server, s.name))

  // Limit streams to avoid memory pressure on TV — por cupos: los embeds
  // tienen 30 huecos y cada proveedor torrent 10, así un solo canal no puede
  // consumir todo el límite y ocultar al resto de webs.
  const limited = []
  const perTorrentSite = new Map()
  let nonTorrentCount = 0
  for (const s of filtered) {
    const src = String(s.originalUrl || s.url || '')
    const isTorrent = s.streamType === 'torrent' || /magnet:|\.torrent/i.test(src)
    if (isTorrent) {
      const site = String(s.server || 'torrent').toLowerCase()
      const n = perTorrentSite.get(site) || 0
      if (n >= 10) continue
      perTorrentSite.set(site, n + 1)
    } else {
      if (nonTorrentCount >= 30) continue
      nonTorrentCount++
    }
    limited.push(s)
  }

  const expanded = []
  const { withDefaultTrackers } = await import('../../../utils/torrentFile.js')

  // Stream discovery must not upload magnets to AllDebrid. Torrents remain
  // on the local P2P path; any cache request must be a separate, explicit
  // user action outside this resolver.
  const directStreams = limited.filter(s =>
    s.streamType === 'mp4' || s.streamType === 'hls' || s.streamType === 'dash' ||
    (s.streamType === 'torrent' && torrentSearchEnabled())
  )
  for (const s of directStreams) {
    const quality = extractQualityFromUrl(s.url) || 'HD'
    const url = s.streamType === 'torrent' && /^magnet:/i.test(s.url)
      ? withDefaultTrackers(s.url) : s.url
    expanded.push(s.quality ? { ...s, url } : { ...s, url, quality })
  }
  if (onBatch && expanded.length > 0) onBatch(expanded)

  // Torrent streams stay on the direct local P2P path, never the embed path.
  const embedStreams = limited.filter(s =>
    !(s.streamType === 'mp4' || s.streamType === 'hls' || s.streamType === 'torrent' || s.streamType === 'usenet' || s.streamType === 'dash')
  )

  // Resolve all embeds in parallel with a concurrency limit
  const CONCURRENCY = 5
  // Una sola comprobación de ruta debrid para todo el lote: las fuentes
  // que la necesitan se emiten como streamType 'debrid' y Details las
  // desbloquea AL PULSAR PLAY — cero llamadas /link/unlock durante el
  // browse (antes cada embed que fallaba el resolver JS gastaba una).
  const debridOk = await anyDebridEnabled()
  const resolveOne = async (s) => {
    // Check if this is an embed69 URL (cuevana embed wrapper)
    if (s.url && /embed69\.org|cuevanapro\.org|\/vidurl\//.test(s.url)) {
      try {
        const servers = await resolveEmbed69All(s.url)
        if (servers && servers.length) {
          // Los servidores expandidos por embed69 llegan DESPUÉS del filtro
          // inicial — hay que aplicar BLOCKED_SERVERS aquí también o un host
          // vetado (supervideo, dropstream…) reaparece en el picker.
          const allowed = servers.filter(srv => !isBlockedStream(srv.url, srv.server, srv.server))
          // Try to resolve each server URL to a direct video URL
          const resolvedServers = await Promise.all(
            allowed.map(async srv => {
              // Already direct?
              if (/\.(?:m3u8|mp4|mkv)(\?|$)/i.test(srv.url) || /videoplayback/.test(srv.url)) {
                return { ...srv, directUrl: srv.url, streamType: /\.m3u8/i.test(srv.url) || /m3u8/i.test(srv.url) ? 'hls' : 'mp4' }
              }
              // Try JS resolver
              let srvMeta = {}
              try {
                const res = await resolveEmbedWithMeta(srv.url)
                const directUrl = res.url
                srvMeta = res.meta || {}
                if (directUrl === DEAD_LINK) return null
                if (directUrl && directUrl !== srv.url) {
                  return { ...srv, directUrl, streamType: inferStreamType(directUrl, 'hls'), meta: srvMeta }
                }
              } catch (e) {
                logWarn(`[Plurtasko] JS resolver failed for ${srv.server}: ${hostOf(srv.url)}`, String(e?.message || e))
              }
              // Debrid lazy: sin unlock durante el browse — el servidor
              // se marca para emitirse como fuente 'debrid'.
              const candUrl = srv.url.replace(/mega\.nz\/embed\//i, 'mega.nz/file/')
              if (debridOk && isAlldebridSupported(candUrl)) {
                return { ...srv, debridUrl: candUrl }
              }
              // Resolution failed - keep as embed for native WebView
              return { ...srv, directUrl: null, streamType: 'embed' }
            })
          )

          const results = []
          for (const srv of resolvedServers) {
            // Set Referer/Origin to the embed page origin
            const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
            const headers = embedHost ? { Referer: embedHost + '/', Origin: embedHost } : {}

            // Extract quality from the resolved URL (m3u8/mp4 URLs often contain quality hints)
            const urlQuality = srv.directUrl ? extractQualityFromUrl(srv.directUrl) : ''
            const meta = srv.meta || {}
            const lang = srv.lang || s.lang || meta.lang || ''

            if (srv.debridUrl) {
              // Fila 'debrid' (se desbloquea al pulsarla) + la embed
              // original como fallback si el unlock falla en Details.
              const dServer = `${srv.server} (Debrid)`
              results.push({
                ...s,
                name: `${dServer}${lang ? ` (${lang})` : ''}`,
                url: srv.debridUrl,
                streamType: 'debrid',
                server: dServer,
                lang,
                quality: pickQuality(srv.quality, s.quality),
                title: meta.title || s.title,
                originalUrl: s.url,
                headers,
              })
              srv.directUrl = null
            }
            if (!srv.directUrl) {
              // Keep unresolved embeds - the WebView/native player can try to play them
              results.push({
                ...s,
                name: `${srv.server}${lang ? ` (${lang})` : ''}`,
                url: srv.url,
                streamType: 'embed',
                server: srv.server,
                lang,
                quality: pickQuality(meta.quality, srv.quality, s.quality),
                title: meta.title || s.title,
                originalUrl: s.url,
                headers,
              })
              continue
            }
            const quality = pickQuality(urlQuality, meta.quality, srv.quality, s.quality)
            const srvName = srv.server
            results.push({
              ...s,
              name: `${srvName}${lang ? ` (${lang})` : ''}`,
              url: srv.directUrl,
              streamType: srv.streamType,
              server: srvName,
              lang,
              quality,
              title: meta.title || s.title,
              originalUrl: s.url,
              headers,
            })
          }
          return results
        }
      } catch (e) {
        logWarn(`[Plurtasko] Failed to extract embed69 servers from ${hostOf(s.url)}`, String(e?.message || e))
      }
      return []
    }

    // Other embed types - try JS resolver, then debrid, keep as embed if both fail
    if (s.streamType === 'embed' || s.streamType === 'iframe' || !s.streamType) {
      let directUrl = null

      // Premium/captcha hosts - skip JS resolver, go straight to debrid
      // Rapidgator, Nitroflare, Mega and similar always need a premium account or captcha
      const isPremiumHost = /1fichier|rapidgator|turbobit|nitroflare|katfile|filefactory|uptobox|clicknupload|hexupload|hitfile|ddownload|ddl\.to|filespace|filestore|filextras|mediafire|prefiles|uploady|wipfiles|mexa\.sh|isra\.cloud|terabytez|4shared|brupload|dailyuploads|gigapeta|file\.al|filedot|filerio|filezip|alfafile|simfileshare|world-files|mega\.nz|mega\.co\.nz/i.test(s.url)

      let embedMeta = {}
      if (!isPremiumHost) {
        try {
          const res = await resolveEmbedWithMeta(s.url)
          directUrl = res.url
          embedMeta = res.meta || {}
          if (directUrl === DEAD_LINK) {
            console.log(`[Plurtasko] Dead link dropped: ${hostOf(s.url)}`)
            return []
          }
          if (directUrl === s.url) directUrl = null
          console.log(`[Plurtasko] resolveEmbed ${s.server}: ${directUrl ? hostOf(directUrl) : 'FAILED'}`)
        } catch (e) {
          logWarn(`[Plurtasko] Failed to resolve ${hostOf(s.url)}`, String(e?.message || e))
        }
      }

      // Debrid lazy: sin unlock durante el browse. Si el host es
      // desbloqueable por AllDebrid la fuente se emite como 'debrid' y
      // Details la desbloquea al pulsarla (mega.nz/embed → /file/, que
      // es la forma que AllDebrid acepta).
      const lazyDebridUrl = (!directUrl && debridOk
        && isAlldebridSupported(s.url.replace(/mega\.nz\/embed\//i, 'mega.nz/file/')))
        ? s.url.replace(/mega\.nz\/embed\//i, 'mega.nz/file/') : null

      if (directUrl) {
        // Detect stream type from URL - check for HLS patterns including query params
        // El tipo se deduce de la URL final — un .mkv desbloqueado por
        // debrid clasificado como 'hls' hacía que ExoPlayer lo parseara
        // como playlist → error 3002 "Input does not start with #EXTM3U"
        // → caía al player web.
        const newType = inferStreamType(directUrl, 'hls')
        console.log(`[Plurtasko] Resolved ${s.server}: ${directUrl.substring(0, 80)} → ${newType}`)
        // Set Referer/Origin based on provider.
        // Fastream requires the exact Kodi headers used by Alfa/Balandro:
        // Referer = https://fastream.to/ and Origin = https://fastream.to
        const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
        const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        const isFastream = /fastream\.?to/i.test(s.server || '') || /fastream\.?to/i.test(s.url)
        const isVoe = /voe\.?sx|voe-unblock|voeunblock/i.test(s.server || '') || /\bvoe\b/i.test(s.url)
        // mxcontent.net (MixDrop CDN) 403s without Referer: https://miixdrop.net/
        const isMxcontent = /mxcontent\.net|miixdrop|mixdrop|mixdrp/i.test(directUrl) || /mixdrop|mixdrp|miixdrop/i.test(s.url)
        const headers = { 'User-Agent': DESKTOP_UA }
        if (isMxcontent) {
          headers.Referer = 'https://miixdrop.net/'
        } else if (embedHost) {
          if (isFastream) {
            headers.Referer = s.url
            headers.Origin = embedHost
            headers.Accept = 'application/vnd.apple.mpegurl, */*;q=0.9'
            headers['Accept-Language'] = 'es-ES,es;q=0.9,en-US;q=0.5,en;q=0.3'
          } else if (!isVoe) {
            // Voe CDN links work with UA only; adding a cross-domain Referer can 403
            headers.Referer = s.url
          }
        }
        let urlQuality = extractQualityFromUrl(directUrl)
        // Calidad real desde la página del embed (título del release) o, si la
        // URL directa no la delata, leyendo la playlist m3u8.
        let quality = pickQuality(urlQuality, embedMeta.quality, s.quality)
        if ((!quality || quality === 'HD') && /\.m3u8/i.test(directUrl)) {
          const probed = await probeM3u8Quality(directUrl, s.url)
          if (probed) quality = pickQuality(probed, quality)
        }
        const lang = s.lang || embedMeta.lang || ''
        // For premium hosts unlocked via debrid, use a descriptive server name
        let serverName = s.server
        if (isPremiumHost) {
          const hostMatch = s.url.match(/https?:\/\/([^\/]+)/)
          serverName = hostMatch ? hostMatch[1].replace(/^www\./, '') + ' (Debrid)' : 'Premium (Debrid)'
        }
        return [{ ...s, server: serverName, name: serverName + (lang ? ` (${lang})` : ''), url: directUrl, streamType: newType, quality, lang, title: embedMeta.title || s.title, originalUrl: s.url, headers }]
      }
      // Fila 'debrid' perezosa: Details la desbloquea al pulsarla. Los
      // hosts premium no tienen fallback embed (nunca lo tuvieron); el
      // resto la emite junto a la embed por si el unlock falla al play.
      let lazyRow = null
      if (lazyDebridUrl) {
        const lazyLang = s.lang || embedMeta.lang || ''
        const lazyHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
        const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
        const lazyHeaders = lazyHost
          ? { Referer: lazyHost + '/', Origin: lazyHost, 'User-Agent': MOBILE_UA }
          : { 'User-Agent': MOBILE_UA }
        const hostMatch = s.url.match(/https?:\/\/([^\/]+)/)
        const dServer = isPremiumHost
          ? (hostMatch ? hostMatch[1].replace(/^www\./, '') + ' (Debrid)' : 'Premium (Debrid)')
          : `${s.server} (Debrid)`
        lazyRow = {
          ...s,
          server: dServer,
          name: `${dServer}${lazyLang ? ` (${lazyLang})` : ''}`,
          url: lazyDebridUrl,
          streamType: 'debrid',
          quality: pickQuality(embedMeta.quality, s.quality),
          lang: lazyLang,
          title: embedMeta.title || s.title,
          originalUrl: s.url,
          headers: lazyHeaders,
        }
      }
      // Keep as embed - the WebView/native player can try to play it.
      // But skip hosts that can never be played without debrid:
      // - premium file hosts (rapidgator, nitroflare, etc.) when debrid failed
      if (isPremiumHost) {
        if (lazyRow) return [lazyRow]
        console.log(`[Plurtasko] Skipping ${s.server} (no playable URL available, debrid failed or not supported)`)
        return []
      }
      const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
      const headers = embedHost
        ? { Referer: embedHost + '/', Origin: embedHost, 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' }
        : { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' }
      const embedRow = { ...s, streamType: 'embed', lang: s.lang || embedMeta.lang || '', quality: s.quality || embedMeta.quality || '', title: embedMeta.title || s.title, originalUrl: s.url, headers }
      return lazyRow ? [lazyRow, embedRow] : [embedRow]
    }

    return []
  }

  // Timeout por embed: un host muerto que no resetea la conexión (o un
  // resolver que itera mirrors caídos) colgaba resolveOne para siempre y el
  // timeout por canal descartaba TODOS los streams del canal — incluidos los
  // ya resueltos. Al expirar, el embed se emite sin resolver: el WebView de
  // reproducción aún puede abrirlo (es el fallback natural).
  const RESOLVE_ONE_TIMEOUT_MS = 6000
  const resolveOneWithTimeout = (s) => Promise.race([
    resolveOne(s),
    new Promise(res => setTimeout(() => {
      logWarn(`[Plurtasko] resolveOne timeout (${hostOf(s.url || '')}) — emitido como embed sin resolver`)
      const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        ...(embedHost ? { Referer: embedHost + '/', Origin: embedHost } : {}),
      }
      res([{ ...s, streamType: 'embed', originalUrl: s.url, headers }])
    }, RESOLVE_ONE_TIMEOUT_MS))
  ])

  // Process embeds in parallel batches, emitting as they arrive
  for (let i = 0; i < embedStreams.length; i += CONCURRENCY) {
    const batch = embedStreams.slice(i, i + CONCURRENCY)
    const batchResults = await Promise.all(batch.map(s => resolveOneWithTimeout(s)))
    for (const results of batchResults) {
      expanded.push(...results)
    }
    // Emit progressive update after each batch
    if (onBatch && expanded.length > 0) onBatch(expanded)
  }

  console.log(`[Plurtasko] resolveStreams: ${streams.length} raw → ${expanded.length} expanded (direct: ${directStreams.length}, embed: ${embedStreams.length})`)
  // Normalize all streams to ensure they have quality, lang, and a descriptive name
  return expanded.map(s => normalizeStream(s, context.defaultLang))
}

export { CHANNELS }
export const plurtaskoFactory = (config) => {
  const manifest = new PluginManifest({
    id: 'plurtasko',
    name: config.manifest?.name || 'Plurtasko',
    version: config.manifest?.version || '1.0.0',
    description: config.manifest?.description || 'Canales de películas, series y anime.',
    types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME, CONTENT_TYPES.DORAMA],
    catalogs: buildCatalogs(),
    icon: 'film',
  })

  return createPlugin(manifest, {
    isExternal: true,
    isBundled: true,
    originalManifest: config.manifest,

    async getCatalog({ id, skip = 0, top = 50 }) {
      try {
        if (id === LATEST_EPISODES_CATALOG_ID) {
          return await latestEpisodesCatalog({ top: Math.max(top, 20), type: CONTENT_TYPES.ANIME })
        }
        if (id === LATEST_SERIES_CATALOG_ID) {
          return await latestEpisodesCatalog({ top: Math.max(top, 20), type: CONTENT_TYPES.SERIES })
        }
        const channel = channelForCatalog(id)
        if (!channel) return []
        return await channel.getCatalog({ id, skip, top })
      } catch (e) {
        logWarn(`[Plurtasko] getCatalog failed for ${id}`, String(e?.message || e))
        return []
      }
    },

    async getMeta({ type, id }) {
      try {
        // Solo resolver meta para IDs propios de canales (ej: "hdfull:https://...")
        // Para IDs externos (TMDB), devolver null y dejar que TMDB maneje los metadatos.
        const channel = channelForId(id)
        if (!channel) return null
        const meta = await channel.getMeta({ type, id })
        return withSeasonsList(meta && type ? { ...meta, type } : meta)
      } catch (e) {
        logWarn(`[Plurtasko] getMeta failed for ${id}`, String(e?.message || e))
        return null
      }
    },

    async getStreams({ type, id, name, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year, onBatch, signal }) {
      const debridEnabled = await anyDebridEnabled()
      try {
        if (isEpisodicType(type) && (season == null || episode == null)) return []

        // Caso 1: ID propio de un canal (ej: "hdfull:https://...")
        const channel = channelForId(id)
        if (channel) {
          let streamId = id
          if (isEpisodicType(type)) {
            const providerMeta = withSeasonsList(await channel.getMeta({ type, id }))
            const providerEpisode = findProviderEpisode(providerMeta?.episodes, season, episode, seasonsList || providerMeta?.seasonsList)
            if (!providerEpisode?.id) return []
            streamId = providerEpisode.id
          }
          const rawStreams = await channel.getStreams({ type, id: streamId, season, episode, debridEnabled, signal, name })
          return await resolveStreams(rawStreams, onBatch, { season, episode, defaultLang: channel.defaultLang })
        }

        // Caso 2: ID externo (ej: TMDB) - buscar por nombre en todos los canales
        if (!name) return []

        // Check cache first (avoid re-searching the same title)
        const cacheKey = `${name.toLowerCase()}|${type}|${season || ''}|${episode || ''}|${year || ''}`
        const cached = getCachedSearch(cacheKey)
        if (cached) {
          console.log(`[Plurtasko] Cache hit for "${name}" S${season || '?'}E${episode || '?'} (${cached.length} streams)`)
          // El estado de caché debrid puede haber cambiado desde que se
          // guardó la lista — /magnet/instant la actualiza por infoHash.
          return await applyDebridAvailability(cached)
        }

        // Extraer TMDB ID y fetch IMDb ID para validación estricta cuando el canal lo permita.
        // El fetch va en paralelo con las búsquedas de canales: solo se necesita
        // para validateById después, así no añade un round-trip extra al arranque.
        const tmdbId = extractTmdbId(id)
        const isMovie = type === CONTENT_TYPES.MOVIE
        const imdbIdPromise = tmdbId ? fetchImdbId(tmdbId, isMovie) : Promise.resolve(null)
        let imdbId = null

        // Detectar anime/dorama por géneros de TMDB + país/idioma de origen.
        // TMDB genre 16 = Animación (anime), genre 10765 = Sci-Fi & Fantasy (anime often).
        // Para dorama: TMDB no tiene género "dorama" — se detecta por país de
        // origen (JP/KR/CN/TH) + género Drama, excluyendo Animación (que es anime).
        const genreStr = Array.isArray(genres) ? genres.join(' ').toLowerCase() : ''
        const isAnime = /anime|animación|animation|animacion/.test(genreStr)
        // País de origen: JP=Japón, KR=Corea, CN=China, TH=Tailandia, TW=Taiwán
        const originStr = Array.isArray(originCountry) ? originCountry.join(' ').toUpperCase() : (originCountry || '').toUpperCase()
        const isAsianOrigin = /JP|KR|CN|TH|TW|HK/.test(originStr)
        const isJapaneseLang = originalLanguage === 'ja' || originalLanguage === 'japanese'
        // Dorama: serie asiática (JP/KR/CN) de género Drama, que NO sea anime
        const isDorama = !isAnime && isAsianOrigin && /drama/.test(genreStr)
        // Anime también se detecta por idioma japonés + animación
        const isAnimeByOrigin = isJapaneseLang && /animación|animation|animacion/.test(genreStr)

        // Determinar el tipo efectivo de búsqueda
        let effectiveType = type
        if (isAnime || isAnimeByOrigin) effectiveType = CONTENT_TYPES.ANIME
        else if (isDorama) effectiveType = CONTENT_TYPES.DORAMA

        console.log(`[Plurtasko] Searching "${name}" type=${type} genres=[${genres?.join(',') || ''}] origin=[${originStr || ''}] lang=${originalLanguage || ''} → effectiveType=${effectiveType}`)

        // Filtrar canales según el tipo detectado:
        // - Anime: solo canales que soportan ANIME
        // - Dorama: canales que soportan DORAMA o SERIES (dorama es serie)
        // - Movie/Series: canales que soportan el tipo exacto (sin canales de anime)
        let candidates
        if (effectiveType === CONTENT_TYPES.ANIME) {
          // Anime: priorizar canales específicos y usar también portales de
          // series/películas como respaldo. Muchos catálogos no declaran
          // ANIME aunque sí publican anime en sus resultados.
          const animeChannels = activeChannels().filter(ch => ch.types.includes(CONTENT_TYPES.ANIME))
          const fallbackChannels = activeChannels().filter(ch =>
            !ch.types.includes(CONTENT_TYPES.ANIME) &&
            (ch.types.includes(CONTENT_TYPES.SERIES) || ch.types.includes(CONTENT_TYPES.MOVIE))
          )
          candidates = [...animeChannels, ...fallbackChannels]
          console.log(`[Plurtasko] Anime search → ${animeChannels.length} anime channels + ${fallbackChannels.length} fallback channels`)
        } else if (effectiveType === CONTENT_TYPES.DORAMA) {
          // Dorama: buscar en canales de series (los dorama son series)
          candidates = activeChannels().filter(ch =>
            ch.types.includes(CONTENT_TYPES.SERIES) && !ch.types.includes(CONTENT_TYPES.ANIME)
          )
          console.log(`[Plurtasko] Dorama search → ${candidates.length} series channels`)
        } else {
          // Movie o Series normal: excluir canales que soportan anime
          candidates = activeChannels().filter(ch =>
            ch.types.includes(type) && !ch.types.includes(CONTENT_TYPES.ANIME)
          )
          console.log(`[Plurtasko] ${type} search → ${candidates.length} channels (anime excluded)`)
        }

        // HDFull primero cuando hay credenciales: sus streams se ordenan delante
        // del resto (el usuario pagó/configuró esa fuente a propósito).
        const hdfullFirst = hasHdfullCredentials()
        if (hdfullFirst) {
          const hd = candidates.findIndex(c => c.id === 'hdfull')
          if (hd > 0) candidates.unshift(candidates.splice(hd, 1)[0])
        }
        // DixMax igual: fuente configurada por el usuario, streams HLS directos.
        const dixmaxFirst = hasDixmaxCredentials()
        if (dixmaxFirst) {
          const dx = candidates.findIndex(c => c.id === 'dixmax')
          if (dx > 0) candidates.unshift(candidates.splice(dx, 1)[0])
        }
        const sortHdfull = (list) => (hdfullFirst || dixmaxFirst)
          ? [...list].sort((a, b) =>
            ((b._channelId === 'hdfull' || b._channelId === 'dixmax') ? 1 : 0) -
            ((a._channelId === 'hdfull' || a._channelId === 'dixmax') ? 1 : 0))
          : list

        // Título normalizado para fallback (sin artículos como "The", "El", etc.)
        const strippedName = name.replace(/^(The|El|La|Los|Las|Un|Una|A|An)\s+/i, '')

        // Buscar en todos los canales en paralelo y emitir streams progresivamente
        let allStreams = []
        const runStreamChannel = async (ch) => {
          try {
            // Intentar búsqueda con el nombre localizado
            let items = await ch.search({ query: name, type, originalName, signal })

            // Si no hay resultados y el nombre empieza con artículo,
            // reintentar sin el artículo (ej: "The Matrix" -> "Matrix")
            if ((!items || items.length === 0) && strippedName !== name) {
              items = await ch.search({ query: strippedName, type, originalName, signal })
            }

            // Si todavía no hay resultados y tenemos el título original,
            // reintentar con el título original (ej: "Cadena perpetua" -> "The Shawshank Redemption")
            if ((!items || items.length === 0) && originalName && originalName !== name) {
              console.log(`[Plurtasko] Channel ${ch.id}: no results for "${name}", retrying with original "${originalName}"`)
              items = await ch.search({ query: originalName, type, originalName: name, signal })
            }

            // Si todavía no hay resultados y tenemos el título en inglés,
            // reintentar con el título en inglés (ej: "Perros de caza" -> "Bloodhounds")
            // Muchos providers de dorama/anime indexan por el título en inglés.
            if ((!items || items.length === 0) && englishName && englishName !== name && englishName !== originalName) {
              console.log(`[Plurtasko] Channel ${ch.id}: no results for "${name}", retrying with english "${englishName}"`)
              items = await ch.search({ query: englishName, type, originalName: name, signal })
            }

            if (!items || items.length === 0) return

            // Buscar el mejor match:
            // 1. Validación por TMDB/IMDb ID (si el canal lo permite) — estricto
            // 2. Coincidencia exacta de título (normalizada)
            // 3. Coincidencia por contenido (una contiene la otra)
            // 4. Fallback: usar el primer resultado si la búsqueda fue específica
            let match = null

            // Items descartados por la validación por ID: no pueden volver a
            // ganar por título ni por el fallback (serían otra película).
            const idRejected = new Set()
            let matchVerifiedById = false

            // Intentar validación por ID para cada resultado.
            // imdbId solo existe si hay tmdbId, así que basta chequear tmdbId.
            if (!match && tmdbId) {
              if (imdbId === null) imdbId = await imdbIdPromise
              for (const it of items) {
                const idCheck = validateById(ch, it.url, tmdbId, imdbId)
                if (idCheck === true) {
                  console.log(`[Plurtasko] Channel ${ch.id}: ID match for "${it.name}" (validated by TMDB/IMDb ID)`)
                  match = it
                  matchVerifiedById = true
                  break
                }
                if (idCheck === false) {
                  console.log(`[Plurtasko] Channel ${ch.id}: ID mismatch for "${it.name}" (rejected by TMDB/IMDb ID)`)
                  idRejected.add(it)
                }
              }
            }

            // Marcador de temporada: cuando el título buscado la lleva
            // ("Kusuriya 3rd Season" — Kitsu crea una entrada por temporada),
            // solo sirven resultados con el mismo marcador. Una entrada sin
            // marcador es la página vieja/de franquicia y sus episodios son
            // de la temporada anterior. Cuando el título no lleva marcador
            // pero la petición pide temporada (series TMDB con varias), solo
            // se rechazan los marcadores que difieran: una página sin
            // marcador puede listar todas las temporadas (episodio absoluto).
            const nameMarker = titleSeasonMarker(name) ?? titleSeasonMarker(originalName) ?? titleSeasonMarker(englishName)
            const wantedMarker = nameMarker
              ?? ((seasonsList?.length ?? 0) > 1 && Number(season) > 0 ? Number(season) : null)
            const markerOk = (it) => {
              if (wantedMarker == null) return true
              const m = titleSeasonMarker(it.name) ?? titleSeasonMarker(it.title)
              if (m == null) return nameMarker == null
              return m === wantedMarker
            }

            // Año de la ficha (TMDB): desambigua remakes/mismo título
            // ("Llamada perdida" 2003 vs 2008, "The Office" UK vs US).
            const wantedYear = Number.isInteger(year) ? year
              : (parseInt(year, 10) || null)

            // Fallback a title matching si no hay validación por ID
            if (!match) {
              let titleMatches = items.filter(it => !idRejected.has(it) &&
                (isTitleMatch(it.name, name) || isTitleMatch(it.title, name) ||
                (originalName && (isTitleMatch(it.name, originalName) || isTitleMatch(it.title, originalName))) ||
                (englishName && (isTitleMatch(it.name, englishName) || isTitleMatch(it.title, englishName)))) &&
                markerOk(it)
              )
              titleMatches = softYearFilter(titleMatches, wantedYear)
              // Entre varios matches elegir el más cercano al título buscado
              // ("Naruto" sobre "Naruto Shippuden" cuando se pide "Naruto").
              match = titleMatches
                .map(it => ({
                  it,
                  score: Math.max(
                    titleRelevance(name, it.name), titleRelevance(name, it.title),
                    originalName && Math.max(titleRelevance(originalName, it.name), titleRelevance(originalName, it.title)),
                    englishName && Math.max(titleRelevance(englishName, it.name), titleRelevance(englishName, it.title)),
                  ),
                }))
                .sort((a, b) => b.score - a.score)[0]?.it || null
              // Series por temporada (DonTorrent: una página por temporada):
              // preferir el resultado que lleva la temporada buscada. Los
              // canales de anime etiquetan todos sus items con season:1 — el
              // marcador del propio título ("3rd Season") es más fiable y
              // tiene prioridad; it.season solo sirve de fallback.
              const wantedSeason = wantedMarker ?? (Number(season) > 0 ? Number(season) : null)
              if (wantedSeason != null && titleMatches.length > 1) {
                const markerOf = it =>
                  titleSeasonMarker(it.name) ?? titleSeasonMarker(it.title) ?? it.season
                match = titleMatches.find(it => markerOf(it) === wantedSeason) || match
              }
              if (match) {
                console.log(`[Plurtasko] Channel ${ch.id}: title match found "${match.name}" for "${name}"${originalName ? ` (orig: "${originalName}")` : ''}${englishName ? ` (en: "${englishName}")` : ''}`)
              }
            }

            // Fallback a matching por slug exacto (ej: "Lost" → /serie/lost "Perdidos")
            if (!match) {
              const normalize = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').trim()
              const querySlug = normalize(name)
              const origSlug = normalize(originalName)
              const enSlug = normalize(englishName)
              match = softYearFilter(items.filter(it => {
                if (idRejected.has(it)) return false
                const slug = normalize((it.url || '').split('/').pop())
                return slug === querySlug || slug === origSlug || slug === enSlug
              }), wantedYear)[0] || null
              if (match) {
                console.log(`[Plurtasko] Channel ${ch.id}: slug match found "${match.name}" for "${name}"`)
              }
            }

            // If no exact match, only accept first result if title is similar
            // (shares a significant word with the query — generic words like
            // "season"/"2nd" don't count, so "Ao no Hako 2nd Season" can't
            // accept "Edens Zero 2nd Season" — and it must carry the same
            // season marker so a franchise/old-season page can't win).
            const markerItems = softYearFilter(items.filter(it => !idRejected.has(it) && markerOk(it)), wantedYear)
            if (!match && markerItems.length > 0) {
              const first = markerItems[0]
              const nameWords = significantWords(first.name || first.title)
              const hasCommonWord = significantWords(name).some(w => nameWords.includes(w))
              const hasCommonWordOrig = significantWords(originalName).some(w => nameWords.includes(w))
              const hasCommonWordEn = significantWords(englishName).some(w => nameWords.includes(w))
              if (hasCommonWord || hasCommonWordOrig || hasCommonWordEn) {
                match = first
              } else if (markerItems.length === 1 && wantedMarker == null) {
                // Single result from a specific search - likely the right movie
                // with a different regional title (e.g. "Cadena perpetua" vs "Sueño de fuga")
                console.log(`[Plurtasko] Channel ${ch.id}: accepting single result "${first.name}" for "${name}" (regional title mismatch)`)
                match = first
              } else {
                console.log(`[Plurtasko] Channel ${ch.id}: rejecting first result "${first.name}" for "${name}" (no title match)`)
              }
            }

            if (!match || !match.url) return

            // Verificación por año en la página del resultado: los sitios
            // indexan pelis homónimas ("Hansel y Gretel" existe de 2002,
            // 2007, 2013 y 2020) sin año en el listado — el match por
            // título elegía cualquiera y reproducía otra película. Si la
            // ficha TMDB trae año y el resultado no lo confirma, se
            // descarga la página del candidato (y de los rivales
            // plausibles) y se descartan los que declaran un año distinto.
            // Solo se rechaza cuando la página declara año: sin dato se
            // conserva el match como antes (beneficio de la duda).
            const declaredYear = yearOfItem(match)
            if (!matchVerifiedById && wantedYear != null && (declaredYear == null || Math.abs(declaredYear - wantedYear) > 1)) {
              const rivals = items.filter(it => it !== match && !idRejected.has(it) &&
                (isTitleMatch(it.name, name) || isTitleMatch(it.title, name) ||
                 (originalName && (isTitleMatch(it.name, originalName) || isTitleMatch(it.title, originalName))) ||
                 (englishName && (isTitleMatch(it.name, englishName) || isTitleMatch(it.title, englishName)))) &&
                markerOk(it))
                .map(it => ({
                  it,
                  score: Math.max(
                    titleRelevance(name, it.name), titleRelevance(name, it.title),
                    originalName && Math.max(titleRelevance(originalName, it.name), titleRelevance(originalName, it.title)),
                    englishName && Math.max(titleRelevance(englishName, it.name), titleRelevance(englishName, it.title)),
                  ),
                }))
                .sort((a, b) => b.score - a.score)
                .slice(0, 3)
                .map(x => x.it)
              const pool = [match, ...rivals].filter(it => it?.url)
              // Páginas por temporada: el año de la página es el de la
              // temporada y difiere legítimamente del de la serie — la
              // verificación anti-homónimos no aplica y rechazaba el match
              // correcto justo en los episodios nuevos de anime en emisión.
              const seasonPaged = isEpisodicType(type) && Number(season) > 1 &&
                (titleSeasonMarker(match.name) != null || titleSeasonMarker(match.title) != null)
              const checked = seasonPaged ? [] : await Promise.all(pool.map(async it => ({ it, y: await pageYearOf(it.url) })))
              const verified = checked.filter(c => c.y != null && Math.abs(c.y - wantedYear) <= 1)
              if (verified.length) {
                if (verified[0].it !== match) {
                  console.log(`[Plurtasko] Channel ${ch.id}: year check "${match.name}" → "${verified[0].it.name}" (page year ${verified[0].y} ≈ ${wantedYear})`)
                  match = verified[0].it
                }
              } else if (checked.find(c => c.it === match)?.y != null) {
                // La página declara otro año: es una peli homónima —
                // mejor sin streams de este canal que la película equivocada.
                console.log(`[Plurtasko] Channel ${ch.id}: rejecting "${match.name}" — page year ${checked.find(c => c.it === match).y} ≠ ${wantedYear}`)
                return
              }
            }

            // Para series/anime/dorama: si se pasa season/episode, obtener los
            // episodios del canal y buscar el episodio concreto
            let rawStreams = null
            if (isEpisodicType(type) && season != null && ch._getEpisodes) {
              try {
                const episodes = await ch._getEpisodes(match.url)
                if (episodes && episodes.length > 0) {
                  // Buscar el episodio concreto por season/episode
                  let ep = episodes.find(e =>
                    e.season === season && e.episode === episode
                  )

                  // Página específica de la temporada pedida ("One Punch Man
                  // 3" resolviendo S3): sus episodios son RELATIVOS a la
                  // temporada — el número es directo. Esta comprobación debe
                  // ir antes que el mapeo absoluto, que asume numeración
                  // continua y devolvería un episodio inexistente.
                  if (!ep && season > 1) {
                    const matchMarker = titleSeasonMarker(match.name) ?? titleSeasonMarker(match.title)
                    if (matchMarker != null && Number(matchMarker) === Number(season)) {
                      ep = episodes.find(e => e.episode === episode)
                      if (ep) console.log(`[Plurtasko] Channel ${ch.id}: season-specific page, relative ep ${episode}`)
                    }
                  }

                  // Anime/dorama: los providers suelen listar todos los episodios
                  // como S1E1..S1E366, pero TMDB los divide en múltiples temporadas.
                  // Si no hay match exacto, calcular el episodio absoluto sumando
                  // los episodios de las temporadas anteriores de TMDB.
                  if (!ep && seasonsList && season > 1) {
                    let absEp = episode || 1
                    for (const s of seasonsList) {
                      if (s.seasonNumber < season) {
                        absEp += (s.episodeCount || 0)
                      }
                    }
                    console.log(`[Plurtasko] Channel ${ch.id}: no S${season}E${episode}, trying absolute ep ${absEp}`)
                    ep = episodes.find(e => e.episode === absEp) ||
                         episodes.find(e => e.episode === absEp - 1) // off-by-one tolerance
                  }

                  // Si todavía no hay match y el provider solo tiene S1,
                  // intentar por número de episodio directo (sin temporada).
                  // Con seasonsList multi-temporada (TMDB en anime) el número
                  // relativo siempre pertenece a la primera temporada en un
                  // provider absoluto — mejor no devolver nada que el episodio
                  // equivocado.
                  if (!ep && season > 1 && episodes.every(e => e.season === 1) &&
                      (!seasonsList || seasonsList.length <= 1)) {
                    console.log(`[Plurtasko] Channel ${ch.id}: provider only has S1, trying episode ${episode}`)
                    ep = episodes.find(e => e.episode === episode)
                  }

                  if (ep) {
                    rawStreams = await ch.getStreams({ type, id: ep.id, debridEnabled, signal, name })
                    console.log(`[Plurtasko] Channel ${ch.id}: ${rawStreams?.length || 0} streams for "${name}" S${season}E${episode}`)
                  } else {
                    console.log(`[Plurtasko] Channel ${ch.id}: episode S${season}E${episode} not found (${episodes.length} episodes available), trying direct URL`)
                    // Fall through to direct URL construction below
                  }
                }
              } catch (e) {
                noteChannelError(ch.id)
                console.warn(`[Plurtasko] Channel ${ch.id}: failed to get episodes:`, e?.message)
              }
            }

            // Obtener streams del item encontrado si no se obtuvieron ya via episodios.
            // Las páginas de serie de muchos proveedores solo contienen el listado
            // de capítulos, no los reproductores. Si no se indicó un capítulo y la
            // página devuelve 0, usar el primer episodio disponible para exponer
            // fuentes desde todas las webs (no solo AnimeFlvOne).
            if (!rawStreams) {
              rawStreams = await ch.getStreams({ type, id: match.id, season, episode, debridEnabled, signal, name })
            }
            if ((!rawStreams || rawStreams.length === 0) &&
                (isEpisodicType(type) || type === CONTENT_TYPES.MOVIE) &&
                // Si el match declara otra temporada (páginas por temporada,
                // ej. DonTorrent), no caer al fallback de episodios: cogería
                // un capítulo de la temporada equivocada.
                !(isEpisodicType(type) && match.season != null && season != null && match.season !== season)) {
              try {
                // getMeta loads the series/anime HTML and lets each channel
                // parse its own episode format. For movies, many anime sites
                // store the player on the episode page, not the anime page.
                const meta = ch.getMeta ? await ch.getMeta({ id: match.id, type, signal }) : null
                const episodes = meta?.episodes || []
                // Si se especificó season/episode, buscar el episodio correcto
                // (con mapeo absoluto para anime). Si no, usar el primero.
                let targetEpisode = episodes[0]
                if (season != null && episodes.length > 0) {
                  let ep = episodes.find(e => e.season === season && e.episode === episode)
                  // Página específica de temporada: episodios relativos (ver
                  // la nota del bloque principal) — antes que el absoluto.
                  if (!ep && season > 1) {
                    const matchMarker2 = titleSeasonMarker(match.name) ?? titleSeasonMarker(match.title)
                    if (matchMarker2 != null && Number(matchMarker2) === Number(season)) {
                      ep = episodes.find(e => e.episode === episode)
                    }
                  }
                  if (!ep && seasonsList && season > 1) {
                    let absEp = episode || 1
                    for (const s of seasonsList) {
                      if (s.seasonNumber < season) absEp += (s.episodeCount || 0)
                    }
                    ep = episodes.find(e => e.episode === absEp) ||
                         episodes.find(e => e.episode === absEp - 1)
                  }
                  if (!ep && season > 1 && episodes.every(e => e.season === 1) &&
                      (!seasonsList || seasonsList.length <= 1)) {
                    ep = episodes.find(e => e.episode === episode)
                  }
                  if (ep) targetEpisode = ep
                }
                if (targetEpisode?.id) {
                  rawStreams = await ch.getStreams({ type, id: targetEpisode.id, debridEnabled, signal, name })
                  console.log(`[Plurtasko] Channel ${ch.id}: ${rawStreams?.length || 0} streams from episode ${targetEpisode.episode}`)
                }
              } catch (e) {
                console.warn(`[Plurtasko] Channel ${ch.id}: episode fallback failed:`, e?.message)
              }
            }
            console.log(`[Plurtasko] Channel ${ch.id}: ${rawStreams?.length || 0} streams for "${name}"${season ? ` S${season}E${episode || ''}` : ''}`)

            // Variantes de idioma del mismo anime: monoschinos y otros indexan
            // "Naruto" (sub) y "Naruto Latino" / "Naruto Castellano" como
            // entradas separadas, y el matching por título solo elige UNA —
            // casi siempre la sub exacta — así el latino/castellano nunca se
            // resolvía aunque existiera en la web. Resolver también las
            // variantes del mismo título base y etiquetar sus streams con el
            // idioma de la variante cuando no traen uno propio.
            if (items.length > 1 &&
                (isEpisodicType(type) || type === CONTENT_TYPES.MOVIE)) {
              try {
                const stripLangSuffix = s => (s || '').toLowerCase()
                  .replace(/\(?\s*(?:audio\s*)?(?:latino|castellano|español|espanol|spanish|subtitulad[oa]s?|sub)\s*\)?/gi, ' ')
                  .replace(/[^a-z0-9]+/g, ' ')
                  .replace(/\s+/g, ' ').trim()
                const langVariantOf = s => {
                  const l = ` ${(s || '').toLowerCase()} `
                  if (/castellano|español|espanol/.test(l)) return 'Esp'
                  if (/latino/.test(l)) return 'Lat'
                  return ''
                }
                const baseKey = stripLangSuffix(match.name) || stripLangSuffix(match.title)
                if (baseKey && baseKey.length > 2) {
                  const variants = items
                    .filter(it => it !== match && !idRejected.has(it) &&
                      langVariantOf(it.name) && stripLangSuffix(it.name) === baseKey)
                    .slice(0, 2)
                  for (const variant of variants) {
                    try {
                      let vStreams = null
                      const vMeta = ch.getMeta ? await ch.getMeta({ id: variant.id, type, signal }) : null
                      const vEps = vMeta?.episodes || []
                      let vEp = null
                      if (vEps.length) {
                        if (season != null) {
                          let absEp = episode || 1
                          if (seasonsList && season > 1) {
                            for (const s of seasonsList) {
                              if (s.seasonNumber < season) absEp += (s.episodeCount || 0)
                            }
                          }
                          vEp = vEps.find(e => e.episode === absEp) || vEps.find(e => e.episode === episode)
                        }
                        if (!vEp) vEp = vEps[0]
                      }
                      if (vEp?.id) {
                        vStreams = await ch.getStreams({ type, id: vEp.id, debridEnabled, signal, name })
                      } else {
                        vStreams = await ch.getStreams({ type, id: variant.id, season, episode, debridEnabled, signal, name })
                      }
                      if (vStreams?.length) {
                        const vLang = langVariantOf(variant.name)
                        for (const st of vStreams) {
                          if (vLang && !st.lang) {
                            st.lang = vLang
                            if (st.name && !st.name.includes(`(${vLang})`)) st.name = `${st.name} (${vLang})`
                          }
                        }
                        rawStreams = (rawStreams || []).concat(vStreams)
                        console.log(`[Plurtasko] Channel ${ch.id}: ${vStreams.length} streams from lang variant "${variant.name}"`)
                      }
                    } catch { /* una variante rota no afecta al match principal */ }
                  }
                }
              } catch { /* ignorado */ }
            }

            if (!rawStreams || rawStreams.length === 0) return

            // Etiquetar cada stream con el id del canal de origen (interno, no visible)
            const tagStream = (s) => {
              return { ...s, _channelId: ch.id }
            }

            // Resolver y emitir los streams de este canal inmediatamente
            const channelOnBatch = onBatch ? (batch) => {
              // Acumular streams de todos los canales y emitir el conjunto completo
              allStreams = allStreams.filter(s => s._channelId !== ch.id)
              allStreams = allStreams.concat(batch.map(tagStream))
              allStreams = dedupeTorrentStreams(allStreams)
              onBatch(sortHdfull(allStreams))
            } : null
            const resolved = await resolveStreams(rawStreams, channelOnBatch, { season, episode, defaultLang: ch.defaultLang })
            if (resolved && resolved.length > 0) {
              allStreams = allStreams.filter(s => s._channelId !== ch.id)
              allStreams = allStreams.concat(resolved.map(tagStream))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(sortHdfull(allStreams))
            }
          } catch (e) {
            noteChannelError(ch.id)
            logWarn(`[Plurtasko] Channel ${ch.id} failed:`, String(e?.message || e))
          }
        }

        // Timeout por canal: un canal colgado (reintentos, host muerto que no
        // resetea, CF interminable) no puede comerse el presupuesto de 15s del
        // PluginManager y arrastrar a TODOS los demás canales — antes un solo
        // canal lento dejaba la búsqueda entera sin enlaces.
        const CHANNEL_STREAMS_TIMEOUT_MS = 10000
        const channelPromises = candidates.map(ch => {
          let finished = false
          return Promise.race([
            runStreamChannel(ch).finally(() => { finished = true }),
            new Promise(res => setTimeout(() => {
              if (!finished) {
                console.warn(`[Plurtasko] Channel ${ch.id} timeout (${CHANNEL_STREAMS_TIMEOUT_MS}ms) — canal descartado`)
              }
              res()
            }, CHANNEL_STREAMS_TIMEOUT_MS))
          ])
        })

        // Torrentio ES: providers españoles (MejorTorrent, Wolfmax4k,
        // Cinecalidad) por IMDb ID — la API no busca por nombre, así que
        // solo corre cuando el item viene de TMDB y hay fetchImdbId. Misma
        // maquinaria de merge que un canal normal (resolve, dedupe, onBatch).
        const torrentioPromise = (async () => {
          if (!tmdbId || !torrentSearchEnabled()) return
          try {
            if (imdbId === null) imdbId = await imdbIdPromise
            if (!imdbId) return
            const rawStreams = await torrentio.getStreamsByImdb({ imdbId, type, season, episode })
            if (!rawStreams.length) return
            const tagTio = (s) => ({ ...s, _channelId: 'torrentio' })
            const tioOnBatch = onBatch ? (batch) => {
              allStreams = allStreams.filter(s => s._channelId !== 'torrentio')
              allStreams = allStreams.concat(batch.map(tagTio))
              allStreams = dedupeTorrentStreams(allStreams)
              onBatch(sortHdfull(allStreams))
            } : null
            const resolved = await resolveStreams(rawStreams, tioOnBatch, { season, episode, defaultLang: 'Esp' })
            if (resolved && resolved.length > 0) {
              allStreams = allStreams.filter(s => s._channelId !== 'torrentio')
              allStreams = allStreams.concat(resolved.map(tagTio))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(sortHdfull(allStreams))
            }
          } catch (e) {
            logWarn('[Plurtasko] Torrentio failed:', String(e?.message || e))
          }
        })()

        // AIOStreams: la instancia del usuario agrega providers + debrid
        // (misma API que el addon POV de Kodi). Solo corre con uuid+password
        // configurados en Ajustes → Debrid.
        const aioPromise = (async () => {
          if (!tmdbId || !aiostreamsConfig().enabled) return
          try {
            if (imdbId === null) imdbId = await imdbIdPromise
            if (!imdbId) return
            const rawStreams = await aiostreams.getStreamsByImdb({ imdbId, type, season, episode })
            // Estado real de caché en AllDebrid antes de emitir: las
            // no-listas pasan a "descargando" ya en el primer batch —
            // si esperábamos al merge final, la UI las mostraba como
            // reproducibles unos segundos (y reproducían el vídeo
            // placeholder "not cached" de la instancia).
            const checked = await applyDebridAvailability(rawStreams)
            // Entradas "processing": magnets que el debrid aún está
            // descargando — se muestran atenuadas con su título (no
            // clicable) y Details re-pide la lista cuando terminen.
            // Sin url: no pasan por resolveStreams.
            const aioProcessing = checked.filter(s => s.processing)
            const aioPlayable = checked.filter(s => !s.processing)
            if (!aioPlayable.length) {
              if (aioProcessing.length) {
                allStreams = allStreams.filter(s => s._channelId !== 'aiostreams')
                allStreams = allStreams.concat(aioProcessing.map(s => ({ ...s, _channelId: 'aiostreams' })))
                if (onBatch) onBatch(sortHdfull(allStreams))
              }
              return
            }
            const tagAio = (s) => ({ ...s, _channelId: 'aiostreams' })
            const aioOnBatch = onBatch ? (batch) => {
              allStreams = allStreams.filter(s => s._channelId !== 'aiostreams')
              allStreams = allStreams.concat(batch.map(tagAio), aioProcessing.map(tagAio))
              allStreams = dedupeTorrentStreams(allStreams)
              onBatch(sortHdfull(allStreams))
            } : null
            const resolved = await resolveStreams(aioPlayable, aioOnBatch, { season, episode })
            resolved.push(...aioProcessing)
            if (resolved && resolved.length > 0) {
              allStreams = allStreams.filter(s => s._channelId !== 'aiostreams')
              allStreams = allStreams.concat(resolved.map(tagAio))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(sortHdfull(allStreams))
            }
          } catch (e) {
            logWarn('[Plurtasko] AIOStreams failed:', String(e?.message || e))
          }
        })()

        await Promise.all([...channelPromises, torrentioPromise, aioPromise])

        // Limpiar el marcador interno _channelId antes de devolver
        allStreams = sortHdfull(dedupeTorrentStreams(allStreams))
        allStreams = allStreams.map(s => {
          const { _channelId, ...rest } = s
          return rest
        })
        // Estado real de caché en AllDebrid por infoHash — el formatter de
        // la instancia puede no marcarlo y las no-listas servirían el
        // vídeo placeholder "not cached". Convierte a entradas
        // "descargando" (popup de descarga) y confirma las listas.
        allStreams = await applyDebridAvailability(allStreams)
        console.log(`[Plurtasko] Total resolved streams for "${name}": ${allStreams.length}`)
        // No cachear resultados vacíos: un fallo temporal (WARP no listo,
        // timeout, red lenta) no debe bloquear búsquedas posteriores 5 min.
        if (allStreams.length > 0) setCachedSearch(cacheKey, allStreams)
        return allStreams
      } catch (e) {
        logWarn(`[Plurtasko] getStreams failed for ${id} (${name})`, String(e?.message || e))
        return []
      }
    },

    async search({ query, type, signal, genres }) {
      try {
        // Detectar anime/dorama por géneros.
        // Nota: search() no recibe originCountry (viene de la UI de búsqueda,
        // no de Details), así que solo podemos usar géneros aquí.
        const genreStr = Array.isArray(genres) ? genres.join(' ').toLowerCase() : ''
        const isAnime = /anime|animación|animation|animacion/.test(genreStr)
        // Dorama por género: TMDB no tiene género "dorama", pero si el usuario
        // busca desde una categoría de dorama, los géneros incluirán "Drama"
        // y la UI puede pasar "dorama" como género extra.
        const isDorama = /dorama|korean|corean|japanese|japon|chinese|chin|asiatic|asian/.test(genreStr)

        let channelFilter
        if (isAnime) {
          // Buscar solo en canales de anime
          channelFilter = ch => ch.types.includes(CONTENT_TYPES.ANIME)
        } else if (isDorama) {
          // Dorama: buscar en series (no anime)
          channelFilter = ch =>
            ch.types.includes(CONTENT_TYPES.SERIES) && !ch.types.includes(CONTENT_TYPES.ANIME)
        } else if (type) {
          // Tipo específico: excluir canales que soportan anime
          channelFilter = ch =>
            ch.types.includes(type) && !ch.types.includes(CONTENT_TYPES.ANIME)
        } else {
          // Sin tipo ni géneros (búsqueda manual): incluir TODOS los canales.
          // Así al buscar "bleach" aparecen jkanime, animeav1, etc.
          // Los canales de anime devuelven [] si no encuentran el título.
          channelFilter = ch => true
        }
        // Timeout por canal: una fuente lenta no debe retrasar al resto.
        // Cuando no hay type (búsqueda manual), pasamos undefined para que los
        // canales devuelvan tanto series como películas (importante para anime).
        // 20s para dar tiempo a fallbacks (WARP → proxies → jina) en sitios
        // bloqueados por Cloudflare.
        const results = await Promise.all(
          activeChannels().filter(channelFilter)
            .map(ch => withCancelTimeout(
              sig => ch.search({ query, type: type || undefined, signal: sig }),
              20000, signal,
              `channel search timeout`
            ).catch((e) => { noteChannelError(ch.id); return [] }))
        )
        return rankSearchResults(query, results.flat())
      } catch (e) {
        logWarn(`[Plurtasko] search failed for "${query}"`, String(e?.message || e))
        return []
      }
    },
  })
}
