# Notas para agentes / desarrolladores

## Proyecto

OctoStream: media center multiplataforma (web, Electron, Android) con sistema de plugins.

## Comandos de verificación

- `npm run build` — compila el bundle web para producción (`dist/`).
- `npm test` — ejecuta la suite de Vitest. En Windows: si un test falla con
  `UNKNOWN: unknown error, open '…\Temp\<hash>\client\…'` es un bloqueo del
  antivirus/Controlled Folder Access sobre %TEMP% (no un fallo del test) —
  reintenta con un TEMP local: `$env:TEMP="$PWD\.tmpcache"; $env:TMP=$env:TEMP; npm test`.
- `vite build && cap sync && cap run android` — flujo completo para probar en Android.
- `./gradlew :app:assembleDebug` — compilar el APK de debug desde `android/`.

## Android (Capacitor)

- La carpeta `android/` es generada por Capacitor y **ignorada en Git** (ver `.gitignore`).
- El reproductor nativo ahora vive en el plugin propio
  `@optopus/exo-player` (`capacitor-plugins/exoplayer`). De esta forma sobrevive a
  `cap add android` / `cap sync`.
- `CapacitorHttp` debe estar **habilitado** en `capacitor.config.json` para que los
  cargadores HLS (`hlsAndroidLoader.js`) y el cliente HTTP (`httpClient.js`) puedan
  saltarse CORS en Android.
- SDK objetivo: `compileSdk/targetSdk 36`, `minSdk 24` (actualizado desde
  34/23 — Capacitor 8 lo exige). AGP 8.2.1.
- Media3 ExoPlayer 1.3.1 se declara en `capacitor-plugins/exoplayer/android/build.gradle`,
  incluido `media3-decoder-ffmpeg` (AC3/E-AC-3/DTS/TrueHD — imprescindible para
  .mkv con audio AC3/DTS; sin él esos archivos suenan en silencio).
- ABIs del APK (`abiFilters` en `android/app/build.gradle`): `arm64-v8a`,
  `armeabi-v7a`, `x86_64`. `x86` 32-bit queda fuera porque libaether
  (cloud-proxy) no lo incluye; jlibtorrent sí cubre las 4. Si se regenera
  `android/` con `cap add android` hay que volver a poner los abiFilters
  y regenerar los iconos con `python3 scripts/gen-android-icons.py`.
- `android:usesCleartextTraffic="true"` en `AndroidManifest.xml` es
  **obligatorio** (targetSdk 36 bloquea HTTP cleartext por defecto y sin él
  mueren: el sync LAN `http://:8765`, el servidor local de torrents
  `127.0.0.1`, y cualquier stream `http://` scrapeado).
  Si se regenera `android/` con `cap add android` hay que volver a añadirlo.
- `MainActivity` pone `FLAG_KEEP_SCREEN_ON` en `onCreate` (app de TV: la
  pantalla no se apaga ni salta el salvapantallas con la app abierta).
  Si se regenera `android/` hay que reescribir la clase con ese flag.
- Torrent nativo Android: **libtorrent4j 2.1.0-39** (`org.libtorrent4j`,
  sucesor de jlibtorrent — el jlibtorrent 1.2.0.18 de 2020 no bindeaba
  ningún socket en Android 11+ por la prohibición de netlink; la sesión
  arrancaba sin endpoints y fetchMagnet siempre expiraba). API casi 1:1:
  paquete `org.libtorrent4j.*`, `Priority.NORMAL→DEFAULT`/`SEVEN→TOP_PRIORITY`,
  `download()` lleva `torrent_flags_t` extra y `fetchMagnet(uri, s, tempDir)`
  exige directorio no nulo. El caché de streaming vive en `getCacheDir()`
  (`/data/data`, interno) — **nunca `externalCacheDir`**: `Android/data` va
  por FUSE y cuando MediaProvider/SAF abre el archivo que el torrent escribe,
  vold mata el proceso ("Sending Interrupt to pid").

## Mejoras aplicadas recientemente

- `CapacitorHttp.enabled` puesto a `true` y `appId` unificado a `com.octostream.app`.
- Validación de URLs en el plugin nativo (`http`/`https` solamente).
- Se pasa correctamente `licenseUrl` a la configuración DRM de MediaItem.
- Manejo del ciclo de vida del reproductor (`handleOnPause`, `handleOnResume`, `handleOnDestroy`).
- Sanitización de URL antes de invocar a ExoPlayer desde `VideoPlayer.jsx`.
- `android:allowBackup="true"` (copia Auto Backup de Android a Drive — la
  activó el usuario; antes estaba a `false` como hardening) y paths del
  `FileProvider` restringidos.
- Dependencias runtime actualizadas: `axios`, `react-router-dom`.
- Refactorización del reproductor nativo a plugin Capacitor propio `@optopus/exo-player`
  (`capacitor-plugins/exoplayer`) y eliminación del plugin obsoleto `octo-player`.
- Service worker limitado a recursos estáticos locales; ya no cachea streams, APIs ni licencias.
- UI no renderiza el `<video>` ni los controles web cuando se usa ExoPlayer nativo.
- Sourcemaps habilitados en build de producción para depuración.
- Timeout y manejo de tipos robusto en el loader HLS nativo.
- ProGuard/R8 habilitado en release (`minifyEnabled` y `shrinkResources`) con reglas
  para Capacitor, Media3 y el plugin propio.
- `android:enableOnBackInvokedCallback`, `android:largeHeap` y `android:extractNativeLibs`
  añadidos al `AndroidManifest.xml`.
- Scripts `android:build` y `android:build:release` en `package.json`.
- Workflow CI de GitHub Actions para build web y tests.
- Refactorización de la arquitectura de plugins:
  - Nuevo `src/plugins/utils.js` con helpers compartidos (`replaceParams`, `fetchJson`, `withTimeout`).
  - `customPlugin.js` y `externalAdapter.js` usan ahora `httpClient.js` para soportar Android.
  - Validación de manifiestos al añadir plugins externos (`manager.js`).
  - `PluginManager` exporta la clase para facilitar tests unitarios.
- Tests unitarios nuevos para `exoPlayer.js`, `hlsAndroidLoader.js`, `plugins/utils.js` y `manager.js`.
- Alias de Vite para `@optopus/exo-player` apuntando al plugin local, resolviendo tanto
  el bundle web como los tests.
- División manual de chunks (`vendor`, `capacitor`) en `vite.config.js` para reducir
  el tamaño del bundle principal.
- Tests unitarios para `httpClient.js`.
- Las películas y contenidos sin temporadas resuelven streams al abrir su ficha;
  series, anime y doramas esperan hasta que el usuario selecciona un episodio.
- Las resoluciones de streams deben recibir `AbortSignal` y cancelarse al cambiar
  de ficha, episodio o canal y al vencer el timeout.
- **No hay reproductor web interno**: se eliminó el `<video>` con hls.js/shaka
  y el remux `/ffmpeg`. La reproducción es exclusivamente nativa — ExoPlayer
  (plugin `@octostream/exo-player`) en Android y mpv por IPC
  (`electron/mpv.cjs`, binario empaquetado) en Linux/Windows. En un navegador
  web solo se muestra un aviso; los embeds conservan el iframe del proveedor
  como último recurso en web. DRM Widevine solo en Android.
- Lazy loading de todas las páginas (`React.lazy` + `Suspense` en `App.jsx`); cada
  ruta es un chunk independiente.
- Modularización del plugin `tdtSpain.js` (~900 líneas) en módulos bajo
  `src/plugins/bundled/tdtSpain/`: `constants.js`, `cache.js`, `http.js`, `data.js`,
  `resolve.js`, `normalize.js`, `search.js` e `index.js`.
- Canal Torrentio ES (`plurtasko/channels/torrentio.js`): agregador por
  **IMDb ID** (`torrentio.strem.fun`) con los providers en español del
  addon (MejorTorrent, Wolfmax4k, Cinecalidad). Sin catálogo ni búsqueda
  por nombre — `index.js` lo consulta en paralelo a los canales cuando el
  item trae TMDB→IMDb y `octostream_torrent_search` está activo.
- Canales asiáticos/doramas portados de Alfa/Balandro a `plurtasko/channels/`:
  `doramasmp4.js`, `estrenosanime.js`, `ennovelas.js`, `verpelis.js`
  (DooPlay factory `dooplay.js` con fallback `playerApi` REST v2),
  `doramasflix.js` (GraphQL `user-api.seriesapi.co`, cabecera
  `x-access-platform` fija; links via `embed` o JWT "embedshortener"
  →payload.link base64), `seriesdonghua.js` (POST `api/player/get-server`
  con `X-CSRF-TOKEN` + cookies de sesión — `postJson` de `http.js` reenvía
  el cookie jar), `mundodonghua.js` (eval packer radix 33/62 →
  `unpackPackedScripts` de `resolver.js`, que ahora se exporta, soporta
  multi-eval por `<script>` y radix 62; slugs → `api_donghua.php` →
  dmplayer.php, iframes literales, redirector.php HLS).
  verpelis solo publica streams en películas (episodios = embed_url:null
  del servidor, comprobado en muestra de 10). Sonda:
  `LIVE=1 npx vitest run src/plugins/bundled/plurtasko/_liveNew.test.js`.
