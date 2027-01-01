// Shared scraping utilities for Plurtasko channels.
// Lightweight regex helpers for scraping.

import { detectLangFromText } from './meta.js'

// Find first regex match in text. Returns '' if not found.
// Accepts a raw string or a previous match array (uses capture group 1).
// The 's' flag lets .?* span newlines — all channel patterns are non-greedy.
// Filtro de ruido para búsquedas con matching OR por palabra en origen
// (estrenoscinesaa, poseidonhd2, cinehdplus…): una query multi-palabra
// devuelve todo lo que comparte UNA palabra. Se queda lo que comparte al
// menos la mitad de las palabras significativas (≥3 letras) de la query o
// la contiene/está contenido.
export function normTitleLoose(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/^(the|el|la|los|las|un|una|unos|unas|a|an)\s+/i, '')
    .replace(/\bsimsons\b/g, 'simpson')
    .replace(/\bsimpsons\b/g, 'simpson')
    .replace(/[-\u2010-\u2015]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
}

// ¿Los tokens de `needle` aparecen como palabras completas y contiguas
// dentro de los tokens de `hay`? El includes() de substring casaba dentro
// de palabras ("alien" con "vALIENte") — el matching es por token entero.
function tokensContain(hayTokens, needleTokens) {
  if (!needleTokens.length || needleTokens.length > hayTokens.length) return false
  outer: for (let i = 0; i + needleTokens.length <= hayTokens.length; i++) {
    for (let j = 0; j < needleTokens.length; j++) {
      if (hayTokens[i + j] !== needleTokens[j]) continue outer
    }
    return true
  }
  return false
}

// La secuencia de varios tokens de la query existe en el título aunque el
// sitio use otra puntuación/espaciado: "spider man" ↔ "spiderman".
export function tokensContainJoined(hayTokens, needleTokens) {
  if (needleTokens.length < 2) return false
  const needle = needleTokens.join('')
  for (let i = 0; i < hayTokens.length; i++) {
    let acc = ''
    for (let j = i; j < hayTokens.length; j++) {
      acc += hayTokens[j]
      if (acc === needle) return true
      if (acc.length >= needle.length) break
    }
  }
  return false
}

// Palabras estructurales/de idioma que no identifican contenido. Contarlas
// como coincidencia admitía ruido con una palabra real + "season"/"movie".
const LOOSE_GENERIC_TOKEN = /^(?:\d+|x|de|del|el|la|los|las|y|e|o|u|en|con|por|para|a|the|of|and|in|on|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i

function meaningfulLooseTokens(tokens) {
  return tokens.filter(w => w.length >= 2 && !LOOSE_GENERIC_TOKEN.test(w))
}

// Primer token que realmente encabeza el título. Las iniciales cortas ("O. J.")
// no son evidencia suficiente para puntuar, pero SÍ ocupan la cabecera: sin
// contarlas, "O. J. Simpson" parecía empezar por "Simpson". Se saltan
// conectores/etiquetas estructurales y años/calidades iniciales, pero no los
// dígitos identificativos ("24").
const LOOSE_HEAD_SKIP_TOKEN = /^(?:x|de|del|el|la|los|las|y|e|o|u|en|con|por|para|a|the|of|and|in|on|season|part|parte|temporada|serie|series|episodes?|capitulos?|ova|ona|specials?|special|final|last|cour|movie|pelicula|version|sub|dub|latino|castellano|espanol|english)$/i
export function headTokenLoose(tokens) {
  return (tokens || []).find(w =>
    !LOOSE_HEAD_SKIP_TOKEN.test(w) &&
    !/^(?:19\d{2}|20\d{2}|480p?|720p?|1080p?|2160p?)$/i.test(w)
  ) || ''
}

// ¿Queda contenido real después del token de cabecera? Para títulos puramente
// numéricos ("24") las palabras extra convierten el resultado en otro contenido
// ("24: Legacy"), mientras que dígitos/etiquetas estructurales son la ficha de
// temporada esperada ("24 - 3ª Temporada").
export function hasExtraContentAfterHead(tokens, head) {
  const list = tokens || []
  const start = list.indexOf(head)
  if (start === -1) return false
  return list.slice(start + 1).some(w =>
    !LOOSE_HEAD_SKIP_TOKEN.test(w) &&
    !/^\d+$/.test(w) &&
    !/^(?:19\d{2}|20\d{2}|480p?|720p?|1080p?|2160p?)$/i.test(w)
  )
}

// ¿Los primeros tokens de `tokens`, concatenados, forman exactamente
// `joined`? Cubre variaciones de escritura de franquicias compuestas:
// "spider man" ↔ "Spider-Man" ↔ "spiderman" sin abrir substring matching.
export function leadingTokensJoinTo(tokens, joined) {
  if (!joined) return false
  let acc = ''
  for (const token of tokens || []) {
    acc += token
    if (acc === joined) return true
    if (acc.length >= joined.length) return false
  }
  return false
}

// Como leadingTokensJoinTo, pero buscando el compuesto en cualquier posición
// y exigiendo que lo formen al menos dos tokens. Así "spiderman" casa con
// "Amazing Spider Man" sin convertir una sola palabra tipo "Simpson" en
// evidencia cuando aparece al final de otro título.
export function tokensJoinToAnywhere(tokens, joined) {
  if (!joined) return false
  const list = tokens || []
  for (let i = 0; i < list.length; i++) {
    let acc = ''
    for (let j = i; j < list.length; j++) {
      acc += list[j]
      if (acc === joined) return j > i
      if (acc.length >= joined.length) break
    }
  }
  return false
}

function editDistanceWithin(a, b, max = 1) {
  if (!a || !b || Math.abs(a.length - b.length) > max) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length] <= max
}

