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
- Media3 ExoPlayer 1.10.1 se declara en `capacitor-plugins/exoplayer/android/build.gradle`,
  incluido `media3-decoder-ffmpeg` (AC3/E-AC-3/DTS/TrueHD — imprescindible para
  .mkv con audio AC3/DTS; sin él esos archivos suenan en silencio).
- ABIs del APK (`abiFilters` en `android/app/build.gradle`): `arm64-v8a`,
  `armeabi-v7a`, `x86_64`. `x86` 32-bit queda fuera porque libaether
  (cloud-proxy) no lo incluye; jlibtorrent sí cubre las 4. Si se regenera
  `android/` con `cap add android` hay que volver a poner los abiFilters
  y regenerar los iconos/banners con `python3 scripts/gen-android-icons.py`.
- Android TV exige dos cosas para aparecer en su launcher:
  `android.intent.category.LEANBACK_LAUNCHER` en la actividad y un banner
  16:9 (`android:banner="@mipmap/ic_banner"`). `scripts/prepare-android.mjs`
  los reinserta junto con `uses-feature` leanback/touchscreen opcionales;
  `gen-android-icons.py` genera `ic_banner` legacy por densidad y adaptive
  banner v26. Si se regenera `android/` hay que ejecutar ambos scripts.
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

- Auditoría Plurtasko Los Simpson/Padre de familia/torrents (dic/2026):
  - Nunca reintroducir el patrón `filtered.length ? filtered : items` en canales:
    cuando una búsqueda remota devuelve relacionados/portada, ese fallback convierte
    "sin resultados" en ruido (Spy x Family para Los Simpson). Devolver `[]` deja
    que el agregador pruebe título original/inglés.
  - TMDB género 16 es Animation, no "anime". Solo reclasificar como anime si hay
    origen JP/KR/CN o idioma japonés; Los Simpson/Padre de familia son series
    occidentales aunque sean animación. `rankSearchResults` debe preferir vacío
    antes que resultados sin relación y la corrección de erratas no debe aceptar
    tokens que sean prefijo/sufijo exacto de otra palabra (`reacher`/`preacher`).
  - Los magnets se enriquecen centralmente en `src/utils/torrentEngine.js` con
    trackers HTTP(S) verificados antes que UDP: el P2P tunelado por SOCKS5 no
    tiene DHT/UDP útil. No devolver trackers muertos a `DEFAULT_TRACKERS` sin
    sondearlos; DNS NXDOMAIN/timeout cuentan como muertos.
  - `fetchTorrentInfo` no debe ser `synchronized` durante `fetchMagnet`: un scrape
    lento bloqueaba el torrent que el usuario acababa de pulsar. El read timeout
    de ExoPlayer para loopback torrent debe cubrir la espera de la primera pieza
    (75s); para orígenes remotos sigue siendo 30s.

- Segunda tanda Plurtasko Family Guy/episodios/idioma (dic/2026):
  - El matching por tokens no puede descartar palabras significativas de 3 letras
    (`guy`) ni aceptar media query de dos tokens compartiendo solo una (`family`).
    `matchesQueryLoose` exige los dos tokens distintivos en títulos de dos palabras;
    el fallback de resultado único exige 2+ palabras significativas compartidas
    cuando la query tiene varias. `family`/`modern`/`business` no son intercambiables.
  - Canales con IDs TMDB en URL deben implementar `extractId()`; repelishd usa
    `/serie|film/<tmdb>-...` y la validación por ID es la barrera definitiva contra
    resultados OR del buscador. No relajarla por coincidencia parcial de título.
  - Para contenido episódico explícito hay que intentar `getMeta()`/episodio real
    antes de `getStreams(match.id)`: en LaCartoons un id de ficha de serie también
    puede ser un id de capítulo válido de otra serie (Duck Dodgers). El id de ficha
    solo es último recurso cuando la metadata no produce episodio; si el episodio
    existe pero no tiene streams, nunca se cae al id de ficha.
  - VidRift/BigBang expone `meta.lang` (`en`) además de las pistas del master.
    El audio original debe conservarse y etiquetarse `Eng`/`Original`; nunca
    aplicar `defaultLang:'Lat'` a idProviders porque convierte audio original sin
    etiqueta en un falso latino. Español/latino se ordena primero, pero no se
    descarta el original correctamente etiquetado.
  - animegratis y la factoría cuevananext deben filtrar localmente con
    `matchesQueryLoose`: sus APIs devuelven catálogo/relacionados aunque la query
    no exista. Este filtro es intencional; no quitarlo por devolver listas vacías.

- Android TV / YouTube en ExoPlayer (dic/2026):
  - Las acciones de tarjetas YouTube (favorito, Mi lista, playlist, descargar)
    se ocultan en Android TV porque los botones superpuestos eran inalcanzables
    con D-pad. En el player nativo viven en Ajustes → YouTube; nativo solo
    presenta el menú y emite `youtubeActionRequested`, mientras JS ejecuta el
    store/cola de descargas. El estado inicial viaja en `PlayOptions.youtubeActions`.
  - Los menús overlay de ExoPlayer tienen navegación direccional explícita con
    `FocusFinder`: el Dialog intercepta los keyevents antes de la jerarquía y
    `super.onKeyDown` no garantizaba foco dentro del panel. ↑/↓/←/→ mueven foco,
    ←/→ ajustan SeekBars, OK hace `performClick`, Back cierra primero el panel y
    solo después el player. No devolver estas teclas a `super` sin probar en TV.
- Auditoría reproductor embed 2ª tanda (dic/2026, 4 agentes) — aplicado:
  - **SSRF relay nativo**: los filtros isLanUrl/isLoopbackUrl solo miraban
    literales — hosts DNS que resuelven a loopback/LAN (127.0.0.1.nip.io,
    lvh.me, rebinding) pasaban el gate de handleRelaySocket. Nuevo
    `resolvesToPrivateIp()` (InetAddress.getAllByName + clasificación,
    fail-closed si DNS falla) en el gate y en los candidatos CSL — el
    host espejo de `_ctump` lo controla el CDN remoto y minteaba
    peticiones HTTPS a la LAN con el Referer del embed. Trailing dot
    ("127.0.0.1.") neutralizaba parseInetAton — se normaliza en
    hostIpClass. OJO: los redirects de serveNative/serveDembed siguen
    sin revalidación por hop (pendiente).
  - **pixelsTs OOM→crash**: IHDR w=h=20000 asignaba >1GB por segmento
    (OutOfMemoryError es Error, no capturable). Cap 2048x2048 + tamaño
    mínimo de raw verificado antes de reservar el bitmap.
  - Playlists con `URI="data:..."`/`skd:` (claves inline, FairPlay):
    java.net.URL lanzaba y el catch descartaba la playlist ENTERA — ahora
    los esquemas no-http pasan sin reescribir (servePlaylistRewritten y
    serveTokenPlaylist). serveCslTarget con cap de 16MB (buffer infinito
    = OOM).
  - `embedReferer` se limpia en cleanupResolver (un embed que intercepta
    media en su primera navegación firmaba ExoPlayer con el Referer del
    embed ANTERIOR → 403). `onVideoFound` filtra LAN/loopback/bait como
    onPlaylistFound (el bridge es visible para iframes de ads).
  - relayWebView: onPageFinished se dispara también tras error del main
    frame → relayReady=true con origen null y 502 eterno; relayMainFrameFailed
    lo evita + originUrl sin esquema rechazada antes de bindear (pantalla
    negra eterna). proxyEmbedGet usa pickHeader case-insensitive (casing
    variable de Chromium perdía UA/Referer → WAF 403).
  - **Electron**: waitUntil (cuenta atrás pre-partido FCTV) ya se propaga
    por toda la cadena resolveEmbed/playRelay (exoPlayer.js + wrapper
    VideoPlayer) — era código muerto en embed.cjs, los embeds FCTV caían
    a ventana interactiva. relay() re-chequea la sesión tras el await de
    carga (closeAll en la ventana devolvía 'playing' con URL muerta);
    AUTOPLAY_JS también en la ventana del relay (sin él entry.headers
    quedaba null → CDN rechazaba); TTL vod 45min→3h (una pausa larga de
    mpv mataba el relay → 410 eterno sin recuperación); streamType del
    medio real en la URL del relay (no hardcoded hls); cookiesFor solo
    del host del medio (las del embed se filtraban al CDN).
  - **resolver.js (plurtasko)**: embed69 decrypt loop con cap 40 + chequeo
    de abort (dataLink hostil = miles de crypto.subtle.decrypt en
    background); token doodstream con charset base64url ([a-zA-Z0-9]+
    casaba prefijo truncado); upstream filtra el primer <a href> por
    extensión de vídeo (podía ser navegación/logo).
  - Pendientes de esta ronda (no aplicados): redirects por hop en
    serveNative/serveDembed; respuestas duplicadas si write falla tras
    headers; petición upstream duplicada/triplicada por segmento; playlist
    cruda cuando dembed falla pero native da 200; writes del JS-bridge
    serializan el relay entero; MPD/DASH sin reescritura en relay nativo;
    window.open legit roto (propuesta: onCreateWindow con delegación al
    filtro); playEmbed sin mutex; mediaStarted invisible en iframes MSE
    opacos; cursor D-pad tras rotación; warpWebViewClient proxy stale;
    DEAD_LINK no detecta 404 HTTP reales; sonda liveM3u8 de vidhide
    consume tokens firmados; dedupe/caché de resolveEmbed inexistente.

- Auditoría reproductor embed (dic/2026) — aplicado:
  - **VideoPlayer**: los fallos fatales de embed (timeout/error/deleted en
    WebView visible, fallo de playEmbed/relay/torrent, ventana Electron)
    llaman ahora `tryAlternativeOrFail` — antes cerraban el player sin
    probar la siguiente fuente. El cierre deliberado del usuario (Back en
    el WebView) sigue cerrando sin buscar alternativa.
  - **Stall watchdog de 30s exento para embeds** (streamType embed/iframe):
    mataba cualquier espera pre-partido FCTV (waitUntil kickoff+90min) o
    captcha interactivo a los 30s — el flujo nativo tiene sus deadlines.
  - **'closed' espurio consumido por ventana** (suppressClosedUntil): el
    stopPlayback() intencional de las transiciones de fallback emitía un
    closed tardío (>1s, fuera del guard de tiempo) que cerraba el player
    con el relay recién arrancado.
  - **Electron**: el path embed registra setPlaybackStateListener —
    embed_webview_playing limpia resolvingEmbed/playerStalledRef (el
    overlay "Resolviendo vídeo…" quedaba pegado todo el playback porque
    play() solo resuelve al cerrar la ventana).
  - **electron/embed.cjs**: Range del player reenviado al CDN (el mp4
    progresivo bajaba entero por cada seek; el Range de la página se
    excluye de pickRelayHeaders — offsets incompatibles); redirects del
    relay con loop manual ≤5 hops revalidando IP privada por hop
    (ses.fetch seguía 302 a LAN a ciegas — SSRF); content-type dash+xml
    correcto para .mpd; handleRelayRequest(parsed, req, res).
  - **Android**: autoplay del embed desmutea en el tick siguiente una vez
    suena (flag __om — solo si lo muteamos nosotros; antes el vídeo del
    embed quedaba muteado para siempre); promoHeaders/probePlaylist con
    snapshot por request (dos media concurrentes pisaban el mapa antes de
    que el runnable del primero lo leyera → promoción con Referer/Origin
    cruzados → 403 del CDN).
  - OJO: la reescritura de playlists del relay Electron es por líneas —
    sirve HLS pero un MPD DASH saldría corrupto (limitación conocida, los
    embeds DASH son raros en la práctica).

- Descargas YouTube (vídeo/audio, dic/2026):
  - **YouTube ya no sirve progresivos muxed** a NewPipe (0 en 3 vídeos
    probados): `getVideoStreams()` vacío, solo `getVideoOnlyStreams()`.
    Vídeo = video-only mp4 + audio m4a bajados por separado y **muxeados
    con `MediaMuxer`** (`downloadHttp` con `audioUrl`, output mp4;
    MediaMuxer solo acepta avc1/hevc+aac → el picker JS filtra mp4+m4a).
    `audioStreams[]` nuevo en el resolve (plugin + Electron yt-dlp).
  - `direct:true` en `downloadHttp`/`fetchHttp` → **OkHttp con
    `proxySelector(NO_PROXY)`**. OJO: `URL.openConnection(Proxy.NO_PROXY)`
    NO bypassa `ProxyController.setProxyOverride` de WARP — las firmas de
    googlevideo van ligadas a la IP física y por el túnel daban
    403/"unexpected end of stream". El resolve NewPipe ya era directo.
  - `downloadRoots()`: `downloadsDir()` alterna en caliente custom↔interno
    según permiso/montaje — `listDownloads`/`deleteDownload` cubren TODAS
    las raíces (activo, interno, legacy, custom) o archivos "huérfanos"
    quedaban invisibles e imborrables.
  - Persist de la cola: `kind:'youtube'` guarda la watch URL (nunca la
    googlevideo firmada — caduca ~6h) y re-resuelve en cada start/retry.
- Auditoría completa del código (12 dominios, dic/2026) — lo más notable:
  - `netguard.js`/`isFetchableUrl` es el gate SSRF canónico: úsalo en
    cualquier fetch cuya URL pueda venir de contenido remoto (auxGet de
    ennovelas lo bypassaba; `proxied()` de tdtSpain envolvía URLs de la
    LAN en el proxy).
  - `withTimeout` de `src/utils/timeout.js` para cualquier await a plugin
    nativo que pueda no resolver (engine.stop, WebViewScraper, etc.).
  - Modales (`ui/Modal.jsx`) consumen también la tecla `Back` de
    mando/Android — sin ello la página de fondo procesaba el Back con el
    modal abierto.
  - Subs tmp de Electron (`octo-sub-*` en os.tmpdir) se barren en cada
    `player:add-sub` (>1h) — mpv lee el fichero al hacer sub-add.
  - `update:download`/`install` Electron: sha256 SIEMPRE del
    `lastUpdateCheck` capturado en main (nunca del renderer — downgrade
    attack); `install` solo acepta paths en `verifiedInstallPaths`.
  - SyncServer: `server` se asigna solo tras `start()` exitoso
    (BindException dejaba el campo muerto y el servicio no volvía a
    levantarse), `stop()` bajo el mismo SERVER_LOCK, `/pair` honra
    deniedIps, pairCooldown capado a 256.
  - AppUpdater receiver API<33 queda exportado — `handleInstallStatus`
    solo procesa sessionIds pendientes reales (un broadcast forjado con
    PENDING_USER_ACTION lanzaba startActivity con Intent del atacante).
  - window.open en Electron: solo abre el navegador si el referrer es la
    propia app (un iframe embed hostil abría dominios arbitrarios).
  - `mpv` IPC socket bajo directorio privado mkdtemp (0700) — /tmp es
    compartido; bare-names de `OCTOSTREAM_MPV` sanitizados antes de
    execSync. `--ytdl=no` en mpv (YouTube siempre por NewPipe/yt-dlp).
  - `matchingPlugins`: los ids `fctv-*`/`dlive-*`/`offside-*`/`matchora-*`/
    `trakt-*`/`plurtasko-*` (sin ':') se resuelven al plugin dueño —
    antes caían a TODOS los plugins compatibles.
  - `patron` del JSON remoto de tdtspain pasa por `safeRemoteRegex`
    (cap 400 + veto a grupos cuantificados anidados) — ReDoS del feed.
  - Descargas persistidas conservan `paused` (antes renacían `queued` y
    se auto-arrancaban al reabrir).
  - Scroll de LiveTV se guarda en scroll-throttle (pagehide no dispara
    en navegación SPA).
- Auditoría de aether/cloud-proxy (dic/2026, 2 tandas) — lo más notable:
  - Escalada masque→h2→mim→gool por SESIÓN (streak sin reset por spawn);
    antes la sonda reiniciaba aether cada ~30-40s y el streak nunca
    llegaba al umbral — WARP quedaba pinado en masque muerto.
    Ajuste estabilidad: el switch se VERIFICA antes de actuar — aether
    loguea "tunnel ended" también en re-handshakes que él mismo cura
    (churn MASQUE); si isTunnelAlive() pasa al llegar al umbral, la racha
    era ruido y se resetea sin tocar el túnel (matar ese túnel fijaba un
    protocolo peor 24h → "se reconecta solo").
  - `AETHER_WIW_INNER_PEER` solo para gool (el inner es endpoint WG del
    *gool*.toml; en mim era inválido y quemaba los 55s de presupuesto).
    Rotación de peers MASQUE excluye masque-h2 (h2 no usa AETHER_PEER —
    re-spawn con env idéntico). Wipe de aether.toml DESPUÉS de stopAether
    (aether lo re-escribe al morir) y una vez por PROCESO de app — hacerlo
    en cada connect cuyo primer intento fallara (caso rutinario con masque
    bloqueado) perdía el endpoint aprendido en cada reconnect. `wiw_inner`
    con TTL 14d + validación `host:port` + toml más reciente primero.
    `AETHER_IP=both` si la red
    no tiene IPv4 global (NAT64/IPv6-only).
  - AetherGuardService se arranca SIEMPRE en connect() (Android 12+
    prohíbe FGS desde background — el start fallaba en silencio) y su
    stopSelf() va DENTRO del hilo de kill en onTaskRemoved.
  - Sondas e2e con caché TTL + single-flight + jamás I/O en main thread;
    misses por histéresis de 3 (no markDisconnected directo desde
    shouldUseWarpProxy).
  - ExoPlayerPlugin: isWarpConnRefused detecta también SocketTimeout/
    SocketException al proxy (aether zombie); recovery por proxy caído
    aplica a VOD además de live; bypass directo solo si boundToWarp es
    FALSE explícito (fail-closed real); licencias DRM por el proxy salvo
    hosts geo; PiP usa la misma factory/política.
  - Electron `agentFor` fail-closed vía `aetherState.routingHeld` (antes
    el plano Node salía con IP real durante caída/reconexión).
  - TorrentEngine exige isLocalProxyUp antes de tocar el swarm (error
    explícito, no "timeout del magnet").
  - Zap nativo (LiveTV): streams embed se prefieren directos o se
    resuelven headless — un embed crudo moría en 3002.
- Auditoría cloud-proxy 3ª tanda + plurtasko (dic/2026) — lo más notable:
  - `STATUS_PROBE_LOCK` ya no retiene la sonda e2e (~26s → ANR en UI):
    flags atómicos; `getStatusSync` aún serializa sondas bajo el lock.
  - `getHttpProxy()` devuelve la addr mientras el plano proxy esté armado
    (`proxyPlaneArmed` tras las 6 props; `isFailClosed()` exportado) —
    cierra el split-brain donde ExoPlayer salía directo con la WebView
    fail-closed. PiP propaga `boundToWarp` (`pipWarpBound`/`pipUsedWarp`,
    swap en ambos sentidos); Cast/DLNA gateados cuando el stream es
    tunnel-bound.
  - Electron: `aetherConnect` ya no libera routing previo en catch
    (fail-open tras reconexión); `agentFor` fail-closed en `connecting`;
    `downloadHttp` agente por hop con flag `direct`; `openExternalPlayer`
    enruta la URL por el proxy local si el plano está armado; DLNA
    re-valida `sameHost` por redirect; `electron:build:arch` corre los
    fetch scripts (incl. `bundle-torrent`).
  - `warpStatus.isWarpRouteBound()` = ruta realmente bound al túnel (no
    solo connected) — sello `warpBound`/`resolvedViaWarp` en manager.js
    y exoPlayer.js. `ensureWarpConnected` también en Electron.
  - plurtasko: rotadores nuevos en repelishd (cinehdplus .org/.work),
    cuevana (wv3.cuevana3.eu), elitetorrent (.io), wolfmax4k
    (wolftorrent.com), doramasmp4 (.io); dontorrent +.bargains/.moi.
    `toLiveHost()` reescribe ids persistidos al host vivo. animed23
    `episode` coercionado a Number; doramaexpress descifra embed69 vía
    idProviders/datalink.js; doramasmpyt sonda eps hasta 60; vidrift
    ordena por `s.lang`; sessionDeadChannels resetea al reconectar WARP;
    idProviders/megaplay con timeout 20s (withCancelTimeout);
    UNPLAYABLE_HOSTS es la única lista premium (PREMIUM_HOST_RE);
    resolveEmbed69All solo emite http(s); findResolver prefijo ≥3 ('voe').
- Auditoría ExoPlayerPlugin (dic/2026, 4ª tanda) — lo más notable:
  - `isRemotePlaybackBlocked()` = boundToWarp==TRUE o (null &&
    isFailClosed): gatea Cast, DLNA (showDlnaScan y openDlna),
    sendPlayToOcto y openCastReceiverInBrowser — el dispositivo remoto
    descarga la URL con su stack → fuga + 403 en streams tunnel-bound.
  - `resumePlayWhenReady`/`resumePipPlayWhenReady`: handleOnResume solo
    reanuda lo que sonaba por voluntad del usuario (una pausa deliberada
    era pisada al volver de background/diálogos de permisos).
  - Clamp `direct`/`bypassVpn`→false en play/playPip/switchChannel si
    isFailClosed(); `boundToWarp` se re-sella tras el closePlayer()
    interno de openPlayer (el reset de closePlayer borraba el sello).
  - `stopEmbedRelay` resetea relayPort + cierra relaySinks/relayWebView;
    headlessWebView con onTouch consume todo (bloquea toques en el 1px).
  - `catch (Throwable)` en el runnable de openPlayer (un OOM del inflate
    mataba el proceso en main); retry de inflate tras gc+sleep.
    startAiAudioTap suelta tap + aiFrameThread/handler en el catch.
    closePlayer llama stopMiracastScan; dlnaSoap con disconnect().
  - Live: STATE_ENDED no deja overlay eterno; errores 30xx reintentan
    con el backoff IO; duración por ventana live; pendingSeekMs tardío
    aplicado en STATE_READY; Cast lleva streamType/resume/contentType.
  - Seguridad: createStreamHttpClient y la DRM factory lanzan si el
    stream está bound y getHttpProxyAddr() da null (antes NO_PROXY →
    IP real); httpGetText/httpPostText y redirects rechazan
    isLanUrl/isLoopbackUrl/isBaitUrl; subs de provider con mime raro se
    sniffan por extensión (el default TTML mataba el playback);
    `scrubMsgUrls()` reemplaza URLs por su host en mensajes de error
    enviados a JS (los dataSpec.uri llevan tokens firmados);
    probePlaylist re-chequea `done[]` en main antes del accept.
  - ExoPlayerPlugin (5ª tanda, menores): `openDlna` gateado con
    `isRemotePlaybackBlocked()` (reason `warp_bound`); `sleepTimerRunnable`
    removeCallbacks en `handleOnDestroy`; `adHosts()`/`loadChannelLogo`
    con try-with-resources; `seekTo` en live va a `seekToDefaultPosition()`
    (live edge, no borde de ventana); búsqueda/descarga OpenSubtitles
    bloqueadas si `isFailClosed() && getHttpProxy()==null` (OkHttp lee las
    props del sistema — con el plano caído salía directo).
  - CloudProxy: `AetherGuardService.startGen` — el hilo de onTaskRemoved
    (~6s de kill) solo para si nadie re-arrancó el FGS en la ventana
    (pause→resume rápido dejaba guardián zombi); `refreshExitInfo` usa
    `https://1.1.1.1/cdn-cgi/trace` (hostname → DNS del ISP fuera de WARP).
- Auditoría cloud-proxy + fugas (dic/2026, 6ª tanda, 4 agentes) — aplicado:
  - **Fuga**: `hostHasLabel` solo casa la etiqueta como SLD
    ("a.b.datadome.co" sí; "recaptcha.evil.com"/"x.datadome.evil.com" no —
    esos squats se clasificaban challenge host y proxyEmbedGet salía
    NO_PROXY bajo strict). `isChallengeHost` ahora lista dominios
    explícitos (recaptcha.net/.com, hcaptcha.com, datadome.co,
    captcha-delivery.com, arkoselabs.com, challenges.cloudflare.com).
  - **Fuga**: `isLoopbackUrl`/`isLanUrl` exigen literal IPv4 antes de los
    prefijos ("127.0.0.1.evil.com"/"192.168.evil.com" eran loopback/LAN →
    NO_PROXY). Redirects de `proxyEmbedGet`/`serveInjectedDocument` con
    loop manual ≤5 hops re-validando cada Location (un Location a LAN
    era SSRF sin filtro). `isPublicDestination` suma ::/96 (IPv4-
    compatible) y Teredo 2001::/32 (IPv4 invertida en bytes 12-15).
  - `protocolSwitching` se libera por `protocolSwitchGen` (gen del
    armado), no por la gen viva: un bump a mitad de switch lo clavaba
    true PARA SIEMPRE y la escalada masque→h2→mim→gool moría. Reset
    extra en connect-sweep/disconnect/killAetherProcess.
  - Re-checks de gen tras esperas largas antes de tocar el plano proxy:
    connect-catch post-stopAether, else de setAppProxy, setStrictMode
    needsClear/needsHold, killall -9 de killAetherProcess (mataba el
    libaether de una sesión NUEVA) y su markDisconnected(gen).
    runProbeAndCache solo cachea si la gen no cambió durante la sonda.
  - `markDisconnected`: emitStatusChanged FUERA de PROCESS_LOCK (el
    notifyListeners cruza el bridge) y strictKill leído bajo lock.
    `instance` estático liberado en handleOnDestroy. learnInnerPeer (I/O
    disco) fuera del hilo main del callback de setAppProxy. Watchdog de
    setProxyOverride emite clearProxyOverride (override tardío del
    provider podía aterrizar tras declararse fallido).
  - Menores: `sessionReconnects` ya no doble-cuenta en el switch;
    `wiwInner` re-expira en memoria (wiwInnerCachedAt); psi-servers.txt
    solo re-copia si el fichero es nuestro (marcador .bundled con la
    longitud) — la descarga remota de psiphon ya no se pisa; "PATCH"
    fuera de bodyMethod (setRequestMethod lo rechaza); stopRequested del
    FGS es AtomicBoolean.
  - Verificado en `.tmpcache/aether-src`: AETHER_EXIT_LOC compara en
    minúscula (exitLoc 'de'/'nl' OK) y el `//` de RemoteServerListURLs es
    verbatim de aether — sin cambios.
