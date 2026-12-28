// MovieBox — backend aoneroom.com (la app "MovieBox" / mbox.in).
// Port del plugin Nuvio "MovieBox" (repo NuvioStreams/Nuvio) descubierto en
// la minería de plugins hispanos de VyseTV.
//
// Resuelve por TMDB id: TMDB→título → search/v2 → subject → dubs[] (versiones
// españolas con subjectIds propios) → play-info por cada versión → mp4/hls.
//
// Peticiones firmadas:
//   x-client-token  = `${ts},${md5(String(ts).split('').reverse().join(''))}`
//   x-tr-signature  = `${ts}|2|${base64(hmacMD5(canonical, CLAVE))}`
//   canonical = METHOD\nAccept\nContent-Type\nlen\nts\nmd5(body)\ncanonicalUrl
//   CLAVE = base64(base64-decode('NzZpUmw…')) — clave pública del cliente.
// Token: GET ranking-list (sin firmar con Bearer) → header x-user → JWT.
//
// Los streams mp4 llevan headers del cliente web (Origin/Referer moviebox.ph)
// y a veces una signCookie — se emiten con sus headers para ExoPlayer.

import { httpGetWithHeaders, httpPostWithHeaders, httpGetJson } from '../../../../utils/httpClient.js'
import { md5Hex, hmacMd5Base64, base64ToBytes } from '../../../../utils/hash.js'

const FUENTE = 'MovieBox'
const TMDB_KEY = '1865f43a0549ca50d341dd9ab8b29f49'
const API_HOSTS = ['api6.aoneroom.com', 'api5.aoneroom.com', 'api4.aoneroom.com', 'api4sg.aoneroom.com', 'api3.aoneroom.com']
const WEB = 'https://moviebox.ph'
const UA_WEB = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36'
const TOKEN_URL = 'https://apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1'
const PAQUETE = { package_name: 'com.community.mbox.in', version_name: '4.0.03.0920.03', version_code: 50020130 }
const MODELOS = {
  Samsung: ['SM-S918B', 'SM-A528B', 'SM-M336B'],
  Xiaomi: ['2201117TI', 'M2012K11AI', 'Redmi Note 11'],
  OnePlus: ['LE2111', 'CPH2449', 'IN2023'],
  Google: ['Pixel 6', 'Pixel 7', 'Pixel 8'],
  Realme: ['RMX3085', 'RMX3360', 'RMX3551'],
}
// CLAVE = utf8(base64decode('NzZpUmw…')) — la cadena resultante es a su vez
// base64; se decodifica a bytes para HMAC (igual que CryptoJS.enc.Base64.parse).
const CLAVE = Array.from(base64ToBytes(new TextDecoder().decode(base64ToBytes('NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw=='))))
const ESPANOL = /espa[nñ]ol|spanish|latin|castellano|castilian|\bes(?:[-_][a-z0-9]+)?\b/i

let dispositivo = ''
let marca = ''
let modelo = ''
let token = ''

const azar = (lista) => lista[Math.floor(Math.random() * lista.length)]

function prepararDispositivo() {
  if (dispositivo) return
  for (let i = 0; i < 32; i++) dispositivo += '0123456789abcdef'[Math.floor(Math.random() * 16)]
  marca = azar(Object.keys(MODELOS))
  modelo = azar(MODELOS[marca])
}

function vencimiento(jwt) {
  try {
    let parte = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    while (parte.length % 4) parte += '='
    return JSON.parse(new TextDecoder().decode(base64ToBytes(parte))).exp || 0
  } catch { return 0 }
}

const tokenVigente = (t) => !!t && vencimiento(t) > Date.now() / 1000 + 3600

function urlCanonica(url) {
  const sinHost = url.replace(/^https?:\/\/[^/]+/, '')
  const corte = sinHost.indexOf('?')
  const ruta = corte === -1 ? sinHost : sinHost.slice(0, corte)
  const consulta = corte === -1 ? '' : sinHost.slice(corte + 1)
  if (!consulta) return ruta
  const pares = consulta.split('&').filter(Boolean).map((par) => {
    const i = par.indexOf('=')
    const clave = decodeURIComponent(i === -1 ? par : par.slice(0, i))
    const valor = i === -1 ? '' : decodeURIComponent(par.slice(i + 1))
    return [clave, valor]
  })
  pares.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return ruta + '?' + pares.map(([c, v]) => `${c}=${v}`).join('&')
}

