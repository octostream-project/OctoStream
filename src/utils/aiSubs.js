// Orquestación de subtítulos IA (duck.ai). El menú nativo de subtítulos
// emite 'aiSubsRequested' con {imdbId, season, episode}; aquí se decide:
//
// 1) Si el addon OpenSubtitles/Stremio tiene el sub en español → aplicarlo
//    directo (es lo que el usuario quiere y no hace falta IA).
// 2) Si solo hay otra lengua (inglés preferido) → descargar, parsear y
//    traducir los textos con duck.ai chat manteniendo los tiempos exactos.
// 3) Si no hay nada → tap de audio headless (startAiAudio): chunks WAV de
//    20 s → dictado duck.ai → traducción → cues progresivos.
//
// La visualización corre por la vía del subtítulo externo (setExternalCues):
// la reproducción nunca se toca.

import { ExoPlayer } from '@octostream/exo-player'
import { isAndroidNative } from './platform.js'
import { httpGetJson, httpGetText } from './httpClient.js'
import { dictateWav, duckChat } from './duckAi.js'
import { getJsonSync, setJsonSync, getItemSync } from './storage.js'
import { parseStreamLang } from './streamMeta.js'

const OPENSUBS_STREMIO = 'https://opensubtitles-v3.strem.io'
const TRANSLATE_BATCH_CUES = 30 // cues por petición de chat (~1-2 s c/u)
const MAX_LINE = 42 // chars por línea al trocear texto dictado
const DICTATE_CHUNK_SEC = 45 // menos llamadas = menos riesgo de rate-limit
const DICTATE_RETRIES = 2 // reintentos extra ante 418/429 persistentes
const DICTATE_RETRY_DELAY_MS = 20000
const CACHE_KEY = 'octostream_ai_subs_cache'
const CACHE_MAX = 5 // medios con subs IA cacheados
const VISION_MAX_CALLS = 40 // tope de fotogramas OCR por sesión (rate-limit)
const VISION_MAX_ERRORS = 3 // errores seguidos → apagar el OCR de la sesión
const VISION_CUE_MS = 3500 // cuánto dura el cue de un fotograma detectado

let listenersReady = false
let active = null // { abort, cues:{times,texts}, queue:Promise, transcribing }
let playbackContext = null // última reproducción nativa: url/subtítulos del proveedor
let lastOsdAt = 0

// VideoPlayer/exoPlayer registran aquí los subtítulos que el proveedor ya
// resolvió (YouTube timedtext, pistas de plugins…). El evento nativo
// aiSubsRequested solo lleva imdb/url/posición; sin este contexto la IA no
// podía traducir las pistas de YouTube y siempre caía al tap de audio.
export function setAiSubsPlaybackContext(options = {}) {
  playbackContext = {
    url: String(options.url || ''),
    mode: String(options.mode || ''),
    mediaId: String(options.mediaId || ''),
    lang: String(options.lang || ''),
    title: String(options.title || ''),
    subtitles: Array.isArray(options.subtitles)
      ? options.subtitles.filter(s => s && s.url).map(s => ({ ...s }))
      : [],
  }
}

export function clearAiSubsPlaybackContext() {
  playbackContext = null
}

function osd(text) {
  const now = Date.now()
  if (now - lastOsdAt < 1200) return // los Toast se pisan entre sí
  lastOsdAt = now
  ExoPlayer.osdMessage({ text }).catch(() => {})
}
const osdNow = text => { lastOsdAt = Date.now(); ExoPlayer.osdMessage({ text }).catch(() => {}) }

const mmss = ms => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------- caché de subs IA: re-ver no repite ni una llamada ----------
// LRU pequeño en localStorage ({key → {times, texts, at}}). Una peli de 2 h
// con ~1500 cues ocupa ~300 KB; se podan las entradas más viejas.

function cacheRead(key) {
  try {
    const all = getJsonSync(CACHE_KEY) || {}
    return all[key] || null
  } catch { return null }
}

function cacheWrite(key, cues) {
  try {
    const all = getJsonSync(CACHE_KEY) || {}
    all[key] = { times: cues.times, texts: cues.texts, at: Date.now() }
    const keys = Object.keys(all).sort((a, b) => (all[a].at || 0) - (all[b].at || 0))
    while (keys.length > CACHE_MAX) delete all[keys.shift()]
    setJsonSync(CACHE_KEY, all)
  } catch { /* caché llena/corrupta: no es fatal */ }
}

function mediaKey(meta) {
  if (meta?.imdbId) {
    return `${meta.imdbId}:${meta.season || 0}:${meta.episode || 0}`
  }
  // YouTube/series entregan un id estable en el contexto JS aunque la URL
  // firmada de googlevideo/debrid rote en cada sesión.
  if (playbackContext?.mediaId) {
    return `${playbackContext.mediaId}:${meta?.season || 0}:${meta?.episode || 0}`
  }
  // Solo URIs estables: las URLs de torrent firmadas rotan entre sesiones.
  const u = String(meta?.url || '')
  return /^(content|file):\/\//.test(u) ? `file:${u}` : null
}