- Re-auditoría plurtasko + cloud-proxy (dic/2026, 7ª tanda, 4 agentes) —
  aplicado:
  - **elitetorrent muerto en producción**: `decodeAcortame` usaba
    `Buffer.from` (no existe en WebView/renderer — ReferenceError → catch
    → siempre null) y el rot13 era incondicional (magnets `zntarg:` y
    payloads en claro nunca decodificaban). Ahora `atob` + base64url como
    grantorrent, con salida en claro `^(magnet:|https?:)` o capa rot13.
  - **cinubo**: cuenta guardada (Ajustes → Cuentas → Cinubo,
    `octostream_cinubo_email`/`_pass`) → login programático `POST /`
    {_token,email,password,remember} antes del WebView — en dispositivo
    nuevo solo queda el código de 6 dígitos. Detector de 'device': la
    respuesta YA NO es #login-form (el x-data deviceLogin está siempre —
    no vale). Backoff por credenciales (`credsFailedKey` = email|pass) —
    un rechazo no re-POSTea en cada llamada. Fixes del audit: `tUrl`
    relativa → absoluteUrl (era fetchHtml("/t/…") → 0 streams siempre),
    `data-link-playback` acepta comillas simples (el markup real las usa).
  - **http.js direct-first**: `tryDirectFetch`/`postDirectFirst` solo
    aceptan `classifyResponse==='ok'` — un challenge CF/429/404/captcha se
    devolvía como "contenido" y cortocircuitaba TODA la cadena (WebView
    scrape podía resolver el challenge; captcha visible podía resolver el
    captcha). `postHtml` devuelve '' en blocked/cloudflare/ratelimit (la
    página de intercepción LaLiga llegaba al canal como HTML).
  - **index.js**: `resolveOne(s, sig)` con AbortController por embed — el
    race de 6s descartaba el resultado pero el PoW embed69/cadena de
    resolución seguía quemando CPU en background (×30 embeds). Timeout →
    abort real. `sessionDeadChannels` con TTL 15min (antes: un corte de
    red doméstico mataba el canal para TODA la sesión; el reset solo
    existía al reconectar WARP). `season`/`episode` NaN → return []
    (antes caía a episodes[0] = capítulo equivocado).
  - **http.js menores**: `retryViaWarp` prueba la salida actual antes de
    rotar (rotar quema IP sana); `pageCacheBytes` ya no drift (expiradas
    se eliminan al leer, re-set resta el length previo); `googleSiteSearch`
    con shortSignal 8s (r.jina.ai podía tardar 40s+).
  - **resolver.js**: bucle decryptAES embed69 cap 40 + abort check (página
    hostil con miles de embeds pinaba la CPU).
  - **CloudProxyPlugin**: `isPublicDestination` 64:ff9b:1::/48 — RFC 6052
    parte la v4 en bytes 6-7+9-10 con 'u' en byte 8 (validado fail-closed;
    un audit lo ubicó mal en 8-11). `protocolSwitchGen` reset en el catch
    de spawn-fail. `statusMisses` solo cuenta si `genAtStart==gen` (un
    miss medido en la sesión vieja no se imputa a la nueva).
  - **ExoPlayerPlugin**: `httpGetText` con redirect loop manual ≤5 hops
    (último fetcher con followRedirects ciego — SSRF residual);
    `isLoopbackUrl`/`isLanUrl` ahora parsean inet_aton REAL (127.1,
    0x7f.0.0.1, 2130706433, octales) + literales IPv6 ([::1], ::ffff:v4,
    fe80::, fc00::, NAT64/6to4/Teredo con v4 embebida) — clasificación
    PRECISA porque isLanUrl también decide "no proxear" en
    shouldUseWarpProxy (falso positivo = bypass del túnel con IP real).
    captcha-delivery.com permitido en headless nav.
  - Canales: `animed23` contBase → animed23.online (derivarlo de
    playerUrl apuntaba a play.animed23.com que no sirve contenedores;
    mytsumi muerto pasa a último recurso) + startsWith(slug+'-');
    `sololatino` matcher de botones tolerante (server-btn class O
    data-server-btn O data-player-*) + guard de episodio
    episodio-N|capitulo-N|NxM; `dramahood` getMeta tolera id :epN;
    `doramasmp4` type flip (catálogo SERIES→meta DORAMA) + types sin
    ANIME huérfano + guard kind:null; `cinezo` getStreams acepta signal.
  - Descartado: `recentPageMetas` de probeM3u8Quality como peso muerto
    (marginal); colisión de longitud en el marcador psi-servers
    (probabilidad ~0); campos stale en el hueco de killAetherProcess
    (cosmético — la sesión nueva los re-registra).
- Canal `allcalidad.js` reescrito (dic/2026): el dominio `.re` murió — el
  sitio oficial es `allcalidad.cc`, tema React "imnest" con API JSON
  pública `/api/rest/v1/` (search, listing?kind=movie|serie, content/{k}/{slug},
  episodes?item_id=N&season=S). player_url → videoapp.mov/e/… (embed
  vimeos.net con JWT) sale como streamType embed. Posters = CDN TMDB
  (image.tmdb.org/t/p/w500 + poster_path). Ahora también cubre series.
  `entrepeliculasyseries.nz` y `www2.pelisforte.se` son los dominios
  correctos y están vivos — varios ISP los bloquean por SNI/DNS (test
  desde España da reset TCP o "Página prohibida"; por WARP funcionan).
  `ennovelas`: el UA de DESKTOP_HEADERS estaba truncado (sin
  "(KHTML, like Gecko)") y el sitio devolvía 403 a cualquier fetch
  directo — UA completo de Chrome real y vuelve a funcionar (verificado
  en vivo: search 50 cards + streams vk/uqload).
- Auditoría live plurtasko (dic/2026, 79 canales × 3 búsquedas + streams,
  4 agentes) — resultado: 41 OK, ~20 FAILs ambientales (SNI-reset del ISP
  → van por WARP; CF challenge → va por WebViewScraper). Fixes reales:
  - `doramasmp4` REESCRITO: el sitio migró a SPA Next.js + GraphQL
    (user-api.seriesapi.co); rutas /doramas/, /peliculas/, /capitulos/ y
    links en JWT embedshortener.co/e/. El catálogo -anime desapareció;
    hay -variedades nuevo ({isTVShow:true}).
  - `areshd`: la búsqueda existe como ruta path `/search/{q}` (no
    /search?q=) — cuevananext ganó opción `searchStyle:'path'`.
  - `cinezo`: search implementado contra `/api/search` (JSON TMDB del
    SPA — antes devolvía [] "SPA client-side").
  - `dramahood`: posts migraron a subtype `series` — search usa
    `/wp-json/wp/v2/search`; hub de episodios en `/series/{slug}/`.
  - `animed23`: el sitemap ya no indexa películas (`capitulo/{slug}-YYYY`)
    — match ampliado + suplemento desde li.asan-episodio-item de la ficha;
    container.php ahora exige `&lang=` (selector a.d23-language-option);
    mytsumi.com murió → contenedor en animed23.online con fallback.
  - `sololatino`: el guard anti-ficha rechazaba /serie/…/episodio-N (0
    streams en TODAS las series); rediseño Tailwind → botones
    .server-btn[data-player-token][data-player-model] por lang-group +
    POST /api/player-url con X-CSRF-TOKEN (baile Sanctum); embeds de
    hoster ya no pasan por resolveEmbed69All.
  - `grantorrent`: rotación oficial Telegram → .fyi/.quest delante;
    .wf NXDOMAIN fuera. `elitetorrent`: .com resucitó primero, .io caído.
  - Falsos negativos del harness (search OK, 0 streams pasando el id de
    SERIE sin episodio): doramasflix, doramasyt, kissasian,
    seriesdonghua — el flujo real search→getMeta→episodes→getStreams
    funciona. Canales sin search() son por diseño (megaplay=idProvider,
    cuevananext hasSearch, dooplay factory).
  - Dominios verificados vivos (no tocar): cuevana3.eu→wv3, cuevana3.one,
    entrepeliculasyseries.nz, gnulahd.nu, homecine.to, megadede.mobi,
    mundodonghua.xyz (mirror oficial del .com), pasateatorrent.org,
    pelisforte.se (geo-wall), pelisgratishd.zip, pelispedia.mov,
    pelisplushd.la, repelis28.org, cinehdplus.org, verpeliculasultra.com,
    doramaexpress.com (503 transitorio), rarovhs.com, cinemitas.org,
    verpeliculasonline.net, verpelis.gratis, detodopeliculas.nu,
    documaniatv.com. pelisgratishd.one EXPIRADO (no usar).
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
- Minería plugins Nuvio/VyseTV (dic/2026) — subsistema
  `plurtasko/idProviders/`: resolvers por **TMDB/IMDb id** sin búsqueda por
  nombre, corridos por index.js en paralelo a los canales cuando el item
  trae tmdbId (imdbIdPromise ya existía). Providers portados:
  - `moviebox.js` (API aoneroom firmada: x-client-token md5(ts rev) +
    x-tr-signature `ts|2|base64(hmacMD5(canonical, CLAVE))`; token JWT del
    header `x-user` de ranking-list; dubs[] lleva versiones españolas con
    subjectIds propios → play-info por cada una). Crypto puro JS en
    `src/utils/hash.js` (md5Hex + hmacMd5Base64, sin node:crypto).
    Los mp4 salen de macdn.aoneroom.com con headers del cliente web
    (Origin/Referer moviebox.ph + signCookie si la hay).
  - `vidrift.js` (7movies.ac → embed.vidrift.net: `/api/boot/{movie|tv}/…?shell=1`
    con `x-embed-parent` → bigbangUrl/vexonUrl/orionStreams + playbackToken;
    `/api/source/…?token&provider&parent` cuando BigBang no trae ES. Los
    masters HLS se leen para detectar pistas de audio ES).
  - `embed69.js` + `xupalace.js` — MISMO backend (xupalace.org migró al
    motor embed69): página con `let dataLink = [{video_language,
    sortedEmbeds:[{servername,link}]}]` + `LINK_CHALLENGE`/`LINK_SALT`
    inline; key AES = SHA-256(challenge+salt), link = base64(IV‖AES-256-
    CBC(url)) — TODO WebCrypto, el PoW viejo desapareció. Helper
    compartido `datalink.js`. Las URLs descifradas (voe, hglink=
    streamwish, vidhide, vidhigh-player) salen como streamType 'embed'
    para resolver.js/WebView. Sonda: `LIVE=1 npx vitest run
    src/plugins/bundled/plurtasko/idProviders/idProviders.live.test.js`.
  - Muertos (no reintentar): vidlink (API 404), videasy (522+seed 404),
    vidfast (formato cambió), tioplus, vimeus, pelisgo-latam, unlimplay,
    pelishax, rcn, plutotv (Pluto exige boot.pluto.tv propio), veronline,
    seriesmetro, vitaminagg, cinehax, playx, PlayHubMax/VidEasy-Latino.
  - Canal `pelis182.js` (pelis182.net, tema WP "cinema-neon"): cards
    `<article class="p182-card">` href+aria-label (series = slug
    -temporada-N); ficha → iframe paulinito.com/player/{hash}/ cuyo
    jwplayer inline lleva `sources:[{"file":"…m3u8"}]` — se extrae por
    fetch directo (sin WebView) + tracks .srt. Catálogos /catalogo/ y
    /category/series/ con /page/N/. Series: un player por temporada
    (no hay páginas por episodio).
- Canal `cinubo.js` (arbusto-ly.abalos.eu — ex-Seriesly, Alva Majo) —
  **login-wall total** (dic/2026). Laravel+Livewire+CF Turnstile:
  - La contraseña sola es RECHAZADA en dispositivo nuevo ("Confirma el
    acceso por correo"); el login exige magic-link (email con enlace o
    código de 6 dígitos). Turnstile solo pasa en WebView real.
  - `WebViewScraperPlugin` ganó `openInteractive({url,authExpr,
    timeoutMs})`: saca el WebView 1x1 a pantalla completa por encima de
    la app con botón nativo CERRAR; evalúa `authExpr` cada ~1.2s y se
    cierra solo al ser truthy (resolve `{authenticated}`). La cookie
    `seriesly_session` (.abalos.eu, 30d) queda en el CookieManager
    compartido → `fetchViaWebView` la siembra al jar de http.js.
    Wrapper JS `openInteractiveWebView` en http.js (single-flight).
  - Marcadores: authed = `window.userId = 'NNN'`; wall = `id="login-form"`
    (+userId=null). `ensureSession` (single-flight, TTL 15min):
    fetchHtml → fetchViaWebView → openInteractive (backoff 15min si el
    usuario cierra sin entrar).
  - Búsqueda: POST `/api/search/posts` `{query,page,_token}` +
    `X-CSRF-TOKEN` (meta csrf-token de cualquier página) → posts[] con
    `link` /p|s|a/{slug}, `type`, `tmdb_id` (va a `#tmdb=` en item.url
    para `extractId`/validateById). Catálogos /peliculas /series /animes
    (cards `<a class="block relative" href>`; páginas 2+ son Livewire
    loadMore — no portado). Episodios `/{kind}/{slug}/{S}x{E}`.
  - Streams: `<tr data-server data-quality-name data-language>` +
    `data-link-playback` JSON → GET `/t/{token}` → `{"e":"<iframe src>"}`
    → embeds luplaylu/lulustream/voe/vidmoly/streamtape/firestream
    (ranking ESP>LAT>VOSE + calidad, cap 12, /t/ en tandas de 4).
  - **Solo Android**: sin WebView no hay sesión → devuelve [] en desktop.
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
- Tanda FMHY segunda oleada (dic/2026) — canales `dramahood.js`,
  `pelisforte.js`, `cinezo.js`:
  - `dramahood` (dramahood.mom): clon dramacool sub ingles. WP REST
    abierto (`/wp-json/wp/v2/posts?search=`) para busqueda; episodios
    cross-linked en cualquier pagina de episodio; player unico vidnest
    (SPA Next.js multi-fuente — embed WebView). El search AJAX del tema
    carga por JS — usar WP REST, no `/?s=`.
  - `pelisforte` (www2.pelisforte.se): tema torofilm, home señuelo — el
    sitio real arranca en `/portal003/`. Players por idioma: divs #ln0
    latino/ln1 castellano/ln2 sub con `<a href="#options-N">` +
    `span.server`; el iframe de options-N es mp4.nu/?h={hash} click-gate,
    pero `mp4.nu/r.php?h={hash}` devuelve 302 directo al embed real
    (vidara…) — se emite r.php como embed y la redireccion ocurre sola
    en el WebView. OJO: parsear los grupos lnN por posiciones, no por
    regex acotada en caracteres (falla cuando hay un solo idioma).
    Series en `/serie/{slug}`, episodios `/episodio/{slug}-{S}x{E}`.
    crisanimex descartado: enlaces de descarga mediafire/mp4upload
    protegidos, cero streaming.
  - `cinezo` (cinezo.st): agregador embeds por TMDB id con /kdrama.
    Anti-bot cookie+reload trivial (`czh=hex` — la fija el propio
    challenge, releerla si rota). Search es SPA client-side — canal
    solo de catalogo. Meta tv: `episode_count` por season en el payload
    RSC de Next. Streams: player.cinezo.live/embed/movie|tv/{id}/{s}/{e}
    (403 sin referer — embed WebView).