function firma(metodo, accept, tipo, url, cuerpo, momento) {
  let hash = ''
  let largo = ''
  if (cuerpo) {
    hash = md5Hex(cuerpo)
    largo = String(new TextEncoder().encode(cuerpo).length)
  }
  const canonico = [metodo.toUpperCase(), accept || '', tipo || '', largo, String(momento), hash, urlCanonica(url)].join('\n')
  return `${momento}|2|${hmacMd5Base64(canonico, CLAVE)}`
}

function guardarToken(headers) {
  const usuario = headers?.['x-user'] || headers?.['X-User']
  if (!usuario) return
  try {
    const t = JSON.parse(usuario).token
    if (tokenVigente(t)) token = t
  } catch { /* x-user no-JSON: ignorar */ }
}

async function obtenerToken(signal) {
  if (tokenVigente(token)) return token
  await pedir('GET', TOKEN_URL, null, {}, signal, true)
  return token || ''
}

// Pedir con firma + rotación de hosts (máx 3). Devuelve {datos,cabeceras}|null.
async function pedir(metodo, url, cuerpo, extras = {}, signal, sinToken = false) {
  prepararDispositivo()
  const momento = Date.now()
  const accept = extras.Accept || 'application/json'
  const tipo = extras['Content-Type'] || (cuerpo ? 'application/json; charset=utf-8' : 'application/json')
  const cabeceras = {
    Accept: accept,
    'Content-Type': tipo,
    'x-client-token': `${momento},${md5Hex(String(momento).split('').reverse().join(''))}`,
    'x-tr-signature': firma(metodo, accept, tipo, url, cuerpo, momento),
    'User-Agent': `${PAQUETE.package_name}/${PAQUETE.version_code} (Linux; U; Android 14; en_IN; ${modelo}; Build/UD1A.230803.041; Cronet/145.0.7582.0)`,
    'x-client-info': JSON.stringify({
      ...PAQUETE, os: 'android', os_version: '14', device_id: dispositivo,
      install_store: 'official', gaid: '1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d',
      brand: marca.toLowerCase(), model: modelo, system_language: 'en',
      net: 'NETWORK_WIFI', region: 'IN', timezone: 'Asia/Calcutta', sp_code: '',
    }),
    'x-client-status': '0',
    ...extras,
  }
  if (!sinToken) {
    const t = await obtenerToken(signal)
    if (t) cabeceras.Authorization = `Bearer ${t}`
  }
  const host = url.replace(/^https?:\/\//, '').split('/')[0]
  const hosts = API_HOSTS.includes(host)
    ? [host].concat(API_HOSTS.filter((h) => h !== host)).slice(0, 3)
    : [host]
  for (let i = 0; i < hosts.length; i++) {
    if (signal?.aborted) return null
    try {
      const u = url.replace(host, hosts[i])
      const r = metodo === 'POST'
        ? await httpPostWithHeaders(u, cuerpo, cabeceras, signal)
        : await httpGetWithHeaders(u, cabeceras, signal)
      guardarToken(r.headers)
      let datos = r.data
      if (typeof datos === 'string') { try { datos = JSON.parse(datos) } catch { /* texto plano */ } }
      return { datos, cabeceras: r.headers }
    } catch (e) {
      if (e?.name === 'AbortError' || i + 1 === hosts.length) return null
      // 403/429/5xx → siguiente host (comportamiento del plugin original)
    }
  }
  return null
}

async function datosTmdb(tmdbId, tipo, signal) {
  const base = `https://api.themoviedb.org/3/${tipo}/${tmdbId}?api_key=${TMDB_KEY}`
  const [ingles, espanol] = await Promise.all([
    httpGetJson(base, {}, signal).catch(() => null),
    httpGetJson(`${base}&language=es-MX`, {}, signal).catch(() => null),
  ])
  if (!ingles && !espanol) return null
  const en = ingles || {}
  const es = espanol || {}
  return {
    busqueda: en.title || en.name || es.original_title || es.original_name || '',
    original: en.original_title || en.original_name || '',
    mostrar: es.title || es.name || en.title || en.name || '',
    anio: String(en.release_date || en.first_air_date || es.release_date || es.first_air_date || '').slice(0, 4),
  }
}

const normalizar = (t) => String(t || '')
  .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
  .replace(/\b(dub|dubbed|hd|4k|hindi|tamil|telugu|dual audio)\b/gi, ' ')
  .toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim()

async function buscar(titulo, signal) {
  const cuerpo = JSON.stringify({ page: 1, perPage: 20, keyword: titulo, restrictKid: 1 })
  const r = await pedir('POST', 'https://api3.aoneroom.com/wefeed-mobile-bff/subject-api/search/v2', cuerpo, {}, signal)
  const grupos = r?.datos?.data?.results
  if (!Array.isArray(grupos)) return []
  return grupos.reduce((todos, g) => todos.concat(g.subjects || []), [])
}

function elegir(candidatos, titulo, anio, tipo) {
  const objetivo = normalizar(titulo)
  const tipoBuscado = tipo === 'movie' ? 1 : 2
  let mejor = null
  let puntos = 0
  for (const c of candidatos) {
    if (c.subjectType !== tipoBuscado) continue
    const nombre = normalizar(c.title)
    const suAnio = String(c.year || c.releaseDate || '').slice(0, 4)
    // Veto por año: el match exacto de título (+50) ganaba aunque fuera
    // otra película homónima de distinto año — ±1 de tolerancia.
    if (anio && suAnio && Math.abs(parseInt(suAnio, 10) - parseInt(anio, 10)) > 1) continue
    let p = 0
    if (nombre === objetivo) p += 50
    else if (nombre.includes(objetivo) || objetivo.includes(nombre)) p += 15
    if (anio && suAnio === anio) p += 35
    if (p > puntos) { puntos = p; mejor = c }
  }
  return puntos >= 40 ? mejor : null
}

function paginaWeb(sujeto, subjectId) {
  let ruta = [sujeto.detailPath, sujeto.detail_path, sujeto.path, sujeto.slug].find((v) => typeof v === 'string' && v.trim())
  let web = WEB
  for (const valor of [sujeto.detailDomain, sujeto.webDomain, sujeto.webUrl, sujeto.detailUrl, sujeto.shareUrl]) {
    if (typeof valor !== 'string' || !valor) continue
    const m = (valor.startsWith('http') ? valor : `https://${valor}`).match(/^(https?:\/\/[^/]+)(\/[^?#]*)?/)
    if (!m) continue
    if (!/aoneroom\.com$/.test(m[1])) web = m[1]
    if (!ruta && m[2] && m[2] !== '/') ruta = m[2]
    break
  }
  if (!ruta) return { web, ruta: '', referer: `${web}/` }
  ruta = ruta.replace(/^\/+/, '').replace(/^movies\//, '')
  const consulta = `id=${encodeURIComponent(subjectId)}&type=${encodeURIComponent('/movie/detail')}&detailSe=&detailEp=&lang=en`
  return { web, ruta, referer: `${web}/movies/${ruta}?${consulta}` }
}

function recolectar(play) {
  const lista = Array.isArray(play?.streams) ? play.streams.slice() : []
  for (const [clave, formato] of [['netDash', 'DASH'], ['netHls', 'HLS']]) {
    const valor = play?.[clave] ?? play?.data?.[clave]
    for (const item of Array.isArray(valor) ? valor : valor ? [valor] : []) {
      if (typeof item === 'string') lista.push({ url: item, format: formato })
      else if (item && typeof item === 'object') {
        if (item.url || item.playUrl || item.resourceLink || item.streamUrl) {
          lista.push({ ...item, format: item.format || formato })
        } else {
          for (const [resolucion, u] of Object.entries(item)) {
            if (typeof u === 'string' && /^https?:\/\//i.test(u)) lista.push({ url: u, resolution: resolucion, format: formato })
            else if (u && typeof u === 'object') lista.push({ ...u, resolution: u.resolution || resolucion, format: u.format || formato })
          }
        }
      }
    }
  }
  const vistos = new Set()
  return lista.filter((s) => {
    const url = s && (s.url || s.playUrl || s.resourceLink || s.streamUrl)
    if (!url || vistos.has(url)) return false
    vistos.add(url)
    return true
  })
}

function base64Normal(texto, reemplazos) {
  let b = texto
  for (const [de, a] of reemplazos) b = b.split(de).join(a)
  while (b.length % 4) b += '='
  return new TextDecoder().decode(base64ToBytes(b))
}

// Las signCookie (Edge/CloudFront) delatan la URL real del recurso: útil
// cuando el stream.url es un placeholder firmado del CDN.
function urlDePoliza(cookie) {
  if (!cookie || typeof cookie !== 'string') return null
  const borde = cookie.match(/Edge-Cache-Cookie=urlprefix=([^:;\s]+)/)
  if (borde) {
    try {
      const prefijo = base64Normal(borde[1], [['_', '/'], ['-', '+']]).replace(/\/+$/, '')
      if (prefijo) return `${prefijo}/index.mpd`
    } catch { /* fallthrough */ }
  }
  const cf = cookie.match(/CloudFront-Policy=([^;]+)/)
  if (cf) {
    try {
      let json
      try { json = base64Normal(cf[1].replace(/=+$/, ''), [['-', '+'], ['~', '/'], ['_', '=']]) }
      catch { json = base64Normal(cf[1], [['-', '+'], ['_', '/']]) }
      const recurso = JSON.parse(json).Statement[0].Resource
      if (typeof recurso === 'string') {
        const limpio = recurso.replace(/[*/]+$/, '')
        return /\.mpd$/i.test(limpio) ? limpio : `${limpio}/index.mpd`
      }
    } catch { /* fallthrough */ }
  }
  return null
}

function idioma(texto) {
  const t = String(texto || '')
  if (/latin|latino|419|m[eé]xic/i.test(t)) return 'Latino'
  if (/castellano|castilian|espa[nñ]a|spain/i.test(t)) return 'Castellano'
  return 'Latino'
}

const esEspanol = (t) => ESPANOL.test(String(t || ''))

const tamano = (v) => {
  const bytes = Number(v)
  if (!bytes || bytes < 1024 * 1024) return ''
  return bytes >= 1024 * 1024 * 1024 ? `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`
}

const calidad = (v) => {
  const m = String(v || '').match(/(\d{3,4})/)
  return m ? `${m[1]}p` : 'Auto'
}

async function subtitulos(subjectId, streamId, signal) {
  const rutas = [
    `https://api3.aoneroom.com/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId=${encodeURIComponent(subjectId)}&streamId=${encodeURIComponent(streamId)}`,
    `https://api3.aoneroom.com/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=${encodeURIComponent(subjectId)}&resourceId=${encodeURIComponent(streamId)}&episode=0`,
  ]
  const respuestas = await Promise.all(rutas.map((r) => pedir('GET', r, null, {}, signal).catch(() => null)))
  const lista = []
  const vistos = new Set()
  for (const r of respuestas) {
    const pistas = r?.datos?.data?.extCaptions
    for (const p of Array.isArray(pistas) ? pistas : []) {
      if (!p.url || vistos.has(p.url)) continue
      vistos.add(p.url)
      lista.push({ url: p.url, language: p.lan || p.language || 'en', name: p.lanName || p.language || 'Subtítulo' })
    }
  }
  return lista
}

function idiomasEnEspanol(sujeto, subjectId) {
  const elegidos = []
  let original = ''
  for (const doblaje of Array.isArray(sujeto.dubs) ? sujeto.dubs : []) {
    const nombre = [doblaje.lanName, doblaje.lanCode, doblaje.language, doblaje.lan].filter(Boolean).join(' ')
    if (String(doblaje.subjectId) === String(subjectId)) original = nombre
    else if (esEspanol(nombre)) elegidos.push({ id: doblaje.subjectId, idioma: nombre })
  }
  if (esEspanol(original)) elegidos.unshift({ id: subjectId, idioma: original })
  return elegidos
}

async function enlaces(subjectId, temporada, episodio, titulo, signal) {
  const detalle = await pedir('GET', `https://api3.aoneroom.com/wefeed-mobile-bff/subject-api/get?subjectId=${subjectId}`, null, {}, signal)
  const sujeto = detalle?.datos?.data
  if (!sujeto) return []
  const pagina = paginaWeb(sujeto, subjectId)
  const versiones = idiomasEnEspanol(sujeto, subjectId)
  if (!versiones.length) return []
  const cabecerasWeb = {
    Origin: pagina.web,
    Referer: pagina.referer,
    'x-request-lang': 'en',
    'x-vip-restrict': '0',
    'x-no-high-risk-restrict': '0',
  }
  const salida = []
  for (const version of versiones) {
    if (signal?.aborted) break
    try {
      let consulta = `subjectId=${encodeURIComponent(version.id)}&se=${temporada}&ep=${episodio}&streamSignType=1`
      if (pagina.ruta) consulta += `&detailPath=${encodeURIComponent(pagina.ruta)}`
      consulta += `&${encodeURIComponent('supportCodecs[hevc]')}=1&${encodeURIComponent('supportCodecs[h264]')}=1`
      const play = await pedir('GET', `https://api3.aoneroom.com/wefeed-mobile-bff/subject-api/play-info?${consulta}`, null, cabecerasWeb, signal)
      const datos = play?.datos?.data
      if (!datos) continue
      let encontrados = 0
      const corrientes = recolectar(datos)
      const pistas = await Promise.all(corrientes.map((s) =>
        subtitulos(version.id, s.id || `${version.id}|${temporada}|${episodio}`, signal).catch(() => [])))
      for (const [n, s] of corrientes.entries()) {
        const original = s.url || s.playUrl || s.resourceLink || s.streamUrl || ''
        const cookie = s.signCookie || null
        const url = urlDePoliza(cookie) || original
        // Descartes del plugin original: placeholder conocido y CDN "other".
        if (!url || url.includes('b164fbfb4347792950bdfbfb563d39d9')) continue
        if (url === original && original.includes('/other/2026/09/')) continue
        const etiqueta = [s.languageName, s.lanName, s.language, s.lan].filter(Boolean).join(' ')
        const cabeceras = { ...cabecerasWeb, 'User-Agent': UA_WEB }
        if (cookie) cabeceras[s.signHeaderKey || s.sign_header_key || 'Cookie'] = cookie
        salida.push({
          name: FUENTE,
          title: `${titulo} · ${calidad(s.resolutions || s.resolution || s.quality)} · ${idioma(esEspanol(etiqueta) ? etiqueta : version.idioma)}${tamano(s.size) ? ` · ${tamano(s.size)}` : ''}`,
          url,
          quality: calidad(s.resolutions || s.resolution || s.quality),
          lang: 'LAT',
          streamType: /\.m3u8/i.test(url) ? 'hls' : /\.mpd/i.test(url) ? 'dash' : 'mp4',
          headers: cabeceras,
          subtitles: pistas[n]?.length ? pistas[n] : undefined,
        })
        encontrados++
      }
      if (encontrados) continue
      // Fallback: resourceDetectors (cuando play-info no trae streams directos)
      const detectores = Array.isArray(datos.resourceDetectors) ? datos.resourceDetectors : sujeto.resourceDetectors
      for (const detector of Array.isArray(detectores) ? detectores : []) {
        for (const video of Array.isArray(detector.resolutionList) ? detector.resolutionList : []) {
          if (!video.resourceLink) continue
          const se = video.se ?? 0
          const ep = video.ep ?? 0
          if ((temporada > 0 || episodio > 0) && (se !== temporada || ep !== episodio)) continue
          salida.push({
            name: FUENTE,
            title: `${titulo} · ${calidad(video.resolution)} · ${idioma(version.idioma)}`,
            url: video.resourceLink,
            quality: calidad(video.resolution),
            lang: 'LAT',
            streamType: /\.m3u8/i.test(video.resourceLink) ? 'hls' : 'mp4',
            headers: { ...cabecerasWeb, 'User-Agent': UA_WEB },
          })
        }
      }
    } catch (e) {
      console.log(`[MovieBox] ${e.message}`)
    }
  }
  const orden = (s) => (/Latino/.test(s.title) ? 10000 : 0) + (Number((s.quality.match(/(\d{3,4})p/) || [])[1]) || 0)
  // Dedup por URL: varias versiones dubs[] pueden resolver al mismo CDN file.
  const vistos = new Set()
  return salida.filter((s) => !vistos.has(s.url) && vistos.add(s.url))
    .sort((a, b) => orden(b) - orden(a))
}

// Resuelve por TMDB id. Devuelve streams directos (mp4/hls/dash) con headers.
// Si el caller trae títulos/año de TMDB (name/originalName/englishName/year)
// se ahorra el fetch a api.themoviedb.org.
export async function movieboxStreams({ tmdbId, mediaType, season, episode, signal, name, originalName, englishName, year }) {
  if (!tmdbId) return []
  try {
    const tipo = mediaType === 'movie' ? 'movie' : 'tv'
    const datos = (name || originalName)
      ? {
        busqueda: englishName || originalName || name,
        original: originalName || '',
        mostrar: name || originalName || englishName,
        anio: String(year || '').slice(0, 4),
      }
      : await datosTmdb(tmdbId, tipo, signal)
    if (!datos?.busqueda) return []
    let candidatos = await buscar(datos.busqueda, signal)
    let elegido = elegir(candidatos, datos.busqueda, datos.anio, tipo)
    if (!elegido && datos.original && datos.original !== datos.busqueda) {
      candidatos = await buscar(datos.original, signal)
      elegido = elegir(candidatos, datos.original, datos.anio, tipo)
    }
    if (!elegido) return []
    const temporada = tipo === 'tv' ? Number(season) || 1 : 0
    const episodio = tipo === 'tv' ? Number(episode) || 1 : 0
    const titulo = tipo === 'tv' ? `${datos.mostrar} T${temporada}E${episodio}` : `${datos.mostrar}${datos.anio ? ` (${datos.anio})` : ''}`
    return await enlaces(elegido.subjectId, temporada, episodio, titulo, signal)
  } catch (e) {
    console.log(`[MovieBox] ${e.message}`)
    return []
  }
}