// ---------- parseo SRT / WebVTT / YouTube XML → {times:[[a,b]], texts:[]} ----------

function decodeXmlEntities(text) {
  return String(text || '').replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, ent) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
    if (named[ent.toLowerCase()]) return named[ent.toLowerCase()]
    if (ent[0] === '#') {
      const hex = ent[1]?.toLowerCase() === 'x'
      const n = parseInt(ent.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (Number.isFinite(n) && n >= 0 && n <= 0x10ffff) {
        try { return String.fromCodePoint(n) } catch { return all }
      }
    }
    return all
  })
}

function xmlAttrs(src) {
  const out = {}
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m
  while ((m = re.exec(src))) out[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '')
  return out
}

function xmlTextBody(xml) {
  return decodeXmlEntities(String(xml || '')
    .replace(/<br\b[^>]*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

// TTML admite 00:00:01.250, 1.25s y 1250ms; YouTube srv1 usa segundos
// pelados en start/dur y srv2/srv3 milisegundos pelados en t/d.
function xmlTimeMs(value, numericScale = 1) {
  const v = String(value || '').trim()
  if (!v) return null
  let m = v.match(/^(\d+(?:\.\d+)?)ms$/)
  if (m) return Math.round(parseFloat(m[1]))
  m = v.match(/^(\d+(?:\.\d+)?)s$/)
  if (m) return Math.round(parseFloat(m[1]) * 1000)
  m = v.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/)
  if (m) {
    return (+m[1] || 0) * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + (+(m[4] || '0').padEnd(3, '0'))
  }
  if (/^\d+(?:\.\d+)?$/.test(v)) return Math.round(parseFloat(v) * numericScale)
  return null
}

function pushCue(out, start, end, text) {
  const body = xmlTextBody(text)
  if (start == null || end == null || end <= start || !body) return
  out.times.push([start, end])
  out.texts.push(body)
}

// Formatos XML/JSON habituales de YouTube timedtext: srv1 (<text start/dur>,
// segundos), srv2 (<text t/d>, ms), srv3 (<p t/d>, ms), TTML (<p begin/end>)
// y json3. El reproductor ya soporta TTML; esta ruta es para traducir esas
// pistas sin depender del tap de audio.
function parseStructuredSubtitleText(clean) {
  const out = { times: [], texts: [] }
  const trimmed = clean.trim()
  if (!trimmed) return out

  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed)
      for (const ev of json?.events || []) {
        const start = Number(ev?.tStartMs)
        const dur = Number(ev?.dDurationMs)
        const text = (ev?.segs || []).map(s => s?.utf8 || '').join('')
        if (Number.isFinite(start) && Number.isFinite(dur)) pushCue(out, start, start + dur, text)
      }
    } catch { /* no era json3 */ }
  }

  for (const m of clean.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text\s*>/gi)) {
    const a = xmlAttrs(m[1])
    const start = a.start != null ? xmlTimeMs(a.start, 1000) : xmlTimeMs(a.t, 1)
    const dur = a.dur != null ? xmlTimeMs(a.dur, 1000) : xmlTimeMs(a.d, 1)
    if (start != null && dur != null) pushCue(out, start, start + dur, m[2])
  }

  for (const m of clean.matchAll(/<(?:[\w.-]+:)?p\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?p\s*>/gi)) {
    const a = xmlAttrs(m[1])
    let start = a.begin != null ? xmlTimeMs(a.begin, 1) : xmlTimeMs(a.t, 1)
    let end = a.end != null ? xmlTimeMs(a.end, 1) : null
    const dur = a.dur != null ? xmlTimeMs(a.dur, 1) : xmlTimeMs(a.d, 1)
    if (end == null && start != null && dur != null) end = start + dur
    if (start != null && end != null) pushCue(out, start, end, m[2])
  }

  // Dedupe de copias de sombra/karaoke y orden temporal.
  const seen = new Set()
  const order = out.times.map((_, i) => i)
    .filter(i => {
      const key = `${out.times[i][0]}|${out.times[i][1]}|${out.texts[i]}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => out.times[a][0] - out.times[b][0])
  return { times: order.map(i => out.times[i]), texts: order.map(i => out.texts[i]) }
}

function subTimeToMs(t) {
  // HH:MM:SS.mmm (SRT/VTT) o MM:SS.mmm (VTT corto).
  const m = t.trim().match(/(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/)
  if (!m) return null
  return (+m[1] || 0) * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + (+m[4].padEnd(3, '0'))
}

export function parseSubtitleText(text) {
  const times = []
  const texts = []
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (const block of clean.split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trimEnd()).filter(l => l !== '')
    const timeIdx = lines.findIndex(l => l.includes('-->'))
    if (timeIdx === -1) continue
    const [a, b] = lines[timeIdx].split('-->').map(s => s.trim().split(/\s+/)[0])
    const start = subTimeToMs(a); const end = subTimeToMs(b)
    if (start == null || end == null || end <= start) continue
    const body = lines.slice(timeIdx + 1)
      .map(l => l.replace(/<[^>]+>/g, '').replace(/\{[^}]+\}/g, ''))
      .join('\n').trim()
    if (!body) continue
    times.push([start, end])
    texts.push(body)
  }
  if (times.length) return { times, texts }
  // YouTube no sirve SRT/VTT en muchas pistas: fmt=ttml/srv1/srv2/srv3 o
  // json3. Sin este fallback la vía IA ignoraba los subtítulos nativos del
  // vídeo y caía siempre a la transcripción lenta/frágil del audio.
  return parseStructuredSubtitleText(clean)
}

// ---------- traducción con duck.ai chat ----------

const TRANSLATE_PROMPT = arr =>
  'Eres un traductor de subtítulos para una app de TV. Traduce cada elemento del ' +
  'array JSON al español castellano manteniendo EXACTAMENTE el mismo número de ' +
  'elementos, el mismo orden y los saltos de línea internos (\\n). No añadas ' +
  'comentarios, numeración ni formato markdown. Responde SOLO con el array JSON traducido.\n' +
  JSON.stringify(arr)

// Fallbacks de traducción sin duck.ai (en orden de privacidad):
// 1) Lingva — frontend privado de Google Translate (sin tracking). Varias
//    instancias públicas porque se caen a menudo: cuando Google las bloquea
//    devuelven 200 con el texto SIN traducir → se detecta comparando con la
//    entrada si el idioma detectado no era ya español.
// 2) Google gtx (el endpoint de la web de Google) como última red.
const LINGVA_MIRRORS = [
  'https://lingva.ml',
  'https://translate.plausibility.cloud',
  'https://lingva.lunar.icu',
]

// El texto viaja en el PATH de la URL — las instancias Lingva cortan ~4KB
// (414 URI Too Long) y 30 cues de subtítulos lo superan fácil. Trocear por
// presupuesto de caracteres y concatenar los resultados.
const LINGVA_CHAR_BUDGET = 1400

async function lingvaChunk(lines, signal) {
  const numbered = lines.map((l, i) => `${i + 1}. ${l}`).join('\n')
  let lastErr = null
  for (const base of LINGVA_MIRRORS) {
    try {
      const data = await httpGetJson(
        `${base}/api/v1/auto/es/${encodeURIComponent(numbered)}`, {}, signal)
      const merged = String(data?.translation || '').trim()
      if (!merged) continue
      // Eco roto de Lingva: fuente detectada no-es pero salida == entrada.
      if (data?.info?.detectedSource && data.info.detectedSource !== 'es' &&
          normVision(merged.replace(/^\s*\d+[.)]\s*/gm, '')) === normVision(lines.join('\n'))) {
        continue
      }
      const out = merged.split('\n').map(l => l.replace(/^\s*\d+[.)]\s*/, '').trim())
      return out.length === lines.length ? out : [merged]
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      lastErr = e
    }
  }
  throw lastErr || new Error('Lingva sin instancia')
}

async function lingvaTranslateLines(lines, signal) {
  // Un cue largo en solitario puede reventar el presupuesto igualmente —
  // entonces no hay troceo posible y se deja pasar el 414 al caller.
  if (lines.join('\n').length <= LINGVA_CHAR_BUDGET) return lingvaChunk(lines, signal)
  const out = []
  let batch = []
  let size = 0
  const flush = async () => {
    if (!batch.length) return
    const r = await lingvaChunk(batch, signal)
    if (r.length === batch.length) { out.push(...r); batch = []; size = 0; return }
    // Chunk desalineado ([merged] con 1 solo elemento): pintar la fusión en
    // la primera línea y dejar el resto en el original — empujar r tal cual
    // desplazaba los textos de los SIGUIENTES chunks a cues equivocados.
    out.push(r[0] ?? batch[0], ...batch.slice(1))
    batch = []; size = 0
  }
  for (const line of lines) {
    const n = line.length + 4 // "N. " + \n
    if (batch.length && size + n > LINGVA_CHAR_BUDGET) await flush()
    batch.push(line); size += n
  }
  await flush()
  return out
}

async function gtxTranslateLines(lines, signal) {
  const numbered = lines.map((l, i) => `${i + 1}. ${l}`).join('\n')
  const url = 'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&sl=auto&tl=es&dt=t&q=${encodeURIComponent(numbered)}`
  const data = await httpGetJson(url, {}, signal)
  const merged = (data?.[0] || []).map(seg => seg?.[0] || '').join('')
  if (!merged.trim()) throw new Error('gtx vacío')
  const out = merged.split('\n')
    .map(l => l.replace(/^\s*\d+[.)]\s*/, '').trim())
  // Solo si cuadran los números; si Google fusionó líneas se devuelve todo
  // junto mejor que descuadrar los tiempos.
  return out.length === lines.length ? out : [merged.trim()]
}

