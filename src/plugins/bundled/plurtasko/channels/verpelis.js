// VerPelis — tema DooPlay con rutas /peliculas|series/ (en vez de movies|tvshows).
import { makeDooplayChannel } from './dooplay.js'

export const verpelis = makeDooplayChannel({
  id: 'verpelis',
  name: 'VerPelis',
  host: 'https://verpelis.gratis/',
  defaultLang: 'ESP',
  paths: { movies: 'peliculas', series: 'series' },
  // Episodios sin dooplay_player_option: el tema sirve el embed vía REST v2.
  // OJO: el sitio publica las series solo como ficha+descarga (enlace adware
  // download-file.org muerto) — verificado en muestra de 10 episodios, todos
  // embed_url:null. El fallback queda para el día que añadan vídeo real.
  playerApi: true,
})
