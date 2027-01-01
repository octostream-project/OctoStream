// Plurtasko bundled plugin for OctoStream.
// Aggregates multiple channel implementations (animeflvone, animegratis, etc.)
// into a single OctoStream plugin. Each channel handles its own scraping logic.
//
// This plugin is "completely external" in the sense that it is loaded via an
// external manifest but its implementation is bundled in the app (no remote
// server required). It uses CapacitorHttp on Android to bypass CORS.

import { createPlugin, PluginManifest, CONTENT_TYPES } from '../../base.js'
import { logWarn } from '../../../utils/logger.js'
import { withCancelTimeout, safeFetchJson } from '../../utils.js'

// Solo host para logs: las URLs de embed resueltas llevan tokens en el query.
const hostOf = (u) => { try { return new URL(u).host } catch { return 'unknown' } }

import { getTmdbApiKey } from '../../builtIn/tmdb.js'
import { resolveEmbedWithMeta, resolveEmbed69All, probeM3u8Quality, DEAD_LINK, isFetchableUrl, hasResolver } from './resolver.js'
import { fetchHtml } from './http.js'
import { subscribeWarpStatus } from '../../../utils/warpStatus.js'
import { detectLangFromText, normalizeLang, extractQualityFromUrl, extractQualityFromText } from './meta.js'
import { matchesQueryLoose, closeTitleToken, normTitleLoose, leadingTokensJoinTo, tokensJoinToAnywhere, tokensContainJoined, headTokenLoose, hasExtraContentAfterHead } from './scraper.js'
import { inferStreamType } from '../../../utils/streamType.js'
import { animeflvone } from './channels/animeflvone.js'
import { animeyt } from './channels/animeyt.js'
import { monoschinos } from './channels/monoschinos.js'
import { pelispediais } from './channels/pelispediais.js'
import { verpeliculasultra } from './channels/verpeliculasultra.js'
import { pelisplushd } from './channels/pelisplushd.js'
import { repelishd } from './channels/repelishd.js'
import { repelis28 } from './channels/repelis28.js'
import { poseidonhd2 } from './channels/poseidonhd2.js'
import { sololatino } from './channels/sololatino.js'
import { animeav1 } from './channels/animeav1.js'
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
// bloghorror eliminado (sonda en vivo dic/2026): el dominio sirve
// "Index of /" de Apache — sitio muerto, canal borrado.
import { estrenoscinesaa } from './channels/estrenoscinesaa.js'
import { cinemitas } from './channels/cinemitas.js'
import { pelispanda } from './channels/pelispanda.js'
import { magistv24 } from './channels/magistv24.js'
import { documaniatv } from './channels/documaniatv.js'
import { doramasmp4 } from './channels/doramasmp4.js'
import { estrenosanime } from './channels/estrenosanime.js'
import { ennovelas } from './channels/ennovelas.js'
import { verpelis } from './channels/verpelis.js'
import { subtituladas } from './channels/subtituladas.js'
import { kisskh } from './channels/kisskh.js'
import { kissasian } from './channels/kissasian.js'
import { cuevana } from './channels/cuevana.js'
import { allpeliculas } from './channels/allpeliculas.js'
import { allcalidad } from './channels/allcalidad.js'
import { areshd } from './channels/areshd.js'
import { cuevanamx } from './channels/cuevanamx.js'
import { mirandogratis } from './channels/mirandogratis.js'
import { srnovelas } from './channels/srnovelas.js'
import { cinelibreonline } from './channels/cinelibreonline.js'
import { homecine } from './channels/homecine.js'
import { cuevanavip } from './channels/cuevanavip.js'
import { megadede } from './channels/megadede.js'
import { cinecalidad } from './channels/cinecalidad.js'
import { doramasflix } from './channels/doramasflix.js'
import { seriesdonghua } from './channels/seriesdonghua.js'
import { mundodonghua } from './channels/mundodonghua.js'
import { lamovie } from './channels/lamovie.js'
import { tubepelis } from './channels/tubepelis.js'
import { dramahood } from './channels/dramahood.js'
import { pelisforte } from './channels/pelisforte.js'
import { cinezo } from './channels/cinezo.js'
import { veranimes } from './channels/veranimes.js'
import { animed23 } from './channels/animed23.js'
import { lacartoons } from './channels/lacartoons.js'
import { rarovhs } from './channels/rarovhs.js'
import { hacktorrent } from './channels/hacktorrent.js'
import { pelispediamov } from './channels/pelispediamov.js'
import { elitetorrent } from './channels/elitetorrent.js'
import { pasateatorrent } from './channels/pasateatorrent.js'
import { detodopeliculas } from './channels/detodopeliculas.js'
import { fuegocine } from './channels/fuegocine.js'
import { verpeliculasonline } from './channels/verpeliculasonline.js'
import { areadocumental } from './channels/areadocumental.js'
import { elvideoclubargento } from './channels/elvideoclubargento.js'
import { zoowomaniacos } from './channels/zoowomaniacos.js'
import { cinehdplus } from './channels/cinehdplus.js'
import { wolfmax4k } from './channels/wolfmax4k.js'
import { megaplayStreams } from './channels/megaplay.js'
import { pelis182 } from './channels/pelis182.js'
import { cinubo } from './channels/cinubo.js'
import { idProviderStreams } from './idProviders/index.js'
import { getItemSync } from '../../../utils/storage.js'

// Registry of all available channels.
// doramedplay excluido: el sitio pasó a ser 100% VIP (páginas de contenido
// redirigen a /vip/); catálogo y búsqueda siguen públicos pero no hay streams.
const CHANNELS = [animegratis, animeflvone, animeyt, monoschinos, pelispediais, verpeliculasultra, pelisplushd, repelishd, animeav1, entrepeliculasyseries, serieskao, flizzmovies, pelisgratishd, gnulatv, seriesyonkissx, doramaexpress, doramasyt, tioanime, jkanime, dontorrent, grantorrent, subtorrents, estrenoscinesaa, cinemitas, pelispanda, magistv24, documaniatv, latanime, repelis28, poseidonhd2, sololatino, doramasmp4, estrenosanime, ennovelas, verpelis, doramasflix, seriesdonghua, mundodonghua, lamovie, tubepelis, dramahood, pelisforte, cinezo, subtituladas, kisskh, kissasian, cuevana, cinecalidad, allpeliculas, allcalidad, areshd, cuevanamx, mirandogratis, srnovelas, cinelibreonline, homecine, cuevanavip, megadede, veranimes, animed23, lacartoons, rarovhs, hacktorrent, pelispediamov, elitetorrent, pasateatorrent, detodopeliculas, fuegocine, verpeliculasonline, areadocumental, elvideoclubargento, zoowomaniacos, cinehdplus, wolfmax4k, pelis182, cinubo]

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
// entrepeliculasyseries y pelisplushd re-habilitados dic/2026 (auditoría
// desde el Pixel): bajo el egress WARP ambos devuelven catálogo y streams
// reales (embed69 ×4/ítem; pelisplushd vía WebViewScraper). El DNS local
// los declara muertos pero solo es bloqueo del ISP.
const DEAD_CHANNEL_IDS = new Set(['doramaexpress',
  // sololatino re-habilitado dic/2026: sus players embed69 vuelven a resolver
  // (12 streams verificados por el túnel WARP del Pixel) tras el fix de
  // LINK_CHALLENGE/LINK_SALT en resolver.js — antes exigía CSRF y daba 0.
  // Auditoría nov/2026 (3 fichas por canal):
  // - pelispedia: catálogo y búsqueda timeout >25s — sitio caído/colgado.
  //   Re-habilitado dic/2026: catálogo+búsqueda+streams verificados en vivo.
  // - bloghorror: dominio muerto ("Index of /") — canal borrado dic/2026.
  // grantorrent y repelishd re-habilitados (27-11-2026): Alfa confirma dominios
  // vivos grantorrent.zip y cinehdplus.surf — la auditoría desde el Pixel decide.
  // Sonda en vivo canal-a-canal dic/2026:
  // - verpelis: las fichas no llevan players (embed_url:null en la REST v2)
  //   y ?s= da CF-403 — catálogo-only sin nada reproducible.
  // - subtituladas: su único player migró a dtshcode (embed_url = markup
  //   ofuscado, no URL) → tras la validación http(s) de dooplay.js emite
  //   0 streams. Reactivar si se implementa el decode dtshcode.
  'verpelis', 'subtituladas'])
// animeyt re-habilitado dic/2026 (auditoría en vivo): el rotador de hosts del
// canal encontró dominio vivo — catálogo 8+8, búsqueda y 5 streams por ficha.