- DixMax APK 2.4.1 decompilada (dic/2026) — NO es scrapeable:
  backend propio crowdsourced (los enlaces los suben usuarios, campo
  `autor_name`), no scrapea otras webs. API `{host}/api/v1/get/` con
  endpoints `ficha|links|search|episodes/a24ff7acd3804c205ff06d45/`
  (api key estatica compartida) + login con sid obligatorio.
  Host vivo dictado por Firebase Firestore collection `endpoint`
  (proyecto dixmax-270f5, api key en strings.xml de la apk); fallback
  hardcoded dixmax.co ya NXDOMAIN. El doc actual apunta a google.com:
  kill-switch — la v2.4.1 esta muerta server-side ("soporte version
  antigua llego a su fin", Telegram @dixmaxappsoficial). La extraccion
  de streams la hace una app compañera aparte (com.asizesoft.pvp.android)
  que no va en la APK. Enlaces cifrados que se abren via dixmax.cc/rl/?c=.
  Conclusion: integracion inviable sin cuenta registrada + reverse
  de la version nueva + extractor externo — descartada definitivamente.  - Cambio de contraseña: el sitio no separa "cambiar" de "recuperar" —
    ambos usan el email de reseteo. La landing tiene deep-link `/?forgot=1`
    (verificado en auth-guest.js: foca el campo email + envía a
    /recuperacion-password). `openCinuboPasswordReset()` lo abre en el
    WebView interactivo; botón "Cambiar contraseña" en Settings junto a
    "Crear cuenta" (`openCinuboRegister` → `/?tab=register`).

- Canal `detodopeliculas.js` (dic/2026, NO usa la factory dooplay — markup propio):
  - Cards: `<a class="hv2-card">` (no `<article>`); series: `<a class="fv2-epcard">`
    con data-ep (post id ajax) + data-servers JSON inline.
  - Players: `window.FV2_PL={post,servers[]}` es objeto JS con claves SIN
    comillas — post por regex, servers sí es JSON. POST
    `admin-ajax.php doo_player_ajax&post&nume&type=movie|tv` (episodios=tv).
  - GETs de página: challenge CF gestionado (403+jsd) — WebView/solver.
    POST al ajax pasa directo PERO sin sesión validada devuelve señuelo
    `wp-content/uploads/epix/aviso.mp4` — filtrarlo siempre; fallback
    `postViaFlareSolverr` (request.post) en http.js cubre fuera de Android.
  - `classifyResponse`: la heurística CF-localizada (location.reload +
    "Un momento") exige ahora `length < 50000` — páginas reales grandes
    con overlays "un momento por favor" daban falso 'cloudflare'.
- Tanda FMHY 2ª parte dic/2026 — canales `subtituladas.js` y `kisskh.js`:
  - `subtituladas` (subtituladas.com): DooPlay puro via factory
    (paths movies=`pelicula`), contenido VOSE subtitulado castellano.
    Solo peliculas — /series/ y /tvshows/ existen pero vacias.
    Live test 3/3: `LIVE=1 npx vitest run src/plugins/bundled/plurtasko/channels/subtituladas.live.test.js`
  - `kisskh` (kisskh.co): EL grande de doramas sub ingles (kdrama/jdrama/
    cdrama+anime). SPA Angular pero API JSON abierta en /api/DramaList/:
    `MostView?ispc=true&c=N` (20/pag, el param es c no page), `LastUpdate`,
    `Search?q=`, `Drama/{id}` (episodes[] {id,number,sub}). Streams: el
    endpoint Episode/{id}.png exige kkey de fingerprint AES client-side —
    ni kisskh-dl (debakarr) lo revirtio, usa playwright. Se emite la watch
    page `/Drama/{slug}/Episode-{N}?id={dramaId}&ep={epId}&page=0&pageSize=100`
    (slug cosmetico, valen los params) como embed WebView; el video final
    es mp4/m3u8 directo en CDN videodelivery (.top/.shop) sniffeable.
    Subtitulos EN via /api/Sub/{epId}?kkey= — AES key 8056483646328763
    iv 6852612370185273 (99% titulos, kisskh-dl) por si algun dia se
    quieren bajar para traducir con IA.
  - Descartados en la sonda (no reintentar): cinubo (login-wall),
    vysetv.cc (es una app, no web), fukou-da (foro SMF), zonaleros/
    seireshd/relampagomovies (Cloudflare 403 incluso por tunel WARP),
    mirandopeliculas (NXDOMAIN), retrocanal/ivanime/az-animex/daemonanime/
    cine24h/latinomegahd/japanpaw/hackstore/descargasdd (DDL Mega/Mediafire/
    Drive/1fichier — mismo motivo que dw-anime/sphinxanime), myasiantv
    (challenge JWT js en cada carga), dramacool.com.tr → ww5 mirror vivo
    pero contenido ya cubierto por dramahood.
  - 1fichier definitivamente muerto como fuente (sonda de 3 proyectos
    bypass): detecta IPs profesionales/proxy/VPN y exige CDN credits;
    los proxies publicos que rotan esas tools son justo lo que bloquea.
    Unica via real: debrid (AllDebrid/Real-Debrid lo soportan).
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
    `sphinxanime` (Mega/Drive), `crisanimex` ("Anime x MEGA x MediaFire" —
    enlaces protegidos de descarga, cero streaming).
    Ninguno de los candidatos FMHY es DooPlay real — cada uno lleva tema
    propio o ni siquiera WordPress, y WP REST esta capado en todos.
- Tanda FMHY dic/2026 (2a parte, a peticion del usuario) — `dramahood.js`,
  `pelisforte.js`, `cinezo.js` (los dos ultimos DNS-bloqueados por el ISP:
  analisis via WARP-en-PC o tunel del Pixel; en produccion pasan por el
  egress WARP del cloud-proxy):
  - `dramahood` (dramahood.mom): clon dramacool, doramas/movies/shows SUB
    INGLES (el usuario lo pidio igualmente). WP REST abierto:
    `/wp-json/wp/v2/search` + `/posts/{id}` para busqueda/meta. Episodios:
    pagina propia por episodio con iframe `vidnest.fun/tv/{tmdb}/{s}/{e}`;
    vidnest es SPA Next.js — se emite como embed/WebView.
  - `pelisforte` (www2.pelisforte.se — OJO: la home raiz es portal señuelo,
    el sitio real vive bajo `/portal003/`; las rutas de contenido
    `/pelicula/{slug}` y `/episodio/{slug}-{s}x{e}` cuelgan de la raiz).
    Players server-rendered: iframes `mp4.nu/?h={b64}` por `#options-N`;
    tabs de idioma `<span tab="lnN">` (Latino/Castellano/Subtitulado) mapean
    a grupos `<div id="lnN">` con etiquetas `<span class="server">`.
    Cadena: mp4.nu click-gate → `r.php?h=` → 302 directo al hoster
    (vidara.to etc.) — se emiten las URLs `r.php` como embed WebView sin
    resolver. parsePlayers va por posiciones (un capture de ventana fija
    truncaba paginas de un solo idioma).
  - `cinezo` (cinezo.st): anti-bot cookie `czh=1a2655a2ca` + reload —
    bypass mandando la cookie en extraHeaders de fetchHtml. Agregador por
    TMDB id: `/movie/{tmdb}`, `/watch/tv/{tmdb}/{s}/{e}` con embed
    `player.cinezo.live/embed/...` (JS-ofuscado → embed WebView). Seasons/
    episode_count parseables del payload RSC (`episode_count":N` en
    `self.__next_f`). Tiene seccion /kdrama.
  - BUG FIX plurtasko `index.js`: el filtro de candidatos para movie/series
    excluia TODO canal que declarara ANIME en types — lamovie (movies+series
    +anime+novelas) nunca participaba en busquedas de peliculas/series.
    Ahora solo se excluyen canales anime-centricos (types ⊆ {ANIME,DORAMA}).
- Tanda Alfa/Balandro ES+estrenos (dic/2026) — 11 canales nuevos portados
  de `plugin.video.{alfa,balandro}/channels/`:
  - `allpeliculas.js` (allpeliculas.*): clon EXACTO de lamovie — misma
    `/wp-api/v1/` API; el search exige `filter={}` en la query.
  - `allcalidad.js` (allcalidad.re): API JSON `/api/rest/{listing,search,
    player?post_id=X&_any=1}`; solo peliculas.
  - `cuevananext.js`: FACTORY para clones cuevana-3 Next.js
    (`__NEXT_DATA__` → thisMovie/thisSerie → `videos.{latino,spanish}` →
    `player.php?h={token}` intermediario que lleva la URL real del hoster).
    Dos estilos de ruta: 'slug' y 'id' (items sin `slug.name` — parsear
    `url.slug` tipo `movies/258193/x`). Canales: `areshd.js` (areshd.com,
    sin endpoint de busqueda) y `cuevanamx.js` (cuevana-3.mx, `/search?q=`).
  - `mirandogratis.js`: `<article>` + iframes `id="op`; lang de
    `<strong>Audio</strong>`.
  - `srnovelas.js` (srnovelas.com): novelas; eps de bloques
    `ul.su-posts` por temporada; streams de `data-title="Opción` +
    `?do=watch` POSTs; rewrites api.mycdn.moe/uqlink→uqload,
    ennovelas/novelas360→waaw.to.
  - `cinelibreonline.js`: Blogspot — ojo, `fetchHtml` con UA movil recibe
    la plantilla movil (no la desktop con `post-title`); posts divididos
    por `post-body`; stream = embed YouTube (normalizeServer→embed).
  - `homecine.js` (www3.homecine.to): tema propio tipo PsyPlay —
    `les-content` con `/episode/{slug}-temporada-{s}-capitulo-{e}`;
    streams = embeds fastream.to literales en `div#tabN` (NO es DooPlay
    puro: no usa admin-ajax). Titulo de serie desde
    `itemprop="image" title=`.
  - `cuevanavip.js` (ver.cuevana3.one): WP torofilm. Eps
    `/episode/{slug}-{s}x{e}/`; players `?trembed=N&trid=X&trtype={1|2}`
    → iframe `links.fiuxy2.com/play/*.html` → `data-src` embeds directos
    (lang en `#lang=LAT`). Busqueda = API JSON `wp-json/c3/v1/buscar?q=`
    (en c3Data del theme, NO `?s=`).
  - `megadede.js` (megadede.mobi): el clon grande de Megadede —
    peliculas+series+animes. `<article class="mv">` con `a.lnk-blk`;
    OJO: el id debe llevar la URL ABSOLUTA (con relativa falla getMeta/
    getStreams). Ficha → iframe `/vidurl/{ttID}/` (pagina embed69 con
    LINK_CHALLENGE+dataLink) → `resolveEmbed69All` hace toda la cadena y
    devuelve {server,url,lang}. Episodios: la ficha solo tiene anclas
    `#s{S}-e{E}` (data-episode-link, data-season/episode) — la API
    `/api/episodio/{serie|anime}/{slug}/{S}/{E}` devuelve JSON-DENTRO-DE-
    JSON (string escapado, doble JSON.parse) cuyo `html` lleva el iframe
    /vidurl/ del episodio. Live test:
    `LIVE=1 npx vitest run channels/megadede.live.test.js`
  - Descartados: `pelisplus` (ya cubierto por pelisplushd.js),
    `cinematteflix/cinematte.com.es` (blog de critica de cine — cero
    enlaces de streaming).
- Tanda FMHY solver Byparr (dic/2026) — sonda multi-agente de la lista
  espanola por el VPS del usuario (Byparr en `62.83.18.120:8192`, mismo
  API `/v1` que FlareSolverr). Canales nuevos:
  - `detodopeliculas.js` (detodopeliculas.nu): dooplay-child con markup
    propio — cards `a.hv2-card`, `window.FV2_PL` con claves SIN comillas
    (regex, no JSON.parse), episodios `a.fv2-epcard[data-ep,data-s,data-e,
    data-servers]` → POST `doo_player_ajax&type=tv`. POST directo llega
    pero sin sesion validada devuelve señuelo `/epix/aviso.mp4` (filtrar);
    fallback ficha-embed si nada resuelve.
  - `fuegocine.js` (fuegocine.com): cards `.single-video` →
    `/movies|shows/details/{slug}/{id}`; catalogo `/movies|shows?page=N`;
    busqueda `GET /search_elastic?s=` (fragmento); player
    `/movies/watch/…` o propia pagina de episodio `/shows/{slug}/{NNxNN}-{t}/{id}`
    → divs `container-serverN` con iframes de hosters directos (duplicados
    por breakpoint — dedup). Temporadas `/shows/{slug}/seasons/temporada-N/{id}`.
    `og:image` llega buggeado (`host/https://tmdb…`) — strip prefijo.
  - `verpeliculasonline.js` (verpeliculasonline.net): DooPlay factory
    (movies=`pelicula`, sin series) + fallback ficha-embed: CF da 403 a
    los POST de admin-ajax y Byparr no soporta POST.
  - `pelispediais.js` (pelispedia.is): REEMPLAZA al viejo `pelispedia.js`
    (mismo host, implementacion torofilm nueva — 5/5 live). Catalogos
    `/cartelera-peliculas|series/`; temps extra por ajax
    `action_select_season`; `#options-N` iframe `?trembed=N&trid=&trtype=`
    resolvible server-side → fastream.to.
  - `verpeliculasultra.js`: DLE, SOLO peliculas. Fichas `/{genero}/{id}-{slug}.html`;
    busqueda SOLO POST `/index.php?do=search` (`do=search&subaction=search&story=`);
    streams `.tabs-sidebar-block#tsN .play-btn-cont[data-src]` → hglink.to/
    vpge.link; idioma por `a[href="#tsN"]` (ids NO correlativos).
  - `areadocumental.js` (area-documental.com): documentales, catalogo
    `/index.php?page=N` 0-based (6/pag) y `/resultados.php?genero=X`;
    buscar=`?buscar=`; ficha `/player.php?titulo=` → JSON-LD contentUrl
    = MP4 directo auto-hospedado + tracks .srt (emitidos como subtitles).
    Acotar cards a `wthree-top-news-left` (sidebar cuela otros generos).
  - `elvideoclubargento.js`: SPA 1-pagina, `const MOVIES=[…]` (3.5MB,
    ~3.265 cine argentino) — parsear el array (walk de []), no el DOM;
    `l`=ok.ru/video→videoembed / drive; catalogos = `SECCIONES` curadas.
  - `zoowomaniacos.js`: API `POST /alternativo3/server.php` campo
    `metodo` (`ObtenerListaTotalAlternativo` catalogo con limit/limitant/
    order, `ObtenerDataPeli` ficha → `idioma` JSON con embeds ok.ru
    directos). testplayer.php lleva reCAPTCHA → fetchHtml la desecha.
  - `cinehdplus.js` (cinehdplus.org — revomovies, NO confundir con
    repelishd/cinehdplus.surf): CF gestionado → solver. Cards
    `a.group…` con cola `<p class="text-xs…">TITULO</p>`; paginas
    `/peliculas|series/page/N/`; eps `/episodio-{id}/{slug}-SxE/`; player
    `button.player-tab[data-url="//api.cinehdplus.org/ir/player.php?h=…",
    data-domain,data-lang]` — emitir URL completa como embed
    (data-type="trailer" = YouTube, descartar).
  - `streamxhd.js`+`angulismotv.js` (deportes/TV live): implementados y
    verificados pero RETIRADOS a peticion del usuario (commit posterior).
    Notas utiles si se reactivan: streamxhd consume `/eventos.json` y
    emite `streamxhd1.com/liveN.php?stream={id}` con referer obligatorio;
    el id era `sxhdtv` porque `streamxhd` colisiona con el plugin bundled
    (matchingPlugins rutea por prefijo). angulismotv lee
    `raw.githubusercontent.com/tadeoallende/repos-web/…/datos.json`
    (events[]+channels[].options[].iframe). Con CHANNEL en types hace
    falta ademas declararlo en el manifest de plurtasko.
  - FIX transversal: `classifyResponse` marcaba 'cloudflare' cualquier
    pagina con `location.reload`+"un momento" — ahora exige <50KB.
    `postViaFlareSolverr` (http.js) para POST por solver.
  - **Byparr NO soporta request.post** (cmd ignorado, siempre GET —
    mantenedor lo declara out-of-scope; PRs #314/#457). Canales que
    dependen de POST tras CF no resuelven streams en desktop+Byparr —
    por eso el fallback ficha-embed. Con FlareSolverr real si funciona.
  - Descartados de la sonda: zinfinal, pelisenhd.org, pelisgo.online,
    zona-leros.com (CF duro incluso para Byparr), asialiveaction,
    infinityanime (522), sinsitio.site (DDL torrent), aether.ist (SPA
    providers), 7movies.ac (SPA ingles), gatonplayseries/compucalitv
    (DDL), tele-libre.live (streams solo via JS pesado).
- Plano fallback psiphon (dic/2026) — cuando TODA la cadena WARP
  (masque/h2/mim/gool) falla, CloudProxyPlugin levanta psiphon-tunnel-core
  como ultimo egress. Mismo modelo userspace y MISMOS puertos 1819/1820,
  asi que ProxyController/isSocksProxyUp/reporte a JS no cambian.
  Verificado end-to-end en Pixel: tunel en ~3s y trafico real por el proxy.
  - Binario: compilado de Psiphon-Labs/psiphon-tunnel-core (ConsoleClient)
    con Go 1.27.5 a `jniLibs/<abi>/libpsiphon.so` en las 3 ABIs:
    - arm64-v8a: `GOOS=android GOARCH=arm64 CGO_ENABLED=0 -ldflags="-s -w"`
      (24MB, linker interno → align=0x10000 nativo).
    - x86_64 / armeabi-v7a: el linker interno no soporta PIE en esas ABIs →
      enlazado externo con NDK r26d (API 24):
      `GOOS=android GOARCH=amd64 CGO_ENABLED=1 CC=<ndk>/x86_64-linux-android24-clang
      -buildmode=pie -ldflags="-s -w -extldflags=-Wl,-z,max-page-size=16384"`
      (x86_64 sí lleva max-page-size 16K; arm32 se queda en 4K — los kernels
      de 16KB no ejecutan userspace de 32 bits).
    Checksums de los .so nativos en capacitor-plugins/cloud-proxy/android/src/main/jniLibs/SHA256SUMS.txt — actualizar al recompilar.
    Parches en fuente necesarios (documentados, replicar al actualizar):
    1. (OBSOLETO — upstream migró a `wlynxg/anet` v0.0.5 que ya no usa
       linkname; solo aplica si se vuelve a `inetaf/anet`) vendor anet
       `interface_android.go`: extirpar los
       `//go:linkname zoneCache net.zoneCache` — la muralla linkname de
       Go 1.23+ rechaza la referencia y no linka.
    2. `psiphon/common/parameters/parameters.go`: default de
       `DNSResolverAlternateServers` a 8.8.8.8/1.1.1.1/9.9.9.9/8.8.4.4 —
       Android no tiene /etc/resolv.conf y el resolver Go sin CGO no lee
       net.dns1, sin el parche psiphon no resuelve NADA (verificado).
  - Config en startPsiphon: canal generico FFFFFFFFFFFFFFFF (el mismo que
    usa Aether para --handshake-via), server_list publica firmada de
    Psiphon, protocolos vigentes (los CDN/TAPDANCE/CONJURE ya no existen
    upstream — los quitan del LimitTunnelProtocols o la config no carga).
  - `psi-servers.txt` (asset, 1.1MB): 423 server entries extraidas de la
    server_list firmada — zlib inflate → JSON → el campo `data` ES la
    lista (hex-lines, NO base64). Arranque sin depender de la descarga
    remota, que en contexto de app llegaba corrupta al disco ("illegal
    base64 data at input byte 731", determinista — sospecha: resume
    download; nunca root-caused porque las embedded lo hacen irrelevante).
    Para refrescarla: descargar
    `https://s3.amazonaws.com//psiphon/web/mjr4-p23r-puwl/server_list_compressed`,
    zlib.inflate → JSON.parse → volcar `data` verbatim al asset.
  - Deteccion de tunel: el listener sube al instante pero el data-plane
    solo vive tras `"noticeType":"Tunnels"` con count>=1 (hilo de logs).
  - OpenVPN quedo descartado como fallback: es imposible en userspace
    (exige tun/VpnService) y Aether no lo soporta — psiphon es la respuesta
    que el propio Aether endosa (lo compila en psiphon-build.sh y lo usa
    para --handshake-via).
  - BUG FIXES verificados en Pixel (dic/2026, build de test con cadena WARP
    vaciada para forzar el fallback):
    1. getStatus miraba solo aetherProcess para processAlive — con psiphon
       activo reportaba connected=false permanente aunque el tunel pasara
       trafico. Ahora mira psiphonProcess cuando psiphonActive.
    2. killAetherProcess (onTaskRemoved del guardian) no mataba el proceso
       psiphon — huerfano vivo tras cerrar la app.
    Verificacion e2e en la app: connected:true protocol:psiphon, scraping
    de canales por el tunel (fuentes vidhide/voe/streamwish listadas en
    ficha), HLS real reproducido en ExoPlayer (test-streams mux) con
    conexiones ESTABLISHED al 1820 en netstat. ~5 Mbps throughput
    (speed.cloudflare.com) — suficiente para 1080p. Salidas psiphon rotan
    solas (visto ES/MAD y GB/LHR en la misma sesion). OJO: voe/vidhide
    fallaban igual por el tunel que en directo — hosters caidos, no culpa
    del plano (el embed de vidhidepre daba el mismo 301 en ambos).
- Pipeline plurtasko — lección clave (dic/2026): los items de search
  DEBEN emitir `url` — sin ella `if (!match || !match.url) return` descarta
  el match en silencio y el canal nunca aporta streams en fichas TMDB aunque
  busque perfecto. Además: para que un canal de doramas participe en fichas
  TMDB de series asiáticas debe declarar SERIES en types (el filtro dorama
  exige types.includes(SERIES) && !ANIME) — DORAMA solo no basta. kisskh y
  dramahood corregidos con ambos fixes; verificado end-to-end en Pixel:
  Revenged Love E1 → embed WebView kisskh computa el kkey → sniffa
  hls.cdnvideo11.shop/.../Ep1_index.m3u8 → reproducción real en ExoPlayer.
- Canal kissasian (dic/2026) — kissasian.com.gr, rebuild WordPress del
  kissasian clásico (kdrama/cdrama/jdrama sub EN). Lo mejor de la tanda FMHY:
  streams HLS DIRECTOS sin WebView ni crypto — la página de episodio lleva
  `player_embed.php?episode={numId}` en catalog.dramavibe.cfd y
  `player_source.php?episode={numId}` (mismo host, referer del embed)
  devuelve {"src":m3u8,"list":[mirrors]} en CDN propio (cdn.dramav2.xyz /
  cdn.drama3.click). Ojo: el `?s=` del tema es decorativo (devuelve el home
  para cualquier query) — la búsqueda real es la API REST de WP
  `/wp-json/wp/v2/series?search=`, precisa y con entradas separadas por
  temporada ("Squid Game Season 3 (2025)"). Las series viven en
  `/series/{slug}/` pero los episodios son posts raíz
  `/{slug-con-year}-episode-{N}/` listados en la ficha. Verificado en Pixel:
  cascada nombre ES → original coreano → inglés funciona, pipeline completo
  hasta player_source 200.
  - Descartados de la misma tanda (no reintentar sin motivo): myasiantv.com.bz
    (parece clon de la misma red pero NO — usa embeds zumivids.com de terceros
    y las fichas no listan episodios server-side), kissneo.co (episodios por
    JS, server-rendered pero sin markup de episodios), dramanice.boo (lento/
    no responde), dramahq/kissbae/asiaflix/dramafren (Cloudflare challenge
    duro), goplay.su (404 muerto), einthusan (contenido indio, fuera de
    alcance).
- Canal cuevana3 (dic/2026) — cuevana3.eu (wv3.cuevana3.eu tras redirect),
  EL portal grande de peliculas/series en castellano/latino. Next.js SSR
  SIN Cloudflare challenge — todo el contenido viaja en el JSON
  `__NEXT_DATA__` de cada pagina, cero JS necesario:
  - busqueda `/search?q=` → pageProps.movies[] MEZCLA peliculas y series
    (se distinguen por el prefijo de url.slug: `series/{tmdb}/{name}` vs
    `movies/{tmdb}/{name}`). Catalogos `/peliculas?page=N` (24/pag, ~800
    paginas) y `/series` — OJO: el catalogo de series tambien usa la key
    `movies` en el payload.
  - ficha `/ver-pelicula/{slug}` → thisMovie con videos.{latino,spanish,
    english,japanese}[] {cyberlocker,result,quality}; serie `/ver-serie/
    {slug}` → thisSerie con seasons[] y episodes[] completos (number+slug).
  - episodio `/episodio/{name}-temporada-{T}-episodio-{E}` → episode.videos
    mismo esquema. El slug publico es el ULTIMO segmento de url.slug.
  - streams: entry.result es `player.cuevana3.eu/player.php?h={token}` —
    pagina intermedia de 10KB que contiene la URL real del hoster
    (voe.sx/e/, doodstream, streamwish) extraible por regex SIN JS; los
    hosters los resuelve el motor habitual. Se emiten como embed con lang
    Lat/Esp/ENG.
  - validacion por TMDB id: los items llevan `#tmdb-{id}` en la url
    (fragmento, no llega al servidor) y el canal implementa extractId —
    validateById confirma el match por id, el tier mas fuerte.
  - Live test 5/5: `LIVE=1 npx vitest run src/plugins/bundled/plurtasko/channels/cuevana.live.test.js`
  - Descartados en la misma sonda: ivanime.com (parecia streaming pero es
    sitio de DESCARGAS — fichas sin episodios/players, links /descargar-*),
    cinecalidad.to (dominio muerto; ademas ya cubierto como provider torrent
    via torrentio), zonaleros (dominio en venta en GoDaddy).
- Re-scan FMHY non-english/español dic/2026 (a peticion del usuario):
  - LECCION: antes de implementar un canal "nuevo" comprobar si ya existe en
    plurtasko/channels — pelispedia.is y doramasyt.com YA estaban portados
    (y siguen vivos, verificados live 4/4 en `originals-verify.live.test.js`);
    una reescritura descuidada casi los destruye. Restaurados de git.
  - NUEVO canal `cinecalidad.js` (cinecalidad.am — el dominio .to murio):
    tema dooplay custom sin CF. Los embeds de hoster van LITERALES en la ficha:
    `<li class="dooplay_player_option" data-option="https://vimeos.net/embed-…">`
    — sin ajax ni cifrado; el "server" Trailer/youtube se descarta. Catalogo
    peliculas = home paginada `/page/N/`; series `/ver-serie/page/N/`;
    fichas `/ver-pelicula|ver-serie/{slug}/`, episodios `/episodio/{slug}-{S}x{E}/`.
    Live test 2/2.
  - Estructuras documentadas por si interesa retomar (sin implementar):
    pelispedia.is trembed = shell enana con <IFRAME SRC=hoster> en MAYUSCULAS
    (fastream.to…) — el canal original ya lo cubre; 7movies.la y
    pelispedia.mov/entrepeliculasyseries.nz (mismo sitio mirror, slugs con
    hash `#sN-eN`) son SPA Vue/JS-heavy sin players server-side — esfuerzo
    alto, retorno incierto.
  - Descartados: cinehdplus/verpeliculasonline/pelisgo/asialiveaction/
    compucalitv (CF challenge), detodopeliculas (403 pelado), fuegocine
    (muerto), infinityanime (timeout), streamxhd (deportes — ya cubierto),
    veranimes/animed23/lacartoons (vivos pero anime/cartoons — la app ya
    esta saturada de canales de ese tipo).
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
- `libaether.so` v2.5.0 en jniLibs es **compilado desde fuente en Windows
  puro** (dic/2026) para las 3 ABIs a **API 24 + align 16KB** — verificado
  en vivo en el Pixel (`Aether process started` → `WARP exit ip=104.28.x`).
  El prebuilt upstream (aether-android-*.tar.gz) exige API 29 y quedó
  descartado por minSdk 24.
- `libaether.so` se compila desde fuente (Aether v2.5.0) con
  `scripts/build-libaether.sh <src-dir>` (Linux) o
  `.tmpcache/build-libaether-win.ps1 [-Only arm64-v8a|armeabi-v7a|x86_64]`
  (Windows puro — port PowerShell que usa NDK r26d en `.tmpcache/ndk`,
  Strawberry perl en `.tmpcache/perl`, libclang de `C:\Program Files\LLVM`,
  fuente en `.tmpcache/aether-src`). API 24, libc++ estático, sin feature
  `tor`, `-z max-page-size=16384` obligatorio (kernels 16KB — Google Play).
  Trampas del port Windows: los `.cmd` del NDK rompen `-march=armv7-a` al
  linkear → se copian `clang.exe`/`clang++.exe` renombrados
  `<triple><api>-clang.exe` DENTRO del bin del NDK (fuera pierden el
  resource-dir); cmake-rs hay que forzar `-G Ninja` (por defecto elige
  Visual Studio); boring-sys 5.3.0 se parchea por el bug `ERR_LIB_SSL :`.
  Verificar tras compilar: LOAD align=0x4000 y `readelf -d` sin
  `libc++_shared.so`.
  `scripts/rebuild-libaether-debian.sh` es la versión auto-contenida para
  Debian/Ubuntu limpia (instala rustup+NDK+deps, clona, compila y verifica).
- `libpsiphon.so` recompilado desde fuente (psiphon-src @515c936, dic/2026)
  con Go 1.27.5 para las 3 ABIs (antes solo arm64): arm64 align=0x10000,
  x86_64 align=0x4000 (PIE via NDK r26d + max-page-size=16384),
  armeabi-v7a align=0x1000 (arm32 es 4K nativo, no aplica 16K). El
  prebuilt v2.5.0 del bundle aether (`pt/psiphon-tunnel-core`) trae
  align=0x1000 y queda descartado. El fork `wlynxg/anet` ya no necesita el
  parche de linkname (upstream lo arregló); sigue necesario el parche de
  DNSResolverAlternateServers (ya aplicado en psiphon-src).
- Binarios desktop (Electron): `scripts/fetch-aether.mjs` apunta a v2.5.0
  (win32-x64/linux-x64/linux-arm64 con sha256 del SHA256SUMS.txt de la
  release). El script ya es portable (bsdtar de Windows + fs.walk — antes
  exigía /bin/bash).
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
- Stealth del WebViewScraper (dic/2026): `WebSettingsCompat.
  setUserAgentMetadata` (brands "Google Chrome" en Sec-CH-UA — el WebView
  delataba "Android WebView" aunque el UA dijera Chrome) +
  `WebViewCompat.addDocumentStartJavaScript` con shim de `window.chrome`,
  `navigator.userAgentData` y `permissions.query(notifications)='denied'`
  (señales headless). Verificado on-device: userAgentData ya reporta
  Chrome. Límite medido: hosts con Turnstile interactivo (seireshd,
  relampagomovies) siguen sin montar el iframe del widget — el challenge
  loop non-interactive (`cf_chl_rc_ni`) no los satisface; el cf_clearance
  que emiten no sirve para fetch directo (403). El tap MotionEvent queda
  armado para widgets que sí monten. OJO: `UserAgentMetadata.BrandVersion`
  exige los TRES setters (brand/major/full) o build() lanza.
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

## Reproductor nativo estilo flystream (dic/2026)

A petición del usuario, el OSD del reproductor nativo (`ExoPlayerPlugin.java`
+ `octo_controls.xml`) copia la forma del player de flystream.net usando los
controles ya existentes:

- **Botón central de play**: triángulo grande centrado (`centerPlayBtn`,
  creado programatically en el ensamblado del rootLayout) — visible solo en
  pausa + controles visibles + STATE_READY. No roba foco D-pad en TV.
- **"· Termina HH:mm"** (`octo_ends_at` en la fila de tiempos): hora estimada
  de fin = now + (dur-pos)/velocidad actual — se recalcula en el tick y se
  ajusta sola si cambia la velocidad. Solo VOD.
- **Título centrado** en la top bar (flystream lo centra; antes iba a la
  izquierda junto al botón atrás).
- **Settings menu reordenado** al orden flystream: Calidad → Subtítulos →
  Idioma de audio → Velocidad → resto (el case del switch se reordenó
  acordemente — cuidado al añadir entradas).
- Lo que flystream tiene y NO se copió (decisión consciente): lock de
  controles, report-issue, estilos de subtítulo (fuente/color/halo), upload
  de subs custom, cambio de servidor mid-playback (en OctoStream la
  selección de fuente vive en la capa JS antes del playback), clip/screenshot.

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

## Paridad Linux/Electron con Android (dic/2026)

- La interfaz React es común; la paridad real exige mantener alineadas las
  fachadas nativas: `exoPlayer.js` (Android ExoPlayer ↔ Electron mpv),
  `cloudProxy.js`, `torrentEngine.js`, `youtube.js`, sync y updater. No
  reintroducir ramas “solo Android” si existe IPC equivalente en Electron.
- OSC de mpv: `electron/mpv-osc.lua` implementa la UI lateral de ExoPlayer
  (episodios, siguiente episodio, temporizador, subtítulos, bookmarks y
  acciones YouTube). Los puentes son `mpvOscMenu`/`mpvOscState` en
  `exoPlayer.js`; al calcular coordenadas del ratón hay que multiplicar por
  `devicePixelRatio` en pantallas HiDPI.
- YouTube descarga vídeo-only+audio-only y los muxea sin recodificar con
  ffmpeg empaquetado. `scripts/fetch-ffmpeg.mjs` descarga binarios pinneados
  por release+sha256 para linux-x64/arm64 y win32-x64 en
  `build/ffmpeg/<plat>-<arch>/`; `package.json` los mete en `extraResources`.
  Si falta el binario se puede usar ffmpeg del PATH, pero las descargas A+V
  no deben renombrarse como completas sin mux correcto.
- `scripts/fetch-mpv.mjs` debe validar el árbol real (`AppRun` o los ficheros
  `keep` de Windows), no solo el marcador `.fetch-complete`; un árbol truncado
  debe provocar nueva descarga.
- Updater desktop: la URL/sha256 se capturan en el proceso main
  (`lastUpdateCheck`), el sha256 es obligatorio, la descarga tiene cap y
  backpressure, solo paths en `verifiedInstallPaths` pueden instalarse y el
  AppImage se reemplaza por rename atómico con rollback `.old`. En Windows el
  asset aceptado es exclusivamente `Setup*.exe`.
- `cloud:direct-fetch` es el bypass físico de Electron equivalente a
  `CloudProxy.directFetch` Android. Cualquier cliente con `bypassVpn` debe
  pasar por él; los helpers redirect-checked lo usan con
  `disableRedirects:true` para validar cada hop con la política del caller.
  Cookies/authorization no cruzan de origen en redirects (en main, torrent y
  `httpClient`).
- Endpoints/proxy locales: no reintroducir `/raw/`; usar `/proxy` o
  `/embed-relay` con token y validación. `isLanHost`/`safeLookup` tienen que
  cubrir IPv6 ULA/link-local y desenvolver IPv4-mapeada/NAT64 en dotted y
  hextetos hex.
- Las descargas HTTP Electron no sobrescriben un archivo completado solo por
  coincidir el nombre: si tamaño/content-length no confirma que es la misma
  descarga se elige `nombre (2).ext`.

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

## ANR por flood de logs del bridge (dic/2026)

- capacitor.config.json tenia android.loggingBehavior=production ->
  Capacitor.isLoggingEnabled=true -> CADA llamada a plugin nativo imprime
  LOG TO/FROM NATIVE en la consola del WebView (el body COMPLETO de cada
  respuesta CapacitorHttp incluido). Cada console.* cruza a logcat por el
  hilo UI (BridgeWebChromeClient.onConsoleMessage -> isValidMsg/String.contains).
  Con EPG+FCTV+SofaScore+HLS activos fueron 300+ dumps/min -> ANR 5s ->
  "app no responde" (medido en /data/anr).
- OJO: en Capacitor loggingBehavior es al reves de lo intuitivo:
  "production" => loggingEnabled=true (loguea SIEMPRE, tambien en release),
  "debug" => solo si el build es debuggable (los APKs que instalamos SI
  loguearian), "none" => nunca. Ademas el verbose nativo de
  Bridge.callPluginMethod (Bridge.java ~linea 841) serializa
  call.getData().toString() del payload COMPLETO en el hilo UI por cada
  llamada JS->nativo: con rafagas de CapacitorHttp esa serialization +
  Log.v por binder en main saturaba la UI -> ANR
  "Waited 5001ms for MotionEvent" (main Runnable en
  Bridge.callPluginMethod->StringBuilder.toString, visto en
  /data/anr/anr_2026-12-25-19-54).
- window.Capacitor.isLoggingEnabled=false (main.jsx) solo corta el lado JS:
  el Logger nativo lee el CapConfig estatico y seguia volcando "callback:
  ...methodData:{...}" en logcat. Fix definitivo:
  loggingBehavior="none" en capacitor.config.json (25/12/2026).
  Coste: console.* del WebView deja de cruzar a logcat (onConsoleMessage
  pasa por el mismo Logger.shouldLog()); para depurar hace falta
  devtools o reactivar temporalmente.
- Sintoma guia: "Killing pkg: user request after error" + stacks en
  /data/anr/anr_* con main Runnable en BridgeWebChromeClient.onConsoleMessage
  o en Bridge.callPluginMethod->StringBuilder.toString.
- Segundo fix Live TV: errores de decoder/DRM en directos (4001/4003/6006 -
  codec del SoC y MediaDrm fallan transitoriamente al re-inicializar entre
  canales) ahora reintentan x2 el prepare nativo igual que los IO errors
  (decodeErrorRetries en ExoPlayerPlugin.onPlayerError).
- Tercer fix Live TV (dic/2026): canales muxeados por tvup
  (live.tvup.edge2befaster.io — Antena 3, La Sexta, Telecinco, Cuatro, Neox…
  en el catalogo teleonline) son DASH+ClearKey **cbcs** (AES-CBC pattern).
  El ClearKey CDM de Android SOLO soporta AES-CTR (cenc) — cbcs muere
  siempre, en cualquier dispositivo: CryptoHalAidl "selected encryption
  mode is not supported by the ClearKey DRM Plugin" -> codec released ->
  cascada queueInputBuffer/flush "valid only at Executing states" ->
  4003/6006/1004. NO es un fallo del codec ni transitorio.
- Fix real: teleonline.getStreams, cuando el stream ganador es
  dash+clearkey y el canal es de España, casa el nombre con TDTChannels
  (resolveLiveStream de tdtSpain — Atresplayer NODRM / Mediaset / RTVE →
  HLS limpio) y lo antepone. El mpd tvup queda como respaldo.
  resolveTdtFallback + compactName en teleonline/index.js; test:
  `LIVE=1 npx vitest run src/plugins/bundled/teleonline/tdtFallback.test.js`.
- InsecureDecoderExoMediaDrm se queda como ExoMediaDrm.Provider de ClearKey
  (requiresSecureDecoder=false): ClearKey es CDM software L3 y el camino
  secure de Pixel/Tensor daba falsos ERROR_DRM_CANNOT_HANDLE adicionales.
  OJO: FrameworkMediaDrm es final con ctor privado — no se puede
  subclasear, hay que delegar la interfaz ExoMediaDrm entera (firma real
  media3 1.10: requiresSecureDecoder(byte[] sessionId, String mimeType)).
- Sintoma guia del fallo DRM: "Codec reported err 0xfffff82a/
  ERROR_DRM_CANNOT_HANDLE" en logcat + stream DASH con clearKeys. Si el
  subyacente es CryptoHalAidl "encryption mode is not supported" => cbcs,
  no se arregla en el reproductor: hace falta fuente alternativa o
  descifrador cbcs propio (futuro: proxy local que reescriba MPD+mp4).
- Dos trampas adicionales vistas al activarlo: (1) el stream cache de
  PluginManager persiste 60min en disco (STREAM_DISK_KEY) — servia el mpd
  tvup viejo sin llamar a getStreams tras reinstalar; bump a _v2.
  (2) El stream del fallback debe llevar direct+bypassVpn (como los de
  tdtSpain): la resolucion Atresplayer sale por la red fisica y el token
  firmado va ligado a esa IP — reproducir por WARP devuelve HTTP 492.

## Secretos y endurecimiento (dic/2026)

- Los `aether*.toml` de la raiz eran restos de ejecuciones de desarrollo con
  `wg_private_key`/`access_token` reales de WARP y estuvieron publicados. Las 2
  cuentas se revocaron con `DELETE api.cloudflareclient.com/v0a2158/reg/<device_id>`
  (verificado: GET devuelve 404) y el historial se reescribio SIN esos ficheros
  con `git filter-repo` + force-push de main, feature/dooplay-channels y los
  122 tags (dic/2026, segunda pasada: la primera reescritura se perdio con un
  `git reset --hard origin/main` anterior — el remoto seguia exponiendolos).
  En la misma limpieza se eliminaron de la historia `dist-release/*.apk`,
  `release/*.apk`, `_logcat_live.txt` (54MB) y `_logcat.txt` (11MB): pack
  ~104 MiB. Backup pre-rewrite en `.tmpcache/octostream-backup.git` (mirror).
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
- **Xtream IPTV eliminado por completo** (dic/2026, petición del usuario): plugin `src/plugins/bundled/xtream/`, página `IptvPortals.jsx`, ruta `/iptv`, botón "Portales" de LiveTV, loader en bundled/index.js y manifiesto en manager.js. Los configs persistidos se filtran solos (ya no está en INCLUDED_PLUGIN_IDS). OJO: `wideiptv` de dlive/resolvechain.js NO tiene nada que ver (es un proveedor de streams de dlive).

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
- **Service worker envenenado** (`matchora.pro/sw.js`, dic/2026): la pagina
  registra un SW cuyo fetch handler intercepta `mode==="navigate"` y, si el
  fetch real tarda >12s (por WARP), 302 a mirrors que sirven el stub
  "Watch free at matchora.st". Persiste en el perfil WebView compartido
  (`app_webview/Default/Service Worker/`) y envenena TODA navegacion
  posterior del origen. Fix en ExoPlayerPlugin: `isSwScript` bloquea la
  request del script SW en los 3 `shouldInterceptRequest` (resolver
  headless + embed ×2) — register() cae con script vacio y el SW nuevo
  sin fetch handler REEMPLAZA al viejo; `unregisterServiceWorkers(view)`
  en `onPageFinished` desregistra los existentes y recarga una vez
  (guard `sessionStorage.__swu`). `ServiceWorkerController` NO tiene
  deleteAllData() — la purga quirurgica es JS por origen. El mismo
  bloqueo+unregister vive en WebViewScraperPlugin (su WebViewClient era
  bare `new WebViewClient()` sin interception).

## Apariencia — presets, nav configurable, tipografia (dic/2026)

- `src/utils/appearance.js` es la fuente de verdad de toda la apariencia:
  tema de portada, fondo, acento, densidad, hero, fuente, radio de esquinas
  y layout de la barra. Todo escribe en localStorage via storage.js y emite
  el evento `octostream-appearance` (suscribirse con subscribeAppearance).
- OJO TDZ: el bloque init que aplica lo guardado al cargar el modulo debe ir
  AL FINAL del archivo — las const de claves no estan hoisted y si el init
  queda antes, la app entera no monta (splash CARGANDO eterno).
- Barra configurable: `octostream_nav_layout` = {order, hidden, startPage}.
  BottomNav ordena/filtra con ello; Inicio (/) y Ajustes (/settings) son
  fijos primero/ultimo y no ocultables. La UI esta en NavSection dentro de
  AppearanceSettings.jsx — NAV_SECTIONS duplica las rutas de BottomNav
  (claves desconocidas se ignoran, drift seguro).
- Salvapantallas (Screensaver.jsx): rota backdrops de favorites+watchHistory
  (max 10, memoizado — no devolver arrays nuevos desde useStore o re-renderiza
  con cada cambio del store). Sin backdrops cae al logo con drift CSS.
- Presets: applyPreset escribe tema+fondo+acento y la densidad dentro de
  octostream_home_layout.cardSize (misma clave que el Personalizar de Home).

## Resolvers de video (plurtasko/resolver.js, dic/2026)

Fuente de verdad para dominios/logica: los servers de Kodi Alfa locales
(%APPDATA%\Kodi\addons\plugin.video.alfa\servers\*.py|*.json — los
json traen los dominios canonicos del dia en find_videos.patterns; los
alfaresolver*.py estan ofuscados en base64, usar los .py individuales).

- Canonical fallback: CANONICAL_HOST + toCanonicalUrl() — cuando el
  host del embed esta DNS-muerto, resolveEmbed reintenta el MISMO video id
  en el dominio canonico vivo (los ids se comparten entre mirrors).
- filemoon = plataforma "Byse" (NO es el filemoon viejo): API REST
  /api/videos/<id>/{settings,embed/captcha,embed/captcha/verify,playback}.
  El playback exige POST con header X-Captcha-Token + body fingerprint, y
  va cifrado AES-256-GCM (key_parts: ~30, solo [version-1] y [31-version-1]
  1-based son reales). El captcha es PoW con hash PROPIO (fmHashPow — port
  verificado bit a bit contra _JS_HASH de Alfa; SHA-256 da pow_failed).
  Token ~30 min valido entre dominios: cacheado en localStorage.
- doodstream: makePlay() del sitio genera expiry con Date.now() en
  MILISEGUNDOS — en segundos el link nace caducado. Token en
  window.dcplaytoken JSON; respuestas X-Amz de pass_md5 van tal cual.
- vidmoly: /w/{id} es el endpoint sin captcha (Alfa: embed-*.html -> /w/).
- streamwish: hls2 > hls3 > hls4 (hls4 no es video — Alfa lo evita).
- VOE: cadena mirror->redirect->puerta ALTCHA (PBKDF2-HMAC-SHA256,
  contador uint32-BE) -> ficha -> json+LUT voeDecode. Verificado vivo 20/12.
- findResolver: dominios con "." matchean host exacto/sufijo; sin "."
  matchean cualquier label por igualdad o startsWith (patrones eliota*).
- Mirrors: 'byse' prefix -> filemoon (toda la familia Byse comparte API),
  'vidara' prefix -> vidara, 'my3cloud' -> doodstream; resolvers nuevos
  savefiles/streamhls/bigwings y youdbox/youdboox (puertos de Alfa).
  vidhide canonical = vidhidevip.com (normalizacion de Alfa; vidhide.com 522).
- MegaPlay se resuelve nativamente: pagina embed -> `#megaplay-player[data-id]`
  -> `/stream/getSources|getSourcesNew` -> AES-256-CBC (key ascii de 16 bytes
  + 16 NUL, IV fijo). Los enlaces HLS llevan Referer/Origin `megaplay.buzz`;
  verificado vivo 200 sin WebView.
- VidNest ya no usa `new.vidnest.fun` ni el base64 viejo: el API vivo es
  `https://promox.vidnest.fun/{server}/{movie|tv}/...?_n={nonce}` y responde
  `{v:2,d}` AES-256-GCM con key SHA256(`${nonce}|${secret}`). Los backends por
  path fallan de forma independiente — no lanzar todos en paralelo ni tratar un
  502 de un server como caida global del host. `primesrc` es el fallback mas
  estable para movie/tv.
- KissKH kkey implementado (AES-CBC propio + hash de campos); la API
  `/api/DramaList/Episode/{id}.png?kkey=` devuelve mp4 R2 firmado (206/video-mp4
  verificado vivo). No resolverlo como embed generico.
- Vimeos/videoapp: el HLS firmado exige UA desktop + Referer/Origin del embed
  real vimeos + `X-XVS-Playback`. En cadenas videoapp→vimeos, NO pisar el
  Referer del resolver con el wrapper (`index.js` solo pone `s.url` si el
  resolver no trajo Referer). Sin esas cabeceras la playlist da 403.
- pelis182: los ids deben llevar prefijo `pelis182:` y las series tienen un
  iframe paulinito por episodio en `data-iframe` HTML-encoded (pendientes con
  `data-pending=true` no reproducibles). El m3u8 de paulinito es directo.
- MegaPlay/AniList/MAL numeran episodios absolutos; al venir de TMDB hay que
  convertir S/E sumando `episodeCount` de temporadas >=1 anteriores (nunca la
  temporada 0 de especiales).
- OJO test vivo desde PC: por el egress WARP, hosters como doodstream sirven
  captcha-player y CF mira a WARP con 403 � esos FALLO son artefacto del PC;
  en Android van direct-first via EMBED_HOSTER_RE (mantener esa regex al dia
  con los mirrors nuevos de cada resolver).
- Sonda de dominios: .tmpcache/srvprobe.mjs; test vivo:
  LIVE=1 npx vitest run src/plugins/bundled/plurtasko/_probeSrv.test.js

## WebViewScraper y Cloudflare (dic/2026)

- `fetchHtml` del plugin `webview-scraper` devuelve ahora `cookies` +
  `userAgent` junto al HTML: tras un challenge gestionado resuelto, http.js
  siembra `cf_clearance` en el jar (`seedJarFromCookieHeader`) y el UA en
  `hostUserAgents` — `withCookies` lo sobreescribe en cada request (la
  clearance va ligada a UA+IP). Sin esto CADA página de un host CF
  serializaba el WebView 10-25s (modelo FlareSolverr on-device).
- Anti-stale: antes de `loadUrl` se marca `window.__wvStale{ns}` en el
  documento actual; el poll lo exige ausente — el WebView conserva la
  página anterior visible hasta el commit de la nueva navegación y sin el
  token devolvía el HTML viejo como éxito (seireshd → parked de zonaleros).
- El scraper WebView es VISIBLE 1x1 (rAF corre — Turnstile mide cadencia
  de paint) y UA tipo Chrome Mobile (sin "Version/4.0"/"; wv").
- **Turnstile interactivo (checkbox) NO se auto-resuelve en WebView** —
  probado en vivo (seireshd, relampagomovies: "Un momento…" estable 30s
  con UA Chrome + rendering visible). Ni las tools de 36k★ del topic
  cloudflare-bypass lo garantizan gratis. Usuario decidió NO implementar
  overlay de captcha manual — esos hosts quedan descartados.
- Sonda on-device sin rebuild: `adb forward` al socket
  `webview_devtools_remote_<pid>` (app debuggable) + CDP
  `Runtime.evaluate` de `Capacitor.Plugins.WebViewScraper.fetchHtml` —
  `.tmpcache/cdp-wv.mjs`. OJO: el app debe estar en foreground (WebView
  estrangulado en background) y target = page `https://localhost`.

## Posibles próximos pasos

- CI compila Android en un proyecto Capacitor generado; `scripts/prepare-android.mjs`
  aplica versión, ABI filters, flags del manifest, pantalla activa y release no-debuggable.
  Los scripts `android:build*` llaman a este preparador tras `cap sync`.
- Añadir tests unitarios para los módulos de `tdtSpain/` (mockear HTTP).
- Añadir tests para `storage.js` y `useStore.js`.
- Considerar `AbortController` para cancelar peticiones de plugins y HTTP.
- Code-splitting adicional de iconos `lucide-react` (importar solo los usados).

- Subtítulos IA (duck.ai/YouTube): el menú nativo de subtítulos tiene
  "Subtítulos IA…" que emite `aiSubsRequested{imdbId,season,episode}` →
  `src/utils/aiSubs.js` decide: sub español en OpenSubtitles/Stremio → aplicar;
  otro idioma → traducir; pistas CC/autogeneradas del proveedor → descargarlas
  y traducirlas antes de transcribir audio. En YouTube esto es la vía principal:
  `setAiSubsPlaybackContext` conserva las timedtext porque el evento nativo no
  transporta el array; se parsean VTT/SRT/srv1/srv2/srv3/TTML/json3, se prueba
  `tlang=es` del propio timedtext y la descarga usa la misma egress física del
  vídeo (`bypassVpn`) porque la sesión puede ir ligada a IP. Sin pistas →
  `startAiAudio` (ExoPlayer headless x4 con TeeAudioProcessor → WAVs vía
  `aiAudioChunk` → dictado duck.ai → cues progresivos por `setExternalCues`).
  `src/utils/duckAi.js` implementa el challenge VQD (eval del JS anti-bot en el
  DOM real), dictation y chat con reintento ante 418/429. En directo no se ofrece.
  No reactivar OCR de vídeo en YouTube/DASH alegremente: un segundo decoder
  1080p+ agota codecs HW de TV boxes y mataba el tap; YouTube transcribe solo
  audio, el tap OCR está capado a 854×480 y cualquier error reintenta sin vídeo.
  Fallos repetidos de dictado deben mostrarse por OSD y detener la sesión, no
  quedarse en "transcribiendo" eterno. No reintroducir contadores de progreso
  por lote (`123/700`…) ni avisos de cobertura por chunk: en TV tapan la
  reproducción; basta el aviso inicial, la aplicación progresiva silenciosa y
  el aviso final/error.

- Auditoría plugin-a-plugin dic/2026 (7 agentes, ~40 fixes aplicados):
  - **Crashes reales**: `serieskao`/`entrepeliculasyseries` usaban `m` en
    vez de `m[1]` (match array → URL `[object Array]`); `voe` en resolver.js
    trataba `reAll()` (arrays) como string (mataba la ruta principal VOE);
    `offside` `prev.sources.push` con sources undefined; `openSubtitles`
    `data.subtitles` sin `?.` cuando el addon devuelve null.
  - **Paginación intra-página** (mismo bug en ~12 canales + dooplay +
    tmdb): fetch remoto por página pero `slice(0,top)` perdía `skip % 20`
    → "cargar más" repetía página. Fix universal: `slice(skip % N, skip % N + top)`.
  - **Signal plumbing**: `runStreamChannel(ch, chSignal)` con abort real
    por canal; `resolveEmbed69All(url, signal, depth=0)` con tope de
    recursión; `pageYearOf(url, signal)`; `resolveStreams` lleva
    `context.signal`; tdtSpain entero (http/data/index/resolve) acepta
    signal. `_getEpisodes` tiene firmas MIXTAS por canal `(url, html)` vs
    `(url, signal)` — NO pasar signal como 2º arg.
  - **resolver.js**: VOE usaba `reAll()` (arrays) como string — mataba la
    ruta principal; `resolveEmbed69All` con tope de recursión; vidmoly no
    devuelve su propio embed como resultado; filemoon respeta `version`
    de key_parts y manda Origin; streamtape/mixdrop/dataLink hardening.
  - **manager.js**: streamCache key `${type}:${id}:S${season}E${episode}`
    explícita (season=0/episodio suelto colisionaban); hits devuelven
    `.slice()` (el caller no puede mutar la cache); baseUrl Stremio =
    directorio del manifest via `new URL('.', manifestUrl)` — el
    `replace(/\/manifest\.json$/)` anterior solo servía para ese path.
  - **externalAdapter**: paginación Stremio `skip=N` antes de `.json`
    (getCatalog nunca la enviaba); magnets infoHash → `streamType:'torrent'`
    (iba 'embed' y el resolver los descartaba); manifest anime/dorama ya
    validan (contentTypeSchema los incluía como 'other' → rechazo).
  - **tdtSpain**: getChannels con guard in-flight (`_channelsPromise`) y
    stale-beats-empty (fallo de fetch con canales viejos sirve la cache,
    no tumbaba el catálogo).
  - **fctv**: MMYYYY del matchPageUrl con `Intl.DateTimeFormat` en
    Europe/Madrid — usaba la zona del dispositivo y en frontera de mes un
    usuario fuera de CET generaba 404.
  - **kitsu**: tope 2000 episodios placeholder (meta.count disparatado
    inflaba `Array.from`); **dlive**: `withHardTimeout` quitaba el listener
    abort solo en fallo (leak por sonda ×6 candidatos); **streamingCatalogs**:
    el caché del manifest ahora expira con CACHE_TTL; **trakt**: id
    `user-list-{user}/{slug}` literal (el round-trip `/`↔`-` rompía refs
    con guiones — el test viejo assertaba el bug); **utils**: `withTimeout`
    limpia su setTimeout al resolverse la promesa.
  - **index.js**: expansión embed69 vacía conserva el stream embed
    original (antes se perdía); filtro dorama unificado al de anime
    (solo excluye canales types ⊆ {ANIME,DORAMA}); poseidonhd2 usa TMDB
    del wrapper; cacheKey de streams incluye el ajuste torrent.
  - **http.js**: `EMBED_HOSTER_RE` con todos los hosters del resolver
    (antes caían por WARP→captcha innecesario); el abort del caller ya
    no dispara `retryViaWarp` (cancelación legítima no es fallo de red).
  - **scraper.js**: `findMultipleMatches` avanza `lastIndex` aunque el
    match sea vacío (loop infinito con `.*?`); `decodeEntities` single-
    pass (el doble-decode rompía `&amp;amp;`); `makeTorrentStream`
    tolera infoHash inválido (URIError en btih); `normalizeLang('en')`
    → 'VO' en vez de desconocido.
  - **Canales** (muestra): pelisgratishd itera TODOS los iframes + año
    anclado al h1; repelis28/sololatino/poseidonhd2/flizzmovies con
    streamType real (iban 'embed' hardcodeado); pelispanda/doramasflix
    con `kind` del id derivado del tipo resuelto; srnovelas prefija
    `https://` en los mirrors `mycdn.moe→uqload` (caían por el guard de
    esquema); cuevanavip poster sin esquema + ep ids absolutos; megadede
    ep ids con URL absoluta (la relativa fetcheaba mal); doramasyt
    registra `doramasyt-movies` (era código muerto); kissasian `type`
    ya no hardcodea DORAMA en parseSeriesCards; animeflvone capturaba
    `title=".*?"` no-capturante; documaniatv pasaba `{headers:UA_HEADERS}`
    doble-envuelto a `httpGetText(url, headers, signal)`; jkanime y
    demás con paginación remota usan `skip % 20`.
  - Tests: 399/400 verdes (`exoPlayer.test.js > playStream` falla desde
    `4c7bd90`, preexistente — no de la auditoría).
- Auditoría plugin-a-plugin 2ª ronda dic/2026 (7 agentes, ~60 hallazgos):
  - **Core**: `resolver.js` threading de `signal` por 44 resolvers + 60
    calls `fetchPage/postPage/postPageJson` (`resolveEmbed(url, depth=0,
    signal)`, `resolveEmbedWithMeta(url, signal)`, `resolveEmbed69All(url,
    signal, depth=0)`); `recentPageMetas` etiquetado por signal del caller
    (una resolución concurrente ya no se lleva metas ajenas); PoW con
    dificultad clampada y checks `signal.aborted` (filemoon, embed69);
    doodstream prefiere `dcplaytoken` del JSON sobre `token=` global;
    mega/vimeo/dailymotion-fallback devuelven `''` para quedarse como
    embed WebView (antes tipaban URLs embed como directas);
    `findResolver` prefix-match solo para dominios ≥4 chars.
  - **index.js**: `onBatch` tardío descartado si la resolución murió;
    cacheKey incluye `id`; season/episode coercionados a Number una vez
    (bug real: `absEp += s.episodeCount` concatenaba strings).
  - **http.js**: bodies `#EXTM3U` cortos clasifican 'ok'; inflight
    coalescing mergea signals; postHtml retry stringify; `meta.js`
    `/1080/` bare-digit match endurecido.
  - **httpClient.js**: bodies string verbatim, guard httpStatus,
    listener de shortSignal; `remotePlay` linkSignal.
  - **Canales**: megadede solo quita año entre paréntesis ("Blade Runner
    2049" ya no pierde el "2049"); allcalidad id lleva slug → getMeta por
    `/api/rest/single?post_name=`; allpeliculas (no hay endpoint single,
    confirmado) usa meta del item; guards de backdrop; seriesyonkissx
    sin doble-fetch; poseidonhd2 seasons del `<select id="select-season">`
    sin el placeholder 0; kisskh LastUpdate `&c=`; signal plumbing en
    ~14 canales (monoschinos, latanime, animeav1, animeflvone, animeyt,
    gnulatv `_playerStreams(pid,tok,referer,signal)`…).
  - **UI**: Modal solo el topmost consume Escape; LazyImage resetea al
    cambiar `src`; Calendar check por lote; SyncDevices stale-guard;
    VideoPlayer refs `onCloseRef`/`onZapChannelRef` (deps estables);
    Catalog request-key guard; YouTube token de query; App screensaver
    relee localStorage al armar el timer.
  - **Electron**: `/proxy` body cap 413; `embed.cjs` `sentHeaders` con
    clave `webContentsId+'\n'+url` + get diferido un tick (onBeforeRequest
    corre antes que onBeforeSendHeaders → el relay salía sin headers y
    dos ventanas a la misma URL se pisaban); `youtube.cjs` `safeUrlArg`
    (args IPC con '-' inicial eran parseados como opciones de yt-dlp);
    `sync-server.cjs` persiste `deniedIps`/`deniedDevices` (un reinicio
    reabría el pairing a dispositivos denegados); `torrent-socks-peer.cjs`
    `_fail` con guard único (doble 'error' en el Duplex).
  - **utils**: `appUpdater` throttle solo marca check exitoso;
    `aiSubs` session-capture en processChunk/processFrame (chunks del tap
    viejo se inyectaban en los cues de la sesión nueva tras un await);
    `tryExistingSubtitle` recibe signal; `torrentFile` `name` en utf-8
    (latin1 corrompía el `dn` del magnet); `compatPolyfills` matchAll
    con string arg; `tvNavigation` re-attach del observer si `<main>`
    se remonta; gnulatv.test y exoPlayer.test actualizados.
  - Tests: **400/400 verdes** (el fallo preexistente de exoPlayer era un
    test desactualizado por el campo `bookmarks` — corregido).
- Auditoría full-codebase 3ª ronda dic/2026 (9 agentes, ~2.8MB auditados):
  - **plurtasko index.js**: `isAnimeCentric` era `const` dentro de un `else`
    pero `search()` la referenciaba fuera → ReferenceError en TODA búsqueda
    tipada (elevada a módulo); expansión embed69 vacía conserva el embed
    original (antes perdia el stream); timeout por canal cableado a chSignal
    (rename acotado `signal`→`chSignal` dentro de runStreamChannel — ojo:
    en object literals la clave sigue siendo `signal:` porque los canales
    destructuran `{signal}`).
  - **resolver.js**: `timeoutSignal(parent, ms)` — AbortController combinado
    caller+timeout (los controllers locales de vidmoly/fastream/vidara/
    filemoon ignoraban la cancelación del padre); recursión `resolveEmbed69`
    con tope.
  - **http.js plurtasko**: `cleanHtml` devuelve `''` en input falsy; leak
    del listener de inflight-coalescing (los rejects no lo quitaban).
  - **Canales**: kisskh lookup robusto de episodio por slug; dramahood
    getMeta fetchea el título real de la serie; doramasyt probe de
    episodios continúa tras huecos; latanime parse endurecido; allpeliculas
    fallback seasons/posts; dooplay detecta dtype también en rutas
    capitulos/tvshows/series; tubepelis base64 `data-src` + lang fallback;
    torrentio valida el imdb id de entrada; doramasflix usa `v.embed`
    cuando `decodeLink(v.link)` falla + absoluteUrl ordenado; magistv24
    episodios agrupados por `eslug` — solo el slug dominante (las anclas
    de "contenido relacionado" inyectaban episodios de OTRA serie);
    tioanime fallback regex de servers; seriesdonghua lang mapping;
    entrepeliculasyseries `&#038;`/`&amp;` entities; megadede slug
    `/serie|anime/` acepta también `/series|animes/`; repelis28 vidurls
    absolutas además de relativas.
  - **Plugins builtIn/infra**: `tmdb.js` — el fallback de scoring puntuaba
    `original_name` contra SÍ MISMO (~90 gratis → falsos matches TMDB;
    borrada) e `isMovie` invertido en `production_countries`;
    `manager.js` — getStreams (batch) ahora acepta `seasonsList` como la
    progresiva, y `REMOVED_BUNDLED_KEY` tombstone: los bundled
    desinstalados ya no resucitan en cada arranque por el merge de
    bundled-nuevos; `tdtSpain` — `byListingTime` en ISO 8601 (con epoch ms
    la búsqueda U7D devolvía SIEMPRE 0 resultados) y data.js ya no cachea
    fallos como éxito (radio canales/EPG); `fctv` `streamsTimeoutMs:30000`
    (su cadena config+entries+directo presupuesta ~25s y el default 15s
    cortaba a mitad); inflight compartido DESLIGADO del signal del caller
    en offside/matchora/dlive/fctv (el aborto de un caller mataba la
    petición para todos los que la compartían).
  - **Android (Java)**: CloudProxyPlugin `stopAether` — psiphon ahora
    hace `waitFor(5s)+destroyForcibly` como aether (el destroy() async
    retenía el puerto en reconexiones rápidas → EADDRINUSE);
    TorrentEnginePlugin — marcador `.done` escrito por `currentStatus()`
    cuando progress==1: el early-exit de `download()` lo exige porque
    `length()==fileSize` es CIERTO en sparse files a medias (marcaba
    descargas incompletas como completas); `status()`/`pause()`/`resume()`
    JNI movidos a hilos (bloqueaban el bridge/lifecycle varios segundos);
    ExoPlayerPlugin `cleanupResolver()` cierra `embedDialog` (null antes
    de dismiss por el OnDismissListener recursivo) — el diálogo negro
    fullscreen quedaba vivo e `isActive()` clavado en true.
  - Tests: **400/400 verdes**, build OK.
- Auditoría CloudProxyPlugin dic/2026 (5 agentes, ~25 fixes — commit aparte):
  - **connect()**: `exitAttempt` solo duplica la cadena cuando hay salida
    FIJADA (con auto corría dos veces → ~300s, el doble del presupuesto y
    de EXIT_CONNECT_MAX_MS — el waiter rechazaba mientras el worker aún
    iba bien); `needsStop` incluye `psiphonProcess` (una sesión previa en
    el plano psiphon no se paraba → EADDRINUSE + `psiphonActive` stale que
    hacía rechazar un connect aether sano); la sonda e2e del fast-path va
    DENTRO del worker (en el bridge thread congelaba ~7s); el camino
    cancelado usa `startedProc` devuelto por start* en vez de releer el
    campo (TOCTOU: mataba el proceso de la generación NUEVA) y limpia los
    dos planos; `startAether`/`startPsiphon` devuelven `Process`.
  - **Presupuestos**: `startPsiphon(generation, deadlineElapsed)` hereda
    el deadline de la cadena (antes 150s frescos propios → doble budget);
    `EXIT_CONNECT_MAX_MS` 180→250s para cubrir cadena+cola psiphon.
  - **setAppProxy**: `onReady` solo corre dentro del callback de
    `setProxyOverride` (override YA aplicado — resolver antes dejaba un
    hueco de fuga); en fallo marca `webViewProxyFailed` y onReady rechaza
    (antes resolvía "connected" con el WebView sin proxy → fuga de IP
    silenciosa); guard de generación DENTRO del runnable posteado (un
    post tardío re-activaba el proxy tras disconnect); teardown con
    `stopAether(generation)` — con `-1` mataba el proceso del connect
    siguiente.
  - **getStatus**: sondas (TCP+SOCKS+TLS ~8s) movidas a hilo propio — el
    indicador UI + waiters congelaban el bridge justo cuando el túnel
    estaba enfermo; el barrido stale también hace `connectionGeneration++`
    (sin él el worker "muerto" seguía vivo compartiendo campos);
    `statusMisses++` dentro del lock.
  - **kill-switch coherencia**: `proxyHeld` — disconnect(keepProxy)/
    markDisconnected-strict/catch-strict lo marcan para que
    `getHttpProxy()` siga devolviendo el proxy muerto (ExoPlayer/OkHttp
    se iban EN CLARO en la ventana fail-closed); `strictKill` persistido
    en PREFS_WARP + reconcilia al desactivar (libera el proxy retenido);
    `markDisconnected` limpia `nonProxyHosts` y retira
    `antiLeakScriptHandler` (WebRTC quedaba capado con WARP apagado).
  - **onTunnelDied**: streak/lastFailAt/protocolSwitching dentro del
    lock; guard de `connecting` si la generación quedó stale a mitad.
  - **directFetch**: allowlist re-validado EN CADA redirect (open-redirect
    en host permitido → SSRF a 192.168.x/router por la red física);
    timeouts clampados 1-60s (0=infinito → hilos colgados acumulándose);
    headers no-string coercionados; multi-value headers joined (Set-Cookie
    se perdía); body solo en POST/PUT/PATCH/DELETE; `bypassVpn` declarado
    en definitions.ts.
  - **Procesos**: spawn stale → destroy+waitFor+forcibly fuera del lock
    (el destroy() solo dentro del lock dejaba huérfanos con el pipe
    lleno); `psiphonActive=true` bajo lock+gen-check (resucitaba tras
    disconnect); `refreshExitInfo` cierra el InputStream; `psi-servers.txt`
    copia atómica tmp+rename solo si falta/difiere (truncaba la
    server_list); regex `"count"\s*:\s*0\b` en notices Tunnels.
  - **Guard**: `stopAetherGuard` usa `stopService` directo (`startService`
    desde background lanzaba y el FGS+notificación quedaban vivos con el
    túnel muerto); `onTaskRemoved` mata aether en hilo propio (~6s de
    waitFor en main = ANR al hacer swipe de recents).
  - `learnInnerPeer`: try-with-resources + guard de `=` ausente (grababa
    la línea entera como inner peer).
  - Compila `:octostream-cloud-proxy` (+exo-player/torrent-engine de la
    tanda previa) — BUILD SUCCESSFUL.
- Auditoría CloudProxyPlugin ronda 2 dic/2026 (5 agentes sobre la versión
  ya reworkeada, ~18 fixes):
  - **EXIT_CONNECT_MAX_MS** 250→420s: con `exitLoc` fijado el connect corre
    la cadena dos veces (2×150s) + cola psiphon (90s) ≈ 390s — el sweep de
    getStatus y el waiter declaraban muerto un connect legítimo en vuelo.
  - **Sweep stale re-valida dentro del lock**: un connect nuevo que
    arrancaba entre la condición y el lock era invalidado por el bump.
  - **markDisconnected**: guard `connecting` — mientras un connect está en
    vuelo NO toca props/override (antes un flap de la sonda de ExoPlayer o
    un switch-worker stale posteaba un clear que pisaba el proxy de la
    sesión nueva = fuga silenciosa / red wedged). Solo marca connected=false.
  - **Worker de protocol-switch**: `connecting=false`/`markDisconnected()`
    ahora exigen `generation == connectionGeneration` (pisaban el estado
    del connect supersedeor); `preferredProtocol = next` solo tras éxito
    (preferir el protocolo escalado aunque el switch fallara).
  - **Persistencia entre procesos**: el override `ProxyController` del
    WebView SOBREVIVE al proceso. `load()` ahora reconcilia: sin strict
    → markDisconnected (limpia props+override+script); con strict →
    `proxyHeld=true` + `applySystemProxyProps()` (rearme fail-closed del
    plano Java — el WebView ya lo trae persistido).
    `killAetherProcess` (onTaskRemoved) cierra con markDisconnected() —
    antes dejaba props+override a puerto muerto y el relanzamiento daba
    "sin internet" con getStatus disconnected.
  - **Anti-leak por instancia**: `antiLeakWebView` trackea a qué WebView
    está ligado el ScriptHandler — tras recreación del bridge (foldable,
    reload) se reinstala (el flag estático solo dejaba el WebView nuevo
    sin bloqueo WebRTC = STUN leak).
  - **setAppProxy**: re-check de generación ANTES de escribir las system
    props (un disconnect entre el check del worker y setAppProxy dejaba
    props reinstaladas a puerto muerto). Props extraídas a
    `applySystemProxyProps()` (compartido con load()).
  - **connect()**: fast-path rechaza con gen-check si un disconnect
    concurrente corrió entre la sonda y el resolve; `sessionReconnects++`
    solo cuando hay reconexión real (fastAlive no cuenta); el camino de
    fallo de onReady respeta `strictKill` (antes limpiaba el proxy aunque
    el usuario pidió fail-closed); `InterruptedException` real rethrow sin
    rotar peers (alargaba un connect ya condenado).
  - **directFetch** (SSRF): `bypassVpn` ya no desactiva TODA validación —
    `isPublicDestination()` exige destino público (resuelve A/AAAA y
    rechaza loopback/site-local/link-local/ULA fc00::/7/IPv4-mapped) en la
    URL inicial Y en cada salto del redirect loop (una lista scrapeada
    podía leer 127.0.0.1:1820 = pivotar por WARP, el sync LAN :8765 o el
    router). `net==null` → reject (u.openConnection() honraría
    http.proxyHost → la request "directa" salía por el túnel o al puerto
    muerto). Deadline global ~120s sobre todo el redirect loop (cada hop
    renovaba timeouts frescos = ~12min/hilo). Headers solo se reenvían al
    host original tras redirect (filtraba Authorization/cookies al host
    destino). JSONObject.NULL ya no serializa a "null" literal en
    headers/body.
  - **psiphon**: `psi-config.json` escritura atómica tmp+rename (igual que
    psi-servers); los hilos psiphon-logs/exit-watch solo mutan flags si
    `psiphonProcess == spawned` (un proceso sustituido flipaba el flag de
    la sesión nueva); regex `"count":0` con lookahead (?![0-9.]).
  - **Misc**: `learnInnerPeer` strip de comentario TOML `#` inline;
    `statusMisses=0` bajo lock; `getStatusSync` probeUp reset idem;
    `stopAether()` no-arg y `ACTION_STOP` eliminados (código muerto).
  - Compila `:octostream-cloud-proxy` — BUILD SUCCESSFUL.
- Tercera auditoría dedicada de CloudProxyPlugin (~13 fixes): los agentes
  ya no encuentran fallos de severidad alta — quedaban huérfanos de
  proceso y detalles de atomicidad:
  - **Registro de proceso = ownership**: `startAether`/`startPsiphon`
    verifican `generation == connectionGeneration` justo tras registrar el
    campo — si la generación murió antes del registro, el proceso se
    desregistra y se destruye **dentro** de start* (antes quedaba huérfano
    cuando el catch del caller era `!own`: el proxy system+override se
    limpiaban pero el proceso seguía reteniendo el puerto).
  - **`psiphonTunnelUp` atómico**: write junto al registro del proceso
    dentro del mismo lock, y el drain-loop de notices ahora hace
    recheck+write bajo PROCESS_LOCK (la ventana entre check suelto y
    escritura flipaba el flag del proceso nuevo).
  - **`setProxyHeld(boolean)`**: setter que persiste el pref `proxyHeld` —
    un disconnect limpio antes marcaba `proxyHeld=false` solo en memoria,
    y un restart posterior con strict leía el pref viejo `true` = falso
    rearme fail-closed con proxy muerto (app sin internet). Todos los
    `proxyHeld = X` pasan por el setter.
  - **load() strict**: además de rearmar props, re-aplica el
    `setProxyOverride` con `buildProxyConfig()` — el override persistido
    del WebView puede perderse por update del provider/datos borrados y
    entonces el WebView arrancaba fail-open con proxy "retenido".
  - **setAppProxy**: las system props ahora se escriben dentro de UN solo
    PROCESS_LOCK junto al gen-check (antes check suelto + writes sueltos
    → props de sesión muerta reinstaladas). `buildProxyConfig()` extraído
    y compartido con load().
  - **Watchdog `setProxyOverride` (~15s)**: si el provider WebView no
    invoca el callback (observer nunca dispara), `webViewProxyFailed` se
    marca y `onReady` corre — antes el PluginCall quedaba colgado para
    siempre sin resolución.
  - **Anti-leak `ensureAntiLeakScript()`**: helper reinstala el
    ScriptHandler cuando la instancia de WebView cambia — llamado también
    desde `handleOnResume` (tras doblar/recargar, el flag estático dejaba
    el WebView nuevo sin bloqueo WebRTC = STUN leak).
  - **Sweep stale llama `markDisconnected()` tras el bump**: el barrido
    invalidaba la generación pero dejaba props+override wedgeados.
  - **`isPrivateV4()`**: denylist ampliada — CGNAT `100.64/10` (¡la red
    celular real de `physicalNetwork()`!), `0/8`, doc ranges
    `192.0.0/24`+`198.51.100`+`203.0.113`, benchmarking `198.18/15`,
    multicast/reservado `224+`. `isPublicDestination` parsea con
    `Uri.getHost()` (mismo parser que la conexión — no regex propio que
    divergía en userinfo/puerto). Comentario TOCTOU DNS rebinding
    documentado como residual aceptado.
  - **directFetch**: body+headers solo se reenvían a **mismo origen**
    (scheme+host+port) tras redirect — antes un 302 a otro host recibía
    Authorization/cookies/body del original. Flag `truncated:true` en la
    respuesta cuando el body corta en el cap de 8MB.
  - **Fast-path payload completo**: resolve incluye `socksPort`/
    `httpPort`/`protocol`/`innerPeer` igual que el camino lento (los
    consumidores leían campos undefined en la vía rápida).
  - **`AetherGuardService`**: `START_STICKY` → `START_NOT_STICKY` (Android
    resucitaba el servicio+notificación de guardián con el túnel muerto).
  - **Perf**: `TUNNEL_STATUS_OK` pattern compilado — `String.matches()`
    recompilaba la regex en cada iteración de los bucles de espera (cada
    500ms). `Log.w` si `clearProxyOverride` lanza (provider no listo =
    override muerto silencioso).
  - Compila `:octostream-cloud-proxy` — BUILD SUCCESSFUL.
- Cuarta auditoría dedicada de CloudProxyPlugin (5 agentes, revisión
  manual caso a caso — ~20 fixes; los agentes confirman que las rondas
  anteriores son correctas):
  - **Muerte declarada reconcilia el plano proxy** (convergente ×3): los
    paths `connected && !processAlive` y `statusMisses>=3` de getStatusSync
    flipaban `connected=false` y PARABAN — props+override wedged a puerto
    muerto + `getHttpProxy()=null` → ExoPlayer/OkHttp EN CLARO (leak) o
    app wedgeada. Ahora llaman `markDisconnected()` (strict→fail-closed,
    si no→clear), igual que el resto de paths de caída.
  - **Sweep stale mata el proceso registrado**: el barrido de
    EXIT_CONNECT_MAX_MS bumpaba la generación pero dejaba el proceso
    (aether/psiphon) registrado vivo con puertos y túnel arriba — el
    worker barrido solo se autolimpia si aún corre. Ahora captura+nulle
    los campos bajo lock y destroy+waitFor fuera.
  - **Sondas stale no contaminan la sesión nueva**: `getStatusSync`
    captura `connectionGeneration` antes de sondear (~5-19s) — los
    misses/resets solo aplican si la generación sigue siendo la suya
    (3 sondas viejas aterrizando tras un connect exitoso flipaban
    connected=false sobre un túnel sano).
  - **getStatus single-flight**: un solo hilo de sonda a la vez — los
    callers concurrentes reciben snapshot sin sondas (antes ~15-20 hilos
    `warp-status` en episodios de túnel muerto, y los misses iban POR
    SONDA no por ronda: 3 sondas en un stall de 8s alcanzaban el umbral).
  - **`load()` strict**: la rama "nunca retenido" llamaba
    `markDisconnected()` → `holdDeadProxy()` → rearmaba proxy muerto en
    CADA arranque tras un disconnect limpio (la puerta del pref proxyHeld
    quedaba anulada). Ahora `clearAppProxy()`.
  - **`disconnect(keepProxy)`**: `setProxyHeld(true)` dentro del primer
    lock ANTES del teardown — durante los ~10s de stopAether,
    getHttpProxy() devolvía null = consumidores Java en claro justo en la
    ventana que keepProxy prometía bloquear.
  - **Watchdog `setProxyOverride` con gen-check**: un watchdog stale
    escribía `webViewProxyFailed` sobre la generación nueva → su onReady
    rechazaba un connect sano y luego clearAppProxy = fail-open.
  - **Waiter `aether-connect-wait` con generación**: espera solo al
    connect que vio (`connectionGeneration` ahora volatile — el poll lo
    lee fuera del lock); evalúa el estado final con isAlive del proceso,
    no solo el flag.
  - **`antiLeakWebView` → WeakReference**: la referencia fuerte estática
    retenía WebView→Activity muerta tras cada recreación.
  - **`holdDeadProxy()` re-aplica el override** (helper
    `postDeadProxyOverride()` compartido con load()): el override
    persistido del WebView pudo perderse → fail-open bajo strict.
  - **directFetch**: `isPublicDestination` exigido también en la rama GEO
    (DNS split-horizon/wildcard de un dominio allowlistado →127.0.0.1
    pasaba sin check IP); `isGeoBypassHost` usa `java.net.URL` (mismo
    parser que abre la conexión — Uri divergía); solo http(s) por hop;
    POST→GET sin body en 301/302/303 (spec); Set-Cookie acumulado por
    salto y reenviado solo al origen que las fijó; blocklist de headers
    (Accept-Encoding=body gzip corrupto, Content-Length/Host/Connection/
    TE; Cookie del caller solo primer salto); body cap 4M chars (write()
    sin timeout posible); `truncated` exacto; IPv6 transitional
    (NAT64-local 64:ff9b:1::/48 bytes6-9, 6to4 2002::/16 bytes2-5).
  - **connect()**: `catch (Throwable)` (un Error dejaba connecting=true
    ~480s y el PluginCall colgado); fast-path reconcilia anti-leak si el
    WebView se recreó con sesión viva; `connectingSince` →
    elapsedRealtime (saltos NTP disparaban el sweep antes/tarde);
    `EXIT_CONNECT_MAX_MS` 420→480s (peor caso real ~445s con waits de
    stopAether por intento + killall + watchdog 15s).
  - **`onTunnelDied`**: finally bajo lock — `tunnelFailStreak=0` solo si
    la generación sigue siendo suya (un worker stale borraba el streak de
    la sesión nueva); `protocolSwitching` siempre se libera.
  - **`startAether`**: `currentProtocol`/`tunnelFailStreak`/`sessionExit*`
    solo tras registro exitoso (un start() fallido reportaba el protocolo
    intentado y borraba el streak/exit de la sesión viva); killall de
    huérfanos exige `psiphonProcess==null` (podía volar un psiphon vivo
    registrado sosteniendo los puertos).
  - **Props atómicas**: `applySystemProxyProps` auto-sincronizado +
    clears de `markDisconnected`/`clearAppProxy` bajo PROCESS_LOCK — las
    6 props son una unidad (interleaving = half fail-open http sí/https
    no). `nonProxyHosts`+ProxyConfig bypass añaden `::1`/`[::1]`/`fe80::*`
    (sync LAN IPv6 directo).
  - **AetherGuardService**: nm null-guard; `startForeground` en try/catch
    (SecurityException API 34+ = crash de la app al ir a background —
    mejor stopSelf que crash). Manifest ya tenía specialUse+permisos.
  - **Misc**: `refreshExitInfo` lee el body en bucle (un read() lo
    truncaba); `currentProtocol` static+limpiado en markDisconnected;
    imports muertos fuera.
  - Compila `:octostream-cloud-proxy` — BUILD SUCCESSFUL.
- Quinta auditoría dedicada de CloudProxyPlugin (4 agentes + revisión
  manual; ~14 fixes — ya solo MEDIUM/LOW y detalles de atomicidad):
  - **`markDisconnected(long gen)`**: variante con guardia de generación
    — los callers que capturan gen antes de sondear/esperar (getStatusSync
    declaredDead+sweep, protocol-switch worker) ya no desmontan el plano
    proxy de un connect NUEVO completado en el hueco (fail-open real
    sobre túnel sano). `markDisconnected()` no-arg = gen -1 sin guardia
    (ExoPlayer flaps, task-removed).
  - **Sweep solo en ronda de sondeo**: el barrido con destroy+waitFor
    (~4s) corría también en el path snapshot (probe=false) sobre el hilo
    del BRIDGE — la ronda en vuelo ya lo hace en su hilo.
  - **`getStatus`**: spawn del hilo en try/catch — si `start()` lanzaba
    (OOM/límite pthreads), `statusProbeRunning` quedaba true para
    siempre → sondas ciegas, túnel muerto nunca declarado. Y
    `getStatusSync` entero va en try/catch → `call.reject` (una
    excepción suelta dejaba el PluginCall colgado).
  - **`isTunnelAlive` deadline acumulativo 12s**: `setSoTimeout` es
    POR-READ — un zombi goteando bytes retenía la sonda ~8min (skip loop
    hasta 258 reads) y con single-flight cegaba todas las rondas.
  - **`disconnect()`** limpia campos de sesión (currentProtocol,
    sessionExit*, tunnelFailStreak, lastError) — getStatus seguía
    reportando protocolo/salida de la sesión muerta.
  - **`disconnect(keepProxy)` → `holdDeadProxy()` completo**: si el plano
    nunca se aplicó o el override persistido se perdió, WebView+
    HttpURLConnection salían EN CLARO en la ventana battery-save.
  - **Race hold↔clear en runnables posteados**: `postDeadProxyOverride`
    re-verifica `proxyHeld` y los clear-runnables re-verifican
    `!proxyHeld` al ejecutar (el orden de llegada a la cola main podía
    dejar dead-override tras un clear o viceversa); `setStrictMode`
    reconcile lee las condiciones bajo PROCESS_LOCK (un hold concurrente
    podía escribir proxyHeld tras el check → clear nunca corría =
    wedge permanente con strict=false).
  - **Fast-path anti-leak** re-check `connected` dentro del runnable (un
    disconnect entre resolve y ejecución reinstalaba el script
    anti-WebRTC con WARP apagado); `installAntiLeak` antes de
    `setProxyOverride` (el callback puede resolver "connected" antes de
    que el script esté puesto → hueco de STUN leak).
  - **Protocol-switch worker `catch (Throwable)`** — mismo criterio que
    el connect worker (Error = connecting clavado + plano sin reconciliar
    + silencio total).
  - **directFetch**: validación+DNS movidas AL HILO PROPIO
    (getAllByName en el bridge thread congelaba todas las llamadas
    plugin); cookie jar **por origen** (`Map<origin,Map<name,val>>` —
    el clear() único borraba las cookies del origen A cuando el salto B
    fijaba las suyas = auth loop roto en cadenas multi-origen); Cookie
    del caller se reenvía cuando el jar está vacío para ese origen (un
    301 same-origin sin Set-Cookie perdía la sesión); setRequestProperty
    Cookie en try/catch (Set-Cookie hostil con CR/LF = DoS);
    `::ffff:` IPv4-mapped exige bytes 0-9 cero (IPv6 pública legítima
    acabada en :ffff:c0a8:1 era falsamente rechazada).
  - Compila `:octostream-cloud-proxy` — BUILD SUCCESSFUL.
- Sexta auditoría CloudProxy (dic/2026, 4 agentes cross-plane
  Android+JS+Electron, ~40 hallazgos — 8 fixes aplicados + deuda menor
  documentada abajo):
  - **Fuga Electron durante `connecting`**: `session.defaultSession` solo
    se proxeaba tras el handshake (hasta 180s en gool/mim) — el renderer
    salía EN CLARO con IP real mientras `agentFor` sí cubría Node. Ahora
    `aetherConnect` arma el session proxy al puerto SOCKS muerto justo al
    entrar `connecting` (conn refused = fail-closed); el catch restaura
    directo si no había routing previo. `Embed.getRouting` incluye
    `connecting` por la misma razón.
  - **Fuga WebView Android por override perdido**: el provider puede
    perder `setProxyOverride` (update, datos borrados) con sesión viva y
    NADA lo reinstalaba — el fast-path de `connect()` solo reinstalaba el
    anti-leak. Nuevo `reassertWebViewProxy()` (idempotente, solo con
    `connected && !webViewProxyFailed`) llamado desde el fast-path y
    `handleOnResume`.
  - **`connected=false` permanente**: un `markDisconnected(-1)` externo
    durante el fast-path dejaba el flag caído con túnel sano — y las
    sondas gateadas por `connected` nunca volvían a correr (muerte
    indetectable, `held` stuck). El fast-path reafirma `connected=true`
    (la sonda acaba de validar) y ahora emite `emitStatusChanged()`
    también (antes JS dependía del poller de 60s).
  - **JS `_reconnecting` zombie**: `CloudProxy.connect()` era el único
    await a plugin sin límite — un hang nativo dejaba el slot ocupado
    para siempre. Promise.race con 60s + invalidación por `netIntentOn()`:
    un connect obsoleto (disconnect/skip a mitad) que levanta el túnel lo
    tumba y devuelve false en vez de rearmar WARP contra el usuario.
    `resetWarpReady()` limpia también `_planeHeld`/`_connecting` (un
    planeHeld stale sellaba warpBound a proxy muerto).
  - **`playerNetworkOptions` (Electron)**: parsea `arg.url` — LAN/loopback
    y hosts bypass (geo ligado a IP física) van directos SIN llamar a
    `ensureAetherHttpProxy` (un play a 127.0.0.1/LAN auto-conectaba WARP
    ~3min bloqueando el IPC, y mpv hacía CONNECT a IPs privadas
    inalcanzables). Con `routingHeld`/`connecting` (fail-closed) el
    bypass/direct se CLAMPA al puerto muerto salvo LAN — paridad con el
    clamp de Android. Mismo clamp aplicado en `openExternalPlayer`.
  - **DLNA gateado**: `cast:dlna` devuelve `{sent:false,reason:'warp_bound'}`
    si el stream está tunnel-bound (la TV descargaría la URL
    firmada-al-túnel con su red → 403 + tokens por la LAN) — paridad con
    `isRemotePlaybackBlocked()`. LAN/bypass hosts exentos.
  - **`cloud:status` Electron**: expone `held: routingHeld` (paridad con
    el campo nativo) y ya NO pone `connected=false` cuando
    `proc===null` (aether adoptado — un fallo transitorio de sonda lo
    dejaba irreversiblemente false). `warpStatus.refresh()` Electron
    puebla `_planeHeld = held || connecting` (antes nunca se poblaba →
    sello warpBound falso-negativo → 492 por IP-mismatch).
  - **`refresh()` conservador**: el catch ya NO fuerza `connected=false`
    — un error de IPC transitorio (bridge ocupado durante kill/respawn)
    hacía `fetchFallbackAllowed` devolver true = fetch plano (fail-open).
    Conserva el último estado conocido en ambas ramas.
  - **SSRF residual cerrado**: `resolveVoeUrl` y `httpPostText`
    (ExoPlayerPlugin) pasan de `setInstanceFollowRedirects(true)`/default
    a loop manual ≤5 hops con `isLanUrl/isLoopbackUrl` por salto — un
    Location a LAN/metadata se seguía ciego (y en POST 307/308 reenviaba
    el body al host arbitrario).
  - **`warpBoundRef` (VideoPlayer)**: usa el sello `playArgs.warpBound`
    (mismo criterio que exoPlayer.js) en vez de `isWarpConnected()`
    fresco — divergía del criterio que gobierna el nativo.
  - `rotateWarpExit` gatea `netIntentOn()` (reconectar tras "sin WARP"
    iba contra la elección; `connect()` re-arma net_intent).
  - Deuda conocida (menores, no aplicados): `aetherCfgWiped` una vez por
    proceso (2ª corrupción de toml irrecuperable); override tardío >15s
    del watchdog puede aterrizar tras el clear (WebView wedged); fallback
    exit→auto persiste el pref del usuario; `disconnect(false)` ignora
    strictKill (cualquier JS puede abrir la red); `onReady` dentro de
    PROCESS_LOCK en 3 paths de setAppProxy; stopAetherGuard TOCTOU vs
    connect nuevo; `safeLookup` Electron sin ::ffff:/::/96/Teredo/NAT64;
    `isLanHost` Electron sin literal IPv4 (192.168.evil.com casa);
    sync-server.cjs server asignado antes de listen() exitoso; aether.exe
    huérfano tras crash de Electron; `__OCTO_SOCKS__` stale tras
    set-remote; connects crudos de Settings/rotateWarpExit fuera del
    single-flight; backoff global anula reintentos manuales de App.jsx.
  - Verificado: `npm test` 432 verdes, `vite build` OK,
    `:app:assembleDebug` BUILD SUCCESSFUL.
- Auditoría dedicada del plugin plurtasko dic/2026 (6 agentes sobre
  ~746KB: index.js/resolver.js/http.js/scraper.js + 64 canales;
  ~45 fixes tras revisión manual caso a caso):
  - **index.js**: `titleSeasonMarker` trataba 1-2 dígitos finales como
    marcador de temporada SIEMPRE — películas "Apollo 13"/"District 9"
    quedaban sin streams. Ahora el ramal de número suelto solo aplica en
    contexto episódico (param `episodic` en call sites). `pageYearOf` ya
    no cachea `{year:null}` en abort (envenenamiento 30min);
    `setCachedSearch` gated en `!signal?.aborted`; `noteChannelError`
    salta AbortError (timeouts ya no matan canales sanos de sesión);
    primer `onBatch` normalizado; guard anti-mutación tardía de
    `allStreams`; timer de `latestEpisodesCatalog` limpiado.
  - **http.js**: `harvestCookies` sanitiza CR/LF en valores (inyección de
    header); el fetch inflight compartido usa refcount — el abort de UN
    waiter ya no devuelve `''` a todos los demás (abort interno solo
    cuando el último aborta); `postJson` reescrito sobre
    `httpPostWithHeaders` + cosecha cookies al jar (seriesdonghua CSRF);
    `retryViaWarp` conserva cookies (`withCookies`); `postHtml` con gate
    de status; `pageCache` con tope de bytes; timers `unref`/cleared.
  - **resolver.js**: `isFetchableUrl` (scheme http/https) en
    fetchPage/postPage/postPageJson y gates de scheme en entrada+salida
    de `resolveEmbed`; PoW `solveAltchaGate`/`fmSolvePow` con caps de
    dificultad + abort-check + cota wall-clock (loop infinito en seeds
    hostiles); `b64uDecode` con filtro de input antes de decodificar
    `key_parts`; `unpackPackedScripts` radix acotado 2-62; timers de
    `Promise.race` limpiados (resolveEmbed/probeM3u8Quality/proxies).
  - **Canales HIGH**: `bloghorror` decodeURIComponent sin guarda sobre
    magnets hostiles (mataba todos los streams) + `x\.com` comía
    uptobox/fox; `subtorrents` decodeURIComponent lanzaba y abortaba la
    extracción; `seriesyonkissx` enrutado por `fetchHtml` (ganó WARP/
    proxies/jar — iba directo por httpGetJson) + `embed.url` validado;
    `mundodonghua` embeds `src=\"...\"` escapados ya matchean;
    `pelisplushd` regex de episodios acepta hrefs relativos + dedupe;
    `pelisgratishd` fallback de episodios ya no admite anchors NxM de
    sidebar/relacionados; `pelispedia` año anclado al bloque de ficha (no
    primer \d{4} del doc); `repelishd` search de películas filtra cards
    /serie/; `serieskao` año anclado al h1 + filtro de tipo por card +
    fallback de episodios acotado; `cuevanavip` collapse de whitespace a
    ' '; `cuevana` fallback muerto `Array.isArray(v.videos)`;
    `animeflvone` regex de ep toma el ÚLTIMO `-N-`; `jkanime` URLs
    `//host/embed` protocol-relative ya no se mutilan + no se strippea
    `&` antes de decode; `doramasmp4` `getLatestEpisodes` absolutiza.
  - **Canales LOW**: sololatino (hrefs relativos + data-server-url con
    URL usada directo), srnovelas (collapse ' ' + exclusiones de
    iframes), tubepelis (getMeta sonda canonical + og), doramasyt
    (off-by-one), doramaexpress (skip data-locked), doramasflix/
    flizzmovies (Promise.all), homecine (srcs `//`), dooplay (dots
    escapados + hrefs relativos), dramahood (slug regex-escape),
    cuevananext (pp.series en search + `_` en charset de slug),
    animegratis (bound `</a>`), megadede/mirandogratis (collapse ' '),
    pelispanda (`'Vose'`), entrepeliculasyseries (sin `(?)` literal),
    tioanime/repelis28 (items ANIME tipados ANIME), monoschinos/
    latanime/animeyt/bloghorror/gnulatv (arg `signal` espurio en
    encodeURIComponent), grantorrent (paginación `page/N/` para skip),
    documaniatv (url absolutizada), scraper.js (detectType default).
  - **Descartados tras revisar**: cookie-join `"; "` vs `","` (resolvers
    no dependen), DNS-rebinding TOCTOU, dead-code nits, `psiphonTunnelUp`
    en sondas (mata la histéresis). 400/400 tests + build OK.
- Auditoría plurtasko ronda 2 dic/2026 (6 agentes re-verificando las
  reescrituras de la ronda 1 + buscando lo que quedaba; ~40 hallazgos,
  todos revisados a mano):
  - **Regresiones de la ronda 1 (auto-introducidas)**: `repelis28`
    `isAnime` se usaba en getMeta pero solo se declaraba en parseCards →
    ReferenceError en cada meta; `grantorrent` derivaba la página de
    `skip` y luego sliceaba con el MISMO skip absoluto → `[]` para
    skip>0 (corregido a `skip % top`).
  - **index.js**: `fetchImdbId` cacheaba `null` 10min cuando el abort
    era del CALLER (safeFetchJson traga AbortError → la guard
    anti-poison no distinguía) — ahora abort-guard antes de
    `imdbIdCache.set`; `ctrl.abort()` por timeout cuenta como error de
    canal (los AbortError del caller siguen ignorados) — un canal
    colgado ya no sobrevive la sesión entera; `softYearFilter` ahora
    pasa el flag `episodic` a `titleSeasonMarker` (el bug "Apollo 13"
    seguía vivo en esa ruta); `resolveOneWithTimeout` limpia el timer y
    solo loguea timeout real; `withSeasonsList` recibe `{...meta,type}`
    en el path channel-id (el spread ya no machaca el `type` real del
    canal); `isEpisodicType` permite ANIME sin marcador S/E (películas
    de anime ya no devuelven `[]`); merge de torrentio gated en
    `!signal?.aborted`.
  - **resolver.js/http.js**: `isFetchableUrl` rechaza `::`, fe80-feff
    (link-local), `::ffff:x.x.x.x` IPv4-mapped (con check v4 de la cola)
    y `.local`/`.lan`/`.home` (SSRF); la URL FINAL resuelta vuelve a
    pasar por `isFetchableUrl` — `http://127.0.0.1/…` ya no llega al
    player (carve-out magnet preservado); `b64uDecode` dentro de try
    (fmDecryptPlayback); embed69 PoW con cota wall-clock 45s;
    `fmSolvePow` nonce ≤256 chars; cookie name/value sanitiza CTLs
    `\x00-\x1f\x7f`.
  - **Wiring**: `index.js:1428` llamaba `ch._getEpisodes(url, null,
    signal)` pero pelispedia/seriesyonkissx tenían firma `(url, signal)`
    — la señal se perdía (inabortable) o el showId recibía la URL de la
    página → siempre `[]`. Uniformadas a `(url, _html, signal)`; otros
    4 canales con `html=null` en ese path ganaron refetch+signal.
  - **Canales HIGH**: `pelisplushd` regex de playurl ahora agnóstica al
    orden de atributos + episodios acotados al slug; `sololatino` el
    strip de sufijo `\s*[-–|].*$` truncaba "Spider-Man"→"Spider" (ahora
    cota) + slice de 3 tokens eliminado; `dooplay` cards con href
    `/movies/x` relativos ya matchean + decodeURIComponent con try +
    año anclado al h1 + `data-id` exige dígitos+contexto;
    `dlive/parse.js` decodeURIComponent guardado; `megadede`/`mirandogratis`
    iframes `//host/...` normalizados (antes perdían el protocolo o se
    prefijaban con HOST).
  - **Canales MED**: `kissasian` ids de movies `kissasian:m:` (el
    catálogo mezclaba movies con series y eran indistinguibles);
    `pelispedia`/`seriesyonkissx` firma `_getEpisodes`; `matchora` no
    cachea el vacío de un fetch fallido; `monoschinos`/`latanime`
    escaneo de episodios acotado al slug; `srnovelas` absoluteUrl;
    `seriesdonghua` idioma `\b(es|sub|vose)\b` (`/es|sub/i` comía
    "Ingles"); `kisskh`/`ennovelas` search filtra por `type`;
    `entrepeliculasyseries` dedupe+iframe; `pelisforte`/`cinezo` meta
    fill.
  - **Canales LOW**: animeflvone (replace guardado + typing de movies +
    check de href relativo), animegratis (slug regex `_`/`.`),
    homecine/gnulatv (absoluteUrl), pelisgratishd (poster scheme),
    subtorrents (rotator en meta/streams + title/data-src agnóstico de
    orden + dedupe SxE), dramahood (url en items de catálogo + hrefs de
    episodio relativos + label ENG), seriesyonkissx (bail por season +
    concat poster `wp-content/uploads/` con `/` garantizada), offside
    (srcs `//` + filtro live), pelisforte (iframe regex más amplio),
    doramaexpress (año anclado + fallback de episodio acotado), jkanime
    (url normalize + tipo ANIME), tioanime (catálogo→ANIME),
    documaniatv (join de poster), lamovie (resolución anime-vs-series),
    cuevana (exclusión de embeds más amplia), repelis28 (sin fallback
    grid→`html` entero — nav/footer se admitían como items),
    serieskao (dedupe en search), flizzmovies (hrefs relativos/`//` +
    attrs de server por nombre — el orden fijo rompía todo el parseo),
    sololatino (`ep-num` leniente: E/Ep/Episodio + dígitos).
  - 400/400 tests + build OK.
- Auditoría plurtasko ronda 3 dic/2026 (6 agentes re-verificando la ronda
  2; ~55 hallazgos reportados, todos revisados a mano; ~50 aplicados):
  - **HIGH**: `dooplay.js` `findSingleMatch` devolvía `m[0]` (sin capture
    → `itemUrl` = `href="/movies/foo/"` literal → TODOS los canales
    dooplay con items rotos — regresión ronda 2); `animegratis` off-by-one
    de grupo (title es `m[4]`); slug-scoping de episodios en dramahood
    (hrefs relativos), estrenosanime, kissasian, latanime, monoschinos,
    animeflvone fallback `/ver/`, doramasyt (`_parseEpisodes(html,slug)`),
    cuevanavip, entrepeliculasyseries.
  - **Wiring**: 5 canales emitían items sin `url` → muertos en el path
    TMDB/stream-resolution (`index.js` exige `match.url`) — lamovie,
    allpeliculas, allcalidad (`postToItem`), pelisforte, tubepelis;
    lamovie/allpeliculas getMeta rellenaba name/title/poster vacíos
    (ficha en blanco) y ahora codifica el type en el id.
  - **index.js**: merge de últimos episodios `!added → !any` (una ronda
    de puros duplicados truncaba la lista); `channelForId` rechaza IPv6
    entre corchetes, IPv4 decimal/hex/octal y hosts sin punto (SSRF);
    mapeo de episodio absoluto envuelto en guard all-S1 en los 3 sitios
    (colisionaba con episodios S2+ del mismo número); englishName retry
    usa `effectiveType`.
  - **resolver.js/http.js**: `isFetchableUrl` — strip de trailing-dot en
    `localhost.`, hextets IPv6 con 6to4 `2002:`/Teredo `2001:0:`/NAT64
    `64:ff9b::`/site-local `fec0-feff`, rangos v4 `198.18/15` y
    `192.0.0.0/24`; `resolveEmbed` aplica el gate a la URL de entrada
    (los early-returns `.m3u8/.mp4/.mkv`/videoplayback lo saltaban);
    embed69 PoW con cota wall-clock en el resolver registrado (CPU
    huérfana tras la race de 30s); `resolveEmbedWithMeta` con señal root
    propia por resolución (el ring buffer de metas sangraba labels entre
    resoluciones paralelas); http.js `attach` guard contra doble
    decremento de waiters; pageCache con cap de bytes total; hostCookies
    con cap de 200 hosts y sin jars vacíos; fetchViaPublicProxies aborta
    el socket del perdedor (el timeout solo rechazaba la promesa).
  - **Canales MED**: subtorrents dedupe + `.filter` (el `.find` devolvía
    solo el primer torrent del episodio), serieskao todos los
    `server-btn` (antes solo el primero), pelispedia `url.match(...)[0]`
    guardado, grantorrent `SOURCE_PAGE_SIZE`+dedupe+filter, kissasian
    MOVIE en types + path `m:` en streams, kisskh typeOf, monoschinos
    acepta ANIME, jkanime SERIES+isMovieUrl, latanime regex ova,
    ennovelas conEps en search + gate de type, entrepeliculasyseries
    DORAMA como serie + fallback de slug `serie/`, gnulatv rechaza types
    no-live, animeflvone/animegratis/magistv24 search filtran por type,
    poseidonhd2 `{top}`, cinezo referer, animeav1 typing ANIME.
  - **LOW**: cuevanavip año `\d{4}` + iframe attr-order, doramaexpress
    `data-locked` por indexOf, bloghorror catálogo desconocido → `[]`,
    allpeliculas `Number(season_number ?? s)` + comparación numérica de
    season, pelisforte `url` en episodios, tubepelis fallback muerto
    eliminado, repelis28 acepta `src=`, repelishd defaults `se||1`/`ep||1`,
    tdtSpain rama `tdtspain-live` muerta eliminada, documaniatv catálogos
    no paginados → `[]` con skip>0, doramasflix kind `e` con meta mínima
    + slug en el id, homecine/megadede/mirandogratis posters absolutos,
    jkanime `firstEpisode` guardado.
  - 400/400 tests + build OK.
- Comprobación EN VIVO canal a canal dic/2026 (5 agentes, sondas .mjs que
  ejecutan getCatalog/search/getMeta/getStreams contra las webs reales —
  scripts en `.tmpcache/probe-*.mjs`; los imports directos fallan por los
  dist de `@octostream/*`/`@optopus/*` con imports ESM sin extensión —
  sondas usan loader hooks o vitest). ~70 canales sondeados:
  - **Bugs aplicados**: `allpeliculas`/`lamovie` getStreams sin
    `.split(':')[0]` → 0 streams en TODAS las películas (ids
    `{numId}:{slug}`); `gnulatv` clase `gnrd-card gnrd-ta` (catálogo
    vacío); `pelisforte` slug de ficha con sufijo `-\d{6,}` que los
    /episodio/ no llevan; `repelis28` regex vidurl que exigía `/` inicial
    (0 streams en todo); `pelisgratishd`/`serieskao` migrados al engine
    repelis28 (`#s{S}-e{E}` + `/api/episodio/serie/{slug}/{S}/{E}` →
    {html} con data-url /vidurl/ — mismo patrón ya portado a
    entrepeliculasyseries: `data-episode-link` + misma API);
    `dontorrent` regex de episodios en getMeta (`1x01 -` con título);
    `documaniatv` iframe de GTM emitido como stream; `cinecalidad`
    posters ahora TMDB + h1-logo "Cinecalidad" + names con sinopsis;
    `cinezo` og:image ausente → fallback img TMDB; `dooplay` títulos con
    HTML crudo + `push` sin validar http(s) (dtshcode de subtituladas
    emite markup como embed_url → ahora filtrado; el decode de dtshcode
    queda pendiente); `subtituladas` `paths.series:false` (nueva opción
    de la factory — /series/ es 404); `tioanime`+`scraper.js`
    detectServer mega.nz/yourupload (la página declara 3 servers y solo
    salía 1); `subtorrents` /series/ migrado a `tablaseries2` cards;
    `allcalidad`/`allpeliculas` títulos API sin decodeEntities.
  - **httpClient.js**: `httpError` ahora adjunta `error.data` (body
    string <400KB) — homecine.to sirve HTTP 500 CON la página válida
    dentro; `plurtasko/http.js` rescata 5xx-con-documento (>=5KB con
    <html) en lugar de marcar el dominio down.
  - **Muertas/degradadas site-side (no bug)**: bloghorror.com (dominio
    muerto, "Index of /"), verpelis 0 streams (fichas sin players —
    catálogo-only), `?s=` con CF-403 en verpelis/cinemitas, doramaexpress
    interstitial 503, doramasyt-movies (sección eliminada), latanime/
    sololatino CF-403 a datacenter, animegratis anti-VPN, documaniatv
    search.php 403, pelisplushd redirige a .to con CF, homecine 500
    intermitente, kissasian fichas /movie/ sin player (solo episodios),
    repelishd API embed-links con sources:[] en algunas series.
  - 400/400 tests + build OK.
- Limpieza de canales muertos + auditoría plurtasko ronda 4 dic/2026
  (6 agentes, ~45 hallazgos revisados a mano):
  - **Limpieza**: `bloghorror` borrado (dominio Apache "Index of /");
    `DEAD_CHANNEL_IDS` en index.js (~:108) excluye canales conservando el
    código — ahora: `doramaexpress` (503), `verpelis` (0 streams),
    `bloghorror`. `doramasyt-movies` y `kissasian-movies` eliminados de
    los catálogos (sección retirada del sitio; kissasian sigue aceptando
    ids `m:` heredados).
  - **HIGH wiring**: `repelishd` getStreams honra `season`/`episode`
    params (un id de ficha servía siempre S1E1 en el path TMDB);
    `sololatino` NO emite el fallback `embed69.org/f/tt{imdb}` en fichas
    /serie//anime/ (es embed del show entero = episodio equivocado) +
    type ANIME para /anime/; `seriesyonkissx` mapeaba `series→series`
    pero la API exige `tvshows` → `_getEpisodes` siempre `[]`;
    `cinecalidad` regex de /episodio/ acotado al slug propio (sidebar
    con episodios ajenos y el dedupe por SxE dejaba ganar al intruso).
  - **index.js**: `resolveOneWithTimeout` — `.catch` en resolveOne (un
    embed rechazado mataba el batch entero) + `.finally` sobre la
    promesa retornada (un `raced.finally()` suelto = unhandled
    rejection); `channelForId` delega en `isFetchableUrl` (cerraba el
    gap CGNAT 100.64/10, 198.18/15, multicast, IPv6); torrentio corre
    también sobre ids `tt\d+` directos y con timeout propio; `markerOk`
    sin marcador pedido solo acepta item sin marcador o `m===season`;
    `pageYearOf` no cachea null (fallo transitorio envenenaba 30 min);
    `normLatestKey` incluye season (S1E5 vs S2E5 colisionaban);
    searchCache key + originalName/englishName; dedupe de no-torrents
    por originalUrl||url; blocking por hostname (substring en toda la
    URL daba falsos positivos tipo path "/lamovie/…"); directUrl de
    embed69/dataLink pasa `isFetchableUrl` (bypass del gate de salida).
  - **resolver.js**: `isFetchableUrl` exportada + NAT64 `64:ff9b::/96` +
    `::/96` v4-compatible + sufijos wildcard-DNS (nip.io/sslip.io/
    lvh.me/localtest.me); checks `fc/fd/fe8` movidos al ramal IPv6
    (`fc2.com` era falso positivo); race de 30s de resolveEmbed ahora
    aborta al resolver vía `timeoutSignal` (el PoW ALTCHA seguía
    quemando CPU en background).
  - **http.js/httpClient.js**: cookie jar por `(scheme,host)` (sin
    downgrade https→http), cap 50 entries/jar, borrado por Max-Age=0/
    Expires pasado; el rescue 5xx-con-documento por fin es alcanzable
    (el throw de httpClient no adjuntaba `.data` — ahora `httpError` en
    nativo y en los fetch) + blacklist de "internal server error"/etc
    (páginas de error bonitas no son contenido); race WebView/proxies:
    `state.active` se apaga al settle de `Promise.any` (la tarea
    encolada ejecutaba un scrape de 25s innecesario); caps FIFO en
    `wvChallengedHosts`/`downDomains` (500).
  - **Canales MED**: slug-scope de anchors `#s{S}-e{E}` en repelis28/
    pelisgratishd/serieskao (los de sidebar son de otra ficha y se
    atribuían a la actual); mundodonghua `/ver/` acotado a `/{slug}/`;
    kissasian exige `{slug}-episode-{N}` exacto ("flower-of-evil"
    absorbía "flower-of-evil-2-episode-N") + respeta type en search/
    ids `m:`; doramasyt soft-200 guard (páginas de error bonitas =
    episodios fantasma) + regex de server-buttons por atributo;
    dontorrent data-content-id/data-tabla en cualquier orden;
    documaniatv search sin fallback sin filtrar; entrepeliculasyseries
    itera todos los iframes (embed[0] muerto = 0 streams); megadede
    todos los iframes/data-src; dooplay poster `data-src`+absoluteUrl,
    `episodiotitle` tolerante a orden de atributos y epUrls
    absolutizadas; srnovelas episode fallback a contador + poster
    absoluto; lamovie/allpeliculas name desde API cuando el id no trae
    slug; subtorrents catálogo desconocido → `[]`; gnulatv episodios
    por atributos; animeyt type ANIME en cards; pelispanda search
    filtra por type; cinezo url+poster en cards.
  - **Verificado/descartado**: `vww.monoschinos2.net` resuelve (mirror
    CF legítimo, no typo); cuevananext ya tiene fallback `.videos`.
  - 395/395 tests + build OK.

- Auditoría plurtasko ronda 5 dic/2026 (6 agentes, ~60 hallazgos, todo
  revisado a mano; hubo un incidente de encoding: `Set-Content` de
  PowerShell 5.1 reescribe en ANSI/1252 — **nunca** usarlo sobre los
  fuentes; hubo que restaurar 10 canales desde HEAD y reaplicar):
  - **HIGH core**: `markerOk` pasaba `titleSeasonMarker(it.name)` sin el
    flag episódico → "Apollo 13"/"Distrito 9" perdían TODOS los matches
    de stream; `dedupeTorrentStreams` colapsaba la expansión embed69 a
    1 stream (key era `originalUrl` compartida → ahora url final +
    server); `Math.max(…, originalName && Math.max(…))` → NaN con
    originalName undefined (sort estable → match = primer resultado de
    búsqueda del canal, no el mejor); `isBlockedStream` ahora gatea
    `isFetchableUrl` en la url del stream (un canal hostil podía emitir
    `http://169.254.169.254/…` al player); boundary de hostname
    (`mega.` casaba `omega.com`); `isAnimeCentric` con types=[] era
    true (every sobre vacío).
  - **HIGH wiring (clase E1/último)**: ~10 canales de anime servían el
    episodio 1 (o el ÚLTIMO publicado, latanime) al recibir id de ficha
    sin params — getStreams ahora honra `season`/`episode`:
    tioanime/animeav1/animeflvone/jkanime (wanted en _getEpisodes, [] si
    no existe → siguiente canal), animeyt/monoschinos/latanime
    (`-episodio-${ep}` en vez de hardcodeado), estrenosanime
    (`_verUrl(url, ep)`), kisskh (episodes[].number), pelispanda
    (`id#SxE` parseado — antes el fallback devolvía streams de TODOS
    los episodios mezclados). index.js pasa S/E también en las llamadas
    de fallback por episodio (:1538/:1599/:1653). sololatino `/f/tt`
    restringido a fichas `/pelicula/` (las /episodio/ también pasaban);
    repelis28/pelisgratishd/serieskao devuelven [] en ficha de serie
    sin `#s-e` (el player precargado es show-level, episodio ambiguo).
  - **Regresiones mías cazadas**: cinezo `tail` lazy `[\s\S]{0,500}?`
    capturaba 0 chars (posters vacíos) + url `${HOST}${kind}` sin `/`;
    pelispedia llamaba `_getEpisodes(url, signal)` con firma
    `(url, _html, signal)` → signal en el parámetro html (inabortable).
  - **netguard.js NUEVO**: `isFetchableUrl` extraída (resolver.js la
    reexporta; http.js la gatea ahora en fetchHtml/postHtml/postJson —
    los canales fetchean URLs del HTML sin pasar por el resolver).
    IPv6 reescrito con expansor a 8 hextetos: cubre formas extendidas
    `0:0:0:0:0:0:7f00:1`, `::ffff:0:7f00:1`, NAT64 sin `::`, 64:ff9b:1::,
    multicast ff00::/8; trailing dots `/\.+$/`; sufijos .home.arpa/.corp.
  - **resolver/http/httpClient**: `/^magnet:/i` anclado (`?u=magnet:…`
    cortocircuitaba); embed69 dedupe por url descifrada; scrapeSources
    `\bfile` (casaba `profile:`); fetchViaWebView respeta signal
    (scrape de 25s bloqueaba la cola serializada); rotador con try
    (excepción de un host abortaba toda la rotación); Max-Age negativo
    borra; httpPostText/httpPostWithHeaders lanzan `httpError` con
    `.data`+`.httpStatus` (rescate 5xx alcanzable también en POST).
  - **Canales MED/LOW**: entrepeliculasyseries — sort DESPUÉS de los
    pushes AJAX de temporada, data-src de <img> ya no corta el loop de
    iframes, dataLink tolerante a espacios/orden de claves; ennovelas
    strip de guion condicionado ("Spider-Man" → "Spider"); cinecalidad
    parsePlayers por tag+atributos (orden y markup interno); dooplay
    poster data-src+absoluteUrl; cuevanavip data-src `//`; cuevananext
    `__NEXT_DATA__` en cualquier orden de atributos; dramahood
    `class="…img…"` + vidnest `/movie/`; flizzmovies/gnulatv año por
    campo marcado o tras h1 (primer `\d{4}` del doc era de menú);
    allpeliculas type ANIME desde API; animeav1 hrefs relativos en
    latest + url absolutizada; animeflvone thumb `//`; seriesdonghua
    slug-scope en fallback de documento entero; seriesyonkissx tolera
    1 temporada vacía intermedia; magistv24 degrada a [] cuando el slug
    propio no aparece (top-1 por cuenta adoptaba episodios ajenos);
    megadede slug-scope por href de anchor; srnovelas og:image;
    latanime streamType 'embed' real; gnulatv defaultLang.
  - **Descartados/verificados**: fail-open nativo→fetch en httpClient
    (path de reintento intencional); DNS-rebinding TOCTOU (residual);
    cookie Path ignorado en el jar (bajo); pelisforte slug-id hardcoded
    (id del sitio volátil, sin fix offline posible); episode=0 coerce.
  - 395/395 tests + build OK.

- Auditoría GLOBAL de todos los plugins dic/2026 (7 agentes sobre dominios
  disjuntos: fctv, dlive, tdtSpain, matchora+kitsu+offside, infraestructura
  manager/adapter/catalogs, builtIn tmdb/extProviders/openSubtitles, y
  verificación del diff plurtasko-r5 + netguard.js):
  - **netguard.js movido** de `plurtasko/` a `src/plugins/netguard.js`
    (infra compartida) — lo usan ahora plurtasko, dlive, matchora,
    offside, externalAdapter y manager.
  - **HIGH builtIn**: extProviders — URL de Trakt user-lists llevaba
    `/users/{u}/{slug}/items` en vez de `/users/{u}/lists/{slug}/items`
    → todos los catálogos `user-list-*` 404; tmdb — películas no-EN sin
    englishName (movies usan `alternative_titles.titles[]`, no
    `.results[]`); `with_origin_country:'KR|JP|CN|TW|TH'` no es OR válido
    (la API solo admite un código → "dorama" devolvía sin filtrar) —
    ahora una task de discover por país.
  - **HIGH fctv**: `matchPageUrl` emitía `MMYYYY` pero el formato real es
    `MM-YYYY` (regex del sitemap) → TODAS las páginas de partido y sus
    Referer 404. Además: biolink regex anclado a hostname de la familia
    (fctv-x.evil.com era aceptado → MITM del webDomain), AbortError ya no
    degrada a fallback cacheado, sitemaps del mes SIGUIENTE incluidos a
    fin de mes (los directos de día 1-3 vivían ahí), getUserInfo no
    cachea geo vacío, cuerpo HTML/JSON de error no se cachea como lista
    vacía, backups dedupeados por origin, blobToBuffer exige charset
    base64 antes de atob (protobuf-como-texto lo false-positivaba).
  - **HIGH dlive**: la cadena de iframes (extractInnerFrameUrl,
    nextScriptedUrl, extractBloggerZdecUrl, wideiptv, matchora data.url,
    ehgembxe) seguía redirects/embeds a CUALQUIER host → SSRF via
    CapacitorHttp hacia LAN/metadata; ahora cada salto y la URL final
    pasan isFetchableUrl, y los iframes autorreferentes cortan el loop.
    emptyExtras ya no envenena 30min en body vacío transitorio;
    noLeagueKeys ya no fusiona partidos distintos del mismo día.
  - **HIGH offside**: el filtro `_isLive` se evaluaba sobre el evento RAW
    antes de que `toItem` lo calculara → rail "En directo" siempre vacío;
  - **HIGH manager.js**: un manifest remoto con id bundled ("plurtasko")
    pero `bundled:false` colaba por el gate de INCLUDED_PLUGIN_IDS y se
    persistía/montaba como adapter Stremio — ahora exige
    `isBundledPlugin(config)`; `addExternalPluginByUrl` gatea la URL con
    isFetchableUrl ANTES de fetchManifest (GET ciego SSRF a LAN);
    `_loadDiskCache` exige `Array.isArray(v.streams)` (una entrada con
    streams:undefined lanzaba TypeError fuera del try).
  - **MED infra**: normalizeStremioStream rechaza url no-http(s)/magnet
    (javascript:/file: de un addon remoto llegaban al player);
    streamingCatalogs incluye baseUrl en la cache key; openSubtitles
    propaga la señal del caller (AbortSignal.any con su timeout propio).
  - **MED tdtSpain**: `signal` propagado a las ~15 llamadas internas de
    resolve.js (Atres/Mediaset/Aurora/YouTube/Dailymotion/U7D eran
    inabortables); search.js no cachea [] en fetch failure; data.js
    desacopla el inflight de la señal del primer caller; index.js —
    entries no-array ya no lanza TypeError (perdía 7 días de EPG),
    comparación de día por Y-M-D local (no toISOString UTC), regex u7d;
    cache.js no poda eventos EPG sin endTimestamp.
  - **MED/Low kitsu+matchora+offside**: catches que tragaban AbortError
    re-lanzan; matchora dedupe salta ids falsy; offside no cachea
    respuesta null transitoria y gatea src.url emitido.
  - 395/395 tests + build OK.

- Auditoría del PROGRAMA COMPLETO fuera de plugins dic/2026 (8 agentes:
  electron main+daemons, VideoPlayer, páginas A/B, utils core, utils
  playback, store/config/SW; todos los hallazgos revisados a mano):
  - **HIGH electron/main**: el flujo update:download/install ejecutaba un
    binario descargado sin verificar integridad/firma (fixes aplicados).
  - **HIGH sync-server.cjs**: `allowedIps` persistía aprobaciones ad-hoc
    para siempre — ahora solo viven en sesión (el emparejamiento real es
    por token de dispositivo).
  - **HIGH store/main**: race de init (main.jsx ahora importa App tras la
    hidratación del mirror de storage); bump-version alineado con la
    matemática de versionCode de prepare-android (mayor*10000+menor*100+
    parche — el formato "2.13"→213 era inutilizable para el updater).
  - **Sports.jsx**: `streamPicker` era código muerto (nunca se abría) —
    cableado al onClose del player (con canales del partido = zap rápido);
    `lastPickerItemRef` se asigna al abrirlo (restauración de foco también
    muerta); `enrichLogos` salió de paint() → una sola pasada por carga
    visible, nunca en el refresco silencioso de 60s.
  - **Details.jsx**: `handlePlay` acepta `episodeHint` — el auto-pick de
    torrents de temporada usaba el selectedEpisode ANTERIOR (mismo bug de
    closure que candidatesPool); `downloadTorrent` persist/start usaban
    `meta?.season/episode` (siempre undefined — meta es la ficha de la
    SERIE; el episodio vive en selectedEpisode).
  - **Search.jsx**: Enter ignoraba la sugerencia seleccionada con flechas
    y el índice navegaba sobre `suggestions` mientras el dropdown renderiza
    `visibleSuggestions` (desalineados con perfil infantil).
  - **Home.jsx**: filas ordenadas por llegada de red → ahora respetan el
    orden configurado (`orderedCategories` / enabledCatalogs).
  - **LiveTV.jsx**: claves de día U7D por `localDayKey` (hora local —
    toISOString UTC desplazaba la madrugada en zonas UTC-); canales del
    catálogo anterior vaciados al cambiar de pestaña.
  - **Calendar.jsx**: `new Date('YYYY-MM-DD')` parsea UTC medianoche →
    off-by-one en UTC-; ahora `parseAirDate` por componentes (local).
  - **YouTube.jsx**: race de sugerencias (seq invalidado al teclear) y
    guard `playBusyRef` contra doble resolución.
  - **Platforms.jsx**: el filtro de perfil ocurría dentro del fetch sin
    `profile` en las deps → cambio de perfil no refiltraba; movido al memo.
  - **utils**: downloadQueue `engineDraining` (pump no arranca un 2º
    torrent mientras el engine anterior drena — pauseActive y
    reserveForPlayback); configBackup → `useStore.reloadPersisted()` tras
    importar (antes exigía reinicio); syncMerge valida forma de
    watchedEpisodes del peer; httpClient `.gz` por path (la query lo
    rompía); storage invalida `_idbOnly` en escritura OK; remotePlay
    saveToken exige deviceId (clave "undefined" universal); SyncDevices
    shortSignal en vez de AbortSignal.timeout + doble puerto en IP manual;
    exoPlayer openDlna con sanitizeHttpUrl; marcaLive compara día en
    Europe/Madrid; aiSubs Lingva trocea por presupuesto de ~1400 chars
    (414 URI Too Long con 30 cues en el path); duckAi valida tamaño y
    marcador del challenge antes de eval; VideoPlayer openInExternal usa
    sanitizeHttpUrl (data:/magnet: ya no llega a window.open); AppUpdater
    Java usa getApkContentsSigners (el cert ACTUAL — history[0] era el más
    antiguo de la línea tras rotación de clave).
  - 395/395 tests + build OK.

- Auditoría del programa COMPLETO ola 2 dic/2026 (8 agentes sobre los mismos
  dominios, revisando el diff de la ola 1 + hallazgos nuevos; todo revisado
  a mano antes de aplicar):
  - **HIGH sync-server.cjs**: el token de `/pair` era reutilizable por
    cualquier host de la LAN (robo vía polling al endpoint) — ahora ligado
    a la IP del solicitante; el cooldown de pairRequest ya no se salta con
    `extra`; `answerPair` deny persiste (`deniedDevices` cap FIFO ~256) y
    `discovered`/`approvedPairs` con cap; `playReceived` exige `^https?://`.
  - **HIGH electron/main.cjs**: `will-navigate` se saltaba el allowlist con
    credenciales userinfo (`https://allowed.com@evil.com`) — ahora parsea
    con `new URL` y compara protocolo/host/puerto. CORS: la petición sin
    `Referer` (`!ref`) ya no se trata como app-initiated para reescritura
    ACAO/strip XFO — los iframes de proveedor usan
    `referrerPolicy="no-referrer"` y siguen funcionando por diseño.
  - **Updater chain**: `update:check` devuelve `downloadSha` (asset.digest);
    `update:download` registra `{path→sha}` verificado server-side;
    `update:install` resuelve con `path.resolve` contra allowDir (bloquea
    `..`) y solo acepta paths del conjunto verificado.
  - **SSRF**: `warpFetch` ganó `antiSsrf` (revalida `validProxyTarget` por
    redirect + `safeLookup` DNS) usado por `player:add-sub`; `player:
    search-subs` valida `^tt\d+$`; dlna restringe `LOCATION`/`controlUrl`
    al host respondedor + caps de redirect/body; errores del proxy ya no
    devuelven la `url` (token leak); `renderer-log` rate/size-limited.
  - **Races electron**: `player:open` con guard de generación (una sesión
    superada no sobrescribe `mpvSession`); torrent.cjs destruye el torrent
    al expirar el timeout de metadata; mpv.cjs OSC script en `mkdtempSync`
    privado (antes nombre fijo en tmpdir); embed.cjs permission handler +
    caps de `liveWindows`.
  - **utils-core**: downloadQueue re-chequea `queued` tras el await de
    isPlaybackActive y mueve `engineDraining=true` ANTES de notify()
    (ventana donde pump arrancaba el siguiente); RemotePlayReceiver exige
    envelope `kind==='octostream-sync'` y fingerprint match en el
    auto-accept de /pair; remotePlay `authHeaders` verifica fingerprint y
    rechaza `d.url` arbitraria; storage exporta `shadowKeys()` y
    configBackup las incluye con cap de import; `.gz` por pathname.
  - **utils-playback**: aiSubs rellena cues `[merged]` con las líneas
    originales (desalineaban los cues posteriores), tap de audio y
    checkpoint; duckAi con signal+shape-check+SSE; exoPlayer sanitiza
    licenseUrl/subtitles/logo/poster y seekTo NaN; youtube streamCache con
    cap; subStyle valida hex; prepare-android quita `debuggable` en
    release; DownloadsList file.path sanitizado; useStore
    `lastProgressPersist` con forma validada.
  - **Páginas A**: Details resume-dialog muerto en series
    (`pendingResumeStreamRef` captura el stream antes de abrir el diálogo),
    null-meta ya no deja spinner infinito, gate `nsfw===true` en load(),
    handleSelectPerson con abort/unmount guard; Home divide el efecto
    (filas TMDB vs catálogos de plataforma con `ord` estable — ya no saltan
    al top ni re-fetchean todo); AddStream `localError` visible fuera de
    Android y magnet→player real (antes iframe embed muerto); Search
    `lastSearchedRef` evita doble búsqueda al clicar sugerencia; Plugins
    `key={itemId}`.
  - **Páginas B**: Sports guard `inFlight` en el intervalo de 60s (pasada
    lenta pisaba datos nuevos), generación en enrichLogos, autofocus solo
    en transición vacío→datos (no robaba foco de chips/nav cada minuto),
    markup `streamPicker.loading` muerto eliminado; LiveTV `loadedCatRef`
    marca el primer catálogo ANTES de setActiveCat (doble fetch en
    montaje) y empty-state solo en viewMode grid (ocultaba EPG/U7D);
    YouTube handleLoadMore respeta el abort token + cleanup de
    prefetchTimer al desmontar; App doble-Back: las pulsaciones consumidas
    por vistas internas ya no cuentan como primera pulsación de salida
    (Back para cerrar modal + Back para navegar = salida inesperada) y el
    ref se marca síncrono tras dispatchEvent (dos pulsaciones < tick sí
    salen); Settings poll WARP con mountedRef en los bucles de 60s,
    refreshWarpStatus() al conectar y cláusula muerta
    `!== 'connecting'` eliminada.
  - **VideoPlayer**: timers de UI (cursor idle, badge copiado, rearmado de
    setPlayerOpen) se limpian al desmontar.
  - 395/395 tests + build OK.
- Auditoría del plugin nativo ExoPlayer dic/2026 (5 agentes sobre
  `capacitor-plugins/exoplayer`: núcleo de reproducción, WebView embed +
  resolvers + relay, UI/zapping, PiP/Cast/DLNA/AI-audio y contrato
  JS↔nativo; todo revisado a mano):
  - **HIGH `bypassVpn` muerto end-to-end**: se parseaba en play/playPip/
    switchChannel y se guardaba en `currentBypassVpn` pero NUNCA llegaba a
    `shouldUseWarpProxy`/`buildStreamDataSourceFactory` (forceBypassProxy
    iba `false` hardcodeado) → streams que prohibían proxy salían por WARP.
    Cableado en los tres paths; en PiP colapsa a `direct` (NO_PROXY) y
    sobrevive al swap PiP↔main.
  - **SSRF bridge `onPlaylistFound`**: llamable por cualquier iframe (ads
    incluidos) — ahora exige http(s) y descarta LAN/loopback/bait antes de
    `foundRaw`/`resolveEmbedVideo`. `serveInjectedDocument` fetcheada
    nativamente cualquier documento "playerish" (incluida la LAN) → filtro
    LAN/loopback. Rewrites `/relay?u=` filtran targets LAN/loopback (un
    playlist hostil apuntaba al router/sync-server).
  - **Relay 127.0.0.1**: thread-per-socket sin límite → pool acotado de 16
    (slowloris local pre-auth); body caps 2MB en los read loops nativos.
  - **Host checks por substring**: `isChallengeHost`/`isAllowedTopUrl` y la
    whitelist de resolvers pasaban con `google.com.evil.com` o
    `notcloudflare.evil.com` → helpers `hostHasLabel`/`hostIsOrSubdomainOf`.
  - **`playing`/`paused` nunca emitidos**: JS los espera en playbackState —
    `playing` quedaba `false` siempre en Android (toggle pause roto, watch
    party reportaba paused). Emitidos desde `onIsPlayingChanged`.
  - **Cast con URL loopback**: con relay, `loadMediaOnCast` enviaba
    `127.0.0.1:port/relay` inalcanzable para el Chromecast → campo `castUrl`
    con la URL pública (se fija tras openPlayer, que la resetea vía
    closePlayer interno).
  - `readTextFile` solo acepta `content://` de pickers SAF (file:// leía
    `/data/data/…` arbitrario); `exportConfig` sanea `/` `\` del filename;
    `switchChannel` guard `player==null` en el runnable + bounds del
    channelIndex + epgStart/epgEnd null-safe + `warpBound` se refresca por
    zap (la firma-IP del canal anterior no vale); zap debounced de la lista
    vieja cancelado en setChannels; paneles de canales/episodios se vacían
    cuando la lista encoge (clicks a índices sin sentido); retry
    "behind-live" con guard de generación `playRequestId`; seekTo NaN/
    negativo rechazado y cap a duración; setPlaybackRate ≤0/NaN/>8
    rechazado (crash en UI thread); closePlayer nullea `dialog` aunque no
    esté showing (referencia stale); openPlayer aborta si la Activity muere
    (BadToken + fuga de ventana); makePipDsFactory NPE con warpProxy null;
    attachPipToBestParent NPE en onDestroy; logs sin excepción completa
    (dataSpec.uri con tokens firmados); licenseUrl solo http(s).
  - `error.errorCodeName` → `getErrorCodeName()` (compile error).
  - `./gradlew :octostream-exo-player:compileDebugJavaWithJavac` OK +
    395/395 tests.
- Auditoría YouTube/NewPipe dic/2026 (4 agentes: plugin Java, electron
  yt-dlp, capa JS+página, cobertura extractor; todo revisado a mano):
  - **SSRF `nextPage`** (`YoutubePlugin.java`): el Page de continuación
    acepta url/body/cookies arbitrarios del JS → POST a cualquier host con
    redirects seguidos. `pageFromJson` ahora exige `*.youtube.com`/
    `*.googleapis.com`/`*.youtube-nocookie.com`.
  - **Promises colgadas**: los 6 métodos solo capturaban `Exception` — un
    Error (OOM body grande, fallo init estático) mataba el thread sin
    resolve/reject. Ahora `catch (Throwable)` + flag de interrupción.
  - **Threads** → `Executors.newFixedThreadPool(4)` compartido.
  - **YoutubeDownloader**: body cap 8MB (el `.string()` leía entero tras
    redirects), headers multi-valor con `addHeader` (Cookie perdía todos
    menos el primero), cookie CONSENT por dominio exacto no substring
    (`google.com.evil.com` no la recibe).
  - `bestImageUrl` NPE con `images.get(0)==null`; `format` de streams
    era `?: "mp4" : "mp4"` → `getFormat().getSuffix()`; `setConsentAccepted`
    fuera del try de `NewPipe.init` (si init lanzaba el consent quedaba
    sin aplicar → mixes/resultados muertos en UE).
  - **electron/youtube.cjs**: `nextPage` se emitía SIEMPRE (paginación
    infinita + off-by-one: `offset=items.length` saltaba 1 resultado) →
    null cuando `!hasNext` y `items.length-1`; `hlsUrl` podía ser un MPD
    DASH → manifiestos filtrados por protocolo + `dashUrl` emitido
    (paridad Android — VOD adaptativo ya existía en desktop); `nextPage.
    offset`/`query` validados (entero seguro acotado); `channelId` del
    contrato soportado en getChannel/getChannelInfo; `format` real por
    ext; `suggest` con cap 256KB + check de status.
  - **youtube.js**: TODAS las llamadas al plugin con `withTimeout`
    (resolve/search/searchMore/getChannel 45s, suggest 15s) — una llamada
    nativa colgada dejaba spinner + `playBusyRef` para siempre; regex
    videoId cubre `/live/` y embeds `youtube-nocookie` se normalizan;
    dedupe descarta items no-vídeo (URL cruda sin patrón); el mejor MP4
    se ORDENA por altura y filtra audio-only (antes `streams[0]` podía
    ser 144p o audio).
  - **YouTube.jsx**: `searchedQueryRef` — "Cargar más" usaba el texto
    EDITADO del input con el continuation token viejo; abort de fetches
    en vuelo al desmontar; ids historial/favoritos por videoId
    (`yt:${videoId}`) no por URL cruda.
  - **Cobertura**: `isYouTubeEmbed` de VideoPlayer/AddStream ahora cubre
    `youtube-nocookie.com`; mpv spawnea con `--ytdl=no` (el hook interno
    resolvía YouTube SIN proxy WARP ni superficie del plugin); tdtSpain
    `/live` intenta el extractor directo antes del scrape `videoId`.
  - `withTimeout` extraído a `src/utils/timeout.js` y re-exportado desde
    `plugins/utils.js` (youtube.js lo necesita sin arrastrar httpClient→
    cloudProxy→registerPlugin, que rompía el test en vitest).
  - 395/395 tests + build OK + `:octostream-youtube:compileDebugJavaWithJavac` OK.
- A petición del usuario (dic/2026) se borraron TODAS las releases anteriores a
  v2.13 — el repo solo conserva la última. No asumir que existen assets de
  versiones viejas ni enlaces de descarga históricos.
- La publicación se hace por API REST con el token PAT (`ghp_…`) que git
  credential manager guarda para `octostream-project` (no hay `gh` CLI):
  `git credential fill` → POST /releases → POST assets a uploads.github.com.
- OJO con `bump-version.mjs`: el versionCode son los dígitos concatenados
  ("2.13" → 213). Para versiones de dos componentes hay que fijar el code
  manualmente (21300) o pasar "2.13.0" — si no, el updater vería un downgrade.

## Versionado (lección dic/2026)

- La fuente de verdad de la versión es package.json — prepare-android.mjs
  deriva versionCode (mayor*10000+menor*100+parche) y versionName y los
  ESCREBE en ndroid/app/build.gradle en cada build, machacando cualquier
  edición manual del gradle. Para subir versión: editar package.json y ya.
  Acepta X.Y o X.Y.Z. ump-version.mjs queda solo para el version.json final.
- checkForUpdate lleva cache-buster (?t=) porque raw.githubusercontent
  (Fastly) cachea version.json varios minutos tras cada push.
﻿
## Apariencia (dic/2026, modelo cinelite.st)

- `src/utils/appearance.js`: tema de portada + fondo + toggle + intensidad en
  localStorage, con evento `octostream-appearance` para re-render al instante.
- Temas de Home: clasico (filas), destacado (`HomeHero.jsx` — hero backdrop
  estilo Marquee), rejilla (parrilla densa). Solo afectan a la vista "Todas".
- Fondos CSS generativos (sin imagenes): la capa vive en `AppBackground.jsx`
  fija en z-index -1 — el contenedor raiz de App.jsx NO debe pintar bg-dark-950
  o la tapa (el color base lo da body en index.css). Animados pausados con
  pestaña oculta y prefers-reduced-motion. Las miniaturas del picker reutilizan
  las clases `app-bg-*` a tamaño mini.
﻿
### Acento de color y theming runtime (dic/2026)

- La paleta `primary` vive en `@theme` de index.css, NO en tailwind.config.js:
  Tailwind v4 solo emite variables CSS (`--color-primary-*`) para lo definido
  en @theme, y las utilidades las referencian — asi `:root[data-accent=X]`
  las sobrescribe en runtime sin rebuild. No devolver primary al config.
- Las utilidades con /alpha compilan a hex estatico como fallback + color-mix
  con la var dentro de @supports (lo genera compat-css con lightningcss): en
  WebViews modernos el acento se aplica tambien a los tintes; en TVs viejos
  (Chrome 66) quedan violeta — degradacion aceptable, no un bug.

## Logging unificado estilo Kodi (dic/2026)

- **Tag único `OctoStream`** para TODA la app (nativo + JS). Leer logs:
  `scripts/octo-logcat.sh` (`-e` solo warn/error, `-f file` guarda, `-d` vuelca y sale)
  o manual: `adb logcat -v threadtime -s OctoStream:V`.
- Formato: `COMPONENTE | frase legible | clave=valor`. Componentes:
  `WARP` (túnel/proxy/escalada), `GUARD` (foreground service), `PLAY`
  (player nativo), `APP`/`STREAMS`/`PLAYER`/etc (narrativa JS).
- `OctoLog.java` (duplicado en cloud-proxy y exoplayer — módulos Gradle
  independientes): helper con niveles d/i/w/e y `secs(ms)` para timings.
- **Puente JS→logcat**: método `log` del plugin CloudProxy (fire-and-forget,
  nunca rechaza) + `src/utils/nativeLog.js` (`nlog`). RATE-LIMIT
  OBLIGATORIO (1 msg/150ms, cola 20) — el flood de logs por el bridge
  causó un ANR documentado; loggingBehavior sigue en "none" a propósito.
- `installConsoleHook()` (main.jsx) reenvía TODOS los console.warn/error
  + excepciones no capturadas + unhandledrejection a logcat, extrayendo
  el componente del prefijo `[Tag]`. console.log NO se engancha (flood).
- Regla: por nlog solo pasan eventos de NARRATIVA (fuente elegida, error,
  decisión de la app) — nunca spam por frame/segmento/sonda.

### net_intent persistente envenenaba el arranque (dic/2026, encontrado en vivo)

- `octostream_net_intent` se persistía en storage y `ensureWarpConnected`
  se autocensuraba con él INCLUSO con `force:true`. Todas las
  desconexiones de la app son "solo de sesión" por diseño (skipWarp,
  toggleVpn), pero el '0' sobrevivía al reinicio → el auto-connect del
  arranque nunca llamaba al nativo: overlay "reconnect failed" en bucle
  infinito sin una sola línea de log nativa. La trampa se diagnosticó en
  minutos gracias al logging estilo Kodi (ausencia total de narrativa
  WARP nativa = el connect no llegaba al plugin).
- Fix: intent EN MEMORIA en cloudProxy.js (`netIntentOn()` exportado,
  arranca true en cada boot). warpStatus.js lo lee de ahí. Regla:
  cualquier flag de intención de red es de sesión — nunca en storage.

### Visor de logs in-app + cuentas verificadas (dic/2026)

- **LogViewer** (`src/components/LogViewer.jsx`, tab Sistema): lee los
  ring buffers nativos de OctoLog (1000 líneas, memoria — Android no
  permite leer logcat sin permiso de sistema) vía `getLogs()` de
  CloudProxy y ExoPlayer, fusiona por timestamp, colorea por nivel,
  filtra avisos+errores y copia al portapapeles. Para reportar bugs:
  pedir al usuario ese volcado.
- **PasswordInput** (`src/components/ui/PasswordInput.jsx`): input de
  contraseña con toggle ojo — usar en TODO campo tipo password.
- **Cinubo**: `testCinuboCredentials(email, pass)` exportado del canal —
  login programático real sin side-effects devolviendo 'ok'/'device'/
  'invalid'/'unreachable'. `openCinuboRegister()` abre `/?tab=register`
  en el WebView interactivo (registro multi-paso + verificación email —
  NO automatizable). Settings verifica en vivo al guardar.

## Auditoría plugins de deportes (dic/2026, 5 agentes en vivo)

Todos los plugins auditados contra sus APIs/CDNs reales; bugs corregidos en cada uno:

- **matchora**: la schedule API marca `live:true` a eventos sin ningún canal —
  phantom-live inundaba el rail. Ahora live exige presencia en `/live` o canales
  no muertos (rail 42→29, todos reproducibles). + label de calidad base-variant
  perdido en la dedup del picker.
- **offside**: canales 24/7 (Willow, NFL Network…) se colaban como eventos live
  permanentes — la waves API cambió: ahora vienen mezclados por deporte con
  `tag:"24/7 channel"`/`always_live:1` POR STREAM; el filtro es por stream.
  Cadenas embed verificadas vivas: aura→embedme.cfd m3u8 200, tim, ppv→streamer.st,
  echo→hls.st.
- **dlive**: **`dlstreams.pk` es el dominio canónico** y no estaba en
  BASE_CANDIDATES (cadena de hasta 3 redirects por petición: dlhd.st→thedaddy.pk
  →thedaddy.li→dlstreams.pk). tvnow247 sigue siendo la vía directa buena
  (`chunk.tvnow247.today/api/proxy/playlist` 200). dembed (`edge.wedd48c.top`)
  muerto confirmado — exige cf-turnstile; los streams `_viaRelay` son cebo
  documentado. ksohls.ru NXDOMAIN, chaosdie.net 403 por TLS-fingerprint (la ruta
  embed/WebView es el fallback correcto). tvnow rate-limita con
  "too many channel switches" si se resuelven muchos canales seguidos (transitorio).
- **fctv**: `hubu.ru` (biolink oficial) MUERTO — reusado como generador de QR
  ruso; el discovery por biolink se reemplazó por sonda de sitemap sobre los
  dominios web de respaldo. Listas WEB/PLAYER/IFRAME refrescadas con los valores
  vigentes de `/api/common/params`. `fctv-others` ahora agrega los 12 sportTypes
  minoritarios en lotes de 4 (10→89 items, 1→21 live); el host API da 429 con
  ráfagas de ~10 paralelas — no exceder el batching. Tenis a 0 es el parón de
  temporada ATP/WTA, no bug.
- **streamxhd**: el verificador oficial `streamveri.xyz` publica los dominios
  vigentes (`streamxhd1.com` principal, `.click`, `.st`) — `streamxhd.com` NO está
  en la lista oficial. Cascada de mirrors con memoria + reescritura live1/live2 al
  mirror que sirvió el JSON. El playbackURL ofuscado se descifra en JS puro
  (array desordenado de fragmentos base64 → orden por índice → atob → dígitos →
  resta de clave de 2 constantes → fromCharCode) — 22/22 masters HLS 200 sin
  ejecutar la página con adware. AbortSignal propagado a la cascada (antes se
  ignoraba). Corrección de liga de baloncesto clasificada como fútbol +
  canonicalización de deportes en español.

## HTTP 492 atresmedia — token ligado a IP (dic/2026)

Reproducido y confirmado en vivo: la URL firmada de atresmedia
(`atres-live.atresmedia.com/<hash>_ES_<desde>_<hasta>/…`) se liga a la IP que
la RESUELVE — pedirla desde otra IP devuelve **HTTP 492** (master y variant,
reproducido con túnel aether: misma IP 200, otra IP 492). El token vive ~8h.

La cadena del fallo permanente era triple:
1. Las URLs se cachean (memoria 4min / disco 60min) — tras un cambio de red
   (flap WiFi↔celular, rotación de IP del ISP) la entrada sirve un token
   ligado a la IP VIEJA → 492.
2. El re-resolve de emergencia (`_refreshUrl` de LiveTV / `_fctvItem` de
   VideoPlayer) pedía a la MISMA caché → devolvía la misma URL podrida →
   `u !== stream.url` lo rechazaba por "no nuevo" → fallo permanente.
3. El nativo reintentaba el 492 como IO genérico (3 reintentos, ~10-15s de
   pantalla negra) pese a ser determinista por URL.

Fix:
- `PluginManager.invalidateStreamCache(type, id)` (nuevo) borra las entradas
  del item (memoria+disco); `_refreshUrl` (LiveTV) y la vía `_fctvItem`
  (VideoPlayer) invalidan ANTES de re-resolver.
- ExoPlayerPlugin: `isIpBoundTokenReject` detecta responseCode==492 en la
  cadena de causas y anula los reintentos IO → el error llega a JS en ~1s
  y la auto-recuperación completa tarda ~3-5s en vez de ~20s.

Lección: cualquier CDN con tokens IP-bound necesita que la re-resolución de
emergencia pase por alto la caché — la entrada cacheada es exactamente la
URL que acaba de fallar. No hay forma de evitar el flap en sí — la cura es la
re-resolución rápida. OJO: la frase histórica "tdtspain siempre va por la red
física" quedó SUPERADA por la auditoría TDT posterior — ver «Auditoría TDT
multi-agente» al final de esta sección: la regla actual es resolver y
reproducir por la MISMA ruta (WARP si la intención/plano WARP está activo;
física solo si el usuario continúa sin WARP).

## Auditoría masiva multi-agente (dic/2026, 8ª tanda — embed/TDT492/teleonline/deportes/plurtasko/núcleo)

Tanda enorme aplicada tras auditar con varios agentes en paralelo por dominio.
Verificado: `npm test` 432/432, `npm run build`, gradle de los 3 plugins nativos.

### Causa raíz del 492 recurrente (contradice la nota anterior — CORREGIDA)

La resolución tdtspain iba por física (bypassVpn) pero la reproducción iba por
WARP en sesiones normales: `ExoPlayerPlugin` clampea `direct/bypassVpn` cuando
`isFailClosed()` y éste incluye `proxyPlaneArmed` — true siempre que WARP está
conectado. Token ligado a IP física + playback por túnel = 492 determinista
en cualquier sesión WARP. Fix: la lista geo-bypass (atresmedia, mediaset,
mdstrm, rtve…) se respeta en `shouldUseWarpProxy`/playerNetworkOptions — los
streams de esos hosts no se fuerzan por el túnel ni en plano armado (bajo
strict REAL sigue ganando la seguridad). Electron alineado con la misma lista.

### ExoPlayerPlugin (núcleo)

- `pendingSeekMs` ahora se guarda/restaura en el patrón save/restore de
  openPlayer — el resume de posición estaba roto siempre.
- `switchChannel` (zap) transporta DRM: el bloque de construcción de
  DRM se extrajo a `buildDrmSessionManager` y el zap lo usa — zapear a un
  canal dash+clearkey ya no falla. exoPlayer.js/LiveTV/Details pasan
  licenseUrl/clearKeys/drmHeaders. `playRequestId` se bumpea en el zap.
- `isPrivateHost` exige literal IPv4 (mismo prefix-squat que isLanHost).
- `DefaultLoadErrorHandlingPolicy` sustituida: 492 (y otros 4xx
  deterministas) no-reintentables — antes Media3 re-fetchaba el token
  muerto 3-6 veces con backoff (~10-15s de pantalla negra).
- PiP secundario con Player.Listener — un error en el mini-player emite
  error y dispara la recuperación (antes pantalla negra eterna).
- scrub/zap debounce runnables limpiados en closePlayer.

### `_refreshUrl` devuelve stream completo

Antes solo intercambiaba URL: si la fuente ganadora cambiaba de tipo, los
clearKeys/headers/direct viejos se aplicaban al stream nuevo. VideoPlayer
acepta objeto completo (url+headers+drm+flags) o string legacy; LiveTV y
Details devuelven el stream fresco entero con `invalidateStreamCache` previo.
Details por fin tiene `_refreshUrl` en la rama live (el 492 no se autocuraba
para canales abiertos vía búsqueda/continuar viendo).

### Cloud-proxy / Electron main

- `isLanHost` Electron exige literal IPv4 octeto a octeto; `safeLookup`
  ampliado; gen-counter en connect/disconnect.
- Orphan connect en warpStatus: disconnect honrado si netIntentOff tras el
  handshake, con CloudProxy.disconnect en la vía Electron.
- TorrentEngine.downloadHttp valida SSRF/LAN antes de bajar.
- Fast-path de handleOnResume usa la sonda cacheada (no probe bloqueante).
- YouTube tdtspain en Electron: etiqueta `direct` corregida (yt-dlp mintía
  por el túnel pero el playback salía por física → 403 determinista).
- mpv.cjs propaga el status HTTP real (file_error genérico no casaba
  isHttpError → sin re-resolve en Electron).

### Teleonline (14 fixes, agente)

- Caché channels/EPG con stale-on-failure + in-flight guard (patrón tdtSpain).
- `isFetchableUrl` en todas las ramas de emisión; placeholder `"url":"1"`
  descartado; `normEpgKey` con orden corregido (+12 canales de guía) y alias
  FDF/mtmad; una sola descarga del gzip EPG; tdtFallback proactivo para
  cualquier match España; slugs 404-retry sin guiones (be-mad→bemad);
  geturl detecta JSON API y extrae el m3u8; regex YouTube con boundary +
  entities; caché de fichas claveada por país+slug con negative-TTL 2min.

### Deportes (17 fixes, agente)

- Sports.jsx interpreta la TZ Europe/Madrid correctamente; trackFinished con
  twin-live check; `_isLive` sin mutar el snapshot compartido; triedStreamsRef
  con Map TTL 30min; teamMatch leagueKey normalizado; manager.js alias
  sxhd/streamxhd; streamxhd sin señales de fetch acopladas + dedupe HLS;
  dlive con validación de schedule + ids hex; fctv caché de sitemap vacío
  5min; tdtSpain proxied() cubre .mpd + hosts API.

### Plurtasko (21 fixes, agente)

Dominios rotos rotados, filtros de idioma, fallbacks de búsqueda por palabra
común, y la tanda completa de la re-auditoría de canales.

### TDT/492 resolvers

- Mediaset marcada `_noCache` (hdnea expira a ~5min, verificado en vivo:
  master 403 en t+330s mientras el variant hdntl vive ~24h).
- Rama youtube con `_refreshUrl` propio que re-resuelve con force.
- U7D: ids deterministas (Math.random eliminado — rompían historial);
  ventana de listing feed ±1 día para el startTs; RTVE idAsset estricto;
  manejo de stream10/u7dtype desconocido.
- Rama hls directo lleva los headers del canal; .mpd etiquetados como dash.
- LiveTV: preferencia de streams directos sobre embeds + TODAS las fuentes
  conservadas como alternativas (`onRequestAlternative` prueba el siguiente
  mirror en vez de cerrar el directo).

### Auditoría TDT multi-agente — decisión final de ruta (dic/2026)

La regla correcta para tokens IP-bound NO es «TDT siempre directo» ni
«TDT siempre WARP»: es **resolver y reproducir por la misma ruta**. En el
modelo actual WARP es la ruta normal cuando la intención del usuario está
activa; por tanto:

- `tdtSpain/http.js`: `usesDirectNetwork()` devuelve física solo cuando el
  usuario eligió continuar sin WARP (`netIntent` apagado en Android) o el
  plano WARP no está armado en desktop. Las resoluciones intermedias usan
  esa misma decisión y todo URL remoto pasa `isFetchableUrl` antes de
  GET/POST. Con intención WARP activa una caída debe esperar/reconectar;
  no se filtra la IP real para «salvar» un canal.
- `tdtSpain` y el fallback Teleonline solo añaden `direct/bypassVpn` cuando
  realmente se resolvió por física. `PluginManager._tagStream` ya no fuerza
  esos flags por `plugin.id === 'tdtspain'` — eso mandaba el playback a la
  IP física mientras el token se había mintido por WARP y recreaba 492/403.
- `warpBound` se sella cuando cada plugin emite/termina el batch, no antes
  de una resolución que puede esperar varios segundos al gate de WARP.
- SSRF: `unproxied()` solo desenvuelve el proxy local de la sesión y nunca
  una URL interna LAN/loopback; las URLs finales de live/U7D también se
  validan antes de devolverse al player.
- Datos TDT: in-flight guards en radio/U7D/RTVE, listeners abort sin fuga,
  carga canales+EPG paralela, U7D stale conservado, claves EPG de radio
  explícitas, parser M3U cierra cualquier URL aunque no sea RTVE, y el feed
  `ocultar:'"1"'` se interpreta como oculto. U7D Mediaset sin `hasVod` no
  sigue login/SMIL; la vista de programas reutiliza la caché de búsqueda y
  acepta `entry` como objeto suelto además de `response.entries`.
- Zap LiveTV/Details: se prefieren URLs http(s) directas, se sincroniza
  `playing.channel`/alternativas tras un zap nativo o relay, se descartan
  zaps índice/nombre contradictorios, los pseudo-items `isGroup` y deportes
  no entran en el zapping TDT, y Details aborta el resolve viejo cuando el
  usuario zapea de nuevo. La re-resolución `_refreshUrl` y el propio zap
  conservan el stream completo y DRM (`drm.licenseUrl`, `drm.keys` para
  clearkey) — no solo la URL.
- Backup: `octostream_tdspain_cache` queda excluida por ser una caché
  regenerable con EPG/URLs firmadas, no configuración del usuario.

### Embed player (2ª tanda, ya documentada arriba pero sin commit hasta hoy)

SSRF por DNS/trailing-dot/_ctump/onVideoFound en el relay nativo; pixelsTs
OOM cap; reescritura de playlists tolerante a data:/skd:; embedReferer
stale; waitUntil propagado en Electron; relay VOD TTL 3h; AUTOPLAY_JS en
relay; relayWebView con validación de esquema + páginas de error;
proxyEmbedGet case-insensitive; resolver.js con caps de decrypt/regex
doodstream corregida.

### Pendiente documentado no aplicado (invasivo o de bajo valor)

Redirects por hop en serveNative/serveDembed; DASH sin reescritura en relay
nativo; window.open legit roto en embeds ocultos; dedupe de resolveEmbed;
detección MSE opaca en iframes cross-origin; reResolveRef consumido en zap A
no repuesto para zap B.

### Preferencia VOD: resolver primero, ocultar embeds pendientes

Para `movie`, `series`, `anime` y `dorama`, intentar la resolución existente
y no mostrar los resultados que sigan siendo embed/iframe. Mantener esta
política también en batches progresivos y lecturas de caché (plurtasko y
PluginManager). La TV conserva su comportamiento; torrent/usenet no se
desactivan con esta política. Una etiqueta `directo`, un segmento `/hls/` o
una extensión dentro de un query no demuestran que la URL sea media: inferir
por pathname y mantener un fallback conservador. La inferencia por URL no
verifica que el CDN esté disponible ni sustituye una prueba de reproducción
real.

Rescates implementados/verificados en vivo:
- `streamasia.live`: `/e/` → iframe `/player/?src=<api codificada>` →
  `api/tg-stream` devuelve el master HLS. El endpoint no tiene extensión;
  su tipo se etiqueta como `hls` en `RESOLVER_FALLBACK_MEDIA_TYPE` para no
  re-resolverlo como página ni ocultarlo.
- `vimeos.net` y el shell `videoapp.zip`: el gate `pg_challenge` es un
  formulario auto-submit; hay que reenviar todos sus campos por POST. El
  player expone `XVSPlaybackGuard.create({url, credential})`; el master HLS
  exige la cabecera `X-XVS-Playback: <credential>` en playlist/segmentos.
  Resolver sin propagar `meta.mediaHeaders` produce URLs que parecen directas
  pero no reproducen. Verificado en vivo: playlist 200.
- `vidsonic.net`: el formato hex-pipe se decodifica, pero los `/uploads/*.mp4`
  reales probados devuelven 404 en origen; permanece bloqueado como muerto
  aunque el resolver sepa extraer la ruta.
- `mdnemonicplayer.xyz` está NXDOMAIN y `mdplayer.xyz` aparca/404: ocultos.

### Torrent: rendimiento y verificación

- El motor es de un solo slot: no aumentar la concurrencia de la cola;
  streaming y descargas comparten `stop/start/download/downloadHttp`.
- Electron: seleccionar solo el archivo elegido, estrategia `sequential`
  para reproducción y `rarest` para descarga completa. Conservar el store
  de descargas offline al detener; el store temporal de reproducción sí se
  limpia. Los metadatos del picker se reutilizan al reproducir/descargar.
- Android: preparar la ventana inicial de deadlines antes de devolver la
  URL local; no reemitir todos los deadlines que siguen dentro de la ventana.
  Las peticiones Range deben usar el handle/archivo capturado, no los de un
  torrent posterior. Las descargas offline no se pausan por `onPause`, aunque
  siguen sujetas a las restricciones de background de Android.
- El watchdog genérico de arranque de 30s no aplica a torrents: sus presupuestos
  de metadatos son mayores. Mantener los timeouts nativos y el control sin peers.
- No escribir el descriptor persistido de la cola por cambios solo de progreso.
  Revalidar las reservas de reproducción después del check async del player.
- Tras modificar Electron: `node --check electron/torrent.cjs`, pruebas
  `src/utils/torrentElectron.test.js` y `src/utils/downloadQueue.test.js`, y
  `node scripts/bundle-torrent.mjs` para regenerar el bundle con el shim SOCKS.
  Android: `android/gradlew.bat :octostream-torrent-engine:compileDebugJavaWithJavac`.
- Conservar WARP/SOCKS fail-closed y verificación de piezas; no activar DHT,
  LSD, uTP ni conexiones directas para ganar velocidad. Sin benchmark de un
  mismo swarm no afirmar mejoras porcentuales ni velocidades concretas.

### Política estricta: streaming sin embeds visibles (dic/2026)

Ninguna plataforma puede abrir el player/web del proveedor en pantalla. Una
fuente `embed`/`iframe` solo es válida si el resolver oculto la convierte en
media directa, torrent o relay servido al player propio; si no, se descarta y
se prueba la alternativa. No reintroducir `webEmbed`, iframes de fallback,
ventanas Electron visibles ni WebViews visibles “solo para captcha”.

- Android: `playEmbed` ya no existe como API nativa ni en las definiciones del
  plugin. La maquinaria legacy del WebView visible (`embedDialog`, cursor
  virtual D-pad, inyectores de captcha/playback) se eliminó del binario.
  `resolveEmbed` usa un WebView oculto; puede esperar cuentas atrás FCTV hasta
  4h, por lo que toda salida/cambio debe cancelarlo. Usar `cancelResolveEmbed`
  nativo / `cancelEmbedResolve()` JS: `stop()` y los zaps lo invocan, y los
  zaps esperan esa cancelación antes de resolver el siguiente embed para no
  recibir un `busy` espurio. Antes de abrir el WebView oculto, `resolveEmbed`
  lanza en paralelo la vía HTTP nativa de voe/vidmoly/doodstream/waaw (más
  rápida y sin Chromium); ambas carreras comparten la generación de cancelación
  y solo gana la primera media válida. Esas peticiones revalidan redirects por
  hop con `resolvesToPrivateIp` (literal + DNS) — no relajar ese gate por
  rendimiento.
- Electron: no existe IPC `embed:play` ni bridge `embed:state`; solo
  `embed:resolve` y `embed:relay` con BrowserWindow oculta. Al desmontar el
  player hay que llamar `embed.closeAll()` porque la ventana oculta puede estar
  esperando una cuenta atrás. `relayStop` solo no basta si aún no se creó relay.
- `VideoPlayer`: los fallos de resolución/relay no cierran sin más; pasan por
  `tryAlternativeOrFail`. `_refreshUrl` jamás puede sustituir el stream por otro
  `embed`/`iframe`. `_wvOnly` significa “no vale la extracción estática”, no
  “omitir el resolver oculto”; `_wvPlayback` con referer va preferentemente al
  relay. YouTube va siempre por extractor, incluido el tráiler (sin iframe).
- Verificación mínima tras tocar esta ruta: `npm test`, `npm run build` y
  `android/gradlew.bat :octostream-exo-player:compileDebugJavaWithJavac`.

## Auditoría complementos de deportes (dic/2026, 6 agentes + verificación en vivo)

Cambios aplicados tras auditar fctv/dlive/streamxhd/offside/matchora y la página
Sports. Verificado en vivo con catálogos y resoluciones reales; suite completa
490+ tests y build web correctos.

- **FCTV vuelve a resolver directos**: `/api/stream/detail` ya no acepta
  `usls=rbp`/`withOriginal=true` (403). Hay que mandar `digit=foth|seth` según
  `/api/common/params` y geo (`country`/`continent` de `/api/user/info`). Con geo
  correcto el ROT47 descifra hosts `fhlsport*` reales; sin geo devuelve hosts
  `sx-ts*` muertos/ACL. El detalle se resuelve en paralelo (máx. 4 entradas) con
  deadline propio y los embeds/directos llevan `_noCache` para no envenenar la
  caché de 4/60min. Las URLs decodificadas pasan `isFetchableUrl`.
- **FCTV firmado `/sfver`**: `/sfver000000` ya da 423. El path correcto es
  `/sfver<md5(JSON.stringify(paramsOrdenados))[0:6]><suffix>/api/…`, con suffix
  de `/api/common/bs` (`0x64` live, `0x66` match/detail). Parser en
  `fctv/proto.js::parseSignatureEntries`. No volver al prefijo fijo.
- **DLive**: los `src` de iframes se resuelven con `new URL(src,pageUrl)` y se
  gatean con `isFetchableUrl` antes de seguir la cadena (también dembed); un
  player hostil ya no puede apuntar el resolver a LAN/loopback ni romper src
  relativos/protocol-relative. La carrera de rutas aborta las perdedoras cuando
  una gana (antes seguían quemando red/tokens hasta su timeout). No sondear
  masters firmados antes de reproducir: puede consumir/rotar tokens. Referers
  remotos de tvnow se validan. Máximo 10 enlaces por evento para acotar fan-out.
- **StreamXHD**: el payload vigente puede ser `cdnpeerPayload` JSON con `src`,
  no solo `playbackURL`; la URL final debe ser `.m3u8` y pasar netguard. La
  agenda usa stale-on-failure, acepta `srv.url` relativa, `status` live en
  minúsculas y no descarta mirrors por path si la query lleva tokens distintos:
  live1/live2 comparten master pero sus tokens son credenciales independientes.
- **Offside/Matchora**: ambos sirven caché stale ante fallo transitorio. Offside
  clasifica `soccer` como fútbol, acota waves sin `ends_at` a 4h desde inicio y
  sanea/valida `src.referer`. Matchora solo marca `_isLive` cuando hay cobertura
  real (`_liveApi`, canales no muertos o `channel_count`); los ids remotos que
  acaban en paths (`embed/match`, `embed/channel`) pasan whitelist
  `[A-Za-z0-9_-]{1,32}`. El picker se parsea por anchors en orden de documento:
  la versión por `<div>` se truncaba en nested divs y dependía de `data-lang`.
- **PluginManager**: `getStreams` y `getStreamsProgressive` usan
  `matchingPlugins(type,id)` y lo incluyen en la cache key. Un `fctv:`/`sxhd:`/
  `offside:`/`matchora:` ya no hace fan-out a tdtspain/teleonline/otros plugins;
  ids sin dueño explícito siguen usando todos los compatibles (VOD TMDB/etc.).
- **Sports.jsx**: `_isLive` se propaga desde fuentes fusionadas
  (`_dliveItem/_offsideItem/_matchoraItem/_sxhdItem`) para no bloquear partidos
  como “no iniciados”. `finishedMatches` ya no es pegajoso contra la realidad:
  si el partido vuelve live en cualquier proveedor, el sello FINALIZADO se borra.
  `scoreKey` incluye equipos+liga+día (ida/vuelta/competiciones no comparten
  marcador pegajoso). `findFctvItem` solo acepta `pluginId==='fctv'` — antes un
  item offside/matchora/sxhd podía usarse como si fuera la fuente FCTV. El panel
  de zapping pasa `channelIndex` real calculado por canal+proveedor; sin él el
  OSD nativo zapeaba siempre desde -1.

Pendiente documentado tras la segunda ronda: mediciones de latencia real en
Android TV. No afirmar reproducción de todos los canales: la auditoría verifica
resolución/HLS, no cada CDN en cada ISP.

## Segunda ronda de deportes (dic/2026, fallos de auditoría aplicados)

Los pendientes de redirects por hop y playlists extensionless de la ronda
anterior ya están aplicados. Verificado con `npm test` (551 pasados, 163
omitidos), `npm run build`, pruebas estáticas de los plugins y sondeos en vivo
de catálogo/resolución/HLS.

- **`src/utils/httpClient.js`** expone `httpGetTextRedirectChecked` y
  `httpGetBlobWithHeadersRedirectChecked`. Las rutas nativas hacen seguimiento
  manual de redirects (`disableRedirects:true`) revalidando cada hop con
  `isFetchableUrl` y cap de redirecciones. Limitación estructural del renderer:
  Chromium responde `opaqueredirect` en `redirect:'manual'` para URLs externas,
  así que en web/Electron solo puede validarse el `response.url` final tras el
  follow; no prometer validación por hop en ese plano.
- **DLive**: la cadena multi-player, tvnow, dembed y watchlivelive usan los
  helpers redirect-checked. El probe nativo/js corre en paralelo y la primera
  familia ganadora aborta las perdedoras. El fan-out final de enlaces está
  limitado con `mapLimit(…, 6, …)`; no quitarlo, porque 10 enlaces × rutas/
  tvnow/dembed saturaba el túnel. La deduplicación de streams es por URL exacta
  sin fragmento: no recortar query ni pasar a minúsculas, porque esos tokens
  son credenciales.
- **FCTV**: config/params, sitemap, bootstrap firmado, `/api/stream/detail` y
  sondas de playlists usan redirect-checked helpers. Las URLs finales firmadas
  y backups pasan `isFetchableUrl`. El embed referer se completa con el origen
  de la página cuando la fuente no lo trae.
- **StreamXHD**: reconoce directos `.m3u8`, `.mpd` y vídeo progresivo. Las URL
  extensionless se sondean con una petición `Range` corta y se clasifican por
  cuerpo/content-type como HLS/DASH/MP4 o se rechazan. Las reescrituras
  `/liveN.php` entre hosts solo se permiten en hosts oficiales StreamXHD; no
  extenderlo a dominios aprendidos de markup. Resolución deduplicada entre
  live1/live2 y concurrencia acotada.
- **Offside/Matchora**: los inflight compartidos usan `_waitShared`; un abort
  del waiter desbloquea al caller sin cancelar la petición compartida. Los ids
  remotos se validan/escapan antes de entrar en paths, timestamps `_unixMs`
  aceptan número/string ISO/epoch y la fusión live/schedule no deja que un
  valor null pise datos válidos.
- **PluginManager**: `matchingPlugins(type,id,purpose)` distingue `meta` de
  `streams`. Para `purpose:'streams'`, ids `tmdb`/`anilist`/`trakt` no quedan
  bloqueados al plugin de metadatos y pueden fan-out a resolvers; ids de
  deportes con dueño (`fctv:`/`dlive:`/`offside:`/`matchora:`/`sxhd:`) siguen
  restringidos a su plugin.
- **Sports.jsx**: los índices de candidatos (`createMatchCandidateIndex`) son
  una optimización de búsqueda por ventana horaria, no una reimplementación del
  matcher. Cualquier cambio debe conservar el caso circular de DLive (misma
  hora en días distintos) y nunca descartar candidatos que la puerta temporal
  original aceptaría. Los catálogos se cargan con AbortController;
  `markStreamTried` solo se llama tras fallo/stall real, no al seleccionar.
- **VideoPlayer.jsx**: `embedWaitUntilFor()` centraliza kickoff+90min para
  countdowns pre-partido. `_refreshUrl` y la re-resolución deportiva devuelven
  el contrato completo del stream (`headers`, DRM, flags `_viaRelay`/ruta),
  no una URL suelta; cambiar eso reintroduce 403/DRM tras renovar tokens.
  `headerValue()` debe ser case-insensitive porque los plugins mezclan casing.

## Auditoría Plurtasko de exactitud de búsqueda (dic/2026)

- `matchesQueryLoose`/`titleRelevance` son la barrera anti-ruido: en consultas
  de una sola palabra significativa el token debe encabezar la franquicia
  ("Los Simpson" sí; "O. J. Simpson"/"Fortnite x Los Simpson" no). Las
  consultas de dos tokens distintivos exigen ambos tokens: compartir solo
  "family" no convierte `Modern Family`/`Spy x Family` en `Family Guy`.
  La tolerancia de erratas es por token y acotada (`familia`→`falia`,
  `simsons`→`simpson`); no relajarla a substring/prefijo-sufijo amplio o
  vuelve `Reacher`→`Preacher`. Los guiones se tratan como espacios y los
  compuestos pegados se comparan por tokens concatenados (`spider man` ↔
  `Spider-Man` ↔ `spiderman`). En títulos numéricos como `24`, palabras extra
  (`24: Legacy`) lo convierten en otro contenido; las etiquetas de temporada no.
- `rankSearchResults` descarta score <30 y deduplica títulos. NO reintroducir
  fallbacks "si todo se filtra, devolver todo" en canales: eran la causa de
  que portadas populares/animé aparecieran cuando la búsqueda no existía.
- Las páginas de resultado deben validarse por TMDB/IMDb cuando el canal lo
  expone (`validateById` también acepta `item.tmdbId`). Los alias
  original/inglés se reintentan aunque la búsqueda localizada devuelva ruido
  no vacío, salvo que ya exista un candidato fuerte.
- Con season/episode explícitos, el id de ficha nunca es último recurso si no
  se identifica el episodio: reproducía capítulos de otra serie/temporada.
  Tampoco usar `episodes[0]` como consuelo en variantes de idioma.
- cinecalidad y pelispedia.mov sirven versiones simplificadas donde el título
  limpio puede estar en el `alt` cercano (`Image N: ...`), no en el texto del
  anchor; si se usa el texto completo se arrastra la sinopsis y el matcher
  acepta ruido porque la sinopsis contiene la query.
- Verificación live posterior: `padre de familia` 19 resultados, `padre de
  falia` 3, `family guy` 8 y `los simsons` 57; 0 coincidencias de ruido
  Spy/Modern/O.J./Fortnite y 0 títulos malformados `Image N:`/sinopsis.