- Tanda FMHY dic/2026 — canales nuevos `lamovie.js` y `tubepelis.js`:
  - `lamovie` (lamovie.org): SPA React pero con API JSON propia abierta
    (`window.siteConfig.fastApi` = `/wp-api/v1`). Endpoints: `search?q=`,
    `listing/{movies|tvshows|animes|novels}`, `single/episodes/list?_id=`
    (paginacion por season), `player?postId=&demo=0` → embeds[] con
    language/quality/url. Sin scraping. Sonda:
    `LIVE=1 npx vitest run src/plugins/bundled/plurtasko/channels/lamovie.live.test.js`
  - `tubepelis` (tubepelis.com): server-rendered, `/pelicula/{id}/{slug}.html`.
    Busqueda real en `/buscar/?q=` (el `/buscar.html?q=` es decorativo y
    devuelve novedades sin filtrar). Los iframes del player llevan
    `data-src="reproductor.php?v={base64}"` donde el base64 decodifica
    DIRECTO al embed del hoster (doodstream, byse*) — no cargar
    reproductor.php. El slug de la ficha da igual: cualquier slug con
    el id correcto redirige a la canonica.
  - Descartados tras sonda profunda (no reintentar sin motivo):
    `seriesperu` (paywall de membresia — los videos van detras de login),
    `tiodonghua.lat` (episodios vacios en el payload — contenido locked
    en Google Drive, es de descargas no streaming), `dw-anime` (posts de
    descarga con protector disentes.com tipo soralink — cadena JS cara),
    `sphinxanime` (Mega/Drive), `dramahood.mom` (clon dramacool sub ingles),
    `pelisforte.se`/`crisanimex`/`cinezo.st` (bloqueados por el ISP —
    "Pagina prohibida" de la CPI; analizar solo via tunel WARP o proxy).
    Ninguno de los candidatos FMHY es DooPlay real — cada uno lleva tema
    propio o ni siquiera WordPress, y WP REST esta capado en todos.