async function fallbackTranslate(lines, signal) {
  try {
    return await lingvaTranslateLines(lines, signal)
  } catch (e) {
    if (e?.name === 'AbortError') throw e
  }
  try {
    return await gtxTranslateLines(lines, signal)
  } catch {
    return lines // mejor original que nada
  }
}

const sameText = (a, b) => normVision(a.join('\n')) === normVision(b.join('\n'))

async function translateLines(lines, signal) {
  if (!lines.length) return lines
  try {
    const raw = await duckChat([{ role: 'user', content: TRANSLATE_PROMPT(lines) }], { signal })
    // El modelo debe devolver un array JSON; si devuelve texto suelto, se
    // intenta recortar al primer '[' … último ']'.
    let parsed = null
    const body = raw.trim()
    const i = body.indexOf('['); const j = body.lastIndexOf(']')
    if (i !== -1 && j > i) {
      try { parsed = JSON.parse(body.slice(i, j + 1)) } catch { parsed = null }
    }
    if (Array.isArray(parsed) && parsed.length === lines.length) {
      const out = parsed.map(v => String(v ?? ''))
      // Eco del modelo (devuelve la entrada sin traducir): probar fallbacks
      // antes de aceptar inglés como resultado.
      return sameText(out, lines) ? await fallbackTranslate(lines, signal) : out
    }
    // Mismo número de líneas no vacías → usar tal cual.
    const alt = body.split('\n').filter(l => l.trim() !== '')
    if (alt.length === lines.length) {
      return sameText(alt, lines) ? await fallbackTranslate(lines, signal) : alt.map(l => l.trim())
    }
    return await fallbackTranslate(lines, signal)
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    // duck.ai saturado/cortado → Lingva (privado) → Google gtx → original.
    return await fallbackTranslate(lines, signal)
  }
}

