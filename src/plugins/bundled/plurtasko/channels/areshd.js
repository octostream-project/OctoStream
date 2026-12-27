// AresHD (areshd.com) — red Cuevana, Next.js server-rendered igual que
// cuevana3.eu pero con rutas slug-cortas. Verificado live dic/2026:
//   catalogo /peliculas?page=N /series?page=N (key movies[] en ambos)
//   pelicula /pelicula/{slug}  serie /serie/{slug}
//   episodio /episodio/{name}-temporada-{s}-episodio-{e}
//   player   player.areshd.com/player.php?h= → regex extrae el hoster real
//   busqueda /search/{query} (path-segment — /search?q= da 404) →
//            pageProps.movies[] con url.slug "movies|series/{id}/{slug}"

import { makeCuevanaNext } from './cuevananext.js'

export const areshd = makeCuevanaNext({
  id: 'areshd',
  name: 'AresHD',
  displayName: 'AresHD',
  host: 'https://areshd.com',
  playerHost: 'https://player.areshd.com',
  routeStyle: 'slug',
  hasSearch: true,
  searchStyle: 'path',
})