// Canales torrent: se desactivan con el ajuste "Búsquedas torrent" de
// Settings (octostream_torrent_search). Apagado = no se consultan los sitios
// de torrents ni se emiten streams .torrent/magnet.
const TORRENT_CHANNEL_IDS = new Set(['dontorrent', 'grantorrent', 'subtorrents', 'pelispanda', 'hacktorrent', 'elitetorrent', 'pasateatorrent', 'wolfmax4k'])
const torrentSearchEnabled = () => getItemSync('octostream_torrent_search') !== 'false'
// Canales que fallan repetidamente en esta sesión (sitio caído en caliente):
// se excluyen de activeChannels() sin reiniciar la app. Umbral alto para no
// matar un canal por un timeout aislado.
const sessionDeadChannels = new Map() // id → ts (renace a los 15 min)
const channelErrorCounts = new Map()
const SESSION_DEAD_TTL = 15 * 60 * 1000
const noteChannelError = (id, err) => {
  // AbortError = timeout por canal o cancelación del caller — no es un
  // fallo del canal: 5 zaps rápidos mataban un canal sano para la sesión.
  if (err?.name === 'AbortError') return
  const n = (channelErrorCounts.get(id) || 0) + 1
  channelErrorCounts.set(id, n)
  if (n >= 5) sessionDeadChannels.set(id, Date.now())
}
// Un corte de red/WARP mata en masa a canales sanos (todos los timeouts
// cuentan). Al recuperar el túnel se les da otra oportunidad — mismos
// motivos que clearDownDomains() en http.js.
let _prevWarpConnected = false
subscribeWarpStatus((connected) => {
  if (connected && !_prevWarpConnected && sessionDeadChannels.size > 0) {
    sessionDeadChannels.clear()
    channelErrorCounts.clear()
  }
  _prevWarpConnected = !!connected
})
export const activeChannels = () => {
  const alive = CHANNELS.filter(ch => {
    if (DEAD_CHANNEL_IDS.has(ch.id)) return false
    const deadAt = sessionDeadChannels.get(ch.id)
    if (deadAt == null) return true
    // TTL: sin él, 5 errores transitorios (corte de red doméstico, ISP
    // flapping) mataban un canal sano para TODA la sesión — el reset solo
    // existía al reconectar WARP y en web/desktop no hay WARP.
    if (Date.now() - deadAt >= SESSION_DEAD_TTL) {
      sessionDeadChannels.delete(ch.id)
      channelErrorCounts.delete(ch.id)
      return true
    }
    return false
  })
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
async function fetchImdbId(tmdbId, isMovie, signal) {
  if (!tmdbId) return null
  const cacheKey = `${tmdbId}:${isMovie ? 'm' : 's'}`
  const cached = imdbIdCache.get(cacheKey)
  if (cached && (Date.now() - cached.ts < IMDB_CACHE_TTL)) return cached.value

  try {
    const apiKey = getTmdbApiKey()
    const endpoint = isMovie ? `/movie/${tmdbId}/external_ids` : `/tv/${tmdbId}/external_ids`
    const url = `https://api.themoviedb.org/3${endpoint}?api_key=${apiKey}`
    // httpClient: timeout por defecto + gate VPN/WARP en nativo.
    const data = await safeFetchJson(url, undefined, signal)
    // safeFetchJson traga AbortError y devuelve null — sin este guard un
    // abort en vuelo cachea null 10min (torrentio queda muerto al reabrir).
    if (signal?.aborted) return null
    if (!data) { imdbIdCache.set(cacheKey, { value: null, ts: Date.now() }); return null }
    const imdbId = data.imdb_id || null
    imdbIdCache.set(cacheKey, { value: imdbId, ts: Date.now() })
    // Prune cache
    if (imdbIdCache.size > 100) {
      const first = imdbIdCache.keys().next().value
      imdbIdCache.delete(first)
    }
    return imdbId
  } catch (e) {
    // Un abort del caller no es un fallo del lookup — no cachear el null.
    if (signal?.aborted || e?.name === 'AbortError') return null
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

// Política de VOD: películas, series, anime y doramas solo exponen fuentes
// reproducibles directamente. Un embed que el resolver no convierte en medio
// no llega al picker (el usuario pidió explícitamente ocultar esos servidores).
const STRICT_DIRECT_TYPES = new Set([CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME, CONTENT_TYPES.DORAMA])
const DIRECT_STREAM_TYPES = new Set(['mp4', 'hls', 'dash', 'torrent', 'usenet'])
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const strictDirectType = (type) => STRICT_DIRECT_TYPES.has(type)
const isDirectPlaybackStream = (s) => {
  const declared = String(s?.streamType || '').toLowerCase()
  if (DIRECT_STREAM_TYPES.has(declared)) return true
  if (declared === 'embed' || declared === 'iframe') return false
  return DIRECT_STREAM_TYPES.has(inferStreamType(s?.url, ''))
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
  // Canales con título de release real (nombre del torrent/release)
  // lo usan como base — el servidor queda solo en `server`.
  const base = s.releaseTitle || server
  const name = `${base}${lang ? ` (${lang})` : ''} ${quality}`.trim()
  return { ...s, quality, lang, server, name }
}

// Validate a channel search result by TMDB/IMDb ID when the channel exposes it.
// Returns true if the result matches, false if it doesn't, null if no ID available.
function validateById(channel, resultUrl, tmdbId, imdbId, item = null) {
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
      // Comparación numérica: poseidonhd2 devuelve string, tmdbId es number.
      return Number(extractedId) === Number(tmdbId)
    }
  }
  // Algunos canales API exponen el TMDB id como campo del item aunque la URL
  // no lo lleve (allcalidad/cinezo). Es validación igual de fuerte que el path.
  if (item?.tmdbId && tmdbId) return Number(item.tmdbId) === Number(tmdbId)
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
const normLatestKey = (title, season, ep) =>
  `${(title || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(castellano|latino|subtitulado|vose|espanol|english|japones)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()}#s${season || ''}e${ep || ''}`

// Presupuesto por fuente del rail "Últimos episodios": getCatalogContent
// corta a los 15s (SEARCH_TIMEOUT_MS) y allSettled espera a TODAS — un
// solo canal en la cadena challenge→WebView (~25s) vaciaba el rail
// entero. Con límite por fuente, la lenta sale del merge y el rail
// muestra el resto.
const LATEST_SOURCE_MS = 12000

// El rail de últimos episodios de anime se alimenta solo de animeflvone
// (animeflv1.com) — petición del usuario: una fuente fiable y rápida en
// vez del merge multi-canal que mezclaba duplicados y sitios lentos.
const LATEST_ANIME_SOURCES = new Set(['animeflvone'])

async function latestEpisodesCatalog({ top = 20, type, signal } = {}) {
  const sources = await Promise.allSettled(
    activeChannels()
      .filter(ch => typeof ch.getLatestEpisodes === 'function' && (!type || ch.types.includes(type)))
      .filter(ch => type !== CONTENT_TYPES.ANIME || LATEST_ANIME_SOURCES.has(ch.id))
      .map(ch => {
        return withCancelTimeout(
          sig => ch.getLatestEpisodes({ top, signal: sig }),
          LATEST_SOURCE_MS, signal, 'latest-src timeout')
      })
  )
  const lists = sources.filter(r => r.status === 'fulfilled').map(r => r.value || [])
  const seen = new Set()
  const merged = []
  for (let i = 0; merged.length < top; i++) {
    // Cortar solo cuando TODAS las listas están agotadas: una ronda
    // all-duplicates (latino+castellano normalizan a la misma key)
    // dejaba sin mergear los items posteriores.
    let any = false
    for (const list of lists) {
      const item = list[i]
      if (!item) continue
      any = true
      if (type && item.type && item.type !== type) continue
      const key = normLatestKey(item.title, item.season, item.episode)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
    if (!any) break
  }
  return merged
}

// Normalize a title for comparison: lowercase, strip articles, punctuation, accents.
function normalizeTitle(s) {
  if (!s) return ''
  return s.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip accents
    .replace(/^(the|el|la|los|las|un|una|unos|unas|a|an)\s+/i, '') // strip articles
    .replace(/\bsimsons\b/g, 'simpson')
    .replace(/\bsimpsons\b/g, 'simpson')
    .replace(/[-\u2010-\u2015]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function canonicalSearchQuery(s) {
  return String(s || '').replace(/\bsimsons\b/gi, 'simpson')
}

// Check if two titles are similar enough to be the same movie/show.
export function isTitleMatch(itemName, targetName) {
  const a = normalizeTitle(itemName)
  const b = normalizeTitle(targetName)
  if (!a || !b) return false
  // Exact match after normalization (best case)
  if (a === b) return true
  const wordsA = a.split(/\s+/).filter(w => w.length >= 3)
  const wordsB = b.split(/\s+/).filter(w => w.length >= 3)
  // Single-word titles must match exactly to avoid false positives
  // (e.g. "Reacher" must NOT match "Preacher" even though it's a substring).
  // Ojo: mirar el nº real de palabras — el filtro de significativas es ≥3
  // letras para no descartar tokens identificativos cortos como "guy".
  // Excepción numérica: en "24" el dígito es el título, no ruido de temporada;
  // sí casa con páginas estructurales tipo "24 - 3ª Temporada", pero no con
  // spin-offs con palabras propias como "24: Legacy".
  if (a.split(/\s+/).length <= 1 || b.split(/\s+/).length <= 1) {
    const single = a.split(/\s+/).length <= 1 ? a : b
    const other = single === a ? b : a
    const singleEvidence = evidenceWords(single)
    const otherEvidence = evidenceWords(other)
    if (singleEvidence.length === 1 && /^\d+$/.test(singleEvidence[0]) &&
        otherEvidence.length === 1 && otherEvidence[0] === singleEvidence[0] &&
        other.split(/\s+/)[0] === singleEvidence[0]) return true
    return false
  }
  // Contains check: only if the shorter title is at least 80% of the longer one
  // This prevents "Matrix Revolutions" from matching "Matrix"
  const shorter = a.length < b.length ? a : b
  const longer = a.length < b.length ? b : a
  if (longer.includes(shorter) && shorter.length >= longer.length * 0.8) return true
  // Word overlap check: require ALL significant words of the shorter side to
  // match, and at least two shared significant words. Con una sola palabra,
  // "Mi familia" quedaba aceptada para "Padre de familia" por el subconjunto
  // [familia] ⊆ [padre,familia].
  if (wordsA.length > 0 && wordsB.length > 0) {
    const sharedWords = wordsA.filter(w => wordsB.includes(w))
    const subset = wordsA.every(w => wordsB.includes(w)) || wordsB.every(w => wordsA.includes(w))
    if (subset && sharedWords.length >= 2 && Math.min(wordsA.length, wordsB.length) >= 2) return true
  }
  return false
}

// Puntuación de relevancia título↔query (0-100) para ordenar y filtrar los
// resultados de los canales. Las búsquedas de los sitios devuelven matches
// difusos verbatim ("Reacher" → "Preacher", "Dune" → "The Dunes"): sin
// scoring el picker/UI muestra títulos que no tienen relación.
// Se compara por palabras completas, no substring (" preacher " NO contiene
// " reacher ").
// La tolerancia de erratas por token vive en scraper.js para compartirla
// entre rankSearchResults y matchesQueryLoose.
const TITLE_RELEVANCE_NOISE_TOKEN = /^(?:\d+|x|de|del|el|la|los|las|y|e|o|u|en|con|por|para|a|the|of|and|in|on|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i

function relevanceTokens(normalized) {
  return normalized.split(' ').filter(w => w.length >= 2 && !TITLE_RELEVANCE_NOISE_TOKEN.test(w))
}

export function titleRelevance(query, title) {
  const q = normalizeTitle(query)
  const t = normalizeTitle(title)
  if (!q || !t) return 0
  if (q === t) return 100
  const qPad = ` ${q} `
  const tPad = ` ${t} `
  const qMeaningful = relevanceTokens(q)
  const tMeaningful = relevanceTokens(t)
  // Los dígitos solo sirven de evidencia cuando no hay palabras útiles ("24").
  const qEvidence = qMeaningful.length ? qMeaningful : q.split(' ').filter(w => /^\d+$/.test(w))
  const tEvidence = tMeaningful.length ? tMeaningful : t.split(' ').filter(w => /^\d+$/.test(w))
  // Una consulta de una sola palabra significativa debe encabezar el título.
  // Si basta con aparecer al final, "O. J. Simpson" o "Fortnite x Los Simpson"
  // se cuelan como resultados de "Los Simpson".
  if (qEvidence.length === 1) {
    const token = qEvidence[0]
    const tRawTokens = t.split(' ')
    const tHead = headTokenLoose(tRawTokens)
    if (/^\d+$/.test(token) && hasExtraContentAfterHead(tRawTokens, token)) return 0
    if (tHead === token) {
      if (tPad.includes(qPad)) return 80 + Math.round(10 * q.length / t.length)
      return 50
    }
    if (leadingTokensJoinTo(t.split(' '), token)) return 75
    if (token.length >= 5 && tokensJoinToAnywhere(t.split(' '), token)) return 70
    if (token.length >= 5 && tHead.startsWith(token)) return 60
    if (tHead && closeTitleToken(token, tHead)) return 38
    return 0
  }
  // Contiene la query como palabra(s) completa(s): "naruto" en "naruto shippuden".
  if (tPad.includes(qPad)) return 80 + Math.round(10 * q.length / t.length)
  // Variantes de espaciado/puntuación del mismo nombre compuesto
  // ("spider man" ↔ "spiderman") sin abrir substring matching.
  if (qEvidence.length > 1 && tokensContainJoined(t.split(' '), qEvidence)) return 75
  // La query contiene el título completo ("naruto shippuden castellano" buscado
  // como "naruto shippuden castellano latino" — más corto = peor). Un título
  // residual de una sola palabra significativa ("Familia") NO es el título
  // multi-palabra buscado ("Padre de familia").
  if (qPad.includes(tPad) && (tMeaningful.length >= 2 || qMeaningful.length <= 1)) {
    return 70 + Math.round(10 * t.length / q.length)
  }
  const qTok = new Set(qMeaningful)
  const tTok = new Set(tMeaningful)
  if (!qTok.size || !tTok.size) return 0
  let shared = 0
  for (const w of qTok) {
    if (tTok.has(w)) shared += 1
    else if ([...tTok].some(tw => closeTitleToken(w, tw))) shared += 0.75
  }
  return Math.round(50 * shared / qTok.size)
}

// Ordena los resultados por relevancia y descarta el ruido. Las webs que
// devuelven su portada popular cuando no encuentran nada (Spy x Family para
// "Los Simpson") NO deben aparecer como consuelo: una lista vacía es una
// respuesta más honesta que contenido sin relación. También colapsa el mismo
// título emitido por varios canales, que multiplicaba visualmente el ruido.
export function rankSearchResults(query, items) {
  if (!items?.length) return items || []
  const scored = items.map(it => ({
    it,
    score: Math.max(
      titleRelevance(query, it.name),
      titleRelevance(query, it.title),
    ),
  }))
  scored.sort((a, b) => b.score - a.score)
  const seenIds = new Set()
  const seenTitles = new Set()
  const out = []
  for (const s of scored) {
    // <30 = ninguna palabra útil o coincidencia demasiado débil. Con una
    // errata de una letra en una sola palabra relevante el score queda ~38,
    // así que la tolerancia sigue cubierta.
    if (s.score < 30) continue
    const idKey = s.it.id || s.it.url || `${s.it.name}:${s.it.type}`
    if (seenIds.has(idKey)) continue
    seenIds.add(idKey)
    const titleKey = `${normalizeTitle(s.it.name || s.it.title)}:${s.it.type || ''}`
    if (!titleKey.startsWith(':') && seenTitles.has(titleKey)) continue
    seenTitles.add(titleKey)
    out.push(s.it)
  }
  return out
}

// Marcador de temporada/part dentro del propio título: "3rd Season",
// "Season 2", "Temporada 3", "Part 2", romanos finales ("Edgerunners II").
// Los sitios de anime indexan cada temporada como entrada aparte — el
// marcador permite distinguir "Kusuriya 3rd Season" de la página vieja.
// Devuelve el número, 'final', o null si el título no lleva marcador.
export function titleSeasonMarker(s, bare = true) {
  const t = normalizeTitle(s)
  if (!t) return null
  const numberWords = {
    one: 1, un: 1, una: 1, two: 2, dos: 2, three: 3, tres: 3, four: 4, cuatro: 4,
    five: 5, cinco: 5, six: 6, seis: 6, seven: 7, siete: 7, eight: 8, ocho: 8,
    nine: 9, nueve: 9, ten: 10, diez: 10,
  }
  const markerNumber = token => /^\d+$/.test(token || '') ? Number(token) : numberWords[token]
  const numToken = '(\\d+|one|un|una|two|dos|three|tres|four|cuatro|five|cinco|six|seis|seven|siete|eight|ocho|nine|nueve|ten|diez)'
  let m = t.match(new RegExp(`\\b(\\d+)(?:st|nd|rd|th)?\\s+season\\b`))
       || t.match(new RegExp(`\\bseason\\s*${numToken}\\b`))
       || t.match(new RegExp(`\\b(\\d+)\\s*temporada\\b`))
       || t.match(new RegExp(`\\btemporada\\s*${numToken}\\b`))
  if (m) return markerNumber(m[1])
  m = t.match(new RegExp(`\\bpart\\s*${numToken}\\b`)) || t.match(new RegExp(`\\bparte\\s*${numToken}\\b`))
  if (m) return markerNumber(m[1])
  // `bare=false` (películas): romanos finales, "final season" y dígitos
  // pelados son parte del título ("Star Wars: Episode IV", "Apollo 13"),
  // no marcadores de temporada — tratarlos como tales rechazaba todos los
  // resultados sin marcador. Los checks explícitos "season N"/"part N" sí
  // cuentan en ambos modos.
  if (!bare) return null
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
const GENERIC_TITLE_WORD = /^(?:\d.*|x|de|del|el|la|los|las|y|e|o|u|en|con|por|para|the|of|and|in|on|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i

function significantWords(s) {
  return normTitleLoose(s).split(/\s+/).filter(w => w.length >= 3 && !GENERIC_TITLE_WORD.test(w))
}

const GENERIC_NONNUMERIC_TITLE_WORD = /^(?:x|de|del|el|la|los|las|y|e|o|u|en|con|por|para|the|of|and|in|on|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i

// Evidencia para comparar con resultados: los dígitos normalmente son ruido
// de temporada, pero en títulos como "24" son la única parte identificativa.
// Solo se conservan cuando no hay ninguna palabra significativa no numérica.
function evidenceWords(s) {
  const significant = significantWords(s)
  if (significant.length) return significant
  return normTitleLoose(s).split(/\s+/).filter(w => w.length >= 2 && !GENERIC_NONNUMERIC_TITLE_WORD.test(w))
}

// Año de un resultado de canal: it.year si el canal lo expone, o un año
// "(2019)"/"2019" extraído del nombre/título del resultado.
function yearOfItem(it) {
  if (Number.isInteger(it?.year)) return it.year
  // Solo años explícitos "(2019)" en el título — un año pelado dentro del
  // nombre confunde títulos con número ("Blade Runner 2049" → year 2049 y
  // la verificación anti-homónimos rechazaba la película correcta).
  const s = `${it?.name || ''} ${it?.title || ''}`
  const m = s.match(/\((19\d{2}|20\d{2})\)/)
  return m ? parseInt(m[1], 10) : null
}

// Filtro blando por año para desambiguar remakes con el mismo título
// ("Llamada perdida" 2003 JP vs 2008 US): descarta resultados con año
// claramente distinto solo cuando queda al menos un candidato compatible.
// Si todos difieren (o ninguno trae año) se conserva la lista — el dato
// del sitio puede estar mal y es preferible un match dudoso a ninguno.
function softYearFilter(items, wantedYear, episodic) {
  if (wantedYear == null || !items || items.length < 2) return items || []
  const ok = items.filter(it => {
    // Páginas por temporada ("One Punch Man 3" — 2025): su año es el de la
    // temporada, no el de la serie (TMDB manda el del estreno, 2015) — el
    // filtro las mataría injustamente.
    if (titleSeasonMarker(it.name, episodic) != null || titleSeasonMarker(it.title, episodic) != null) return true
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
async function pageYearOf(url, signal) {
  if (!url) return null
  const cached = pageYearCache.get(url)
  if (cached && Date.now() - cached.ts < PAGE_YEAR_TTL) return cached.year
  let year = null
  try {
    year = extractPageYear(await fetchHtml(url, signal))
  } catch {
    // Página inalcanzable: sin dato de año, se conserva el match.
  }
  // Abort del caller → ''→year null: NO cachear, o una ficha cancelada
  // envenena el chequeo anti-homónimos durante 30 minutos. Un fallo de red
  // da el mismo null — tampoco cachearlo (retry barato: pageCache lo cubre).
  if (signal?.aborted || year == null) return year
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
    if (url.username || url.password) return null
    // Misma política que el resolver (CGNAT 100.64/10, 198.18/15, multicast,
    // IPv6 mapeado/NAT64/6to4, dominios wildcard-DNS, …): antes se rechazaban
    // solo 127/10/169.254/192.168/172.16-31 y quedaba un gap de SSRF.
    if (!isFetchableUrl(payload)) return null
    return channel
  } catch {
    return null
  }
}

function isEpisodicType(type) {
  return type === CONTENT_TYPES.SERIES || type === CONTENT_TYPES.ANIME || type === CONTENT_TYPES.DORAMA
}

function providerSeasonNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 1
}

function withSeasonsList(meta) {
  if (!meta || !isEpisodicType(meta.type) || meta.seasonsList?.length || !meta.episodes?.length) return meta
  const counts = new Map()
  for (const episode of meta.episodes) {
    const seasonNumber = providerSeasonNumber(episode.season)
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
  // El mapeo absoluto solo es seguro cuando el provider numera todo
  // como una sola temporada — si lista SxE reales puede chocar con el
  // capítulo homónimo de una season anterior.
  if (!match && seasonsList && Number(season) > 1 &&
      episodes.every(item => providerSeasonNumber(item.season) === 1)) {
    let absolute = Number(episode) || 1
    for (const item of seasonsList) {
      if (Number(item.seasonNumber) >= 1 && Number(item.seasonNumber) < Number(season)) absolute += Number(item.episodeCount) || 0
    }
    match = episodes.find(item => Number(item.episode) === absolute)
  }
  if (!match && Number(season) > 1 && episodes.every(item => providerSeasonNumber(item.season) === 1) &&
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
  // vimeos/videoapp sí tienen resolver reparado (gate pg_challenge → HLS
  // firmado verificado 200). vidsonic extrae /uploads/*.mp4 pero los enlaces
  // reales probados devuelven 404 en origen — sigue oculto por muerto.
  'vidsonic',
  'rpmvid',          // player propio de flizzmovies sin resolver
  'upnshare', 'uns.bio', // animeav1 — sin resolver
  'la.movie', 'lamovie', // enlaces muertos
  // Auditoría en vivo dic/2026 (resolveEmbed probe): hosts muertos o gate
  // pages sin vídeo — emitirlos solo deja enlaces que nunca cargan.
  'mdnemonicplayer', // dominio muerto (fetch failed) — players de mundodonghua
  'mdplayer.xyz',    // /nemonicplayer/dmplayer.php devuelve 404
  'my3cloud',        // fetch failed
  'savefiles',       // respuesta vacía (host caído)
  'playmogo',        // respuesta vacía (host caído)
  'primeload',       // primeload.co — gate page sin fuentes (/player/ 1.7KB muerto)
  'mediafire',     // página de descarga, no stream
  // Auditoría móvil dic/2026 (verificado por el túnel): muertos/irresolubles.
  'uqload.vc',       // espejo muerto (404) — uqload.io/.is/.co siguen vivos
  // videoapp.zip es solo un shell iframe hacia vimeos; al reparar vimeos el
  // resolver genérico ya lo sigue hasta el HLS firmado — no bloquearlo.
  'okru.link',       // proxy de redirect JS a path ofuscado (no a ok.ru real)
  // ok.ru DESBLOQUEADO dic/2026: el resolver okru quedó reparado (entidades
  // HTML + metadata JSON de doble parseo) y produce URLs vkuser.net reales.
  // PowVideo/StreamPlay sirven reCAPTCHA en TODOS los embeds (form + token):
  // son enlaces captcha garantizados sin forma de reproducirlos — bloqueados.
  'powvideo', 'powwideo', 'powvldeo', 'povwideo',
  'streamplay', 'stape.fun', 'watchadsontape',
]

// File hosts premium (1fichier, rapidgator…): son páginas de descarga
// con captcha/cuenta de pago, nunca un stream reproducible — se ocultan.
// ÚNICA fuente: isPremiumHost de resolveOne consumía una regex aparte que
// ya había divergido (uptobox/mediafire/etc. solo estaban allí).
const UNPLAYABLE_HOSTS = [
  '1fichier', 'rapidgator', 'turbobit', 'hitfile',
  'katfile', 'filefactory', 'file.al', 'filedot', 'filespace', 'filerio',
  'filezip', 'prefiles', 'alfafile', 'simfileshare', 'world-files',
  'plustream', 'embedsito', 'uploadfox', 'xupalace', 'up2box', 'ddownload',
  'mega.nz', 'mega.co.nz', 'nitroflare', 'wupfile', 'drop.download', 'bigfile',
  'uptobox', 'clicknupload', 'hexupload', 'ddl.to', 'filestore', 'filextras',
  'mediafire', 'uploady', 'wipfiles', 'mexa.sh', 'isra.cloud', 'terabytez',
  '4shared', 'brupload', 'dailyuploads', 'gigapeta',
]
const PREMIUM_HOST_RE = new RegExp(
  UNPLAYABLE_HOSTS.map(h => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')
const isPremiumUrl = (u) => PREMIUM_HOST_RE.test(String(u || ''))

// Cache of search results by title+type+season+episode (5 min TTL)
const searchCache = new Map()
const SEARCH_CACHE_TTL = 5 * 60 * 1000

// Canales centrados en anime/dorama: excluidos de búsquedas movie/series
// pero no de las genéricas. Ámbito de módulo — la usa search() y getStreams().
// OJO: los portales de anime declaran también SERIES/MOVIE porque publican
// películas y series de animación japonesa; fiarse solo de `types` los
// clasificaba como generalistas y colaban ruido anime en Los Simpson/Family
// Guy. La lista explícita refleja el foco editorial real del sitio.
const ANIME_CENTRIC_CHANNEL_IDS = new Set([
  'animegratis', 'animeflvone', 'animeyt', 'monoschinos', 'animeav1',
  'tioanime', 'latanime', 'jkanime', 'estrenosanime', 'veranimes',
  'animed23', 'seriesdonghua', 'mundodonghua',
])
const isAnimeCentric = (ch) => ANIME_CENTRIC_CHANNEL_IDS.has(ch.id)
  || (ch.types.length > 0 && ch.types.every(t => t === CONTENT_TYPES.ANIME || t === CONTENT_TYPES.DORAMA))

// TMDB no tiene un género "anime" separado: usa Animation tanto para anime
// japonés como para Los Simpson, Padre de familia, Disney o Pixar. La
// animación solo reclasifica una ficha como anime cuando hay evidencia de
// origen japonés/asiático o una etiqueta explícita de anime. Sin esta
// distinción las búsquedas de series occidentales se enviaban a los portales
// de anime y los canales españoles devolvían 0 enlaces en castellano.
export function isAnimeContent({ genres, originCountry, originalLanguage } = {}) {
  const genreStr = Array.isArray(genres) ? genres.join(' ').toLowerCase() : String(genres || '').toLowerCase()
  const explicitAnime = /\banime\b|animaci[oó]n japonesa|japanese animation|donghua/.test(genreStr)
  if (explicitAnime) return true
  const isAnimation = /animación|animation|animacion/.test(genreStr)
    || (Array.isArray(genres) && genres.some(g => Number(g) === 16))
  if (!isAnimation) return false
  const originStr = Array.isArray(originCountry) ? originCountry.join(' ').toUpperCase() : String(originCountry || '').toUpperCase()
  const isAsianOrigin = /(^|\W)(JP|KR|CN)(\W|$)/.test(originStr)
  const isJapaneseLang = originalLanguage === 'ja' || originalLanguage === 'japanese'
  return isAsianOrigin || isJapaneseLang
}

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
  // Prune: primero expiradas, luego las más viejas hasta el tope.
  if (searchCache.size > 50) {
    const now = Date.now()
    for (const [k, v] of searchCache) {
      if (now - v.ts > SEARCH_CACHE_TTL) searchCache.delete(k)
    }
    while (searchCache.size > 50) {
      searchCache.delete(searchCache.keys().next().value)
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
  const inferredType = inferStreamType(url, 'embed')

  // Some channels emit an actual media URL with streamType=embed. URL wins.
  if (inferredType !== 'embed') return { ...stream, streamType: inferredType }

  // morencius /embed pages are Vidhide pages, not Voe pages.
  if (/morencius/i.test(lowerUrl) && /\/embed\//i.test(lowerUrl)) {
    return { ...stream, server: 'vidhide', name: String(stream.name || '').replace(/voe/i, 'vidhide') }
  }

  // A server labelled "directo" is intended for native playback.
  if (server === 'directo' && /^https?:\/\//i.test(url)) {
    return { ...stream, streamType: inferredType }
  }

  return stream
}

// Dedupe torrent streams: the same .torrent often appears via mirrors or
// repeated across a channel's pages. Key = provider + release (magnet btih
// infohash or decoded .torrent filename) — the provider stays in the key so
// the same release listed by two torrent sites shows one entry per site
// (the user picks the source); only true repeats within a site collapse.
// Resolved variants dedupe by originalUrl.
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
  const seenPlain = new Set()
  for (const s of streams) {
    const src = String(s.originalUrl || s.url || '')
    const isTorrent = s.streamType === 'torrent' || s.streamType === 'usenet' || /magnet:|\.torrent/i.test(src)
    if (!isTorrent) {
      // Key por url FINAL, no originalUrl: los servidores expandidos de un
      // wrapper embed69 comparten originalUrl y con ella se colapsaban a 1.
      const k = String(s.url || src).toLowerCase().replace(/#.*$/, '').trim()
      if (k) {
        if (seenPlain.has(k)) continue
        seenPlain.add(k)
      }
      out.push(s); continue
    }
    const key = keyOf(s)
    if (!key) { out.push(s); continue }
    const prev = pos.get(key)
    if (prev === undefined) { pos.set(key, out.length); out.push(s); continue }
    // Prefer the resolved variant (direct mp4/hls) over the raw torrent.
    const prevIsResolved = !/\.torrent|magnet:/i.test(String(out[prev].url || ''))
    const curIsResolved = !/\.torrent|magnet:/i.test(String(s.url || ''))
    if (curIsResolved && !prevIsResolved) out[prev] = s
  }

  // Propagación de seeds por infoHash: las webs de torrent no publican el
  // dato y el scrape HTTP de trackers está muerto, pero Torrentio/
  // sí lo trae (MejorTorrent, Wolfmax4k…). Si el mismo btih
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
  const strictDirect = context.strictDirect === true

  // Filter out blocked servers that crash the app
  const normalizedStreams = streams.map(normalizeStreamForPlayback)
  const isBlockedStream = (url, server, name) => {
    // Las URLs de stream las emite el canal desde HTML hostil — sin este
    // gate un "stream" http://169.254.169.254/… iba directo al player.
    if (/^https?:/i.test(url || '') && !isFetchableUrl(url)) return true
    // Match por hostname (no substring en toda la URL): el path de un
    // mirror legítimo podía contener "trailer", "byse", "lamovie"…
    const host = (() => { try { return new URL(url || '').hostname.toLowerCase() } catch { return '' } })()
    const serverLower = (server || '').toLowerCase()
    const nameLower = (name || '').toLowerCase()
    // Boundary en hostname: 'mega.' casaba 'omega.com' pero los tokens
    // pelados ('byse', 'powvideo') deben casar dominios rotados
    // (bysefujedu.com, powvldeo…) — exacto, subdominio o prefijo de host.
    const hit = (b) => (host && (host === b || host.endsWith('.' + b) || host.startsWith(b)))
      || (serverLower && serverLower.includes(b))
    if (BLOCKED_SERVERS.some(hit)) return true
    // File hosts premium (1fichier y demás): nunca son un stream reproducible —
    // se ocultan en vez de dar enlaces muertos.
    if (UNPLAYABLE_HOSTS.some(hit)) return true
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

  // Stream discovery must not make network requests for magnets. Torrents remain
  // on the local P2P path; any cache request must be a separate, explicit
  // user action outside this resolver.
  const directStreams = limited.filter(s =>
    s.streamType === 'mp4' || s.streamType === 'hls' || s.streamType === 'dash' ||
    s.streamType === 'usenet' || // vía directa propia (dedupeTorrentStreams la contempla)
    (s.streamType === 'torrent' && torrentSearchEnabled())
  )
  for (const s of directStreams) {
    const quality = extractQualityFromUrl(s.url) || 'HD'
    const url = s.streamType === 'torrent' && /^magnet:/i.test(s.url)
      ? withDefaultTrackers(s.url) : s.url
    expanded.push(s.quality ? { ...s, url } : { ...s, url, quality })
  }
  // Normalizar igual que los batches posteriores y el return — el primer
  // batch iba sin normalizeStream y el picker mostraba filas sin etiquetas.
  if (onBatch && expanded.length > 0) onBatch(expanded.map(s => normalizeStream(s, context.defaultLang)))

  // Torrent streams stay on the direct local P2P path, never the embed path.
  const embedStreams = limited.filter(s =>
    !(s.streamType === 'mp4' || s.streamType === 'hls' || s.streamType === 'torrent' || s.streamType === 'usenet' || s.streamType === 'dash')
  )
  // Los wrappers embed69 se expanden a varios hosters conocidos y los hosts
  // con resolver dedicado son los que más probabilidad tienen de acabar en
  // reproducción directa. Resolverlos primero evita que embeds opacos/lentos
  // consuman la ventana de 10-15s de la ficha y oculten servidores sí viables.
  const resolutionRank = (s) => {
    const u = String(s?.url || '')
    if (/embed69\.org|cuevanapro\.org|\/vidurl\//.test(u)) return 0
    if (hasResolver(u)) return 1
    return 2
  }
  embedStreams.sort((a, b) => resolutionRank(a) - resolutionRank(b))

  // Resolve all embeds in parallel with a concurrency limit
  const CONCURRENCY = 5
  const resolveOne = async (s, sig) => {
    // Check if this is an embed69 URL (cuevana embed wrapper)
    if (s.url && /embed69\.org|cuevanapro\.org|\/vidurl\//.test(s.url)) {
      try {
        const servers = await resolveEmbed69All(s.url, sig)
        if (servers && servers.length) {
          // Los servidores expandidos por embed69 llegan DESPUÉS del filtro
          // inicial — hay que aplicar BLOCKED_SERVERS aquí también o un host
          // vetado (supervideo, dropstream…) reaparece en el picker.
          const allowed = servers.filter(srv => !isBlockedStream(srv.url, srv.server, srv.server))
          // Try to resolve each server URL to a direct video URL
          const resolvedServers = await Promise.all(
            allowed.map(async srv => {
              // Already direct?
              if (['hls', 'dash', 'mp4'].includes(inferStreamType(srv.url, 'embed'))) {
                // srv.url viene del dataLink descifrado (contenido del host):
                // sin este gate un ".mp4" apuntando a 169.254.169.254 iba
                // directo al player sin pasar por isFetchableUrl.
                if (!isFetchableUrl(srv.url)) return null
                return { ...srv, directUrl: srv.url, streamType: inferStreamType(srv.url, 'embed') }
              }
              // Try JS resolver
              let srvMeta = {}
              try {
                const res = await resolveEmbedWithMeta(srv.url, sig)
                const directUrl = res.url
                srvMeta = res.meta || {}
                if (directUrl === DEAD_LINK) return null
                if (directUrl && (directUrl !== srv.url || srvMeta.mediaStreamType)) {
                  return { ...srv, directUrl, streamType: inferStreamType(directUrl, srvMeta.mediaStreamType || 'embed'), meta: srvMeta }
                }
              } catch (e) {
                logWarn(`[Plurtasko] JS resolver failed for ${srv.server}: ${hostOf(srv.url)}`, String(e?.message || e))
              }
              // Resolution failed: en VOD estricto ese servidor se oculta;
              // solo el modo legacy lo conservaba para el WebView nativo.
              if (strictDirect) return null
              return { ...srv, directUrl: null, streamType: 'embed' }
            })
          )

          const results = []
          for (const srv of resolvedServers) {
            if (!srv) continue // DEAD_LINK: ese servidor no existe; no tirar el resto
            // Referer/Origin del hoster real (srv.url), no del wrapper
            // embed69/vidurl. Los mediaHeaders capturados de la petición del
            // medio (X-XVS-Playback, cookies/UA exactos) son autoridad final.
            const meta = srv.meta || {}
            const embedHost = (() => { try { return new URL(srv.url).origin } catch { return '' } })()
              || (() => { try { return new URL(s.url).origin } catch { return '' } })()
            const headers = {
              'User-Agent': DESKTOP_UA,
              ...(embedHost ? { Referer: embedHost + '/', Origin: embedHost } : {}),
              ...(meta.mediaHeaders || {}),
            }

            // Extract quality from the resolved URL (m3u8/mp4 URLs often contain quality hints)
            const urlQuality = srv.directUrl ? extractQualityFromUrl(srv.directUrl) : ''
            const lang = srv.lang || s.lang || meta.lang || ''

            if (!srv.directUrl) {
              if (strictDirect) continue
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
      // Expansión vacía/fallida: en modo estricto no hay servidor visible;
      // el modo legacy conservaba el embed original para el WebView nativo.
      if (strictDirect) return []
      return [{ ...s, streamType: 'embed', directUrl: null }]
    }

    // Other embed types - try JS resolver, keep as embed if it fails
    if (s.streamType === 'embed' || s.streamType === 'iframe' || !s.streamType) {
      let directUrl = null

      // Premium/captcha hosts (rapidgator, nitroflare, mega…) need a paid
      // account or captcha — no playable URL exists, they get skipped below
      const isPremiumHost = isPremiumUrl(s.url)

      let embedMeta = {}
      if (!isPremiumHost) {
        try {
          const res = await resolveEmbedWithMeta(s.url, sig)
          directUrl = res.url
          embedMeta = res.meta || {}
          if (directUrl === DEAD_LINK) {
            console.log(`[Plurtasko] Dead link dropped: ${hostOf(s.url)}`)
            return []
          }
          if (directUrl === s.url && !embedMeta.mediaStreamType) directUrl = null
          console.log(`[Plurtasko] resolveEmbed ${s.server}: ${directUrl ? hostOf(directUrl) : 'FAILED'}`)
        } catch (e) {
          logWarn(`[Plurtasko] Failed to resolve ${hostOf(s.url)}`, String(e?.message || e))
        }
      }

      if (directUrl) {
        // Detect stream type from URL - check for HLS patterns including query params
        // El tipo se deduce de la URL final — un .mkv resuelto clasificado
        // como 'hls' hacía que ExoPlayer lo parseara como playlist → error
        // 3002 "Input does not start with #EXTM3U" → caía al player web.
        const newType = inferStreamType(directUrl, embedMeta.mediaStreamType || 'embed')
        console.log(`[Plurtasko] Resolved ${s.server}: ${directUrl.substring(0, 80)} → ${newType}`)
        // Set Referer/Origin based on provider.
        // Fastream requires the exact Kodi headers used by Alfa/Balandro:
        // Referer = https://fastream.to/ and Origin = https://fastream.to
        const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
        const isFastream = /fastream\.?to/i.test(s.server || '') || /fastream\.?to/i.test(s.url)
        const isVoe = /voe\.?sx|voe-unblock|voeunblock/i.test(s.server || '') || /\bvoe\b/i.test(s.url)
        // mxcontent.net (MixDrop CDN) 403s without Referer: https://miixdrop.net/
        const isMxcontent = /mxcontent\.net|miixdrop|mixdrop|mixdrp/i.test(directUrl) || /mixdrop|mixdrp|miixdrop/i.test(s.url)
        const headers = { 'User-Agent': DESKTOP_UA, ...(embedMeta.mediaHeaders || {}) }
        if (isMxcontent) {
          headers.Referer = 'https://miixdrop.net/'
        } else if (embedHost) {
          if (isFastream) {
            headers.Referer = s.url
            headers.Origin = embedHost
            headers.Accept = 'application/vnd.apple.mpegurl, */*;q=0.9'
            headers['Accept-Language'] = 'es-ES,es;q=0.9,en-US;q=0.5,en;q=0.3'
          } else if (!isVoe && !headers.Referer) {
            // Voe CDN links work with UA only; adding a cross-domain Referer can 403.
            // Si el resolver ya fijó el Referer del hoster real (cadena videoapp→vimeos),
            // no lo pisemos con el wrapper externo.
            headers.Referer = s.url
          }
        }
        let urlQuality = extractQualityFromUrl(directUrl)
        // Calidad real desde la página del embed (título del release) o, si la
        // URL directa no la delata, leyendo la playlist m3u8.
        let quality = pickQuality(urlQuality, embedMeta.quality, s.quality)
        if ((!quality || quality === 'HD') && /\.m3u8/i.test(directUrl)) {
          const probed = await probeM3u8Quality(directUrl, s.url, sig, embedMeta.mediaHeaders || {})
          if (probed) quality = pickQuality(probed, quality)
        }
        const lang = s.lang || embedMeta.lang || ''
        const serverName = s.server
        return [{ ...s, server: serverName, name: serverName + (lang ? ` (${lang})` : ''), url: directUrl, streamType: newType, quality, lang, title: embedMeta.title || s.title, originalUrl: s.url, headers }]
      }
      // En la política estricta un embed no resuelto no es una fuente:
      // se oculta el servidor en vez de abrirlo en WebView/iframe.
      if (strictDirect) return []
      // Keep as embed - the WebView/native player can try to play it.
      // But skip premium file hosts (rapidgator, nitroflare, etc.) —
      // they can never produce a playable stream:
      if (isPremiumHost) {
        console.log(`[Plurtasko] Skipping ${s.server} (premium file host, no playable URL)`)
        return []
      }
      // Solo se descartan los muertos confirmados (DEAD_LINK, más arriba):
      // un '' también sale de captchas (doodstream/turnstile funcionan en el
      // WebView) o de redes lentas — no es evidencia de vídeo muerto.
      const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
      const headers = embedHost
        ? { Referer: embedHost + '/', Origin: embedHost, 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' }
        : { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' }
      const embedRow = { ...s, streamType: 'embed', lang: s.lang || embedMeta.lang || '', quality: s.quality || embedMeta.quality || '', title: embedMeta.title || s.title, originalUrl: s.url, headers }
      return [embedRow]
    }

    return []
  }

  // Timeout por embed: un host muerto que no resetea la conexión (o un
  // resolver que itera mirrors caídos) colgaba resolveOne para siempre y el
  // timeout por canal descartaba TODOS los streams del canal — incluidos los
  // ya resueltos. 20s da margen a gates PoW/ALTCHA reales sin dejar que un
  // host muerto consuma toda la ventana de la ficha; en modo estricto el
  // vencido se oculta.
  const RESOLVE_ONE_TIMEOUT_MS = 20000
  const resolveOneWithTimeout = (s) => {
    let t
    const embedFallback = (reason) => {
      if (strictDirect) {
        logWarn(`[Plurtasko] resolveOne ${reason} (${hostOf(s.url || '')}) — servidor oculto`)
        return []
      }
      logWarn(`[Plurtasko] resolveOne ${reason} (${hostOf(s.url || '')}) — emitido como embed sin resolver`)
      const embedHost = (() => { try { return new URL(s.url).origin } catch { return '' } })()
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        ...(embedHost ? { Referer: embedHost + '/', Origin: embedHost } : {}),
      }
      return [{ ...s, streamType: 'embed', originalUrl: s.url, headers }]
    }
    // El .catch en resolveOne evita que un fallo de un embed mate el batch
    // entero; el .finally va sobre lo retornado (un raced.finally() suelto
    // dejaba una promesa rechazada sin handler → unhandled rejection).
    // AbortController por embed: el race descarta el resultado tardío pero
    // el trabajo seguía corriendo en background (PoW embed69 ~30s de CPU,
    // cadenas resolveEmbed de hasta ~120s × 30 embeds/canal). Al expirar
    // el timer se aborta de verdad, no solo se ignora la promesa.
    const ctrl = new AbortController()
    const link = () => ctrl.abort()
    if (context.signal?.aborted) ctrl.abort()
    else context.signal?.addEventListener('abort', link, { once: true })
    return Promise.race([
      resolveOne(s, ctrl.signal).catch(() => embedFallback('error')),
      new Promise(res => t = setTimeout(() => { ctrl.abort(); res(embedFallback('timeout')) }, RESOLVE_ONE_TIMEOUT_MS)),
    ]).finally(() => { clearTimeout(t); context.signal?.removeEventListener('abort', link) })
  }

  // Process embeds in parallel batches. Emitir cada resultado al completarse:
  // antes un solo host lento dentro del grupo de 5 retenía también los cuatro
  // enlaces directos que ya se habían resuelto.
  const emitExpanded = () => {
    if (onBatch && expanded.length > 0) onBatch(expanded.map(s => normalizeStream(s, context.defaultLang)))
  }
  // Pool de concurrencia en vez de tandas: antes un embed lento dentro de la
  // primera tanda retenía el arranque de TODOS los siguientes aunque los otros
  // cuatro workers estuvieran libres. Con gates PoW de ~20s eso dejaba la mayoría
  // de servidores sin ni siquiera intentarse dentro del presupuesto del canal.
  let nextEmbedIndex = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, embedStreams.length) }, async () => {
    while (nextEmbedIndex < embedStreams.length && !context.signal?.aborted) {
      const s = embedStreams[nextEmbedIndex++]
      const results = await resolveOneWithTimeout(s)
      if (!results.length) continue
      expanded.push(...results)
      emitExpanded()
    }
  })
  await Promise.all(workers)

  console.log(`[Plurtasko] resolveStreams: ${streams.length} raw → ${expanded.length} expanded (direct: ${directStreams.length}, embed: ${embedStreams.length})`)
  // Normalize all streams to ensure they have quality, lang, and a descriptive name
  return expanded.map(s => normalizeStream(s, context.defaultLang))
}

export { CHANNELS, BLOCKED_SERVERS }

// Auditoría en vivo dentro del WebView de la app (CapacitorHttp + WARP
// reales): window.__plurtaskoAudit(itemsPerChannel) → {report,...}.
// Import dinámico: no carga el runner hasta que alguien lo invoca.
if (typeof window !== 'undefined') {
  import('./auditRunner.js').then(m => { window.__plurtaskoAudit = m.runPlurtaskoAudit }).catch(() => {})
}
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
    // La resolución estricta embed→directo puede pagar gates PoW/ALTCHA de
    // ~20s. Las fuentes se emiten progresivamente por batches, así el arranque
    // rápido no espera al presupuesto completo.
    streamsTimeoutMs: 30000,

    async getCatalog({ id, skip = 0, top = 50, signal }) {
      try {
        if (id === LATEST_EPISODES_CATALOG_ID) {
          const all = await latestEpisodesCatalog({ top: Math.max(skip + top, 20), type: CONTENT_TYPES.ANIME, signal })
          return all.slice(skip, skip + top)
        }
        if (id === LATEST_SERIES_CATALOG_ID) {
          const all = await latestEpisodesCatalog({ top: Math.max(skip + top, 20), type: CONTENT_TYPES.SERIES, signal })
          return all.slice(skip, skip + top)
        }
        const channel = channelForCatalog(id)
        if (!channel) return []
        return await channel.getCatalog({ id, skip, top, signal })
      } catch (e) {
        logWarn(`[Plurtasko] getCatalog failed for ${id}`, String(e?.message || e))
        return []
      }
    },

    async getMeta({ type, id, signal }) {
      try {
        // Solo resolver meta para IDs propios de canales (ej: "hdfull:https://...")
        // Para IDs externos (TMDB), devolver null y dejar que TMDB maneje los metadatos.
        const channel = channelForId(id)
        if (!channel) return null
        const meta = await channel.getMeta({ type, id, signal })
        // El type del canal manda cuando existe — machacarlo con el type
        // pedido rompe labels/seasonsList en canales anime/dorama.
        return withSeasonsList(meta ? { ...meta, type: meta.type || type } : meta)
      } catch (e) {
        logWarn(`[Plurtasko] getMeta failed for ${id}`, String(e?.message || e))
        return null
      }
    },

    async getStreams({ type, id, name, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year, onBatch, signal }) {
      const visibleStreams = (streams) => strictDirectType(type)
        ? streams.filter(isDirectPlaybackStream)
        : streams
      if (onBatch && strictDirectType(type)) {
        const emitBatch = onBatch
        onBatch = (streams) => {
          const visible = visibleStreams(streams)
          if (visible.length) emitBatch(visible)
        }
      }
      try {
        if (isEpisodicType(type) && (season == null || episode == null)) return []
      // Los ids de Stremio traen season/episode como string ('1x5'): coerción
      // única aquí para que `===`, `absEp +=` y `season > 1` no comparen strings.
      if (season != null) { season = Number(season); if (!Number.isFinite(season)) season = null }
      if (episode != null) { episode = Number(episode); if (!Number.isFinite(episode)) episode = null }
      // Un NaN pasaba el gate de arriba (`NaN != null`) y el matching caía
      // al fallback episodes[0] → reproducía el capítulo equivocado.
      if (isEpisodicType(type) && (season == null || episode == null)) return []

        // Caso 1: ID propio de un canal (ej: "hdfull:https://...")
        const channel = channelForId(id)
        if (channel) {
          let streamId = id
          if (isEpisodicType(type)) {
            const chMeta = await channel.getMeta({ type, id, signal })
            const providerMeta = withSeasonsList(chMeta ? { ...chMeta, type: chMeta.type || type } : chMeta)
            const providerEpisode = findProviderEpisode(providerMeta?.episodes, season, episode, seasonsList || providerMeta?.seasonsList)
            if (!providerEpisode?.id) return []
            streamId = providerEpisode.id
          }
          const rawStreams = await channel.getStreams({ type, id: streamId, season, episode, signal, name })
          return visibleStreams(dedupeTorrentStreams(await resolveStreams(rawStreams, onBatch, { season, episode, defaultLang: channel.defaultLang, signal, strictDirect: strictDirectType(type) })))
        }

        // Caso 2: ID externo (ej: TMDB) - buscar por nombre en todos los canales
        if (!name) return []

        // Check cache first (avoid re-searching the same title)
        // El flag de torrents cambia el resultado — forma parte de la clave.
        // originalName/englishName cambian qué canales matchean — sin ellos
        // en la clave, dos fichas con el mismo título traducido compartían
        // resultados cacheados (ej. "The Office" UK vs US).
        const cacheKey = `${name.toLowerCase()}|${(originalName || '').toLowerCase()}|${(englishName || '').toLowerCase()}|${type}|${id || ''}|${season || ''}|${episode || ''}|${year || ''}|t${torrentSearchEnabled() ? 1 : 0}`
        const cached = getCachedSearch(cacheKey)
        if (cached) {
          console.log(`[Plurtasko] Cache hit for "${name}" S${season || '?'}E${episode || '?'} (${cached.length} streams)`)
          return visibleStreams(cached)
        }

        // Extraer TMDB ID y fetch IMDb ID para validación estricta cuando el canal lo permita.
        // El fetch va en paralelo con las búsquedas de canales: solo se necesita
        // para validateById después, así no añade un round-trip extra al arranque.
        const tmdbId = extractTmdbId(id)
        const isMovie = type === CONTENT_TYPES.MOVIE
        const imdbIdPromise = tmdbId ? fetchImdbId(tmdbId, isMovie, signal) : Promise.resolve(null)
        let imdbId = null

        // Detectar anime/dorama por géneros de TMDB + país/idioma de origen.
        // TMDB genre 16 = Animación (anime), genre 10765 = Sci-Fi & Fantasy (anime often).
        // Para dorama: TMDB no tiene género "dorama" — se detecta por país de
        // origen (JP/KR/CN/TH) + género Drama, excluyendo Animación (que es anime).
        const genreStr = Array.isArray(genres) ? genres.join(' ').toLowerCase() : ''
        const isAnime = isAnimeContent({ genres, originCountry, originalLanguage })
        // País de origen: JP=Japón, KR=Corea, CN=China, TH=Tailandia, TW=Taiwán
        const originStr = Array.isArray(originCountry) ? originCountry.join(' ').toUpperCase() : (originCountry || '').toUpperCase()
        const isAsianOrigin = /JP|KR|CN|TH|TW|HK/.test(originStr)
        // Dorama: serie asiática (JP/KR/CN) de género Drama, que NO sea anime
        const isDorama = !isAnime && isAsianOrigin && /drama/.test(genreStr)

        // Determinar el tipo efectivo de búsqueda. El tipo explícito ANIME del
        // catálogo se conserva; la reclasificación solo aplica a series/movies
        // con evidencia japonesa/asiática — nunca por Animation a secas.
        let effectiveType = type
        if (isAnime) effectiveType = CONTENT_TYPES.ANIME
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
          // Dorama: buscar en canales de series (los dorama son series) Y
          // en los que declaran DORAMA aunque no declaren SERIES —
          // doramasmp4 (types [MOVIE, DORAMA]) nunca participaba.
          candidates = activeChannels().filter(ch =>
            (ch.types.includes(CONTENT_TYPES.SERIES) || ch.types.includes(CONTENT_TYPES.DORAMA))
            && !ch.types.includes(CONTENT_TYPES.ANIME)
          )
          console.log(`[Plurtasko] Dorama search → ${candidates.length} series channels`)
        } else {
          // Movie o Series normal: excluir solo canales centrados en anime/dorama.
          // Un canal generalista que también publica anime (lamovie) sí debe
          // participar en búsquedas de películas/series.
          candidates = activeChannels().filter(ch =>
            ch.types.includes(type) && !isAnimeCentric(ch)
          )
          console.log(`[Plurtasko] ${type} search → ${candidates.length} channels (anime-centric excluded)`)
        }


        // Título normalizado para fallback (sin artículos como "The", "El", etc.)
        const strippedName = name.replace(/^(The|El|La|Los|Las|Un|Una|A|An)\s+/i, '')

        // Buscar en todos los canales en paralelo y emitir streams progresivamente
        let allStreams = []
        const runStreamChannel = async (ch, chSignal) => {
          try {
            // Tipo compatible con ESTE canal. En una búsqueda anime los
            // portales específicos reciben 'anime', pero los generalistas de
            // respaldo no entienden ese tipo y filtraban todo a [] — hay que
            // pedirles 'series'/'movie' (el type original de la ficha). Lo
            // mismo protege doramas en canales que solo declaran SERIES.
            const channelType = ch.types.includes(effectiveType)
              ? effectiveType
              : (ch.types.includes(type) ? type : undefined)

            // Intentar búsqueda con el nombre localizado (effectiveType: los
            // géneros TMDB pueden reclasificar series→anime/dorama).
            let items = await ch.search({ query: name, type: channelType, originalName, signal: chSignal })

            // Si no hay resultados y el nombre empieza con artículo,
            // reintentar sin el artículo (ej: "The Matrix" -> "Matrix")
            if ((!items || items.length === 0) && strippedName !== name) {
              items = await ch.search({ query: strippedName, type: channelType, originalName, signal: chSignal })
            }

            const itemKey = it => it?.id || it?.url || `${it?.name || it?.title}:${it?.type || ''}`
            const mergeItems = (base, extra) => {
              const merged = [...(base || [])]
              const seen = new Set(merged.map(itemKey))
              for (const it of extra || []) {
                const key = itemKey(it)
                if (!seen.has(key)) {
                  seen.add(key)
                  merged.push(it)
                }
              }
              return merged
            }
            const hasStrongTitleCandidate = list => (list || []).some(it =>
              [name, strippedName, originalName, englishName].some(q => q &&
                (isTitleMatch(it.name, q) || isTitleMatch(it.title, q))))

            // Reintentar con original/inglés no solo cuando el sitio devuelve
            // cero resultados: muchas búsquedas devuelven portada/relleno no
            // vacío ("Spy x Family" para "Padre de familia") y antes ese ruido
            // impedía llegar a "Family Guy". Solo se evita el reintento cuando
            // ya hay un candidato fuerte por título.
            const aliasQueries = [...new Set([originalName, englishName]
              .filter(q => q && q !== name && q !== strippedName))]
            if (aliasQueries.length && !hasStrongTitleCandidate(items)) {
              for (const alias of aliasQueries) {
                if (hasStrongTitleCandidate(items)) break
                console.log(`[Plurtasko] Channel ${ch.id}: no strong match for "${name}", retrying with alias "${alias}"`)
                let aliasItems = null
                try {
                  aliasItems = await ch.search({ query: alias, type: channelType, originalName: name, signal: chSignal })
                } catch (e) {
                  noteChannelError(ch.id, e)
                  console.warn(`[Plurtasko] Channel ${ch.id}: alias search "${alias}" failed:`, e?.message)
                }
                if (aliasItems?.length) items = mergeItems(items, aliasItems)
              }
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
                const idCheck = validateById(ch, it.url, tmdbId, imdbId, it)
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
            const nameMarker = titleSeasonMarker(name, isEpisodicType(type))
              ?? titleSeasonMarker(originalName, isEpisodicType(type))
              ?? titleSeasonMarker(englishName, isEpisodicType(type))
            // Si TMDB pide una temporada concreta, esa petición manda sobre un
            // número final del propio título ("24", "The 100"): ese número no
            // es un marcador de temporada. Sin esta prioridad la serie "24"
            // exigía marcador 24 y ninguna temporada podía resolver.
            const requestedSeasonMarker = (seasonsList?.length ?? 0) > 1 && Number(season) > 0 ? Number(season) : null
            const wantedMarker = requestedSeasonMarker ?? nameMarker
            const markerOk = (it) => {
              // Sin el flag episódico, "Apollo 13"/"Distrito 9" producen
              // marcador 13/9 — y con wantedMarker null + season null
              // (movies) TODO item con número final era rechazado.
              const m = titleSeasonMarker(it.name, isEpisodicType(type)) ?? titleSeasonMarker(it.title, isEpisodicType(type))
              // Sin marcador pedido el item solo pasa si tampoco lo lleva
              // ("Show 3" NO es "Show" S1) — antes wantedMarker==null
              // aceptaba cualquier marcador y entraban páginas de otra
              // temporada cuando faltaba seasonsList.
              if (wantedMarker == null) return m == null || m === Number(season)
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
              titleMatches = softYearFilter(titleMatches, wantedYear, isEpisodicType(type))
              // Entre varios matches elegir el más cercano al título buscado
              // ("Naruto" sobre "Naruto Shippuden" cuando se pide "Naruto").
              match = titleMatches
                .map(it => ({
                  it,
                  score: Math.max(
                    titleRelevance(name, it.name), titleRelevance(name, it.title),
                    originalName ? Math.max(titleRelevance(originalName, it.name), titleRelevance(originalName, it.title)) : 0,
                    englishName ? Math.max(titleRelevance(englishName, it.name), titleRelevance(englishName, it.title)) : 0,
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
                // Flag episódico explícito — sin él el bare=true por defecto
                // trataba el dígito final de películas ("Distrito 9") como
                // marcador de temporada y el find nunca casaba wantedSeason.
                const markerOf = it =>
                  titleSeasonMarker(it.name, isEpisodicType(type)) ?? titleSeasonMarker(it.title, isEpisodicType(type)) ?? it.season
                match = titleMatches.find(it => markerOf(it) === wantedSeason) || match
              }
              if (match) {
                console.log(`[Plurtasko] Channel ${ch.id}: title match found "${match.name}" for "${name}"${originalName ? ` (orig: "${originalName}")` : ''}${englishName ? ` (en: "${englishName}")` : ''}`)
              }
            }

            // Fallback a matching por slug exacto (ej: "Lost" → /serie/lost "Perdidos")
            if (!match) {
              const normalize = s => (s || '').toLowerCase()
                .normalize('NFD').replace(/\p{M}/gu, '')
                .replace(/[^a-z0-9]+/g, '').trim()
              const querySlug = normalize(name)
              const origSlug = normalize(originalName)
              const enSlug = normalize(englishName)
              match = softYearFilter(items.filter(it => {
                if (idRejected.has(it)) return false
                const slug = normalize((it.url || '').split('/').pop())
                return slug === querySlug || slug === origSlug || slug === enSlug
              }), wantedYear, isEpisodicType(type))[0] || null
              if (match) {
                console.log(`[Plurtasko] Channel ${ch.id}: slug match found "${match.name}" for "${name}"`)
              }
            }

            // If no exact match, only accept first result if title is similar
            // (shares a significant word with the query — generic words like
            // "season"/"2nd" don't count, so "Ao no Hako 2nd Season" can't
            // accept "Edens Zero 2nd Season" — and it must carry the same
            // season marker so a franchise/old-season page can't win).
            const markerItems = softYearFilter(items.filter(it => !idRejected.has(it) && markerOk(it)), wantedYear, isEpisodicType(type))
            if (!match && markerItems.length > 0) {
              const evidenceFor = (it) => {
                const nameWords = evidenceWords(it.name || it.title)
                const sharedCount = (q) => evidenceWords(q).filter(w => nameWords.includes(w)).length
                const counts = [sharedCount(name), sharedCount(originalName), sharedCount(englishName)]
                const sharedMin = Math.max(...counts)
                // looseOk exige además 1 palabra significativa compartida —
                // matchesQueryLoose descarta tokens genéricos ("2nd"/"season")
                // para que no sirvan como evidencia de contenido.
                const looseOk = sharedMin >= 1 && [name, originalName, englishName].some(q => q &&
                  (matchesQueryLoose(q, it.name) || matchesQueryLoose(q, it.title)))
                return {
                  it,
                  counts,
                  sharedMin,
                  looseOk,
                  score: Math.max(
                    titleRelevance(name, it.name), titleRelevance(name, it.title),
                    originalName ? Math.max(titleRelevance(originalName, it.name), titleRelevance(originalName, it.title)) : 0,
                    englishName ? Math.max(titleRelevance(englishName, it.name), titleRelevance(englishName, it.title)) : 0,
                  ),
                }
              }
              const candidatesByEvidence = markerItems.map(evidenceFor)
                .sort((a, b) => b.score - a.score)
              if (markerItems.length === 1) {
                const first = candidatesByEvidence[0]
                const regionalOk =
                  (evidenceWords(name).length === 1 ? first.counts[0] >= 1 : first.counts[0] >= 2) ||
                  (originalName && (evidenceWords(originalName).length === 1 ? first.counts[1] >= 1 : first.counts[1] >= 2)) ||
                  (englishName && (evidenceWords(englishName).length === 1 ? first.counts[2] >= 1 : first.counts[2] >= 2))
                if (first.looseOk || (wantedMarker == null && regionalOk)) {
                  // Single result from a specific search - likely the right movie
                  // with a different regional title — pero con relevancia mínima.
                  console.log(`[Plurtasko] Channel ${ch.id}: accepting single result "${first.it.name}" for "${name}" (regional title mismatch)`)
                  match = first.it
                } else {
                  console.log(`[Plurtasko] Channel ${ch.id}: rejecting first result "${first.it.name}" for "${name}" (no title match)`)
                }
              } else {
                // Con varios candidatos, el primero de la web puede ser ruido de
                // portada. Evaluar todos y exigir evidencia fuerte. Normalmente
                // una sola palabra compartida no basta, pero en consultas cuya
                // única evidencia posible es un token ("24", "Naruto") ese
                // token compartido sí es el máximo disponible. El looseOk ya
                // exige además que ese token encabece el título, así que
                // "O. J. Simpson"/"Fortnite x Los Simpson" no pasan.
                const queryEvidence = [name, originalName, englishName]
                const strongEvidence = ev => ev.sharedMin >= 2 || queryEvidence.some((q, idx) =>
                  q && evidenceWords(q).length === 1 && ev.counts[idx] >= 1)
                const accepted = candidatesByEvidence.find(ev => ev.looseOk && strongEvidence(ev))
                if (accepted) {
                  if (accepted.it !== markerItems[0]) {
                    console.log(`[Plurtasko] Channel ${ch.id}: using later relevant result "${accepted.it.name}" over noisy first "${markerItems[0].name}"`)
                  }
                  match = accepted.it
                } else {
                  console.log(`[Plurtasko] Channel ${ch.id}: rejecting first result "${markerItems[0].name}" for "${name}" (no strong title match in ${markerItems.length} results)`)
                }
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
                    originalName ? Math.max(titleRelevance(originalName, it.name), titleRelevance(originalName, it.title)) : 0,
                    englishName ? Math.max(titleRelevance(englishName, it.name), titleRelevance(englishName, it.title)) : 0,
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
              const checked = seasonPaged ? [] : await Promise.all(pool.map(async it => ({ it, y: await pageYearOf(it.url, chSignal) })))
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
                // _getEpisodes(url, html, signal) — html null: cada canal
                // fetchea si lo necesita; el signal cablea el abort/timeout.
                const episodes = await ch._getEpisodes(match.url, null, chSignal)
                if (episodes && episodes.length > 0) {
                  // Buscar el episodio concreto por season/episode
                  let ep = episodes.find(e =>
                    Number(e.season) === season && Number(e.episode) === episode
                  )

                  // Página específica de la temporada pedida ("One Punch Man
                  // 3" resolviendo S3): sus episodios son RELATIVOS a la
                  // temporada — el número es directo. Esta comprobación debe
                  // ir antes que el mapeo absoluto, que asume numeración
                  // continua y devolvería un episodio inexistente.
                  if (!ep && season > 1) {
                    const matchMarker = titleSeasonMarker(match.name) ?? titleSeasonMarker(match.title)
                    if (matchMarker != null && Number(matchMarker) === Number(season)) {
                      ep = episodes.find(e => Number(e.episode) === episode)
                      if (ep) console.log(`[Plurtasko] Channel ${ch.id}: season-specific page, relative ep ${episode}`)
                    }
                  }

                  // Anime/dorama: los providers suelen listar todos los episodios
                  // como S1E1..S1E366, pero TMDB los divide en múltiples temporadas.
                  // Si no hay match exacto, calcular el episodio absoluto sumando
                  // los episodios de las temporadas anteriores de TMDB.
                  if (!ep && seasonsList && season > 1 &&
                      episodes.every(e => providerSeasonNumber(e.season) === 1)) {
                    let absEp = episode || 1
                    for (const s of seasonsList) {
                      if (Number(s.seasonNumber) >= 1 && Number(s.seasonNumber) < season) {
                        absEp += (s.episodeCount || 0)
                      }
                    }
                    console.log(`[Plurtasko] Channel ${ch.id}: no S${season}E${episode}, trying absolute ep ${absEp}`)
                    ep = episodes.find(e => Number(e.episode) === absEp)
                  }

                  // Si todavía no hay match y el provider solo tiene S1,
                  // intentar por número de episodio directo (sin temporada).
                  // Con seasonsList multi-temporada (TMDB en anime) el número
                  // relativo siempre pertenece a la primera temporada en un
                  // provider absoluto — mejor no devolver nada que el episodio
                  // equivocado.
                  if (!ep && season > 1 && episodes.every(e => providerSeasonNumber(e.season) === 1) &&
                      (!seasonsList || seasonsList.length <= 1)) {
                    console.log(`[Plurtasko] Channel ${ch.id}: provider only has S1, trying episode ${episode}`)
                    ep = episodes.find(e => Number(e.episode) === episode)
                  }

                  if (ep) {
                    rawStreams = await ch.getStreams({ type, id: ep.id, season, episode, signal: chSignal, name })
                    console.log(`[Plurtasko] Channel ${ch.id}: ${rawStreams?.length || 0} streams for "${name}" S${season}E${episode}`)
                  } else {
                    console.log(`[Plurtasko] Channel ${ch.id}: episode S${season}E${episode} not found (${episodes.length} episodes available), trying direct URL`)
                    // Fall through to direct URL construction below
                  }
                }
              } catch (e) {
                noteChannelError(ch.id, e)
                console.warn(`[Plurtasko] Channel ${ch.id}: failed to get episodes:`, e?.message)
              }
            }

            // Obtener streams del item encontrado si no se obtuvieron ya via episodios.
            // Las páginas de serie de muchos proveedores solo contienen el listado
            // de capítulos, no los reproductores. Si no se indicó un capítulo y la
            // página devuelve 0, usar el primer episodio disponible para exponer
            // fuentes desde todas las webs (no solo AnimeFlvOne).
            const tryEpisodeMetaFirst = isEpisodicType(type) && season != null && typeof ch.getMeta === 'function'
            if (!rawStreams && !tryEpisodeMetaFirst) {
              rawStreams = await ch.getStreams({ type, id: match.id, season, episode, signal: chSignal, name })
            }
            if ((!rawStreams || rawStreams.length === 0) &&
                (isEpisodicType(type) || type === CONTENT_TYPES.MOVIE) &&
                // Si el match declara otra temporada (páginas por temporada,
                // ej. DonTorrent), no caer al fallback de episodios: cogería
                // un capítulo de la temporada equivocada.
                !(isEpisodicType(type) && match.season != null && season != null && Number(match.season) !== season)) {
              try {
                // getMeta loads the series/anime HTML and lets each channel
                // parse its own episode format. For movies, many anime sites
                // store the player on the episode page, not the anime page.
                const meta = ch.getMeta ? await ch.getMeta({ id: match.id, type, signal: chSignal }) : null
                const episodes = meta?.episodes || []
                // Si se especificó season/episode, buscar el episodio correcto
                // (con mapeo absoluto para anime). Si no, usar el primero.
                // Con S/E explícito NO se usa episodes[0] como consuelo: eso
                // servía el capítulo 1 disfrazado del episodio pedido.
                let targetEpisode = season != null ? null : episodes[0]
                if (season != null && episodes.length > 0) {
                  let ep = episodes.find(e => Number(e.season) === season && Number(e.episode) === episode)
                  // Página específica de temporada: episodios relativos (ver
                  // la nota del bloque principal) — antes que el absoluto.
                  if (!ep && season > 1) {
                    const matchMarker2 = titleSeasonMarker(match.name) ?? titleSeasonMarker(match.title)
                    if (matchMarker2 != null && Number(matchMarker2) === Number(season)) {
                      ep = episodes.find(e => Number(e.episode) === episode)
                    }
                  }
                  if (!ep && seasonsList && season > 1 &&
                      episodes.every(e => providerSeasonNumber(e.season) === 1)) {
                    let absEp = episode || 1
                    for (const s of seasonsList) {
                      if (Number(s.seasonNumber) >= 1 && Number(s.seasonNumber) < season) absEp += (s.episodeCount || 0)
                    }
                    ep = episodes.find(e => Number(e.episode) === absEp)
                  }
                  if (!ep && season > 1 && episodes.every(e => providerSeasonNumber(e.season) === 1) &&
                      (!seasonsList || seasonsList.length <= 1)) {
                    ep = episodes.find(e => Number(e.episode) === episode)
                  }
                  if (ep) targetEpisode = ep
                }
                if (targetEpisode?.id) {
                  rawStreams = await ch.getStreams({ type, id: targetEpisode.id, season, episode, signal: chSignal, name })
                  console.log(`[Plurtasko] Channel ${ch.id}: ${rawStreams?.length || 0} streams from episode ${targetEpisode.episode}`)
                }
              } catch (e) {
                console.warn(`[Plurtasko] Channel ${ch.id}: episode fallback failed:`, e?.message)
              }
            }
            // Con S/E explícito el id de la ficha NUNCA es un último recurso:
            // en varios canales esa página no identifica el episodio pedido y
            // en LaCartoons el id de serie también es un id de capítulo válido
            // de otra serie (Duck Dodgers). Mejor cero enlaces de este canal
            // que reproducir un episodio equivocado si getMeta falla o no lo lista.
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
                  if (/castellano|español|espanol|spanish|\besp\b|\bes[-_]es\b/.test(l)) return 'Esp'
                  if (/latino|\blat\b/.test(l)) return 'Lat'
                  return ''
                }
                const baseKey = stripLangSuffix(match.name) || stripLangSuffix(match.title)
                if (baseKey && baseKey.length > 2) {
                  const variants = items
                    .filter(it => it !== match && !idRejected.has(it) &&
                      langVariantOf(it.name) && stripLangSuffix(it.name) === baseKey)
                    .slice(0, 4)
                  for (const variant of variants) {
                    try {
                      let vStreams = null
                      const vMeta = ch.getMeta ? await ch.getMeta({ id: variant.id, type, signal: chSignal }) : null
                      const vEps = vMeta?.episodes || []
                      let vEp = null
                      if (vEps.length) {
                        if (season != null) {
                          const variantMarker = titleSeasonMarker(variant.name, isEpisodicType(type)) ??
                            titleSeasonMarker(variant.title, isEpisodicType(type))
                          if (variantMarker != null && Number(variantMarker) === Number(season)) {
                            vEp = vEps.find(e => Number(e.episode) === Number(episode))
                          }
                          if (!vEp) vEp = findProviderEpisode(vEps, season, episode, seasonsList)
                        } else {
                          vEp = vEps[0]
                        }
                      }
                      if (vEp?.id) {
                        vStreams = await ch.getStreams({ type, id: vEp.id, season, episode, signal: chSignal, name })
                      } else if (season == null) {
                        vStreams = await ch.getStreams({ type, id: variant.id, season, episode, signal: chSignal, name })
                      } else {
                        // Variante sin el episodio pedido: no usar vEps[0] ni el
                        // id de ficha — reproduciría otro capítulo doblado.
                        continue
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
              // Canal ya timeout/cancelado: no emitir batches tardíos
              if (chSignal?.aborted || signal?.aborted) return
              // Acumular streams de todos los canales y emitir el conjunto completo
              allStreams = allStreams.filter(s => s._channelId !== ch.id)
              allStreams = allStreams.concat(batch.map(tagStream))
              allStreams = dedupeTorrentStreams(allStreams)
              onBatch(allStreams)
            } : null
            const resolved = await resolveStreams(rawStreams, channelOnBatch, { season, episode, defaultLang: ch.defaultLang, signal: chSignal, strictDirect: strictDirectType(type) })
            // Canal descartado por timeout: su merge tardío sobre allStreams
            // se colaba en el resultado final y en la caché.
            if (resolved && resolved.length > 0 && !chSignal?.aborted) {
              allStreams = allStreams.filter(s => s._channelId !== ch.id)
              allStreams = allStreams.concat(resolved.map(tagStream))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch && !signal?.aborted) onBatch(allStreams)
            }
          } catch (e) {
            noteChannelError(ch.id, e)
            logWarn(`[Plurtasko] Channel ${ch.id} failed:`, String(e?.message || e))
          }
        }

        // Timeout por canal: un canal colgado (reintentos, host muerto que no
        // resetea, CF interminable) no puede comerse el presupuesto de 15s del
        // PluginManager y arrastrar a TODOS los demás canales — antes un solo
        // canal lento dejaba la búsqueda entera sin enlaces.
        const CHANNEL_STREAMS_TIMEOUT_MS = 24000
        // Providers por id (megaplay/idProviders): cap propio — sus cadenas
        // de API son secuenciales y no encajan en el presupuesto de canal.
        const PROVIDER_TIMEOUT_MS = 20000
        const channelPromises = candidates.map(ch => {
          let finished = false
          // AbortController por canal: el timeout no solo deja de esperar —
          // cancela de verdad búsquedas/fetchs/resolves del canal descartado.
          const ctrl = new AbortController()
          const onOuterAbort = () => ctrl.abort()
          if (signal?.aborted) ctrl.abort()
          else signal?.addEventListener('abort', onOuterAbort, { once: true })
          let timeoutT
          const raced = Promise.race([
            runStreamChannel(ch, ctrl.signal)
              .finally(() => {
                finished = true
                signal?.removeEventListener('abort', onOuterAbort)
                clearTimeout(timeoutT)
              }),
            new Promise(res => timeoutT = setTimeout(() => {
              if (!finished) {
                console.warn(`[Plurtasko] Channel ${ch.id} timeout (${CHANNEL_STREAMS_TIMEOUT_MS}ms) — canal descartado`)
                // El abort auto-infligido se traga como AbortError — sin
                // contarlo aquí un canal colgado nunca llega a session-death.
                noteChannelError(ch.id, new Error('channel streams timeout'))
                ctrl.abort()
              }
              res()
            }, CHANNEL_STREAMS_TIMEOUT_MS))
          ])
          return raced
        })

        // MegaPlay (réplica del "MegaPlay Dub" de VyseTV): no busca por
        // nombre — resuelve por AniList/MAL id del item y emite embeds
        // sub/dub en paralelo a los canales, como hacía Torrentio por IMDb.
        const megaplayPromise = (async () => {
          try {
            const raw = await withCancelTimeout(
              (s) => megaplayStreams({ id, episode, season, seasonsList, signal: s }),
              PROVIDER_TIMEOUT_MS, signal, 'megaplay timeout')
            if (!raw.length || signal?.aborted) return
            const mpBatch = (batch) => {
              if (signal?.aborted) return
              allStreams = allStreams.filter(s => s._channelId !== 'megaplay')
              allStreams = allStreams.concat(batch.map(s => ({ ...s, _channelId: 'megaplay' })))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(allStreams)
            }
            const resolved = await resolveStreams(raw, onBatch ? mpBatch : null, { season, episode, defaultLang: 'Sub', signal, strictDirect: strictDirectType(type) })
            if (resolved.length && !signal?.aborted) {
              allStreams = allStreams.filter(s => s._channelId !== 'megaplay')
              allStreams = allStreams.concat(resolved.map(s => ({ ...s, _channelId: 'megaplay' })))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(allStreams)
            }
          } catch (e) {
            logWarn(`[Plurtasko] MegaPlay failed:`, String(e?.message || e))
          }
        })()

        // idProviders (plugins hispanos Nuvio/VyseTV portados): resuelven por
        // TMDB/IMDb id sin buscar por nombre — moviebox (mp4 latino), vidrift
        // (masters HLS con dubs), embed69/xupalace (embeds por idioma).
        // mediaType TMDB: movie vs tv (anime TMDB también aplica).
        const idProvidersPromise = (async () => {
          if (!tmdbId) return
          const mediaType = isMovie ? 'movie' : 'tv'
          let groups
          try {
            groups = await idProviderStreams({ tmdbId, mediaType, season, episode, imdbIdPromise, signal, name, originalName, englishName, year })
          } catch (e) {
            logWarn(`[Plurtasko] idProviders failed:`, String(e?.message || e))
            return
          }
          for (const { id: providerId, streams: raw } of groups) {
            if (!raw?.length || signal?.aborted) continue
            const provBatch = (batch) => {
              if (signal?.aborted) return
              allStreams = allStreams.filter(s => s._channelId !== providerId)
              allStreams = allStreams.concat(batch.map(s => ({ ...s, _channelId: providerId })))
              allStreams = dedupeTorrentStreams(allStreams)
              if (onBatch) onBatch(allStreams)
            }
            try {
              const resolved = await resolveStreams(raw, onBatch ? provBatch : null, { season, episode, defaultLang: '', signal, strictDirect: strictDirectType(type) })
              if (resolved.length && !signal?.aborted) {
                allStreams = allStreams.filter(s => s._channelId !== providerId)
                allStreams = allStreams.concat(resolved.map(s => ({ ...s, _channelId: providerId })))
                allStreams = dedupeTorrentStreams(allStreams)
                if (onBatch) onBatch(allStreams)
              }
            } catch (e) {
              logWarn(`[Plurtasko] idProvider ${providerId} resolve failed:`, String(e?.message || e))
            }
          }
        })()

        await Promise.all([...channelPromises, megaplayPromise, idProvidersPromise])

        // Limpiar el marcador interno _channelId antes de devolver
        allStreams = visibleStreams(dedupeTorrentStreams(allStreams))
        allStreams = allStreams.map(s => {
          const { _channelId, ...rest } = s
          return rest
        })
        console.log(`[Plurtasko] Total resolved streams for "${name}": ${allStreams.length}`)
        // No cachear resultados vacíos: un fallo temporal (WARP no listo,
        // timeout, red lenta) no debe bloquear búsquedas posteriores 5 min.
        // Tampoco con caller abortado: el conjunto parcial (solo los canales
        // rápidos) se serviría luego como "completo".
        if (allStreams.length > 0 && !signal?.aborted) setCachedSearch(cacheKey, allStreams)
        return allStreams
      } catch (e) {
        logWarn(`[Plurtasko] getStreams failed for ${id} (${name})`, String(e?.message || e))
        return []
      }
    },

    async search({ query, type, signal, genres }) {
      query = canonicalSearchQuery(query)
      try {
        // Detectar anime/dorama por géneros.
        // Nota: search() no recibe originCountry (viene de la UI de búsqueda,
        // no de Details), así que solo podemos usar géneros aquí.
        const genreStr = Array.isArray(genres) ? genres.join(' ').toLowerCase() : ''
        const isAnime = type === CONTENT_TYPES.ANIME || isAnimeContent({ genres })
        // Dorama por tipo explícito o género: TMDB no tiene género "dorama",
        // pero la UI puede pasarlo como type o como género extra.
        const isDorama = type === CONTENT_TYPES.DORAMA || /dorama|korean|corean|japanese|japon|chinese|chin|asiatic|asian/.test(genreStr)

        let channelFilter
        if (isAnime) {
          // Buscar solo en canales de anime
          channelFilter = ch => ch.types.includes(CONTENT_TYPES.ANIME)
        } else if (isDorama) {
          // Dorama: buscar en series de canales no anime-céntricos
          channelFilter = ch =>
            (ch.types.includes(CONTENT_TYPES.SERIES) || ch.types.includes(CONTENT_TYPES.DORAMA)) && !isAnimeCentric(ch)
        } else if (type) {
          // Tipo específico: excluir solo canales anime-céntricos — un canal
          // mixto (movies+series+anime como lamovie) sí busca películas.
          channelFilter = ch =>
            ch.types.includes(type) && !isAnimeCentric(ch)
        } else {
          // Sin tipo ni géneros (búsqueda manual): incluir TODOS los canales.
          // Así al buscar "bleach" aparecen jkanime, animeav1, etc.
          // Los canales de anime devuelven [] si no encuentran el título.
          channelFilter = () => true
        }
        // Timeout por canal: una fuente lenta no debe retrasar al resto.
        // Cuando no hay type (búsqueda manual), pasamos undefined para que los
        // canales devuelvan tanto series como películas (importante para anime).
        // 20s para dar tiempo a fallbacks (WARP → proxies → jina) en sitios
        // bloqueados por Cloudflare.
        const results = await Promise.all(
          activeChannels().filter(channelFilter)
            .map(ch => {
              // Anime detectado por géneros llega desde TMDB como type='series':
              // pasar ese type crudo a jkanime/animeflvone devolvía 0 resultados.
              // Dorama al revés: un canal genérico de series no entiende 'dorama'.
              const channelType = isAnime && ch.types.includes(CONTENT_TYPES.ANIME)
                ? CONTENT_TYPES.ANIME
                : isDorama
                  ? (ch.types.includes(CONTENT_TYPES.SERIES) ? CONTENT_TYPES.SERIES : CONTENT_TYPES.DORAMA)
                  : (type || undefined)
              return withCancelTimeout(
                sig => ch.search({ query, type: channelType, signal: sig }),
                20000, signal,
                `channel search timeout`
              ).catch((e) => { noteChannelError(ch.id, e); return [] })
            })
        )
        return rankSearchResults(query, results.flat())
      } catch (e) {
        logWarn(`[Plurtasko] search failed for "${query}"`, String(e?.message || e))
        return []
      }
    },
  })
}