async function translateCues(cues, signal, onProgress) {
  const out = new Array(cues.texts.length)
  let done = 0
  for (let i = 0; i < cues.texts.length; i += TRANSLATE_BATCH_CUES) {
    const batch = cues.texts.slice(i, i + TRANSLATE_BATCH_CUES)
    const tr = await translateLines(batch, signal)
    for (let k = 0; k < tr.length; k++) out[i + k] = tr[k]
    done += batch.length
    onProgress?.(done, cues.texts.length, out)
  }
  // Si un batch devolvió menos textos que cues quedan huecos undefined —
  // caer al original en vez de pasar undefined a setExternalCues/caché.
  return out.map((t, i) => t ?? cues.texts[i])
}

// ---------- vía 1/2: subtítulo existente (OpenSubtitles/Stremio) ----------

function langRank(lang) {
  if (lang === 'spa' || lang === 'esp' || lang === 'cas') return 0
  if (lang === 'eng') return 1
  return 2
}

function isSpanishLang(lang) {
  const l = String(lang || '').toLowerCase().replace('_', '-')
  return l === 'es' || l.startsWith('es-') || l === 'spa' || l === 'esp' || l === 'cas' || l === 'cast'
}

function isEnglishLang(lang) {
  const l = String(lang || '').toLowerCase().replace('_', '-')
  return l === 'en' || l.startsWith('en-') || l === 'eng'
}

// Aplica una pista ya existente: si viene en español se pinta directa; si no,
// se pinta el original al instante y se sustituye por lotes traducidos.
async function applyCuesTranslated(cues, lang, signal) {
  if (isSpanishLang(lang)) {
    await ExoPlayer.setExternalCues(cues)
    if (active) active.cues = cues
    osdNow('Subtítulos en español aplicados')
    return true
  }

  osdNow(`Subs IA: traduciendo ${cues.texts.length} líneas (${String(lang || 'auto').toUpperCase()}→ES)…`)
  // Aplicación progresiva: se pinta el original al instante y cada lote
  // traducido lo sustituye en pantalla — antes esperaba a las ~50 llamadas
  // del final y parecía que nunca llegaban los subtítulos.
  await ExoPlayer.setExternalCues(cues)
  const translated = await translateCues(cues, signal, async (done, total, out) => {
    if (done % (TRANSLATE_BATCH_CUES * 4) === 0 || done === total) {
      // Sin aviso de progreso por lote: en una película larga el OSD iba
      // apareciendo cada pocos segundos (123/700, 246/700…) y tapaba la
      // reproducción. Basta el aviso inicial y el de traducción completada.
      if (signal?.aborted) return
      const mixed = cues.texts.map((orig, i) => out[i] ?? orig)
      try {
        await ExoPlayer.setExternalCues({ times: cues.times, texts: mixed })
      } catch { /* el siguiente lote lo reintenta */ }
    }
  })
  await ExoPlayer.setExternalCues({ times: cues.times, texts: translated })
  if (active) active.cues = { times: cues.times, texts: translated }
  osdNow('Subtítulos IA en español aplicados')
  return true
}

