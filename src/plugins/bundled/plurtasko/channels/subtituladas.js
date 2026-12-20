// Subtituladas.com — tema DooPlay con rutas /pelicula/ y contenido VOSE
// (peliculas subtituladas en castellano). Verificado live dic/2026:
// dooplay_player_option + POST admin-ajax.php doo_player_ajax →
// {"embed_url":"https://voe.sx/e/…","type":"iframe"}. /series/ y /tvshows/
// devuelven 404 — solo peliculas.
// OJO: su unico player es el ofuscado "dtshcode" (embed_url viene como
// markup <div id=…><script src=data:…>) — los streams salen filtrados por
// la validacion http(s) de dooplay.js hasta implementar ese decode.
import { makeDooplayChannel } from './dooplay.js'

export const subtituladas = makeDooplayChannel({
  id: 'subtituladas',
  name: 'Subtituladas',
  host: 'https://subtituladas.com/',
  defaultLang: 'VOSE',
  paths: { movies: 'pelicula', series: false },
})
