// idProviders — resolvers que trabajan por TMDB/IMDb id, sin búsqueda por
// nombre. Port de los plugins hispanos del ecosistema Nuvio/VyseTV.
//
// A diferencia de los canales (search→ficha→embeds), aquí el id externo basta:
//   moviebox   → API aoneroom firmada → mp4/hls latino directos
//   vidrift    → API embed.vidrift.net → masters HLS con dubs ES
//   embed69    → embed69.org/f/{imdb} → embeds por idioma (AES inline)
//   xupalace   → xupalace.org/video/{imdb}/ → embeds por idioma
//
// index.js los corre en paralelo a los canales cuando el item trae tmdbId.

import { movieboxStreams } from './moviebox.js'
import { vidriftStreams } from './vidrift.js'
import { embed69Streams } from './embed69.js'
import { xupalaceStreams } from './xupalace.js'
import { withCancelTimeout } from '../../../utils.js'

const PROVIDERS = [
  { id: 'moviebox', needsImdb: false, run: movieboxStreams },
  { id: 'vidrift', needsImdb: false, run: vidriftStreams },
  { id: 'embed69', needsImdb: true, run: embed69Streams },
  { id: 'xupalace', needsImdb: true, run: xupalaceStreams },
]

// Presupuesto por provider (algo más holgado que los canales: las cadenas
// de API son secuenciales — vidrift hace un /api/source por candidato).
const PROVIDER_TIMEOUT_MS = 20000

// Lanza todos los providers aplicables. mediaType: 'movie' | 'tv'.
// imdbIdPromise: promesa ya disparada por index.js (no añade latencia).
// name/originalName/englishName/year: títulos TMDB del caller (moviebox los
// usa para buscar sin refetchear la ficha TMDB).
// Devuelve [{ id, streams }] — solo providers con resultados.
export async function idProviderStreams({ tmdbId, mediaType, season, episode, imdbIdPromise, signal, name, originalName, englishName, year }) {
  if (!tmdbId || signal?.aborted) return []
  const out = []
  const seenUrls = new Set()
  await Promise.all(PROVIDERS.map(async (p) => {
    if (signal?.aborted) return
    try {
      const imdbId = p.needsImdb ? await imdbIdPromise : null
      if (p.needsImdb && !imdbId) return
      // Timeout por provider: sin él un provider lento (vidrift itera
      // /api/source por candidato ~4s c/u — peor caso ~140s) colgaba el
      // getStreams completo; los canales tienen su propio cap análogo.
      const streams = await withCancelTimeout(
        (s) => p.run({ tmdbId, imdbId, mediaType, season, episode, signal: s, name, originalName, englishName, year }),
        PROVIDER_TIMEOUT_MS, signal, `${p.id} timeout`)
      if (signal?.aborted) return
      // Dedup cross-provider: embed69 y xupalace son el mismo backend y
      // resuelven a las mismas URLs — no emitir el embed dos veces.
      const fresh = (streams || []).filter((s) => s?.url && !seenUrls.has(s.url))
      for (const s of fresh) seenUrls.add(s.url)
      if (fresh.length) out.push({ id: p.id, streams: fresh })
    } catch (e) {
      console.warn(`[Plurtasko:idProviders] ${p.id} falló: ${e?.message || e}`)
    }
  }))
  return out
}