// timedtext de YouTube puede convertirse a VTT cambiando fmt; sirve como
// segundo intento cuando la pista TTML/srv3 original tiene una variante que
// el parser local no entiende.
function youtubeTimedtextVariant(url, params) {
  try {
    const u = new URL(url)
    if (!/(^|\.)youtube(-nocookie)?\.com$/i.test(u.hostname) || !u.pathname.includes('/api/timedtext')) return null
    // Manipular la query en crudo: URLSearchParams re-codifica todos los
    // parámetros y puede invalidar URLs timedtext firmadas.
    let out = String(url)
    for (const [k, v] of Object.entries(params)) {
      const encoded = encodeURIComponent(v)
      const re = new RegExp(`([?&]${k}=)[^&]*`, 'i')
      if (re.test(out)) out = out.replace(re, `$1${encoded}`)
      else out += `${out.includes('?') ? '&' : '?'}${k}=${encoded}`
    }
    return out
  } catch { return null }
}

function youtubeVttVariant(url) {
  return youtubeTimedtextVariant(url, { fmt: 'vtt' })
}

function youtubeSpanishVariant(url) {
  return youtubeTimedtextVariant(url, { tlang: 'es' })
}

async function fetchSubtitleCues(sub, signal, bypassVpn = false) {
  const first = await httpGetText(sub.url, {}, signal, bypassVpn)
  let cues = parseSubtitleText(first)
  if (cues.times.length) return cues
  const vttUrl = youtubeVttVariant(sub.url)
  if (vttUrl && vttUrl !== sub.url) {
    const text = await httpGetText(vttUrl, {}, signal, bypassVpn)
    cues = parseSubtitleText(text)
  }
  return cues
}

function providerTrackLang(sub) {
  return sub?.lang || sub?.language || ''
}

function providerTrackRank(sub) {
  const auto = sub?.autoGenerated === true ? 1 : 0
  const lang = providerTrackLang(sub)
  if (isSpanishLang(lang)) return auto
  if (isEnglishLang(lang)) return 2 + auto
  return 4 + auto
}

// Pistas que el proveedor ya entregó con el stream. En YouTube son la vía
// correcta para "Subtítulos IA": el audio no hace falta transcribirlo si el
// propio vídeo tiene CC/autogenerados traducibles.
async function tryProvidedSubtitles(subtitles, signal) {
  const candidates = (Array.isArray(subtitles) ? subtitles : [])
    .filter(s => s?.url && /^https?:\/\//i.test(s.url))
    .sort((a, b) => providerTrackRank(a) - providerTrackRank(b))
  for (const chosen of candidates) {
    try {
      const chosenLang = providerTrackLang(chosen)
      osdNow(`Subs IA: descargando ${chosen.label || chosen.name || 'subtítulo'}…`)
      // YouTube resuelve/reproduce googlevideo por la IP física en Android;
      // las timedtext acompañan esa misma sesión. Sacarlas por WARP podía
      // invalidar la firma exactamente igual que el vídeo.
      const sameEgress = playbackContext?.mode === 'youtube'
      const cues = await fetchSubtitleCues(chosen, signal, sameEgress)
      if (!cues.times.length) continue

      // YouTube timedtext admite auto-traducción con tlang=es. Es la vía más
      // rápida y no depende del anti-bot de duck.ai; si el servidor la
      // ignora y devuelve el mismo texto, se usa la traducción propia abajo.
      const esUrl = !isSpanishLang(chosenLang) ? youtubeSpanishVariant(chosen.url) : null
      if (esUrl) {
        try {
          const esCues = await fetchSubtitleCues({ ...chosen, url: esUrl }, signal, sameEgress)
          const sample = arr => arr.slice(0, 12).join('\n')
          if (esCues.times.length &&
              normVision(sample(esCues.texts)) !== normVision(sample(cues.texts))) {
            return await applyCuesTranslated(esCues, 'es', signal)
          }
        } catch (e) {
          if (e?.name === 'AbortError') throw e
        }
      }
      return await applyCuesTranslated(cues, chosenLang, signal)
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      console.warn('[aiSubs] pista proveedor:', e?.message || e)
    }
  }
  return false
}

async function tryExistingSubtitle(meta, signal) {
  const isSeries = meta.season > 0 && meta.episode > 0
  const id = isSeries ? `${meta.imdbId}:${meta.season}:${meta.episode}` : meta.imdbId
  const data = await httpGetJson(
    `${OPENSUBS_STREMIO}/subtitles/${isSeries ? 'series' : 'movie'}/${id}.json`, {}, signal)
  const subs = (data.subtitles || [])
    .filter(s => s?.url)
    .sort((a, b) => langRank(a.lang) - langRank(b.lang))
  if (!subs.length) return false

  const chosen = subs[0]
  osdNow('Subs IA: descargando subtítulo…')
  const text = await httpGetText(chosen.url, {}, signal)
  const cues = parseSubtitleText(text)
  if (!cues.times.length) return false

  return applyCuesTranslated(cues, chosen.lang || '', signal)
}

// ---------- vía 3: transcribir el audio (tap nativo + dictado) ----------

function splitToLines(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean)
  const lines = []
  let cur = ''
  for (const w of words) {
    if (cur && (cur.length + w.length + 1) > MAX_LINE) { lines.push(cur); cur = w }
    else cur = cur ? `${cur} ${w}` : w
  }
  if (cur) lines.push(cur)
  return lines.length ? lines : [String(text)]
}