function contiguousOmission(long, short) {
  const diff = long.length - short.length
  if (diff <= 0) return false
  for (let i = 0; i + diff <= long.length; i++) {
    // Una errata con dos letras omitidas suele perder al menos una vocal
    // ("familia"→"falia" pierde "mi"). Si todo lo omitido son consonantes,
    // cambia demasiado la palabra ("simpson"→"simon" perdiendo "ps").
    if (!/[aeiou]/.test(long.slice(i, i + diff))) continue
    if (long.slice(0, i) + long.slice(i + diff) === short) return true
  }
  return false
}

// Errata acotada de un token de título. Admite sustituciones de una letra en
// palabras largas y omissiones contiguas tipo "familia"→"falia", pero nunca
// prefijos/sufijos completos ("preacher" no es una errata de "reacher").
export function closeTitleToken(a, b) {
  if (a === b) return true
  if (!a || !b || a.length < 5 || b.length < 5) return false
  const short = a.length <= b.length ? a : b
  const long = a.length <= b.length ? b : a
  if (short !== long && (long.startsWith(short) || long.endsWith(short))) return false
  if (editDistanceWithin(a, b, 1)) return true
  return long.length >= 7 && short.length >= 5 && long[0] === short[0] &&
    long.length - short.length === 2 && contiguousOmission(long, short)
}

export function matchesQueryLoose(query, title) {
  const q = normTitleLoose(query)
  const t = normTitleLoose(title)
  if (!q || !t) return false
  const qTokAll = q.split(' ')
  const tTokAll = t.split(' ')
  const qMeaningful = meaningfulLooseTokens(qTokAll)
  const tMeaningful = meaningfulLooseTokens(tTokAll)
  // Los dígitos son ruido de temporada/calidad salvo que sean la única
  // evidencia del título ("24"). En ese caso también imponen posición.
  const qEvidence = qMeaningful.length ? qMeaningful : qTokAll.filter(w => /^\d+$/.test(w))
  const tEvidence = tMeaningful.length ? tMeaningful : tTokAll.filter(w => /^\d+$/.test(w))
  const titleInsideQuery = tokensContain(qTokAll, tTokAll)
  const queryInsideTitle = tokensContain(tTokAll, qTokAll)
  const tHead = headTokenLoose(tTokAll)
  const digitSingle = qEvidence.length === 1 && /^\d+$/.test(qEvidence[0])
  const digitSpinoff = digitSingle && hasExtraContentAfterHead(tTokAll, qEvidence[0])
  if (queryInsideTitle) {
    // Con una consulta de una sola palabra significativa, esa palabra debe
    // encabezar la franquicia. Aceptarla en cualquier posición convertía
    // "The Murder of Nicole Brown Simpson" en resultado de "Los Simpson".
    if (qEvidence.length === 1) {
      return tHead === qEvidence[0] && !digitSpinoff
    }
    return true
  }
  // Variantes de espaciado/puntuación de un mismo nombre compuesto. Las
  // consultas multi-palabra pueden aparecer más adelante (igual que la forma
  // con espacios); las de una palabra solo cuando el compuesto real usa
  // varios tokens ("spiderman" → "Amazing Spider Man"), nunca cuando es un
  // apellido/token simple al final ("O. J. Simpson").
  if (qEvidence.length > 1 && tokensContainJoined(tTokAll, qEvidence)) return true
  if (qEvidence.length === 1 && qEvidence[0].length >= 5 && tokensJoinToAnywhere(tTokAll, qEvidence[0])) return true
  if (qEvidence.length === 1 && leadingTokensJoinTo(tTokAll, qEvidence[0])) return true
  // Un título de una sola palabra significativa no basta cuando la query es
  // multi-palabra ("Padre" no es "Padre de familia"). Sí vale cuando la
  // query solo añade ruido estructural ("Naruto castellano" → "Naruto").
  if (titleInsideQuery && (tMeaningful.length >= 2 || qMeaningful.length <= 1)) return true
  const qTok = new Set(qMeaningful)
  const tTok = new Set(tMeaningful)
  if (!qTok.size) return titleInsideQuery
  let shared = 0
  for (const w of qTok) {
    if (tTok.has(w) || [...tTok].some(tw => closeTitleToken(w, tw))) shared++
  }
  // La errata de una consulta de un token también respeta la posición:
  // sin esto "simson" ≈ "simpson" volvía a colar "O. J. Simpson" por la
  // vía difusa aunque el token exacto quedara al final del título.
  if (qTok.size === 1) {
    const token = [...qTok][0]
    // Un prefijo largo en la PRIMERA palabra sí identifica franquicias
    // compuestas ("spider" → "Spider-Man", normalizado "spiderman"). La
    // prohibición de prefijos de closeTitleToken sigue evitando casos como
    // "reacher" → "preacher" porque ahí la coincidencia es sufijo.
    if (token.length >= 5 && tHead.startsWith(token)) return true
    return !!(tHead && closeTitleToken(token, tHead))
  }
  // Con dos tokens distintivos hacen falta ambos: compartir solo "family"
  // convertía "Modern Family"/"Spy x Family" en match de "Family Guy".
  if (qTok.size === 2) return shared === 2
  // Para consultas más largas el 50% anterior admitía ruido con dos palabras
  // genéricas/comunes. Exigir 2/3 conserva variaciones regionales sin abrir
  // la puerta a títulos que solo comparten la mitad de la franquicia.
  return shared / qTok.size >= 2 / 3
}

