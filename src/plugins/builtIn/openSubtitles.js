import { createPlugin, PluginManifest, CONTENT_TYPES } from '../base.js'
import { httpGetJson, httpGetBlob } from '../../utils/httpClient.js'

// Addon público de Stremio (OpenSubtitles v3): no necesita API key ni login.
// Solo indexa por IMDB id: /subtitles/movie/ttXXX.json y
// /subtitles/series/ttXXX:temporada:episodio.json
const OPENSUBS_STREMIO = 'https://opensubtitles-v3.strem.io'

// ISO-639-1 → ISO-639-2 para el campo "lang" del addon (spa, eng, ger…)
const LANG_ISO2 = {
  es: 'spa', en: 'eng', de: 'ger', fr: 'fre', it: 'ita', pt: 'por',
  ca: 'cat', gl: 'glg', eu: 'baq', ja: 'jpn', ko: 'kor', zh: 'chi',
}

function langRank(lang, preferred) {
  const idx = preferred.findIndex(p => p === lang || LANG_ISO2[p] === lang)
  return idx === -1 ? preferred.length : idx
}

// Búsqueda vía addon Stremio: requiere imdbId (tt…). Para series el id es
// "ttXXX:temporada:episodio".
async function stremioSearch({ imdbId, season, episode, languages, signal }) {
  if (!imdbId) throw new Error('Se necesita IMDB id para buscar subtítulos')
  const isSeries = season != null && episode != null
  const id = isSeries ? `${imdbId}:${season}:${episode}` : imdbId
  const type = isSeries ? 'series' : 'movie'
  // La señal del caller y el timeout propio conviven: sin AbortSignal.any la
  // búsqueda sobrevivía a cancelaciones de ficha.
  let sig = AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
  if (signal) sig = sig && AbortSignal.any ? AbortSignal.any([signal, sig]) : signal
  let data
  try {
    data = await httpGetJson(`${OPENSUBS_STREMIO}/subtitles/${type}/${id}.json`, {}, sig)
  } catch (e) {
    throw new Error(`OpenSubtitles addon error: ${e?.httpStatus || e?.message || e}`)
  }
  const preferred = (languages || 'es,en').split(',').map(l => l.trim().toLowerCase())
  return (data?.subtitles || [])
    .map(sub => ({
      id: sub.id,
      language: sub.lang,
      releaseName: sub.subtitleFileName || sub.movieReleaseName || '',
      url: sub.url,
      downloadUrl: sub.url,
      encoding: sub.SubEncoding || 'UTF-8',
      fps: sub.fpsMilli ? sub.fpsMilli / 1000 : null,
      season: sub.season || null,
      episode: sub.episode || null,
    }))
    .sort((a, b) => langRank(a.language, preferred) - langRank(b.language, preferred))
}

export const openSubtitlesPlugin = createPlugin(
  new PluginManifest({
    id: 'opensubtitles',
    name: 'OpenSubtitles',
    version: '1.0.0',
    description: 'Búsqueda y descarga de subtítulos vía el addon OpenSubtitles de Stremio (sin claves)',
    types: [CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES],
    catalogs: [],
    icon: 'captions',
  }),
  {
    searchSubtitles: async ({ languages = 'es,en', imdbId, season, episode, signal }) => {
      return stremioSearch({ imdbId, season, episode, languages, signal })
    },

    downloadSubtitle: async (fileUrl, encoding) => {
      const data = await httpGetBlob(fileUrl, {},
        AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined)
      // CapacitorHttp devuelve el blob como base64; en web/Electron es un Blob.
      let bytes
      if (typeof data === 'string') {
        const bin = atob(data)
        bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      } else {
        bytes = new Uint8Array(await data.arrayBuffer())
      }
      // El addon declara SubEncoding (CP1252 en muchos subs antiguos):
      // decodificarlo evita mojibake en acentos/eñes.
      const enc = encoding && !/^utf-?8$/i.test(encoding) ? encoding : 'utf-8'
      try {
        return new TextDecoder(enc === 'CP1252' ? 'windows-1252' : enc).decode(bytes)
      } catch {
        return new TextDecoder('utf-8').decode(bytes)
      }
    },

    search: async () => [],
    getStreams: async () => [],
  }
)