// Reparte el texto de un chunk de audio entre sus sub-cues: una frase por
// cue con ventana proporcional a su longitud dentro del bloque de 20 s.
export function chunkToCues(text, startMs, endMs) {
  const sentences = String(text)
    .replace(/\s+/g, ' ').trim()
    .match(/[^.!?…]+[.!?…]*\s*/g) || [text]
  const total = sentences.join('').length || 1
  const span = endMs - startMs
  const cues = []
  let acc = 0
  for (const s of sentences) {
    const a = startMs + Math.round(span * (acc / total))
    acc += s.length
    const b = startMs + Math.round(span * (acc / total))
    const body = splitToLines(s.trim()).slice(0, 2).join('\n')
    if (body && b > a) cues.push({ t: [a, b], x: body })
  }
  return cues
}

// s: la sesión dueña del chunk — un await intermedio puede haber reemplazado
// `active` por otra sesión; inyectar cues del medio viejo en el nuevo era el
// bug. Todo lo que toca cues/abort/key va por `s`, con guarda `active === s`.
async function processChunk(s, ev) {
  let src = ''
  for (let attempt = 0; attempt <= DICTATE_RETRIES && active === s; attempt++) {
    try {
      src = await dictateWav(ev.wav, s.abort?.signal)
      break
    } catch (e) {
      if (e?.name === 'AbortError' || attempt === DICTATE_RETRIES) throw e
      osdNow(`Subs IA: duck.ai saturado, reintento en ${DICTATE_RETRY_DELAY_MS / 1000}s…`)
      await sleep(DICTATE_RETRY_DELAY_MS)
    }
  }
  if (!src || active !== s) return
  s.dictateErrors = 0
  // Traducir por la misma cadena que los subs existentes: duck.ai →
  // Lingva → gtx → original. Antes iba solo por duckChat y cualquier
  // fallo dejaba el texto en inglés.
  let final = src
  try {
    const [tr] = await translateLines([src], s.abort?.signal)
    if (tr && tr.trim()) final = tr
  } catch { /* sin traducción: mostrar el texto original */ }
  if (active !== s) return
  for (const c of chunkToCues(final, ev.startMs, ev.endMs)) {
    s.cues.times.push(c.t)
    s.cues.texts.push(c.x)
  }
  // Reordenar por inicio (los seeks pueden reabrir tramos) y empujar todo.
  const order = s.cues.times.map((_, i) => i)
    .sort((a, b) => s.cues.times[a][0] - s.cues.times[b][0])
  s.cues.times = order.map(i => s.cues.times[i])
  s.cues.texts = order.map(i => s.cues.texts[i])
  await ExoPlayer.setExternalCues(s.cues)
  // Guardado incremental: si duck.ai corta a media película, lo transcrito
  // queda en caché para la próxima sesión. `% 8` sobre el total fallaba
  // cuando un chunk añadía varios cues de golpe (se saltaba el múltiplo);
  // contador incremental fiable.
  if (s.key && s.cues.times.length - (s._lastCacheAt || 0) >= 8) {
    s._lastCacheAt = s.cues.times.length
    cacheWrite(s.key, s.cues)
  }
  const last = s.cues.times[s.cues.times.length - 1]
  if (last) osd(`Subs IA: cubierto hasta ${mmss(last[1])}`)
}

function onAudioChunk(ev) {
  const s = active
  if (!s?.transcribing) return
  // Cola serial: peticiones de dictado de una en una (el anti-bot castiga el
  // paralelismo y el orden del material importa). La guarda `active === s`
  // descarta chunks que lleguen cuando ya hay otra sesión en marcha.
  s.queue = s.queue
    .then(() => (active === s ? processChunk(s, ev) : null))
    .catch(e => {
      console.warn('[aiSubs] chunk error:', e?.message || e)
      // AbortError con la sesión viva: poner active=null sin parar el tap
      // nativo dejaba startAiAudio capturando audio a nadie (batería/mic
      // encendidos tras el aborto).
      if (e?.name === 'AbortError' && active === s) {
        active = null
        ExoPlayer.stopAiAudio().catch(() => {})
        return
      }
      if (active !== s) return
      s.dictateErrors = (s.dictateErrors || 0) + 1
      const msg = String(e?.message || 'error')
      // Un fallo de dictado ya ha pasado los reintentos internos. Antes el
      // catch solo lo logueaba: el tap seguía consumiendo CPU/red y el
      // usuario esperaba subtítulos que no iban a llegar nunca.
      const fatal = /WARP_NOT_CONNECTED|Dictation HTTP|challenge duck\.ai/i.test(msg) || s.dictateErrors >= 2
      if (fatal) {
        osdNow(`Subs IA: dictado no disponible (${msg.slice(0, 42)})`)
        disposeAiSubs()
      }
    })
}