export function findSingleMatch(text, pattern) {
  try {
    if (Array.isArray(text)) text = text[1] ?? text[0] ?? ''
    if (typeof text !== 'string') return ''
    const re = new RegExp(pattern, 'is')
    const m = text.match(re)
    return m ? (m.length > 1 ? (m[1] ?? '') : (m[0] ?? '')) : ''
  } catch {
    return ''
  }
}

// Find all matches of a regex pattern. Returns array of full match arrays.
export function findMultipleMatches(text, pattern) {
  try {
    if (typeof text !== 'string') return []
    const re = new RegExp(pattern, 'gis')
    const results = []
    let m
    while ((m = re.exec(text)) !== null) {
      results.push(m)
      // Un match de longitud cero no avanza lastIndex → bucle infinito.
      if (m[0] === '') re.lastIndex++
    }
    return results
  } catch {
    return []
  }
}

// Extract year from a title like "Movie Name (2024)".
export function extractYear(title) {
  const m = title.match(/^(.*?)\((\d{4})\)\s*$/)
  if (m) return { title: m[1].trim(), year: parseInt(m[2], 10) }
  return { title, year: null }
}

// Determine content type from URL path.
export function detectType(url) {
  if (/\/serie\//.test(url) || /\/animes?\//.test(url) || /\/series\//.test(url) || /\/doramas?\//.test(url)
      || /\/tv\//.test(url) || /\/episodio\//.test(url) || /\/capitulo\//.test(url) || /\/episode\//.test(url)) return 'series'
  if (/\/pelicula\//.test(url) || /\/movie\//.test(url)) return 'movie'
  return 'movie'
}

// Normalize a server name from Plurtasko/Alfa to a stream type.
export function normalizeServer(server) {
  const s = (server || '').toLowerCase().trim()
  if (!s) return 'embed'
  const map = {
    'voe': 'embed', 'maxplay': 'embed',
    'doos': 'embed', 'dood': 'embed', 'doodstream': 'embed',
    'd0o0d': 'embed', 'do0od': 'embed', 'd0000d': 'embed', 'd000d': 'embed',
    'ok': 'embed', 'okru': 'embed',
    'netu': 'embed', 'hqq': 'embed', 'waaw': 'embed',
    'google': 'mp4', 'drive': 'mp4', 'google drive': 'mp4', 'gvideo': 'mp4',
    'mega': 'embed', 'streamtape': 'embed', 'streamwish': 'embed',
    'hlswish': 'embed', 'fembed': 'embed', 'filemoon': 'embed',
    'upstream': 'embed', 'mixdrop': 'embed', 'voe.sx': 'embed',
    'directo': 'mp4', 'torrent': 'torrent',
  }
  return map[s] || 'embed'
}

// Detecta el servidor/hoster a partir de la URL del embed o vídeo.
// Fallback 'embed' — la UI lo trata como "servidor desconocido".
export function detectServerFromUrl(url) {
  const u = (url || '').toLowerCase()
  if (/voe\.|eugenemakedraw|morencius/.test(u)) return 'voe'
  if (/streamwish|hglink|hanerix|audinifer/.test(u)) return 'streamwish'
  if (/dood|do0od|d000d/.test(u)) return 'doodstream'
  if (/streamtape|streamta\.pe/.test(u)) return 'streamtape'
  if (/filemoon|filelions/.test(u)) return 'filemoon'
  if (/mixdrop/.test(u)) return 'mixdrop'
  if (/upstream/.test(u)) return 'upstream'
  if (/uqload/.test(u)) return 'uqload'
  if (/fastream/.test(u)) return 'fastream'
  if (/ok\.ru|okru/.test(u)) return 'okru'
  if (/mp4upload/.test(u)) return 'mp4upload'
  if (/vidmoly/.test(u)) return 'vidmoly'
  if (/lulustream|lulu/.test(u)) return 'lulustream'
  if (/maxstream/.test(u)) return 'maxstream'
  if (/vidoza/.test(u)) return 'vidoza'
  if (/supervideo/.test(u)) return 'supervideo'
  if (/fastplay/.test(u)) return 'fastplay'
  if (/turbovid/.test(u)) return 'turbovid'
  if (/sendvid/.test(u)) return 'sendvid'
  if (/dr0pstream|dropstream/.test(u)) return 'dropstream'
  if (/youtube|youtu\.be/.test(u)) return 'youtube'
  if (/mega\.nz|mega\.co/.test(u)) return 'mega'
  if (/yourupload|yucache/.test(u)) return 'yourupload'
  if (/vimeo/.test(u)) return 'vimeo'
  if (/dailymotion|dai\.ly/.test(u)) return 'dailymotion'
  if (/rumble/.test(u)) return 'rumble'
  if (/vk\.com|vk\.me/.test(u)) return 'vk'
  return 'embed'
}

// Hex→string: algunos embeds ofuscan la URL del player en atributos con hex.
export function hex2a(hex) {
  let str = ''
  for (let i = 0; i + 1 < hex.length; i += 2) str += String.fromCharCode(parseInt(hex.substr(i, 2), 16))
  return str
}

// Nombre base de una página torrent: quita "- 1ª Temporada"/"- Temporada 1",
// "[720p]", "(4K)"… Devuelve { base, season } — season null si no la declara.
export function baseTitle(fullTitle) {
  const seasonM = fullTitle.match(/(\d+)\s*ª?\s*temporada/i) || fullTitle.match(/temporada\s*(\d+)/i)
  const base = fullTitle
    .replace(/\s*[-–—]?\s*\d+\s*ª?\s*temporada.*$/i, '')
    .replace(/\s*[-–—]?\s*temporada\s*\d+.*$/i, '')
    .replace(/\s*[\[(][^\])]*[\])]\s*\.?\s*$/, '')
    .replace(/[\s.]+$/, '')
    .trim()
  return { base: base || fullTitle, season: seasonM ? parseInt(seasonM[1], 10) : null }
}

