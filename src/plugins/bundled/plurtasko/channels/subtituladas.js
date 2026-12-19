// Subtituladas.com — tema DooPlay con rutas /pelicula/ y contenido VOSE
// (peliculas subtituladas en castellano). Verificado live dic/2026:
// dooplay_player_option + POST admin-ajax.php doo_player_ajax →
// {"embed_url":"https://voe.sx/e/…","type":"iframe"}. Las secciones
// /series/ y /tvshows/ existen pero estan vacias — solo peliculas.
import { makeDooplayChannel } from './dooplay.js'

export const subtituladas = makeDooplayChannel({
  id: 'subtituladas',
  name: 'Subtituladas',
  host: 'https://subtituladas.com/',
  defaultLang: 'VOSE',
  paths: { movies: 'pelicula', series: 'series' },
})