// ---------- OCR de texto en pantalla (ML Kit on-device) ----------
// El tap emite 'aiVideoFrame' con el TEXTO ya leído por ML Kit cuando el
// fotograma cambió. Aquí solo se traduce (duck.ai → Google gtx de
// respaldo). Latest-wins: si la cola va detrás se guarda solo el último
// frame pendiente — el anti-bot castiga el paralelismo.

const normVision = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim()

async function processFrame(s, ev) {
  const v = s.vision
  const raw = String(ev?.text || '').trim()
  if (!raw) return
  const norm = normVision(raw)
  if (norm === v.lastText) return // mismo rótulo que el frame previo
  v.lastText = norm
  v.calls++
  // El OCR ya vino hecho del nativo (ML Kit on-device): solo se traduce el
  // texto leído — llamada de texto barata, sin gastar cupo de imágenes.
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 4)
  const tr = await translateLines(lines, s.abort?.signal)
  if (active !== s) return
  const text = tr.map(l => String(l).trim()).filter(Boolean).join('\n') || raw
  const a = Math.max(0, ev.ts - 1500)
  s.cues.times.push([a, ev.ts + VISION_CUE_MS])
  s.cues.texts.push(text)
  const order = s.cues.times.map((_, i) => i)
    .sort((x, y) => s.cues.times[x][0] - s.cues.times[y][0])
  s.cues.times = order.map(i => s.cues.times[i])
  s.cues.texts = order.map(i => s.cues.texts[i])
  await ExoPlayer.setExternalCues(s.cues)
}

function onVideoFrame(ev) {
  const s = active
  if (!s?.transcribing || !s.vision || s.vision.dead) return
  const v = s.vision
  if (v.calls >= VISION_MAX_CALLS) {
    v.dead = true
    osd('Subs IA: OCR pausado (máx. de fotogramas)')
    return
  }
  v.pending = ev // latest-wins: solo importa el fotograma más reciente
  if (v.busy) return
  v.busy = true
  s.queue = s.queue
    .then(async () => {
      while (active === s && !v.dead && v.pending) {
        const frame = v.pending
        v.pending = null
        try {
          await processFrame(s, frame)
        } catch (e) {
          v.errors++
          if (e?.name === 'AbortError') throw e
          if (v.errors >= VISION_MAX_ERRORS) {
            v.dead = true
            osd('Subs IA: OCR de texto en pantalla detenido (límite)')
          }
        }
      }
    })
    .catch(e => {
      console.warn('[aiSubs] frame error:', e?.message || e)
      if (e?.name === 'AbortError') {
        active = null
        ExoPlayer.stopAiAudio().catch(() => {})
      }
    })
    .finally(() => {
      if (active?.vision === v) v.busy = false
    })
}

// ---------- entry points ----------

async function onRequest(meta) {
  if (active) {
    osdNow('Subs IA ya está en marcha')
    return
  }
  const key = mediaKey(meta)
  if (key) {
    const cached = cacheRead(key)
    if (cached?.times?.length) {
      await ExoPlayer.setExternalCues({ times: cached.times, texts: cached.texts })
      osdNow('Subtítulos IA (caché) aplicados')
      return
    }
  }
  active = {
    abort: new AbortController(),
    key,
    cues: { times: [], texts: [] },
    queue: Promise.resolve(),
    transcribing: false,
    vision: { calls: 0, errors: 0, dead: false, busy: false, pending: null, lastText: '' },
  }
  try {
    if (meta?.imdbId) {
      osdNow('Subs IA: buscando subtítulo…')
      // La sesión muere al terminar la traducción: los cues ya quedaron
      // aplicados al overlay y no hay nada más que procesar.
      if (await tryExistingSubtitle(meta, active.abort.signal)) {
        if (key && active?.cues?.times?.length) cacheWrite(key, active.cues)
        active = null
        return
      }
    }
    // YouTube y algunos plugins ya entregan pistas CC/autogeneradas con el
    // stream. Traducir esas pistas es rápido y exacto; antes se ignoraban
    // porque el evento nativo no las transporta y la IA caía al tap de
    // audio (lento, y en YouTube/DASH propenso a fallar al decodificar el
    // vídeo dos veces para el OCR).
    if (playbackContext?.subtitles?.length) {
      if (await tryProvidedSubtitles(playbackContext.subtitles, active.abort.signal)) {
        if (key && active?.cues?.times?.length) cacheWrite(key, active.cues)
        active = null
        return
      }
    }
    active.transcribing = true
    // En YouTube el stream casi siempre es DASH adaptativo y el vídeo ya
    // está siendo decodificado por el player principal. Activar OCR creaba
    // un segundo decoder pesado solo para leer rótulos: en TV boxes eso
    // agota codecs HW o duplica el ancho de banda y la transcripción nunca
    // llega. Priorizar los subtítulos hablados; el OCR queda para fuentes
    // progresivas/HLS donde el coste es asumible y se reintenta sin vídeo.
    const captureVideo = playbackContext?.mode !== 'youtube'
    osdNow(captureVideo ? 'Subs IA: transcribiendo audio + OCR…' : 'Subs IA: transcribiendo audio…')
    // video: el tap también captura fotogramas para leer carteles/rótulos
    // quemados en la imagen (mensajes de móvil, titulares…).
    await ExoPlayer.startAiAudio({ chunkSec: DICTATE_CHUNK_SEC, video: captureVideo })
  } catch (e) {
    console.warn('[aiSubs]', e?.message || e)
    osdNow(`Subs IA: ${String(e?.message || 'error').slice(0, 60)}`)
    disposeAiSubs()
    return
  }
  // El flujo de dictado sigue por eventos 'aiAudioChunk'; 'active' permanece.
}

