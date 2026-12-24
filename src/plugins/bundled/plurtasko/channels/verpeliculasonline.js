// VerPeliculasOnline (verpeliculasonline.net — .org redirige a .net) —
// DooPlay clásico verificado live por solver dic/2026: <article class=item>,
// /pelicula/{slug}/, dooplay_player_option + wp-json/dooplayer/v2.
// Solo películas.
// VerPeliculasOnline (verpeliculasonline.net — .org redirige a .net) —
// DooPlay clásico verificado live por solver dic/2026: <article class=item>,
// /pelicula/{slug}/, dooplay_player_option + wp-json/dooplayer/v2.
// Solo películas.
// CF desafía también los POST a admin-ajax (403 directo) — Byparr no
// soporta request.post (su cmd se ignora: siempre GET). Fallback: si no
// resuelve ningún embed real, emite la propia ficha como embed WebView
// (dtGonza.autoplayer=1 hace click a la opción 1 dentro del WebView).
import { makeDooplayChannel } from './dooplay.js'

const base = makeDooplayChannel({
  id: 'verpeliculasonline',
  name: 'VerPeliculasOnline',
  host: 'https://verpeliculasonline.net/',
  paths: { movies: 'pelicula', series: false },
  playerApi: true,
})

export const verpeliculasonline = {
  ...base,

  async getStreams({ id: streamId, signal }) {
    const streams = await base.getStreams({ id: streamId, signal })
    if (streams.length) return streams
    const url = streamId.replace('verpeliculasonline:', '')
    if (!/^https?:\/\//.test(url)) return []
    return [{
      name: 'VerPeliculasOnline',
      url,
      streamType: 'embed',
      server: 'verpeliculasonline',
      lang: '',
      pluginName: 'VerPeliculasOnline',
      pluginId: 'plurtasko',
    }]
  },
}