// URL de página de serie en los sitios torrent (ruta /series/).
export const isSerieUrl = (url) => /\/series\//.test(url)

// Shape de stream compartido por los canales torrent (grantorrent, subtorrents…)
export function makeTorrentStream(provider, torrentUrl, quality, title) {
  const rawFile = torrentUrl.split('/').pop() || ''
  let file = rawFile
  try { file = decodeURIComponent(rawFile) } catch { /* escapes %xx malformados */ }
  const label = title || file.replace(/\.torrent$/i, '')
  // El idioma se detecta del nombre del release (LATINO/Castellano/VOSE…);
  // sin pista queda sin etiqueta en vez de asumir un idioma.
  const lang = detectLangFromText(`${label} ${file}`)
  // Magnet: _infoHash identifica el torrent entre canales (dedupe).
  const btih = (torrentUrl.match(/btih:([a-zA-Z0-9]{32,40})/i)?.[1] || '').toLowerCase()
  return {
    name: `${provider}${lang ? ` (${lang})` : ''} ${quality || 'HD'}`,
    url: torrentUrl,
    streamType: 'torrent',
    quality: quality || 'HD',
    server: provider,
    lang,
    title: label,
    pluginName: provider,
    pluginId: 'plurtasko',
    ...(btih ? { _magnet: torrentUrl, _infoHash: btih } : {}),
  }
}