function onAudioError(ev) {
  if (!active) return
  const msg = String(ev?.message || 'error').slice(0, 40)
  // Error transitorio del tap (túnel saturado, codec ocupado): un reintento
  // desde la posición actual del vídeo suele recuperarlo.
  if (active.transcribing && !active.retried) {
    active.retried = true
    osdNow('Subs IA: reintentando solo con audio…')
    active.queue = active.queue.then(async () => {
      if (!active?.transcribing) return
      try {
        // El primer intento captura vídeo para OCR. En YouTube/DASH eso
        // crea un segundo decoder de vídeo junto al principal y muchos TV
        // boxes quedan sin instancias hardware → el tap entero moría y no
        // salía ni la transcripción de audio. La recuperación sacrifica el
        // OCR, no los subtítulos hablados.
        await ExoPlayer.startAiAudio({ chunkSec: DICTATE_CHUNK_SEC, video: false })
      } catch {
        osdNow(`Subs IA: audio no accesible (${msg})`)
        disposeAiSubs()
      }
    })
    return
  }
  osdNow(`Subs IA: audio no accesible (${msg})`)
  disposeAiSubs()
}

function onAudioDone() {
  if (!active?.transcribing) return
  const s = active
  s.transcribing = false
  s.queue.finally(() => {
    if (active === s) {
      if (s.cues.times.length) {
        if (s.key) cacheWrite(s.key, s.cues)
        osdNow('Subs IA: transcripción completa')
      }
      active = null // permite volver a pedirla sin cerrar el player
    }
  })
}

// Auto-carga de subtítulos en español al reproducir: si el audio detectado
// del stream NO es español (ESP/LAT/DUAL/MULTI — SUB/VOSE ya llevan subs),
// se lanza el mismo pipeline del botón "Subs IA" sin intervención:
// OpenSubtitles → traducción → transcripción de audio como última vía.
// Idioma desconocido (sin dato) no dispara nada — podría ser cualquier cosa.
const SPANISH_AUDIO = new Set(['ESP', 'LAT', 'DUAL', 'MULTI', 'SUB', 'VOSE', 'ESPSUB', 'CAST'])
let lastAutoKey = '' // los reintentos de playStream no re-disparan

export function maybeAutoSubs(options = {}) {
  if (!isAndroidNative()) return
  // Ajuste del usuario (Ajustes → Subtítulos): apagado = nada automático.
  try { if (getItemSync('octostream_autosubs') === 'false') return } catch { /* storage inaccesible */ }
  if (options.mode === 'live') return
  const lang = parseStreamLang({ lang: options.lang }) || String(options.lang || '').trim().toUpperCase()
  if (!lang || SPANISH_AUDIO.has(lang)) return
  const key = `${options.imdbId || ''}|${options.url || ''}`
  if (key === lastAutoKey) return
  lastAutoKey = key
  onRequest({
    imdbId: options.imdbId || '',
    season: options.season || 0,
    episode: options.episode || 0,
    url: options.url || '',
  }).catch(e => console.warn('[aiSubs] auto:', e?.message || e))
}

/** Desactiva sesión y listeners lógicos; se llama al cerrar el player. */
export function disposeAiSubs() {
  lastAutoKey = ''
  if (active) {
    try { active.abort.abort() } catch { /* el AbortController ya fue usado */ }
    if (active.key && active.cues.times.length) cacheWrite(active.key, active.cues)
    active = null
    ExoPlayer.stopAiAudio().catch(() => {})
  }
}

/** Registra los listeners nativos una vez (llamar al arrancar la app). */
export function initAiSubs() {
  if (listenersReady || !isAndroidNative()) return
  listenersReady = true
  ExoPlayer.addListener('aiSubsRequested', ev => {
    onRequest(ev).catch(e => {
      console.warn('[aiSubs] request:', e?.message || e)
      disposeAiSubs()
    })
  })
  ExoPlayer.addListener('aiAudioChunk', onAudioChunk)
  ExoPlayer.addListener('aiVideoFrame', onVideoFrame)
  ExoPlayer.addListener('aiAudioDone', onAudioDone)
  ExoPlayer.addListener('aiAudioError', onAudioError)
}
