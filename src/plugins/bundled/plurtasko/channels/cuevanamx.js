// Cuevana3 México (cuevana-3.mx) — red Cuevana, Next.js server-rendered.
// Variante con id numérico en la ruta. Verificado live dic/2026:
//   catalogo /peliculas?page=N /series?page=N
//   busqueda /search?q={q} → pageProps.movies[] con url.slug
//            "movies|series/{id}/{slug}"
//   pelicula /pelicula/{id}/{slug} → thisMovie.videos
//   serie    /serie/{id}/{slug} → thisSerie.seasons[].episodes[]
//   episodio /serie/{id}/{slug}/temporada/{s}/episodio/{e} → episode.videos
//   player   player.cuevana-3.mx/player.php?h= → regex extrae el hoster real
//   ids      el item lleva {id}~{slug} internamente y #tmdb-{id} en la url

import { makeCuevanaNext } from './cuevananext.js'

export const cuevanamx = makeCuevanaNext({
  id: 'cuevanamx',
  name: 'Cuevana3 MX',
  displayName: 'Cuevana3 MX',
  host: 'https://www.cuevana-3.mx',
  playerHost: 'https://player.cuevana-3.mx',
  routeStyle: 'idslug',
})