- Auditoría plurtasko dic/2026 (sondas `_auditFull.test.js` +
  `_auditSrv.test.js`, `CHANNEL_AUDIT=1` — catalogos/búsqueda/meta/streams
  por canal y resolución real de un embed por servidor):
  - Ruido de búsqueda filtrado por `matchesQueryLoose` en `tioanime`,
    `jkanime` y `subtorrents` (con fallback "si todo se filtra, devolver
    todo" en los dos primeros, por títulos en japonés).
  - `subtorrents`: crash `undefined.replace` — `parseSearchRows` no
    emitía `id` para el catálogo; `getMeta({id:undefined})` explotaba.
  - `serieskao`: los `server-btn data-url="/vidurl/ttXXX/"` (embed69) de
    las películas se extraen directo. Sus episodios no llevan player en
    el HTML del sitio — series sin streams, limitación del sitio.
  - `poseidonhd2`: nombres de servidor limpiados (prefijo "1. ", sufijo
    " - hd").
  - `doramasflix`: `paginationMovie` no admite los campos de Dorama
    (`isTVShow`, `first_air_date`…) — un campo desconocido devolvía
    `data:null`. Set de campos propio para películas.
  - Resolvers arreglados: `okru` (entidades `&quot;` + `flashvars.metadata`
    es JSON string → doble parse), `rumble` (formato `"u":{"tar":{"url":…}}`
    con slashes escapados), `dailymotion` (`geo.dailymotion.com/player/…`
    → API `/player/metadata/video/{id}`), `streamtape` (parte `get_video`
    entre literales; además `resolveEmbed` re-resolvía la URL `get_video`
    como embed y moría — `/get_video\?` excluido de la recursión),
    `mixdrop.top` añadido a la lista de dominios, `genericResolve`
    desempaqueta eval packer (`ghbrisk` → premilkyway m3u8).
  - `http.js` `classifyResponse`: una respuesta corta válida tipo URL
    (`pass_md5` de dood, ~60 chars) ya no clasifica el dominio 'down' —
    envenenaba las peticiones siguientes.
  - `okru` desbloqueado de `BLOCKED_SERVERS` y `animeyt` re-habilitado de
    `DEAD_CHANNEL_IDS` (rotador encontró dominio vivo).
  - `BLOCKED_SERVERS` ampliado con los hosts muertos confirmados
    (mdnemonicplayer/mdplayer/primeload/savefiles/playmogo/videoapp/vimeos,
    espejos byse* caídos, dood/dsvplay — `pass_md5` devuelve vacío tras
    ddos-guard).
  - Los FAIL restantes sin credenciales son esperados: hdfull
    (cuentas), doramaexpress/entrepeliculasyseries/pelisplushd/bloghorror
    (ya en `DEAD_CHANNEL_IDS`). `pelisgratishd`/`gnulatv`/`grantorrent`/
    `flizzmovies` dan ENOTFOUND por el DNS local del ISP (bloqueo de
    dominios piratas — todos resuelven vía DoH Cloudflare); en producción
    la resolución pasa por el egress WARP.
- Auditoría plurtasko 2ª ronda dic/2026 — lección clave: **los resultados
  locales de la auditoría NO son fiables para canales DNS-bloqueados por el
  ISP**. fetchHtml cae al proxy r.jina.ai, que devuelve markdown/reader, no
  HTML real: los títulos salen con prefijo "Image N:" (los alt de las imgs),
  los vidurls/iframes desaparecen y los regex de parseo fallan en masa.
  repelis28 parecía zombificado y en producción (vía WARP) funciona perfecto
  (ficha 75KB con h1+67 eps, vidurl con LINK_CHALLENGE/dataLink — el esquema
  embed69 ya soportado). Para verificar un canal bloqueado de verdad: WARP
  arriba en el Pixel + `adb forward tcp:1820 tcp:1820` + curl
  `-x http://127.0.0.1:1820` (proxy HTTP del túnel — esa es la ruta real
  de producción).
  - tioanime: bug real corregido — los arrays `var anime_info` ya vienen en
    JSON válido con comillas dobles; el `.replace(/'/g,'"')` corrompía
    títulos con apóstrofe ("Demons' Crest") y el catch conjunto devolvía 0
    episodios para esos animes. El slug se deriva de la URL como fallback.
  - pelispedia/magistv24: ruido de búsqueda filtrado con matchesQueryLoose.
  - animegratis redirige a vpn-no-permitida por egress Cloudflare — ya estaba
    en DIRECT_FIRST_HOSTS, verificado funcionando (220 eps Naruto, 51 streams).
  - DixMax eliminado del proyecto (sistema de puntos anti-scraping: 1 vídeo =
    1 punto ganado viendo anuncios en su app — inviable como fuente).
- Refuerzo de `src/utils/storage.js` con helpers JSON (`getJson`/`setJson`/`getJsonSync`/
  `setJsonSync`) y lista centralizada `SYNCED_KEYS` (incluye claves `optopus_*`).
- `PluginManager` ahora usa `storage.js` en vez de `localStorage` directo, evitando
  crashes si el JSON persistido está corrupto.
- `useStore.js` refactorizado para persistir favoritos e historial vía `storage.js`.
- Optimizaciones de RAM y ancho de banda:
  - LRU cache (200 entradas, TTL 10 min) para todas las peticiones a la API de TMDB.
  - Se eliminó `tmdbData` (objeto TMDB crudo) de los resultados de catálogo y búsqueda;
    solo se conserva en `getMeta` cuando es necesario.
  - `AbortController` en `httpClient.js` (parámetro `signal` en todas las funciones).
  - `AbortController` en `PluginManager` (`getMeta`, `getStreams`, `searchAll`) y en
    la página de búsqueda (cancela búsquedas anteriores al escribir).
  - Pre-filtrado de plugins por `manifest.types` antes de llamar a `getMeta`/`getStreams`,
    evitando llamadas innecesarias a plugins que no soportan el tipo solicitado.
  - `React.memo` en `ContentCard`, `ContentRow` y `Hero`; `useCallback` en `ContentCard`.
  - `Hero` ahora usa `backdrop` (w1280) en vez de `poster` (w342) para fondo a pantalla completa.
  - `LazyImage` (IntersectionObserver) en cast, temporadas, similares y recomendaciones de `Details`.
  - Cache compartido en memoria para TDT Spain (`getSharedCache`) en vez de leer `localStorage`
    en cada operación; poda de EPG >2 días al guardar.
  - Límite de 500 favoritos en `useStore` (antes ilimitado).
- `isLowEndDevice` también detecta "sin decoder HW para AVC" (MediaCodecList):
  la Raspberry Pi 5 no tiene decoder H.264 por hardware (y LineageOS-RPi no
  expone ni el HEVC por Codec2) — con 4-8 GB/arm64 pasaba por "potente" y un
  1080p por software se paraba. Ahora recibe offload de audio + tunneling +
  buffers menores igual que una TV Box vieja.
- Rebuffer crónico con umbral doble: ≥3 stalls en 60s **o** >20s parados
  acumulados en la ventana (el contador solo dejaba escapar "se para cada
  ~40s" para siempre). El bypass a directo de `onRebuffer` se salta cuando la
  URL está ligada al túnel (`boundToWarp`) — solo podía dar 403.
- `libaether.so` se compila desde fuente (Aether v2.4.0) con
  `scripts/build-libaether.sh <src-dir>` — API 24, NDK r26d, libc++ estático,
  sin feature `tor`. Los prebuilt de upstream van a API 29 (minSdk 24 de
  OctoStream) y dependen de nada externo; el script documenta los 3 parches
  necesarios (wrapper cmake para benchmark/boringssl, bug bindgen
  `ERR_LIB_SSL :` de boring-sys 5.3, `BORING_BSSL_RUST_CPPLIB=c++_static`).
  Verificar tras compilar: `file` debe decir "for Android 24" y
  `readelf -d` NO debe listar `libc++_shared.so`.
  `scripts/rebuild-libaether-debian.sh` es la versión auto-contenida para
  Debian/Ubuntu limpia (instala rustup+NDK+deps, clona, compila y verifica) —
  incluye `-z max-page-size=16384` obligatorio: sin él la lib no carga en
  kernels de 16 KB (Android 15+, requisito Google Play desde nov/2025).
- WebView de embeds por WARP (`warpWebViewGet` en ExoPlayerPlugin): los
  WebViews de Android ignoran el proxy de la app y durante el bloqueo LaLiga
  los hosts de embed morían por timeout aunque WARP estuviera arriba. Ahora
  `shouldInterceptRequest` sirve los GET por el proxy local (127.0.0.1:1820)
  en los 3 modos (playback, resolver, headless) con paso fiel de bytes y
  headers. Mismo bypass que los streams: TDT/RTVE/geo-ip, YouTube, LAN y
  loopback nunca cruzan (TDT usa geo-IP español — por WARP saldría como
  no-ES o IP de datacenter y moriría); hosts de challenge tampoco (el TLS
  fingerprint de OkHttp invalidaría Turnstile). Accept-Encoding no se
  reenvía (OkHttp descomprime transparente). Verificado en vivo con partido
  en juego: `WarpWV served thedaddy.li` — host bloqueado por TCP por el ISP
  cargando en el WebView vía túnel. Limitación conocida: algunos CDNs
  piratas rechazan egress Cloudflare con 402/403 (patrón waterera) — sin
  solución sin salida no-CF.
- WARP anti-bloqueo LaLiga: rotación de peers MASQUE en `CloudProxyPlugin` —
  los bloqueos de operador caen sobre rangos concretos de Cloudflare y el peer
  fijado `162.159.198.1:443` puede quedar dentro de uno. `MASQUE_PEERS` rota a
  `188.114.97.1` y `162.159.193.1` (rangos distintos) con presupuesto reducido
  (22s) antes de caer al scan de mim/gool — el apagón de partido pasa de
  minutos a segundos en el caso común. Si el ISP bloqueara Cloudflare entero
  no hay solución WARP posible: haría falta salida no-CF (VPS).
- `masque-h2` ya forma parte de la cadena Android (`masque → masque-h2 → mim
  → gool`, mismo orden en la escalada de `onTunnelDied`): cuando el ISP
  acepta el handshake QUIC pero tira el data-plane ("accepts control but
  drops traffic") en TODOS los peers fijados, el intento h2 dispara el scan
  con perfil firewall que encuentra edges sanos (verificado en vivo desde
  un Pixel 8 — `warp=on` tras agotar los 3 peers QUIC). OJO:
  `AETHER_MASQUE_H2_PEER` no fija el peer como hace `AETHER_PEER` — h2
  siempre escanea, por eso también comparte `MASQUE_PEERS`/rotación y el
  protocolo ganador se persiste como preferido.
- Rotación de IP de salida ante bloqueo (`rotateWarpExit` en
  `src/utils/warpStatus.js`): cuando un host sigue bloqueado a través del
  túnel (egress CF quemado, bloqueo LaLiga), se reconecta sorteando salidas
  del `EXIT_POOL` (`random` → de/nl/fr/gb/it/pt/us) hasta que carga —
  "rotar hasta que funcione". Hasta 8 salidas por ventana de 2 min
  (cooldown contra bucles) y single-flight para waiters concurrentes.
  `retryViaWarp` de plurtasko prueba hasta 2 salidas antes de caer a
  proxies públicos; deportes usa `retryWithExitRotation(fn,{signal,
  maxRotations:3})` en `resolveBase` (dlive) y `resolveConfig` (fctv).
  Fail-closed (`disconnectBackground` conserva el proxy muerto en la
  ventana). La última salida usada queda persistida (pegajosa) — si
  funcionó, los siguientes bloqueos parten de egress sano. OJO: la
  selección de salida solo existe en mim/gool (segundo salto WARP) —
  masque ignora `exitLoc`. En ventanas donde solo masque conecta, toda
  rotación a salida fija cuesta ~2min de mim/gool muertos y el plugin
  (CloudProxyPlugin) cae a `auto` con el mismo egress: la rotación no
  cambia IP pero deja el túnel caído ese rato. Defensas aplicadas:
  (a) el plugin, si la salida fija no valida, resetea a `auto` y reintenta
  la cadena completa (autorrecuperación verificada en vivo); (b) en JS,
  una salida que falla se quema para la sesión (`_burnedExits`) y un
  intento fallido marca el pool como fútil 10 min (`_futileUntil`) —
  sin esto cada host bloqueado disparaba otra rotación ~2min muerta.
- Muros anti-egress de sitios índice (audit móvil dic/2026): animegratis
  sirve "VPN no permitida" (~1.7KB) a IPs de datacenter y mundodonghua /
  latanime / doramaexpress devuelven challenge CF al egress CF pero
  cargan bien por IP residencial. `DIRECT_FIRST_HOSTS` en plurtasko
  `http.js` prueba `directFetch` (bypassVpn, 6s) antes del flujo WARP;
  `classifyResponse` detecta "Un momento…"/throbber y "VPN no permitida"
  como 'cloudflare' (antes pasaban por 'ok' y el parser daba 0 items).
  El WebView resuelve el challenge de mundodonghua en ~20s la primera
  vez y ~3s con cf_clearance en jar (timeout del scrape subido a 25s en
  `raceWebViewAndProxies`). Limitación real: en ventanas de bloqueo ISP
  activo sobre rangos Cloudflare, el direct tampoco conecta — esos hosts
  quedan inalcanzables por todas las vías hasta que cesa el bloqueo.
  `cinemitas.org` se unió a `DIRECT_FIRST_HOSTS` (CF challenge al egress
  WARP, dic/2026).
- Rail "Últimos episodios" de anime (dic/2026): solo `animeflvone`
  (`LATEST_ANIME_SOURCES` en plurtasko index.js) — petición del usuario,
  una fuente fiable en vez del merge multi-canal. `getLatestEpisodes` se
  implementó en animeflvone parseando la sección "Últimos episodios
  agregados" de la home (`<article class="li">`, `/ver/slug-N`,
  `<u>Episodio N</u>`). Además cada fuente del merge tiene presupuesto
  propio (`LATEST_SOURCE_MS` 12s): `getCatalogContent` corta a 15s
  (`SEARCH_TIMEOUT_MS`) y `allSettled` esperaba a TODAS — un solo canal
  en la cadena challenge→WebView (~25s) vaciaba el rail entero.
- Auditoría deportes dlive/fctv (dic/2026): `PluginManager.getStreams` acepta
  `plugin.streamsTimeoutMs` — el timeout global (15s) abortaba la cadena
  multi-link de dlive (~27s presupuestados por canal) y todo evento que no
  resolvía <15s daba 0 fuentes. dlive declara `streamsTimeoutMs: 30000`.
  FCTV: 100% operativo (m3u8 verificados 200 por evento). En dlive los
  403 de `edge.*` son esperados: los streams `_viaRelay` no llevan token
  `t=` — lo mintea el relay nativo en reproducción. `streams:0` residual =
  eventos aún no iniciados o con solo enlaces genéricos muertos.
  `window.__pluginManager` queda expuesto (mismo patrón que
  `__plurtaskoAudit`) para sondas CDP genéricas.
- Selector de canales del partido (dic/2026): los hls `_viaRelay` de dlive
  (familia dembed, `edge.*/premiumN/index.m3u8`) ganaban el tier "no-embed"
  de `orderStreams` y el dedupe por nombre — la fila "Directo" moría en un
  bucle `dembed mint http 403` del relay nativo (el minteo
  `/api/playlist-token` sigue tras Turnstile, verificado 403 por las cuatro
  variantes de Origin/Referer). `Sports.jsx` ahora cuenta `_viaRelay` como
  tier embed en `orderStreams`: la fila del canal la gana el embed
  WebView-playable (thedaddy.li/stream-N.php), que sí pasa el Turnstile.
  Verificado: picker muestra "FUTV — DLive" + "FCTV — FCTV" juntas; la fila
  DLive abre el player del proveedor en WebView ("señal procesándose" —
  estado del proveedor, no nuestro).
- Estado real del edge dembed (dic/2026): `edge.wedd48c.top` devuelve
  403 "forbidden" a TODO — HttpURLConnection nativo, fetch dentro del
  WebView (Chrome TLS, con/sin cookies ni Origin), bypassVpn directo, e
  incluso al propio player del proveedor (JW pide `index.m3u8?_=…` SIN
  `t=` y emite ping de error `erc=232011` — la teoría Turnstile-era-mint
  era falsa: el edge simplemente no sirve esos canales). `dembed.st`
  además es intermitente (DoH resuelve 31.58.210.230; ISP DNS lo niega —
  iframe `chrome-error` — y el proxy dio CONNECT 502 en ráfagas). La
  misma técnica de mint que usa Lunatic16/daddylive-stream-resolver
  (`/api/playlist-token` con Origin del embed) ya está portada: cuando el
  edge sirva, el relay funciona sin más cambios. `_viaRelay` vuelve al
  tier hls de `orderStreams` (Sports.jsx): nativo primero; si el edge
  está caído el reintento pesca la variante embed del mismo canal vía
  `triedStreams`.
- Mirror tvnow247 (dic/2026, NUEVA FUENTE): el fork
  `pkwesi709-sys/daddylive-stream-resolver` (10-12 dic) descubrió
  `GET https://chat.cfbu247.sbs/api/resolve-dlstream/<channelId>` →
  `{ m3u8|proxyPlaylistUrl, proxyPlayerUrl, referer }` — un proxy del
  MISMO feed DaddyLive (segmentos `/api/proxy/seg?token&u=<cdn real .ts>`
  con 302 a cdn.tvnow247.today, MPEG-TS verificado). `resolveTvnow()` en
  `dlive/index.js` la corre en paralelo a la cadena multi-player: ~1s vs
  ~25s, sin iframes ni Turnstile. Gana el slot sobre `_viaRelay` (que
  queda como 'Directo · Alt'); `proxyPlayerUrl` se emite como embed —
  funciona aunque el ISP bloquee thedaddy.li/dembed.st por DNS (en este
  Pixel ambos están NXDOMAIN por DNS del ISP y tvnow247 resuelve/pinga
  bien). Verificado en vivo: getStreams emite tvnow hls primero y
  ExoPlayer reproduce (beIN Sports 1 frame real). OJO: los tokens son
  cortos (~min) pero el playlist URL se re-mintea server-side en cada
  poll — sobrevive >7min; el upstream `u=` directo da 403 (referer-bound).
- Harvester (fork michlinux, no portado): sidecar Python que abre un
  Chrome real off-screen para mintear tokens Turnstile de dembed y
  servirlos al proxy. Equivalente Android posible (WebView real cargando
  la página del proveedor → mint fetch in-page) pero innecesario mientras
  el edge siga 403 a todo el mundo — incluso al propio provider.
- CDP cuando hay varios WebViews: si hay otras apps con WebView
  (Delta Chat, GMS…), `@chrome_devtools_remote` puede pertenecer a otra
  app y no responder HTTP. Usar el socket por pid:
  `adb shell cat /proc/net/unix | grep webview_devtools_remote` →
  `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`.
- Crash embed playback (dic/2026, FIX): `revealPage` en `showEmbedWebView`
  era un runnable a +30s que llamaba `resolverWebView.invalidate()` sin
  guard — si el embed se cerraba antes (back/timeout/resolved),
  `cleanupResolver()` nullaba el campo y el runnable disparaba NPE fatal
  en main (`lambda$showEmbedWebView$18` / `$25`). Reproducido dos veces
  en logcat. Ahora guarda `resolverWebView == null` al entrar y tras el
  evaluateJavascript. Verificado: cerrar a los 10s y esperar +45s ya no
  mata el proceso.
- AbortSignal ignorado por CapacitorHttp (dic/2026, FIX SISTÉMICO):
  `nativeRequest` (`CapacitorHttp.request`/`CloudProxy.directFetch`) no
  acepta señal — el await JS solo terminaba con el timeout nativo
  (connectTimeout 15s + readTimeout 20s), así que `shortSignal`/
  `withHardTimeout`/abort del manager NO desbloqueaban nada. Un host en
  agujero negro (tvnow247 en ese momento, mirrors dembed NXDOMAIN) dejaba
  a `getStreams` de dlive colgado hasta el abort de 45s → 0 fuentes.
  `nativeRequest(opts, signal)` ahora corre la llamada en `raceSignal` —
  el abort desbloquea al caller (la conexión nativa muere sola después).
  Aplicado a los 7 call sites de httpClient. Resultado: el mismo evento
  pasó de 46s→0 streams a **13.7s→52 streams**.
- Resolución dlive por enlace con presupuesto propio (dic/2026): cada
  job de `resolveEventStreams` lleva `jobSignal` (30s) en vez del signal
  del evento — la carrera multi-player (~25s) + cadena dembed EN SERIE
  podían sumar ~65s. dembed corre ahora en paralelo desde el inicio,
  `Promise.all` → `Promise.allSettled` (un enlace abortado ya no tira los
  resultados colocados de los demás — antes un solo AbortError vaciaba
  todo el evento) y tvnow se coloca en el slot sin esperar la cadena.
- `_dliveItem` ausente → sin canales DLive (dic/2026): si la fusión de
  catálogos no casó la tarjeta (catálogo dlive vacío en aquella pasada),
  `sourcesOf` en Sports.jsx no tenía fuente dlive → `expectDlive=false`
  → autoplay disparaba con el primer embed FCTV. Ahora busca el evento
  dlive entre los `items` cargados por `sameMatch` (fallback runtime).
- Autoplay deportes: DLive embeds por encima de FCTV embeds en
  `orderStreams` — "si FCTV no tiene m3u8, saltar a DLive". El hls DLive
  (tvnow ~1s) ya ganaba antes; ahora también el embed. Verificado en el
  Pixel con Espanyol-Celta (LaLiga, ya iniciado): autoplay abrió
  **DAZN LaLiga nativo en ExoPlayer** (tvnow playlist, frame real del
  partido) con **24 canales** en el picker → zapping operativo (antes un
  solo canal "FCTV" → panel Canales ni aparecía).
- Fusión FCTV↔DLive por transliteración (dic/2026): las fuentes nombran
  distinto al mismo club ("Abou Qir Fertilizers SC" FCTV vs "Abu Qair
  Semad" DLive) → `sameMatch`/`smTeamishPre` exigían ambos equipos y la
  tarjeta quedaba con una sola fuente en el zapping. Tres capas de
  rescate: `sameMatch` acepta mismo `leagueKey` + un equipo + hora
  compatible (un club solo juega un partido por jornada); `dedupeMatches`
  adjunta el item FCTV como `_fctvItem` cuando gana la tarjeta DLive;
  `sourcesOf` empuja `item._fctvItem` ya adjunto (antes se ignoraba) y
  `fctvLookupItem` tiene segunda pasada de "un equipo + ventana de fecha"
  sobre el índice sitemap. Resultado verificado: "TyR · FCTV" +
  "Diema Sport Bulgaria · DLive" + "Sportklub 2 · DLive" en el mismo
  panel de zapping.
- Fusión por transliteración con doble divergencia (dic/2026): cuando
  NINGÚN equipo casa literal ("Al Hazm vs Al Quadisiya" DLive vs
  "Al-Hazem vs Al Qadisiya" FCTV) ni el fallback de 1-equipo rescata.
  `teamsMatchFuzzy` (teamMatch.js) admite Levenshtein ≤2 sobre el nombre
  canónico ("hazm"~"hazem" dist=1; "Malmö"~"Málaga" dist=3 queda fuera);
  `sameMatch` lo usa como segundo nivel de matching por parejas
  (direct/swapped). Verificado: el saudí pasó de 4 filas solo-FCTV a
  7 (FCTV + Thmanyah/FOX Deportes/Event SD · DLive).
- Etiqueta de proveedor en zapping (dic/2026): el OSD nativo solo recibe
  `name` plano — los canales ahora llegan como "Nombre · DLive"/"Nombre
  · FCTV" (`zapName` en Sports.jsx); `handleZapChannel` casa por ese
  mismo nombre.
- Zap muerto en canales no-playStream (dic/2026, FIX): `zapListener` solo
  se asignaba en `playStream`/`play` vía `options.onZap`; las rutas
  `playRelay` (`_viaRelay` — la mayoría de FCTV/DLive), embed resuelto
  headless (`playStream` sin `onZap`) y `playEmbed` promovido por el
  nativo lo dejaban a null → el panel "Canales" listaba y emitía
  `channelZap`, pero al seleccionar no pasaba nada. Ahora existe
  `setZapListener(cb)` en `exoPlayer.js`: VideoPlayer lo asigna en el
  efecto de `setChannels` (corre siempre que haya canales) y junto a cada
  `setPlaybackStateListener` del flujo embed/relay; `playStream` solo pisa
  el listener si el caller trae la clave `onZap` (`'onZap' in options`).
  Verificado en el Pixel (Al-Hazem vs Al Qadisiya, 4 canales FCTV):
  DPAD_DOWN → zapToIndex idx=3 → channelZap → stop del relay anterior +
  resolución del canal elegido.
- Rescate de canal muerto en zapping (dic/2026): `tryAlternativeOrFail`
  tenía guard `mode === 'live'` → un canal zap seleccionado que moría
  (edge dembed 403 en bucle ~60s) acababa en error sin reintento. Ahora
  live también consulta `onRequestAlternative` (solo lo pasa Sports —
  LiveTV/Details-live no mandan handler, `!ask` sigue cortocircuitando).
  `handleRequestAlternative` en Sports.jsx se queda en el MISMO canal
  (mismo base name + proveedor) y prueba sus variantes restantes en orden
  (hls → relay → embed) marcando `triedStreams`; sin variantes → error y
  el picker se reabre al cerrar. Verificado: stream muerto → cadena
  automática resolveEmbed+playEmbed de la variante embed del canal.
- `/api/` excluido de `isVideoUrl` (dic/2026, FIX): el endpoint
  `apis-data-*…/api/stream/detail` (protobuf FCTV) casaba la regla
  "/stream/ + path largo" → el sniffer del embed "resolvía" la API misma
  como mp4, ExoPlayer moría en protobuf y quedaba el botón de play del
  proveedor ("sale un play y luego carga"). Las peticiones `/api/` ya no
  pasan el filtro de URL; `probePlaylist` sigue detectando playlists por
  contenido (#EXTM3U) en cualquier ruta.
- ANR por flood de intervalos del resolver (dic/2026, FIX): `onPageFinished`
  del resolver WebView re-inyecta `injectVideoDetector` a t=0, +2s y +5s, y
  ni `scanForElements` (2s) ni `voeScan` (1s) llevaban guard — cada
  evaluación sumaba un `setInterval` más sobre el mismo documento. En una
  página Voe que se quedaba viva (~10+ intervalos), cada tick serializaba
  `documentElement.outerHTML` (~77KB) y logueaba por `console.log` →
  `onConsoleMessage` → `Log.d` en el hilo UI: main thread ahogado →
  "OctoStream no responde". Ahora `_detInstalled`/`_voeInstalled` dedupan
  por documento (la navegación resetea el contexto JS), los intervalos se
  auto-detienen (`_detIv` tras 45 ticks, `_voeIv` al encontrar src o a los
  ~90s) y el log `[VoeScan]` solo sale en los 3 primeros scans y 1 de cada
  15. Verificado: el ANR se reproducía al resolver un partido en directo.
- U7D ("Últimos 7 días" TDT) como VOD (dic/2026): sus items llevan
  `type:'live'` + `isU7d:true` y al reanudar desde "Continuar viendo"
  abrían la UI de TV sin seek. Ahora `Details.jsx` abre el player con
  `mode='vod'` (sin canales/zapping) y reanuda desde el progreso
  guardado; los guards de progreso de `VideoPlayer.jsx` aceptan
  `m.isU7d` como VOD. Verificado en vivo: barra de seek + ±10s.
  Además la entrada de historial ahora se crea **al iniciar** la
  reproducción (antes solo al cerrar → los ticks de `updateProgress`
  caían en idx=-1 y la posición nunca persistía). ContinueWatching
  trata los ids `u7d-*` como VOD (barra de %, sin badge LIVE).
  Verificado: salir a los ~39s → reabrir → reanuda y sigue guardando.
- TDT `geturl` con patrón-token (dic/2026): 7RM lleva `baseurl=` playlist
  m3u8 y `patron` que captura un JWT (no una URL). `resolveGetUrl` en
  tdtSpain/resolve.js solo devolvía capturas `^https?://` — el token se
  descartaba y `baseurl` nunca se usaba. Ahora, si la captura no es URL
  pero `ch.baseurl` lo es, devuelve `baseurl + token` (verificado:
  playlist 1080p viva). La 7 (CyL) resolvía bien por la vía normal.
- animeflvone `var eps` con lag (dic/2026): el rail "Últimos episodios
  agregados" enlaza `/ver/<slug>-<N+1>` antes de que la página `/anime/`
  actualice su `var eps` — la ficha mostraba un episodio menos del anunciado
  ("me sale mal"). `_getEpisodes` ahora sondea `/ver/<slug>-<max+1..+3>`:
  si la página existe (player `data-encrypt=`) inyecta el episodio.
  Verificado: E10 anunciado → meta con 10 episodios → 7 fuentes reales.
  Ojo al probar getStreams de plurtasko por CDP: `isEpisodicType` exige
  `season`+`episode` (sin ellos devuelve [] sin peticiones).
- `'\s'` en strings de comilla simple JS = `'s'` literal (escape inválido,
  sin warning). En `findSingleMatch(html, 'og:image"\s*content=…')` el
  pattern se convierte en `og:image"scontent=` y NUNCA casa — la ficha de
  animeflvone caía al primer `<img>` (logo del sitio como banner) y la
  descripción tragaba el `<style>` como HTML crudo. Corregido en
  animeflvone (og:title/image/description + fallback `data-src`),
  animeav1 (og:image/description) y mundodonghua (`Lista\s*de\s*Episodios`).
  Regla: en patterns-string para findSingleMatch/findMultipleMatches el
  escape va DOBLE (`\\s`, `\\S`), igual que los `[\\s\\S]` ya correctos.
  Verificado en vivo: ficha con póster/backdrop reales, descripción limpia,
  Temporada 1 → E10 → fuente voe reproduce por WebView nativo.
- TDT `streamtype: youtube` con URL `@handle/live` (dic/2026, La Séptima):
  NewPipe no resuelve URLs de canal-en-directo (necesita `watch?v=`). La rama
  `youtube` de tdtSpain/resolve.js ahora descarga la página `/live` y extrae
  el `videoId` del directo actual (mismo patrón `patronlive` de la app
  oficial), luego resuelve `watch?v=<id>` por NewPipe → `hlsUrl`.
  **Detalle clave**: YouTube sirve el intersticial GDPR "Antes de ir a
  YouTube" (34KB, sin videoId) a clientes sin cookies — se salta añadiendo
  `?ucbcb=1` a la URL de la página (con él: 1.7MB reales + videoId). La
  cookie `CONSENT=YES+…` por cabecera NO funciona vía CapacitorHttp.
  Verificado en el Pixel: catálogo Nacionales → ficha → ExoPlayer reproduce
  el directo HLS (manifest.googlevideo.com).
- Trampa de plataforma Android (dic/2026): CapacitorHttp auto-parsea
  bodies `application/json` a objetos **aunque se pida `responseType:
  'text'`** — `httpGetText`/`httpPostText` devolvían objetos en Android
  y strings en desktop, así que `JSON.parse(httpGetText(...))` lanzaba y
  el catch tragaba (estrenosanime daba st:0 solo en el móvil; verificado
  en la UI real "No se encontraron enlaces" → tras el fix, 5 fuentes
  S1E1). Fix en raíz: `toText` normaliza `response.data` en los tres
  puntos de salida nativos de `utils/httpClient.js`. Cualquier caller
  nuevo que asuma string queda cubierto; para JSON parseado usar
  `httpGetJson`/`httpPostJson` que sí devuelven objeto.
- Auditoría anti-fuga IP (ene/2027): tres huecos cerrados. (1) El WebView
  de `WebViewScraper` (dlive + plurtasko scrape) no tenía `applyAntiLeak` —
  una página scrapeada podía abrir RTCPeerConnection y filtrar la IP real
  vía STUN (el ProxyController no cubre UDP). Ahora lleva el script
  anti-leak con documentStart. (2) El `fetch()` de Node del proceso main de
  Electron ignora `session.setProxy` (solo afecta a Chromium) — el update
  check/download de GitHub y OpenSubtitles salían directos; ahora van por
  `warpFetch` (helper con `agentFor`, redirects 3xx y AbortSignal).
  (3) `main.cjs` añade `force-webrtc-ip-handling-policy=
  disable_non_proxied_udp` y deniega el permiso `media` a cualquier
  documento (antes se concedía mic/cam a embeds). El calendario
  Marca dejaron `bypassVpn` (iban por red física: credenciales + IP real)
  y ya van por WARP. La sesión libtorrent4j sale por el SOCKS5 de aether
  (127.0.0.1:1819) con `anonymous_mode` — oculta fingerprint y apaga
  DHT/LSD/UPnP (el SOCKS no hace UDP-associate); sin túnel es fail-closed.
  Coste: magnets sin trackers y swarms raros pueden no encontrar peers
  (sin DHT ni conexiones entrantes). Electron/WebTorrent TAMBIÉN va
  tunelado: `scripts/bundle-torrent.mjs` (plugin `octostream-socks-peers`)
  reescribe `peer.conn = net.connect(opts)` de webtorrent/lib/torrent.js
  por `octoSocksConnect` (`electron/torrent-socks-peer.cjs` — Duplex que
  hace handshake SOCKS5 a 1819 antes de emitir 'connect', fail-closed,
  bypass LAN). Trackers por `tracker.proxyOpts` (opción nativa de
  bittorrent-tracker: http/https agents + socksProxy type 5 con
  UDP-associate). Cliente con `dht/lsd/utp/webSeeds:false` y
  peerId/userAgent spoofeados a qBittorrent (`-qB4620-`). OJO: en dev sin
  `torrent.bundle.mjs` los peers salen DIRECTOS (el parche vive en el
  bundle) — regenerar con `node scripts/bundle-torrent.mjs`.
- Migraciones de dominio dic/2026: repelishd → `cinehdplus.stream` (sitio
  reescrito a Next.js — tarjetas `a.cv`, fichas `/film|serie/ID-ver-slug`,
  embedUrl playlatinsrc sin cambios); grantorrent → `grantorrent.foo`
  (.zip 301; el fetch directo cae en challenge CF que el WebView resuelve
  en Android). sololatino re-habilitado: sus players embed69 vuelven a
  resolver tras el fix LINK_CHALLENGE/LINK_SALT del resolver.
- DLive: extracción multi-player anti-Turnstile (`src/plugins/bundled/dlive/resolvechain.js`,
  port del resolver Lunatic16/daddylive-stream-resolver). dembed/premiumtv quedó
  tras Cloudflare Turnstile y su minteo `/api/playlist-token` devuelve 403 siempre;
  pero cada canal expone 7 rutas `/{stream,cast,watch,plus,casting,player,hub}/stream-N.php`
  y solo la familia dembed exige Turnstile. La extracción corre las rutas en paralelo
  (menos `watch`, duplicado de `stream`) siguiendo la cadena de iframes anidados y
  transiciones scripteadas (wikisport fid→igniteandship, blogger zdec) hasta 6 niveles,
  y descifra en JS puro: tiestep (`window._econfig` — familia de waterera/cast, la
  única viva hoy), epiembeds (XOR), hub (AES-CBC WebCrypto), livelive24, wideiptv,
  cdnlivetv, igniteandship, daddy3, matchora y ehgembxe. Gana el primer resultado
  no-dembed; dembed degrada a `_viaRelay` como último recurso. OJO: plus/casting
  sirven segmentos PNG camuflados (no reproducibles sin relay re-codificador) y
  los hosts de embed 403an las IPs de salida de Cloudflare/WARP. Todo directo
  extraído lleva entrada embed `_wvPlayback` de respaldo (el WebView pasa Turnstile
  solo al ser navegador real). Los dominios están bloqueados por los ISP españoles
  (bloqueo LaLiga) — testear requiere túnel.
- ESLint usa baseline (`lint-baseline.json` + `scripts/lint-check.mjs`):
  errores legacy permitidos, cero nuevos. Tras corregir errores viejos,
  regenerar con `node scripts/lint-check.mjs --update`.
  - ~~Canal DixMax~~ ELIMINADO (dic/2026): DixMax introdujo un sistema de
  puntos (1 vídeo = 1 punto, solo se ganan viendo anuncios en su app oficial,
  con límites anti-abuso) — inviable como fuente automatizada y más aún con
  cuenta compartida. No reintroducir: la API exige puntos por reproducción.

## Plugin Offside (deportes, dic/2026)

- `src/plugins/bundled/offside/index.js` — deportes en directo desde
  offside.st. La portada es un blob base64 ("OFFSIDE SECURE RUNTIME",
  ofuscación trivial de `atob`+document.write) pero la API REST va en claro
  same-origin: `GET /api/v1/events` devuelve 200-300 eventos con equipos,
  escudos thesportsdb, fecha UNIX real, marcador y **fuentes ya embebidas**
  (`sources[].url` = /embed/aura/… | /embed/ppv/…). Sin tokens ni firmas.
- Fusión dual-front (dic/2026): **1waves.gd es la MISMA red ppvservices**
  que offside (mismos ids de evento, mismos hosters taifood-blog.asia).
  Su API abierta `db.1waves.gd/api/sports/streams` se funde en el plugin:
  los streams que casan por par de equipos (normTeam) aportan los iframes
  taifood DIRECTOS como fuentes preferentes (un salto de redirect menos que
  el wrapper /embed/ppv); los que no casan entran como cobertura extra —
  sobre todo canales deportivos 24/7 (NFL Network, NHL Network, Tennis
  Channel, Sky Sports Darts, Willow, Fox Cricket/League) que offside no
  lista (su /api/v1/channels está vacío). La categoría "24/7 Streams" de
  waves se excluye (entretenimiento: South Park, Simpsons — no deportes).
  Los embeds taifood llevan referer www.1waves.gd; los de offside offside.st.
- Players de la red (dic/2026, verificado en Pixel con partido live):
  la cadena aura (/embed/aura/ → frame.embedme.cfd) usa clappr+HLS y
  **funciona en WebView playback**. La cadena ppv/taifood (taifood-blog.asia)
  usa un player con motor P2P-WebRTC (cdnbye HlsSwP2pEngine) que lanza
  "Error: webrtc is not supported" — en el bundle jwplayer (defecto) es
  FATAL: ni siquiera pide el stream, pantalla negra permanente. FIX: el
  bootstrap del embed lee el hash — con `#player=clappr` carga
  /js/bundle.js donde el fallo webrtc es NO fatal y cae a HTTP puro
  (verificado: playlist+segmentos PNG fluyendo y vídeo en pantalla).
  Los embeds taifood del plugin llevan ese hash siempre. Además getStreams
  ordena aura primero y ppv/taifood al final. El decode PNG→vídeo usa
  WebAssembly (el bundle carga un .wasm — servirlo con content-type
  application/wasm da warning de instantiateStreaming pero funciona).
- OJO: la API de offside devuelve cada evento DUPLICADO (269/270 slugs
  repetidos — una copia por agrupación). flattenEvents dedupea por slug
  fundiendo fuentes; sin eso el lookup por id y el merge se contradicen.
- Integración en Sports.jsx como tercera fuente: carga en paralelo
  (`offside-X` espejo de `fctv-X`), merge `_offsideItem` por equipos
  (normTeam ya casa "FC Andorra"="Andorra" — verificado), inclusion en
  `sourcesOf` para el picker. Los escudos offside tapan el agujero del CDN
  muerto de FCTV y el bloqueo Cloudflare de sofascore.
- Cadenas de embed: aura → frame.embedme.cfd (player clappr con el m3u8
  literal en `<script id="player-options">` JSON); ppv → hosters rotativos
  (taifood-blog.asia…, ISP-bloqueados localmente). OJO: los m3u8 de
  hls.embedme.cfd sirven segmentos que son **PNGs legítimos de ~3.7MB**
  (esteganografía o señuelo — mismo bytes con cualquier cabecera) — ni
  ExoPlayer ni el relay pueden con ellos. Las fuentes se emiten con
  `_wvPlayback`+`_wvOnly`: reproducen en WebView con el player propio
  del sitio, que es quien sabe decodificarlas.
- El embed aura mete popunders aclib (runPop zoneId) — ruido normal de
  hoster pirata, mismo comportamiento que los embeds de plurtasko.

## Dependencias de Electron

- Player de escritorio (`electron/main.cjs` + `preload.cjs`):
  - `player:open-external` IPC lanza mpv/VLC reales por `spawn` con
    allowlist de rutas habituales por SO (los esquemas `vlc://`/`mpv://` no
    existen en escritorio).
  - `win:fullscreen` IPC: el player va a ventana completa al abrirse como en
    Android; `win:fullscreen-changed` sincroniza el icono del botón.
  - mpv se incrusta en la BrowserWindow con `--wid=<handle>` +
    `--osc=no --input-default-bindings=no` y carga `electron/mpv-osc.lua`
    (OSC propio estilo ExoPlayer Android: back, EPG, zapping, CC, vol, cast).
    El script se copia a tmp en el primer uso (`ensureOscScript`) y marca
    `user-data/octo-osc-ready` al cargar — `oscPush` encola los
    `script-message-to octo_osc` hasta esa marca (el nombre interno deriva
    del archivo: `octo-osc.lua` → `octo_osc`). El overlay ASS fija
    `ov.res_x/res_y` cada render: el tamaño por defecto 1280x720 de mpv se
    traslada al embed y desplaza todo si no se re-asigna. El ratón embebido
    no llega a mpv en todas las plataformas: el renderer reenvía
    `mouse x y`/`keypress` por IPC (`player:mouse`/`player:key`) y el OSC
    usa `mp.get_mouse_pos()` (actualizado al instante) para el hit-test.
    Acciones de app → `script-message octo-action <act>` → evento
    `{state:'osc', action}` → `handleOscAction` en VideoPlayer.jsx.
  - Cloud-proxy WARP: `electron/main.cjs` lanza el binario `aether`
    (CluvexStudio/Aether, `scripts/fetch-aether.mjs` → `build/aether/` →
    `extraResources`) con las mismas env vars que el plugin Android — SOCKS5
    :1819 + HTTP :1820. El renderer va por `session.setProxy` y las fetches
    Node del proxy local usan un agente SOCKS5 propio (handshake RFC 1928 +
    TLS encima) — mismo bypass de hosts que Android (TDT/RTVE/Mediaset/DAI +
    LAN). `src/utils/cloudProxy.js` da la misma superficie que el plugin
    Capacitor (`connect/disconnect/disconnectBackground/getStatus`) — en
    Electron va por IPC `cloud:*`. Un aether externo ya corriendo en :1819
    se adopta al arranque (`configureAetherProxy`).
- Se usa `electron` desde npm (`^33.0.0`). El fork `castlabs/electron-releases` se
  recomienda únicamente si se necesita reproducción Widevine certificada en desktop.
- `electron/sync-server.cjs` es el port a Node del plugin Android
  `@optopus/sync-server`: mismo protocolo HTTP :8765 (`/ping`, `/pair`, `/sync`,
  `/play`, `/stop`), mismo auth por `X-Device-Id` + `X-Pair-Token` y el mismo
  descubrimiento UDP :8766 (multicast `239.255.60.60` + broadcast). El renderer
  lo usa vía `window.octostream.sync` (preload) igual que en Android usa el
  plugin Capacitor — `remotePlay.js` elige el backend por plataforma.
- No fijar `build.electronDist` a `node_modules/electron/dist`: ese dist es
  solo Linux y rompe el cross-build a Windows (`electron.exe` ausente).
  Sin él, electron-builder descarga el dist correcto por plataforma.

- Seguridad LAN (SyncServer :8765, estilo LocalSend):
  - Cada dispositivo tiene identidad persistente: `deviceId` (UUID), alias
    generado ("Pulpo Sabio") y fingerprint `XXXX-XXXX` (SHA-256 de un secreto
    local). Se anuncia en `/ping` y por UDP :8766 (multicast 239.255.60.60
    + broadcast 255.255.255.255 + **broadcast dirigido por interfaz**
    192.168.x.255…, ~2.5s) — los demás OctoStream se descubren solos sin
    barrer el /24. `SyncDevices` además lanza un barrido `scanDevices`
    automático si el UDP no encuentra a nadie en ~8s (routers con
    aislamiento de AP / IGMP snooping) y barre **todos** los /24 locales
    (`ips[]` del backend — multi-interfaz WiFi+Ethernet/VPN).
  - Emparejamiento: `POST /pair {deviceId, alias, fingerprint}` → si es nuevo
    dispara `pairRequest` (diálogo con alias+código en `RemotePlayReceiver`)
    y responde `{pending:true}`; el emisor re-pregunta hasta que el usuario
    acepta → el receptor emite un `token` (`answerPair`). Los requests llevan
    `X-Device-Id` + `X-Pair-Token` — auth por identidad, no por IP.
  - Whitelist de IPs (`allowed_ips`) queda como fallback legacy para
    emparejamientos hechos con versiones anteriores.
  - Tokens del emisor: `localStorage octostream_pair_tokens` (deviceId→token).
  - Las rechazadas quedan en lista de sesión y no re-notifican. Cooldown
    anti-spam: máx. 1 `pairRequest` por IP cada 30s.
- Torrent P2P en desktop (Linux/Windows): `electron/torrent.cjs` implementa la
  misma superficie del plugin Android `@octostream/torrent-engine` (`start/
  stop/status` + evento `torrentProgress`) con **webtorrent** en el proceso
  principal — TCP/UDP/DHT/trackers, sin binarios nativos (los módulos nativos
  opcionales uTP/WebRTC se stubbean). Sirve el archivo elegido en
  `http://127.0.0.1:<port>/stream` con Range requests; selección de episodio
  idéntica a `src/utils/torrentPick.js`. En el asar no hay node_modules:
  `scripts/bundle-torrent.mjs` (rolldown) genera `electron/torrent.bundle.mjs`
  self-contained; el main lo extrae de `app.asar` a `temp` y lo importa por
  URL `file://` — el bundle usa `createRequire(import.meta.url)`, que exige
  una URL file real (un módulo `data:` lanza ERR_INVALID_ARG_VALUE). En dev
  sin bundle se usa `torrent.cjs` +
  `webtorrent` de npm. `src/utils/torrentEngine.js` es la fachada compartida:
  Android → plugin Capacitor, Electron → `window.octostream.torrent`.
  Los archivos del torrent se reproducen directos en mpv (Matroska nativo,
  sin remux).
- El DataSource de ExoPlayer con WARP usa validación TLS normal (sin trust-all).
- Logs: no volcar headers ni URLs completas firmadas a logcat (host solamente).
- Reproductor nativo de escritorio: `electron/mpv.cjs` lanza **mpv**
  (`--input-ipc-server`, socket de líneas JSON) en ventana propia con OSC —
  paridad del plugin ExoPlayer de Android. Emite los mismos estados
  (`position` cada 5 s, `ended`, `closed`, `error`, `buffering`, `ready`) y
  zapping (`keybind PGUP/PGDWN → script-message octo-zap` → evento
  `{state:'zap', index, direction, name}` igual que `channelZap`). Las
  fachadas `exoPlayer.js` (`playStream`/`switchChannel`/`pause`/`seek`/`stop`)
  enrutan a `window.octostream.player` en Electron; VideoPlayer usa mpv para
  todo lo no-DRM/embed en escritorio (sin fallback web — ya no existe player
  interno). mpv reproduce mkv/AC3/DTS/HEVC **sin remux** y soporta `sub-add`
  para los subtítulos de OpenSubtitles (el VTT va por IPC `player:add-sub`
  a un temporal). Binario:
  `scripts/fetch-mpv.mjs` lo descarga a `build/mpv/<plat>-<arch>/`
  (gitignored, sha256 verificado) → `extraResources` →
  `resources/mpv/<plat>-<arch>/` — el usuario **no instala nada**.
  Linux: pkgforge mpv-AppImage extraída con `--appimage-extract` (el árbol
  squashfs, `AppRun` = sharun estático — no requiere FUSE). Windows:
  shinchiro/mpv-winbuild-cmake `.7z` (mpv.exe auto-contenido +
  d3dcompiler_43.dll). Fallbacks: `OCTOSTREAM_MPV` → sistema (PATH/rutas
  habituales); sin ningún mpv se muestra un error (no hay player web).
  `paused-for-cache` se mapea a `buffering`; `core-idle` se ignora a
  propósito (salta en seeks y marcaba stalls falsos en el watchdog).
  **Cabeceras HTTP**: ffmpeg pliega (obs-fold) cualquier línea de
  `http-header-fields` >~80 chars — Fastly y el llhttp de Node responden
  400 sin procesar el request (el request ni llega al handler del proxy
  local). User-Agent/Referer viajan por las propiedades `user-agent` /
  `referrer` de mpv (sin plegar); el resto por `http-header-fields` con
  descarte de líneas >76 chars (`_applyOpts`/`_headersOption`).
  `OCTO_MPV_LOG=1` vuelca el log de mpv a `/tmp/octo-mpv-<pid>.log`.
- Streams IP-binding: las URLs de directo de Atresmedia (`atresplayer.com`,
  `atresmedia.com`) quedan ligadas a la IP que las resolvió — si la
  resolución sale por WARP y la reproducción directa, el CDN responde
  **492**. Por eso están en el bypass WARP (Electron `AETHER_BYPASS_*` y
  `nonProxyHosts`/ProxyConfig del plugin Android) junto a TDT/RTVE/Mediaset.
- El proxy local reescribe las URLs internas de playlists con el token de
  sesión (`/proxy?token=…&url=…`) — si una playlist se cachea tal cual, al
  siguiente arranque el token es viejo y todo falla con 403. `unproxied()`
  en `tdtSpain/constants.js` desenvuelve antes de persistir/reproducir
  (aplicado en `getRtveHls`, resolvers geturl/posturl y passthrough hls).
- URLs loopback (`127.0.0.1`/`localhost`) **nunca** van por el proxy WARP — el
  proxy las resolvería en su extremo remoto (`isLoopbackUrl` en el plugin).
- Embeds con CDN ligado al documento del proveedor (DLive → tiestep): el m3u8
  solo se sirve a peticiones con origen+TLS de la página del embed. El plugin
  tiene un **relay local** (`playRelay`): WebView oculto con un documento stub
  en el origen del embed hace los `fetch()` reales y un `ServerSocket` en
  `127.0.0.1` los sirve a ExoPlayer, reescribiendo las URIs del playlist.
  `stream._wvPlayback` marca los links que necesitan este camino; si el relay
  también falla, el fallback final es reproducir dentro del WebView del embed.
- Embeds con CDN ligado al documento del proveedor (DLive `watch.php` →
  tiestep.top): la URL extraída da 403 fuera del WebView. `playEmbed` acepta
  `playback:true` → el player embebido reproduce dentro del WebView visible
  (iframe expandido a pantalla completa, sin extracción). `proxyEmbedGet`
  sirve el HTML de hosts con WAF anti-WebView e inyecta el parche
  anti-PDF-check ("Sandbox not allowed") + desmuteo del player.
  El parche (`SANDBOX_PATCH_BODY_JS`) cubre los dos vectores del anti-bot:
  `createElement('object'/'embed')` (tiestep) e `insertAdjacentHTML` con
  `application/pdf` (embedsports.me, player final de la cadena DaddyLive
  actual: thedaddy.li/extra/stream-N.php → embedsports.me) — el objeto PDF
  filtrado nunca dispara `onerror` y `window.sandDetect` queda pre-registrado
  como noop no reasignable. Se aplica por dos vías redundantes: inyectado en
  el HTML servido por `serveInjectedDocument`/`proxyEmbedGet` y, desde
  androidx.webkit 1.14, `WebViewCompat.addDocumentStartJavaScript` en TODOS
  los frames (los iframes cross-origin no son alcanzables por
  evaluateJavascript) — así sobrevive aunque el fetch nativo del documento
  del player no supere el WAF y el iframe cargue directo.
  `VideoPlayer.jsx` cae a ese modo cuando una URL resuelta de embed falla en
  ExoPlayer, o directo si el stream trae `_wvPlayback`.
- Paridad de embeds en escritorio (`electron/embed.cjs` + IPC `embed:*` +
  `window.octostream.embed`): la misma cadena de Android la ejecuta un
  wrapper en `VideoPlayer.jsx` antes de montar el player —
  (1) `resolveEmbed` headless con `BrowserWindow` oculta (partición
  `persist:octo-embed`) que ejecuta el challenge JS, auto-reproduce y
  captura la media URL por `webRequest` (un listener por evento en la sesión,
  fan-out por `webContentsId`); (2) `playRelay` → endpoint `/embed-relay` del
  proxy local que hace `session.fetch` con la sesión del embed (TLS Chromium
  + cookies + mismos headers que usó la página) y reescribe playlists;
  (3) `playEmbed` ventana visible (`playback:false` resolución interactiva,
  `playback:true` player embebido hasta cerrar); (4) iframe como último
  recurso — el main retira `X-Frame-Options`/`frame-ancestors` en subframes
  iniciados por la app. La sesión de embeds hereda el routing WARP
  (`Embed.applySessionRouting` desde `applyAetherRouting`).
- DLNA "Enviar a TV" en escritorio (`electron/dlna.cjs` + `cast:dlna`):
  SSDP M-SEARCH → descripción UPnP → AVTransport `SetAVTransportURI`+`Play`
  (misma superficie que `openDlna()` de Android: `{sent, device}`).
- Update check en escritorio (`update:check`/`update:open` IPC +
  rama Electron de `UpdateChecker.jsx`): compara `releases/latest` de GitHub
  con `app.getVersion()` y abre la página de la release (sin auto-install
  — no hay electron-updater configurado).

## Auto-updater (modelo FCTV)

- `version.json` en la raíz es el manifiesto remoto:
  `{versionCode, versionName, minCode, apkUrl, sha256, notes}`.
  `minCode > versionCode instalada` → actualización forzosa sin botón cancelar.
- `src/utils/appUpdater.js` (`checkForUpdate`) + `src/components/UpdateChecker.jsx`
  (montado en `App.jsx`, solo Android, check ~8s tras arranque, máx. 1/hora).
- Plugin nativo `@optopus/app-updater` (`capacitor-plugins/app-updater`):
  `getAppVersion`, `downloadApk` (HTTPS only, progreso, verifica sha256),
  `installApk` (FileProvider + ACTION_VIEW), `canInstallUnknownApps`,
  `openInstallSettings`. Declara `REQUEST_INSTALL_PACKAGES` en su manifest.
- La instalación siempre pasa por el diálogo del sistema — no hay install
  silenciosa sin privilegios de sistema.
- Flujo de release: `node scripts/bump-version.mjs <version>` →
  `npm run android:build:release` → subir el APK como asset a la release en
  GitHub → `node scripts/bump-version.mjs <version> <apk> <url-asset>` →
  commit + push del `version.json` resultante. El APK debe firmarse siempre
  con la misma keystore o la instalación fallará por conflicto de firma.
- Keystore canónico de release: `~/optostream-keystore-backup/octostream-release.jks`
  (alias `octostream`, cert SHA-256 `80649ff3b7d7375b...`). Las releases ≤1.51
  quedaron firmadas por error con una debug key (`e006f031...`) — desde 1.52
  los usuarios que actualicen desde ≤1.51 deben reinstalar (conflicto de firma).

## YouTube en desktop (Electron)

- Android usa NewPipeExtractor vía el plugin `@octostream/youtube`; en
  Linux/Windows el equivalente es **yt-dlp** empaquetado
  (`electron/youtube.cjs` + IPC `youtube:*` + `window.octostream.youtube`).
  La página `YouTube.jsx` se habilita con `isAndroidNative() || isElectron()`.
- Binarios: `scripts/fetch-ytdlp.mjs` → `build/ytdlp/<platform>-<arch>/`
  (verifica SHA2-256SUMS de la release) → `extraResources` →
  `resources/ytdlp/...`.
- El plugin **yt-dlp-invidious** va junto al ejecutable en
  `yt-dlp-plugins/invidious/` (yt-dlp lo autodescarga): fallback automático
  a instancias Invidious cuando YouTube devuelve bot-check ("Sign in to
  confirm you're not a bot"). Commit fijado + sha256 de los .py verificados.
- `googlevideo.com` está en el bypass de WARP (como `direct:true` en
  Android): por el túnel devuelve 429. **yt-dlp tampoco va por WARP**: las
  URLs firmadas llevan el `ip=` de quien resuelve — resolver por el túnel y
  reproducir directo rompe por IP mismatch (igual que Atresmedia).
- VOD de YouTube ya casi nunca da formatos progresivos — `resolve()` usa el
  `manifest_url` HLS (master hls_variant con A+V+subs); el primer formato
  `m3u8` puede ser solo audio (itag 233/234), nunca elegirlo a ciegas.

## ANR al abrir Deportes (dic/2026)

- El matcher fuzzy de transliteraciones (teamsMatchFuzzy, Levenshtein) convertia
  el dedupe O(n2) de partidos en varios segundos de hilo UI bloqueado -> ANR
  "OctoStream no responde" al entrar en Deportes (medido: 130% CPU 18s).
- Fixes: canonTeam memoizado por nombre; poda por primeros caracteres antes del
  DP de Levenshtein; sameMatch evalua primero closeInTime/isWomen/isBTeam
  (descalificadores numericos) antes de cualquier comparacion de strings.
- OJO PowerShell: Get-Content/Set-Content sin -Encoding utf8 corrompe archivos
  UTF-8 sin BOM (mojibake + perdida por CP1252). Para editar archivos del repo
  usar node o el edit tool, nunca Set-Content pelado.
- El boton flotante "Canales" de la pagina Deportes y el picker auto-abierto al
  cerrar el player se eliminaron a peticion del usuario: el zapping vive solo
  en el OSD nativo durante la reproduccion.

## Secretos y endurecimiento (dic/2026)

- Los `aether*.toml` de la raiz eran restos de ejecuciones de desarrollo con
  `wg_private_key`/`access_token` reales de WARP y estuvieron publicados. Las 4
  cuentas se revocaron con `DELETE api.cloudflareclient.com/v0a2158/reg/<device_id>`
  (204; GET posterior 404) y el historial se reescribio sin esos ficheros.
  Ningun build los usa: aether genera su config en runtime (`userData`/`filesDir`
  `aether.toml`), una cuenta por instalacion. `aether*.toml` esta en `.gitignore`.
- `search()` de los 37 canales de plurtasko recibe y propaga `signal`.
  `seriesyonkissx.search` y las temporadas de `poseidonhd2` van en paralelo (una
  temporada que falla se omite, ya no se rellena con la 1).
- AppUpdater (Java) **falla cerrado**: `downloadApk` rechaza si falta `sha256`
  (64 hex). `scripts/bump-version.mjs` aborta si no encuentra el APK.
- SyncServer compara el token de emparejamiento en tiempo constante
  (`MessageDigest.isEqual`). Sigue existiendo la autorizacion legacy por IP.
- Los "225 catch vacios de Java" eran en gran parte ruido: 38 son JS inyectado
  en strings, ~70 limpieza (`release/close/stop`) y ~20 parseo con valor por
  defecto; solo ~12 tocan I/O y son best-effort. Solo se anadio log al accept
  loop del relay de embeds de ExoPlayer (moria silenciosa => player sin segmentos).

## Borrado de features (peticion del usuario)

- Palantir, AllDebrid/debrid, el modo VPS/SSH remoto y el canal HDFull se
  eliminaron POR COMPLETO del repo (plugins JS y nativos, ajustes, backups,
  tests). No reintroducirlos ni buscarlos: no queda ninguna referencia.
  Con ellos se fueron: SshDirectProxy/ProxyAuth/JSch/binarios ssh del plugin
  cloud-proxy, DebridRangeRelay del exoplayer, el relay progresivo Range,
  las claves octostream_warp_remote/ssh_*/hdfull_*/alldebrid_* y la fuente
  de descarga de la BD Palantir. WARP local (aether) se mantiene intacto y
  es la unica red de salida; directFetch sigue solo para hosts geo-bypass.
  Despues se eliminaron tambien: AIOStreams por completo (canal plurtasko,
  pestaña Debrid de Ajustes, badge de StreamList), la integracion MDBList
  (catalogos tematicos — requeria key de usuario), la clave TMDB configurable
  en Ajustes (la app usa siempre la clave integrada o VITE_TMDB_API_KEY) y la
  API key de OpenSubtitles — los subtitulos van siempre por el addon publico
  de Stremio (opensubtitles-v3.strem.io, sin claves), que es lo que ya usaban
  aiSubs.js y VideoPlayer.jsx. No reintroducir ninguna de estas features.

## Copia de seguridad automática diaria

- `src/utils/autoBackup.js`: scheduler catch-up (arranque +20s y cada hora en
  ejecución) — si la última copia tiene >20h escribe una nueva. Sin WorkManager:
  "diaria" significa la primera vez que la app está abierta tras tocar.
- `writeAutoBackup` en ExoPlayerPlugin: escribe `Download/OctoStream/
  octostream-auto-<fecha>.json` vía MediaStore (API 29+; dir externo privado
  en anteriores), sobrescribe la del mismo día y poda dejando las 7 últimas.
- La subida a Google Drive NO la hace OctoStream (exigiría proyecto OAuth en
  Google Cloud): se delega en apps de sync tipo Autosync/FolderSync sobre esa
  carpeta. Además `android:allowBackup="true"` activa el Auto Backup del
  sistema (invisible, restaura solo al reinstalar).
- Toggle + "Copiar ahora" en Ajustes → Copia de seguridad.
- Los catálogos externos quedan solo en Trakt: Letterboxd y FilmAffinity
  (scrapers best-effort) se eliminaron por completo de extProviders.js.
- El idioma de la UI es solo castellano: se borró languages/en.js y
  getLanguage() devuelve siempre 'es'. No reintroducir el pack inglés.

## Matchora (dic/2026)

- Plugin `src/plugins/bundled/matchora/index.js`: cuarta fuente de deportes,
  API REST abierta `matchora.st/api/v1/live` (eventos live con canales
  embebidos: nombre/calidad/idioma/dead/embed_url) + `/api/v1/schedule`
  (agenda completa ~1.500 eventos, sin canales). Fusión por id en
  `fetchAllEvents` con TTLs distintos (live 90s / schedule 10min).
- Resolución de eventos sin canales embebidos: la página
  `matchora.pro/embed/match/{id}` trae el picker server-rendered
  (`<div class="chan">` + `?ch={id}` por variante de calidad — SD/HD/FHD
  son ids de canal distintos del mismo feed).
- Anti-extracción del sitio: cada página sella un "page pass" (PP) que
  /api/play exige y rota en cada respuesta — no hay atajo API-only, hay que
  cargar el embed de verdad. Además detectan WebViews por "; wv)" en el UA
  y muestran un gate — INOCUO porque los WebViews de la app ya van con UA de
  Chrome desktop (ExoPlayerPlugin.java:751/2449/3439).
- Por tanto las fuentes se emiten como embeds `_wvPlayback`+`_wvOnly`
  igual que offside, y se fusionan en Sports.jsx como `_matchoraItem`
  (cuarto proveedor en el merge: fctv/dlive/offside/matchora).
- Verificado en vivo: Ávila vs Real Madrid con ~20 fuentes Matchora en el
  picker conviviendo con las otras tres fuentes.
- OJO al compilar: `npm run build` solo genera dist/ — hace falta
  `npx cap sync android` antes del gradlew o el APK lleva assets viejos.

## Posibles próximos pasos

- CI compila Android en un proyecto Capacitor generado; `scripts/prepare-android.mjs`
  aplica versión, ABI filters, flags del manifest, pantalla activa y release no-debuggable.
  Los scripts `android:build*` llaman a este preparador tras `cap sync`.
- Añadir tests unitarios para los módulos de `tdtSpain/` (mockear HTTP).
- Añadir tests para `storage.js` y `useStore.js`.
- Considerar `AbortController` para cancelar peticiones de plugins y HTTP.
- Code-splitting adicional de iconos `lucide-react` (importar solo los usados).

- Subtítulos IA (duck.ai): el menú nativo de subtítulos tiene "Subtítulos IA…"
  que emite `aiSubsRequested{imdbId,season,episode}` → `src/utils/aiSubs.js`
  decide: sub español en OpenSubtitles/Stremio → aplicar; otro idioma → traducir
  con duck.ai chat; sin sub → `startAiAudio` (ExoPlayer headless x4 con
  TeeAudioProcessor → WAVs 20 s vía `aiAudioChunk` → dictado duck.ai → cues
  progresivos por `setExternalCues`). `src/utils/duckAi.js` implementa el
  challenge VQD (eval del JS anti-bot en el DOM real), dictation y chat con
  reintento ante 418/429. En directo no se ofrece.
