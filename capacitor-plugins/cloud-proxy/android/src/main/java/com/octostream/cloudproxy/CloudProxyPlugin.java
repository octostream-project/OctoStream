package com.octostream.cloudproxy;

import android.util.Log;

import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.Executor;


/**
 * Capacitor plugin that runs the Aether binary to create a local proxy
 * for Cloudflare WARP. No VpnService needed â€” the proxy runs on loopback
 * and only our app uses it.
 *
 * Aether: https://github.com/CluvexStudio/Aether
 * It's a userspace WARP client that exposes SOCKS5 on 127.0.0.1:1819
 * and HTTP CONNECT on 127.0.0.1:1820.
 */
@CapacitorPlugin(name = "CloudProxy")
public class CloudProxyPlugin extends Plugin {
    private static final String TAG = "CloudProxyPlugin";
    private static final String SOCKS_ADDR = "127.0.0.1:1819";
    private static final int SOCKS_PORT = 1819;
    private static final String HTTP_PROXY_ADDR = "127.0.0.1:1820";
    private static final int HTTP_PROXY_PORT = 1820;
    // Forwards SSH al VPS (salida solo-debrid): 127.0.0.1:2819â†’VPS:1819
    // (SOCKS5) y 127.0.0.1:2820â†’VPS:1820 (HTTP CONNECT). Van por puertos
    // separados porque el aether local ocupa 1819/1820 â€” ambos transportes
    // conviven y el VPS (cuota limitada) solo ve trÃ¡fico debrid; fÃºtbol,
    // YouTube y servidores gratuitos salen por WARP local.
    // Puertos locales de los forwards -L y del SOCKS nativo: efÃ­meros
    // (0 = aÃºn sin bind). AsÃ­ no quedan proxies en puertos documentados
    // alcanzables por otras apps; :2830 (CONNECT directo) exige credencial.
    // Upper bound for connect waiters and stale-connection cleanup.
    // Peor caso real: salida FIJA corre la cadena dos veces (2×150s) +
    // cola psiphon acotada (90s) + stopAether por intento fallido (~7×5s)
    // + killall huérfanos (~9s) + watchdog setProxyOverride (15s) ≈ 445s.
    // El waiter y el barrido stale de getStatus usan este techo — por
    // debajo, un connect legítimo largo era declarado muerto en pleno
    // vuelo y el bump de generación mataba un connect que habría tenido
    // éxito (además dejando el proceso registrado huérfano).
    private static final long EXIT_CONNECT_MAX_MS = 480_000L;

    private static volatile Process aetherProcess = null;
    // Plano fallback psiphon-tunnel-core (userspace, mismo modelo que
    // aether): cuando TODA la cadena WARP (masque/h2/mim/gool) falla — red
    // que bloquea Cloudflare entero — se levanta psiphon en los MISMOS
    // puertos 1819/1820, así el ProxyController, isSocksProxyUp y el
    // reporte a JS no cambian. Solo arm64-v8a lleva el binario
    // (psiphon-tunnel-core en Go: android/arm y android/amd64 exigen
    // enlazado externo CGO — sin NDK no se compilan; en esas ABIs el
    // fallback simplemente no existe y se comporta como antes).
    private static volatile Process psiphonProcess = null;
    private static volatile boolean psiphonActive = false;
    private static volatile boolean psiphonTunnelUp = false;
    private static volatile boolean connected = false;
    private static volatile boolean connecting = false;
    // elapsedRealtime (monotónico): con currentTimeMillis un salto de
    // NTP/RTC disparaba el barrido stale antes o tarde.
    private static volatile long connectingSince = 0;
    private static volatile int statusMisses = 0;
    // Persist and retry the last protocol that passed a data-plane probe.
    private static volatile String preferredProtocol = "masque";
    private static final long CONNECT_PROTOCOL_BUDGET_MS = 150_000L;
    // Protocolo que corre el proceso aether actual â€” MASQUE a veces no
    // sostiene el tÃºnel bajo carga ("tunnel ended: Operation not
    // permitted" en bucle cada ~2s) mientras sus puertos locales siguen
    // aceptando: la escalada a wg del arranque nunca se disparaba porque
    // startAether ya habÃ­a "tenido Ã©xito". Tras varias muertes seguidas
    // se reinicia con el otro protocolo.
    private static volatile String currentProtocol = null;
    private volatile int tunnelFailStreak = 0;
    private volatile long lastTunnelFailAt = 0;
    private volatile boolean protocolSwitching = false;
    private static volatile String lastError = null;
    // UbicaciÃ³n de salida WARP: "auto" = el colo mÃ¡s cercano (tu paÃ­s);
    // "random" = otro paÃ­s cualquiera (gool/mim: segundo salto dentro de
    // WARP â†’ Cloudflare asigna otra salida); o un cÃ³digo ISO "DE","NL"â€¦
    // verificado por aether con AETHER_EXIT_LOC (rechaza salidas que no
    // coincidan). Persistido para que reconexiones y el guardiÃ¡n usen el
    // mismo modo.
    private static final String PREFS_WARP = "octostream_warp";
    private static volatile String exitLoc = null;
    // Exit real observado tras conectar (trace a travÃ©s del propio SOCKS).
    private static volatile String sessionExitIp = "";
    private static volatile String sessionExitCountry = "";
    private static volatile String sessionExitColo = "";
    private String warpExitLoc() {
        if (exitLoc != null) return exitLoc;
        try {
            exitLoc = getContext().getSharedPreferences(PREFS_WARP, 0)
                    .getString("exit_loc", "auto");
        } catch (Throwable t) { exitLoc = "auto"; }
        return exitLoc;
    }
    private void setWarpExitLoc(String v) {
        exitLoc = (v == null || v.isEmpty()) ? "auto" : v;
        try {
            getContext().getSharedPreferences(PREFS_WARP, 0).edit()
                    .putString("exit_loc", exitLoc).apply();
        } catch (Throwable ignored) {}
    }
    private String exitSpec() { return "random".equals(warpExitLoc()) ? "" : warpExitLoc(); }

    private String preferredWarpProtocol() {
        if (preferredProtocol == null || preferredProtocol.isEmpty()) {
            preferredProtocol = "masque";
        }
        try {
            String stored = getContext().getSharedPreferences(PREFS_WARP, 0)
                    .getString("preferred_protocol", preferredProtocol);
            if ("masque".equals(stored) || "masque-h2".equals(stored)
                    || "mim".equals(stored) || "gool".equals(stored)) {
                preferredProtocol = stored;
            }
        } catch (Exception ignored) {
            // Keep the in-memory/default protocol if preferences are unavailable.
        }
        return preferredProtocol;
    }

    private void rememberWarpProtocol(String protocol) {
        if (!"masque".equals(protocol) && !"masque-h2".equals(protocol)
                && !"mim".equals(protocol) && !"gool".equals(protocol)) return;
        preferredProtocol = protocol;
        try {
            getContext().getSharedPreferences(PREFS_WARP, 0).edit()
                    .putString("preferred_protocol", protocol).apply();
        } catch (Exception ignored) {
            // The active session can still use the in-memory preference.
        }
    }

    private static String proxyHost() {
        return "127.0.0.1";
    }
    private static String proxyAddrHost() {
        String host = proxyHost();
        return host.indexOf(':') >= 0 ? "[" + host + "]" : host;
    }
    private static String socksAddr() { return proxyAddrHost() + ":" + SOCKS_PORT; }
    private static String httpProxyAddr() { return proxyAddrHost() + ":" + HTTP_PROXY_PORT; }

    // Exit pegajoso: el edge interior que usÃ³ el Ãºltimo gool bueno. Al
    // fijarlo con AETHER_WIW_INNER_PEER la salida vuelve al mismo colo/
    // pool â€” la IP visible se mantiene entre sesiones en vez de rotar.
    private static volatile String wiwInner = null;
    private String wiwInner() {
        if (wiwInner != null) return wiwInner;
        try {
            wiwInner = getContext().getSharedPreferences(PREFS_WARP, 0)
                    .getString("wiw_inner", "");
        } catch (Throwable t) { wiwInner = ""; }
        return wiwInner;
    }
    private void setWiwInner(String v) {
        wiwInner = v == null ? "" : v;
        try {
            getContext().getSharedPreferences(PREFS_WARP, 0).edit()
                    .putString("wiw_inner", wiwInner).apply();
        } catch (Throwable ignored) {}
    }
    // Tras un gool bueno, aether persiste "assigned_endpoint" en su
    // *gool*.toml â€” lo memorizamos para fijarlo en el prÃ³ximo arranque.
    private void learnInnerPeer() {
        try {
            File dir = getContext().getFilesDir();
            File[] files = dir.listFiles((d, n) -> n.contains("gool") && n.endsWith(".toml"));
            if (files == null) return;
            for (File f : files) {
                boolean found = false;
                try (java.io.BufferedReader br =
                        new java.io.BufferedReader(new java.io.FileReader(f))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        line = line.trim();
                        if (!line.startsWith("assigned_endpoint")) continue;
                        // indexOf('=')==-1 → substring(0) guardaba la línea
                        // ENTERA como wiwInner (basura exportada al próximo
                        // arranque como AETHER_WIW_INNER_PEER).
                        int eq = line.indexOf('=');
                        if (eq < 0) break;
                        String v = line.substring(eq + 1).trim().replace("\"", "");
                        // TOML permite comentario inline: "1.2.3.4:2408" # foo
                        // guardaba el "# foo" como parte del peer y el env
                        // AETHER_WIW_INNER_PEER quedaba inválido.
                        int hash = v.indexOf('#');
                        if (hash >= 0) v = v.substring(0, hash).trim();
                        if (!v.isEmpty()) {
                            setWiwInner(v.contains(":") ? v : v + ":2408");
                            Log.i(TAG, "sticky exit: inner peer " + wiwInner());
                            found = true;
                        }
                        break;
                    }
                }
                if (found) break;
            }
        } catch (Throwable t) {
            Log.w(TAG, "learnInnerPeer: " + t.getMessage());
        }
    }
    // Kill-switch estricto (ajuste del usuario): en vez de abrir la red al
    // detectar el tÃºnel caÃ­do, el proxy se queda apuntando al puerto muerto
    // y TODA peticiÃ³n falla hasta reconectar â€” cero fugas a costa de que la
    // app se quede "sin internet" esos segundos (como disconnectBackground).
    private static volatile boolean strictKill = false;
    // MÃ©tricas de sesiÃ³n para el indicador WARP de Ajustes.
    private static volatile int sessionReconnects = 0;
    private static volatile long connectedSince = 0;
    // volatile: el aether-connect-waiter lo lee fuera del lock en su poll.
    private static volatile long connectionGeneration = 0;
    private static final Object PROCESS_LOCK = new Object();
    private static final Executor DIRECT_EXECUTOR = Runnable::run;
    private static final java.util.regex.Pattern PSI_ZERO_TUNNELS =
        // (?![0-9.]): "count":0.5 o "count":01 no son cero túneles.
        java.util.regex.Pattern.compile("\"count\"\\s*:\\s*0(?![0-9.])");
    // String.matches() compila el pattern EN CADA llamada — isTunnelAlive
    // corre cada 500ms en los bucles de espera.
    private static final java.util.regex.Pattern TUNNEL_STATUS_OK =
        java.util.regex.Pattern.compile("HTTP/\\d(?:\\.\\d)? [23]\\d\\d(?: .*)?");
    // Static: markDisconnected() (estático) también debe poder retirar el
    // handler — solo se tocan desde el hilo principal.
    private static volatile boolean antiLeakScriptInstalled = false;
    private static androidx.webkit.ScriptHandler antiLeakScriptHandler = null;
    // El ScriptHandler va ligado a la instancia de WebView: tras una
    // recreación (foldable, reload del bridge) hay que reinstalarlo —
    // con solo el flag, el WebView nuevo quedaba sin anti-leak (STUN leak).
    // WeakReference: una referencia fuerte estática al WebView retenía
    // transitivamente la Activity muerta tras cada recreación (leak).
    private static volatile java.lang.ref.WeakReference<android.webkit.WebView>
            antiLeakWebView = null;
    // keepProxy (battery-save / strict kill-switch): el proxy queda
    // apuntando al puerto muerto a propósito — getHttpProxy() debe seguir
    // devolviéndolo para que ExoPlayer/OkHttp tampoco salgan en claro.
    private static volatile boolean proxyHeld = false;
    // Context de aplicación para persistir proxyHeld desde métodos
    // estáticos (markDisconnected, killAetherProcess).
    private static volatile android.content.Context appContext = null;

    // proxyHeld persistido: load() solo rearma el dead-proxy si la sesión
    // anterior lo tenía retenido de verdad — sin el pref, un disconnect()
    // limpio + relanzamiento dejaba la app sin internet bajo strict.
    private static void setProxyHeld(boolean held) {
        proxyHeld = held;
        android.content.Context ctx = appContext;
        if (ctx != null) {
            try {
                ctx.getSharedPreferences(PREFS_WARP, 0).edit()
                        .putBoolean("proxyHeld", held).apply();
            } catch (Exception ignored) {}
        }
    }

    // Re-aplicar el override al puerto muerto (fail-closed WebView): el
    // override persistido pudo perderse (update del provider, datos del
    // WebView borrados, toggle strict off→on) y sin re-aplicarlo el
    // WebView quedaba fail-open aunque JS/Java crean el proxy retenido.
    private static void postDeadProxyOverride() {
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            // Re-check al ejecutar: un clearAppProxy posteado después de un
            // strict-off/dead-proxy racing dejaba este dead-override aterrizar
            // ÚLTIMO en la cola → WebView wedged a puerto muerto con props
            // ya limpias.
            synchronized (PROCESS_LOCK) {
                if (!proxyHeld) return;
            }
            try {
                if (androidx.webkit.WebViewFeature.isFeatureSupported(
                        androidx.webkit.WebViewFeature.PROXY_OVERRIDE)) {
                    ProxyController.getInstance().setProxyOverride(
                            buildProxyConfig(), DIRECT_EXECUTOR, () -> {});
                }
            } catch (Exception e) {
                Log.w(TAG, "dead-proxy override re-apply failed: " + e.getMessage());
            }
        });
    }

    // Fail-closed COMPLETO: flag + props Java armadas al puerto muerto +
    // re-aplicado del override del WebView (el persistido pudo perderse —
    // ver postDeadProxyOverride). Sin las props, HttpURLConnection/
    // CapacitorHttp salía EN CLARO con strict activo (split-brain:
    // WebView/ExoPlayer bloqueados, Java no).
    private static void holdDeadProxy() {
        setProxyHeld(true);
        applySystemProxyProps();
        postDeadProxyOverride();
    }
    // El override del WebView falló (PROXY_OVERRIDE no soportado o excepción):
    // onReady lo consulta para NO declarar "connected" — reportar éxito con
    // el WebView sin proxy era una fuga de IP silenciosa (fail-open).
    private volatile boolean webViewProxyFailed = false;
    // Foreground real de la app (handleOnResume/Pause) â€” el guardiÃ¡n solo
    // se arranca con la app en background o al entrar en Ã©l.
    private volatile boolean appInForeground = true;

    @Override
    public void load() {
            Log.i(TAG, "CloudProxyPlugin loaded");
            appContext = getContext().getApplicationContext();
            android.content.SharedPreferences prefs = null;
            try {
                prefs = getContext().getSharedPreferences(PREFS_WARP, 0);
                strictKill = prefs.getBoolean("strictKill", false);
            } catch (Exception ignored) {}
            // El override del WebView PERSISTE entre procesos (lo guarda el
            // provider). Si la app murió con WARP apagado o matado a traición
            // (swipe de recents, restart), el override sigue apuntando al
            // puerto muerto → toda la app sin internet al relanzar.
            // Solo se rearma si la sesión anterior RETENÍA el proxy de
            // verdad (pref proxyHeld): un disconnect() limpio + relanzar
            // antes rearmaba props a puerto muerto = app sin internet.
            boolean held = strictKill && prefs != null
                    && prefs.getBoolean("proxyHeld", false);
            if (held) {
                proxyHeld = true;
                applySystemProxyProps();
                // El override persistido pudo perderse (update del provider,
                // datos borrados) — sin re-aplicarlo el WebView arrancaba
                // fail-open aunque JS cree el proxy retenido.
                postDeadProxyOverride();
            } else {
                // NO markDisconnected(): bajo strictKill ese path hace
                // holdDeadProxy() → rearmaba el proxy muerto en CADA
                // arranque tras un disconnect limpio = app sin internet
                // hasta conectar (la puerta del pref proxyHeld quedaba
                // anulada). Lo correcto es el clear completo.
                clearAppProxy();
            }
            // appInForeground real: el bridge puede instanciarse con la app
            // ya en background (recreación) y el default `true` impedía
            // arrancar el guardián → phantom-kill determinista del scan.
            try {
                android.app.Activity a = getActivity();
                appInForeground = a == null || ((androidx.lifecycle.LifecycleOwner) a)
                        .getLifecycle().getCurrentState()
                        .isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED);
            } catch (Throwable ignored) {}
    }

@Override
    protected void handleOnPause() {
        appInForeground = false;
        // En modo SSH el aether local tambiÃ©n corre (salida del trÃ¡fico
        // general) â€” solo el modo remoto plano se queda sin guardiÃ¡n.
        if (connected || connecting) startAetherGuard();
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        appInForeground = true;
        // En foreground el proceso de la app ya tiene prioridad â€” el
        // guardiÃ¡n solo hace falta contra el phantom kill en background.
        // Pararlo aquÃ­ quita la notificaciÃ³n permanente y el gasto de
        // baterÃ­a mientras el usuario usa la app.
        stopAetherGuard();
        // Si el bridge recreó el WebView (foldable, reload) con WARP vivo,
        // el document-start anti-leak quedó en la instancia muerta — la
        // reinstalación solo ocurría en el próximo connect → ventana de
        // STUN leak. Reinstalar aquí si el WebView cambió.
        try {
            android.webkit.WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (connected && wv != null && (antiLeakWebView == null
                    || antiLeakWebView.get() != wv)) installAntiLeak(wv);
        } catch (Throwable ignored) {}
        super.handleOnResume();
    }

    @Override
    protected void handleOnDestroy() {
        // Capacitor can destroy/recreate its Activity for configuration
        // changes or while Android backgrounds the app. Do not tear WARP
        // down in those cases: only stop it when the Activity is actually
        // finishing (the user explicitly closed the app). Android also
        // reaps app child processes if it kills the whole process.
        android.app.Activity activity = getActivity();
        // isFinishing() miente en relanzamientos de foldables/display: la
        // instancia vieja "termina" pero la tarea sigue y la Activity se
        // recrea (matÃ¡bamos WARP al rotar/plegar). isChangingConfigurations()
        // distingue el relaunch del cierre real.
        if (activity != null && activity.isFinishing() && !activity.isChangingConfigurations()) {
            new Thread(() -> {
                if (connected || aetherProcess != null) disconnect(false);
                else clearAppProxy();
            }, "aether-destroy").start();
        } else {
            Log.i(TAG, "Activity destroyed but not finishing; keeping WARP alive");
        }
        super.handleOnDestroy();
    }

    /**
     * Connects to Cloudflare WARP by starting the Aether binary.
     * No VPN permission needed â€” just runs a local SOCKS5 proxy.
     */
    @PluginMethod
    public void connect(PluginCall call) {
        Log.i(TAG, "connect() called");
        // exitLoc opcional ("auto"|"random"|"DE"|â€¦): se persiste â€” las
        // reconexiones automÃ¡ticas (JS retry, guardiÃ¡n, escalada) leen la
        // preferencia guardada, asÃ­ que solo hace falta mandarla una vez.
        String reqExit = call.getString("exitLoc");
        if (reqExit != null && !reqExit.isEmpty()) setWarpExitLoc(reqExit);

        final long generation;
        final boolean needsStop;
        // La sonda de sockets (hasta ~1s) NO puede ir dentro del lock â€”
        // bloquearÃ­a a getStatus/getHttpProxy y al propio wait-path.
        boolean fastAlive;
        synchronized (PROCESS_LOCK) {
            fastAlive = connected && (psiphonActive
                    ? psiphonProcess != null && psiphonProcess.isAlive() && psiphonTunnelUp
                    : aetherProcess != null && aetherProcess.isAlive());
        }
        // La sonda e2e del fast-path (SOCKS+TLS, ~7s peor caso) NO puede
        // correr en el hilo del bridge — congelaba TODAS las llamadas
        // plugin mientras el túnel estaba medio muerto, que es justo el
        // caso que debe detectar. Va dentro del worker.
        synchronized (PROCESS_LOCK) {
            if (!fastAlive && connecting) {
                // A connect is already in progress. Don't reject â€” wait for it
                // to finish so concurrent callers (e.g. App.jsx retry loop +
                // http.js blocked-request path) get the final result instead
                // of a spurious "already in progress" error.
                // Generación capturada: el waiter espera SOLO al connect que
                // vio — sin ella, si ese connect termina y OTRO arranca
                // durante el sleep, el waiter resolvia/rechazaba con el
                // resultado de una sesión que nadie le pidió (o quemaba el
                // presupuesto entero mientras B seguía conectando bien).
                final long waitGen = connectionGeneration;
                new Thread(() -> {
                    int waited = 0;
                    long maxWait = EXIT_CONNECT_MAX_MS;
                    while (connecting && connectionGeneration == waitGen
                            && waited < maxWait) {
                        try { Thread.sleep(500); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
                        waited += 500;
                    }
                    // Estado final con identidad de proceso: un miss de
                    // sonda concurrente pudo flipar connected justo tras
                    // un connect exitoso → el waiter rechazaba un connect
                    // bueno y alimentaba el retry loop de JS.
                    boolean ok;
                    synchronized (PROCESS_LOCK) {
                        ok = connected && (psiphonActive
                                ? psiphonProcess != null && psiphonProcess.isAlive()
                                : aetherProcess != null && aetherProcess.isAlive());
                    }
                    if (ok) {
                        call.resolve(new JSObject().put("status", "connected").put("socks", socksAddr()).put("http", httpProxyAddr()));
                    } else {
                        call.reject("WARP connection failed");
                    }
                }, "aether-connect-wait").start();
                return;
            }
            // Aether can remain alive while its tunnel is down and retrying.
            // Reconnect must stop that stale process first, otherwise a second
            // instance races for ports 1819/1820 and leaks CPU/battery.
            // IMPORTANTE: no llamar a stopAether() dentro del lock â€” hace
            // process.waitFor(5s) y bloquearÃ­a el hilo del bridge hasta 5s.
            needsStop = aetherProcess != null || psiphonProcess != null;
            connecting = true;
            connectingSince = android.os.SystemClock.elapsedRealtime();
            statusMisses = 0;
            lastError = null;
            generation = ++connectionGeneration;
            // Solo cuenta si realmente se va a reconectar — con fastAlive
            // (sesión sana) el worker sale por el fast-path sin tocar nada
            // y el contador se inflaba con connects redundantes.
            if (needsStop && !fastAlive) sessionReconnects++; // reconexiÃ³n sobre sesiÃ³n viva
        }

        // GuardiÃ¡n foreground: el proceso de la app pasa a estado
        // foreground ANTES del scan de gateways â€” es ahÃ­ donde aether
        // quema CPU y el phantom killer lo liquidaba (~2s tras arrancar).
        // Solo si la app estÃ¡ en background (o se va durante el scan â€”
        // handleOnPause lo cubre por connecting=true); en foreground no
        // hace falta y solo dejaba notificaciÃ³n permanente. En modo remoto
        // no hay proceso local que proteger.
        if (!appInForeground) startAetherGuard();

        new Thread(() -> {
            try {
                // Fast-path: no basta con que el proceso/sesión viva —
                // verifica que el túnel responde, si no un túnel medio
                // muerto devolvería "connected" sin reconectar nada.
                if (fastAlive && isSocksProxyUp() && isTunnelAlive()) {
                    synchronized (PROCESS_LOCK) {
                        // Un disconnect() concurrente no debe terminar
                        // reportado como "connected".
                        if (generation != connectionGeneration) {
                            call.reject("WARP connection cancelled");
                            return;
                        }
                        connecting = false;
                    }
                    // Si el WebView se recreó con la sesión viva (foldable,
                    // reload sin pause), el fast-path resolvía sin tocar el
                    // plano WebView → el nuevo quedaba sin anti-leak
                    // document-start = STUN leak. Reconciliar aquí.
                    new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                        try {
                            // Re-check connected: un disconnect() entre el
                            // resolve y este runnable reinstalaba el script
                            // anti-WebRTC tras el desmontaje → WebRTC
                            // deshabilitado con WARP apagado.
                            if (!connected) return;
                            android.webkit.WebView wv = getBridge() != null
                                    ? getBridge().getWebView() : null;
                            if (wv != null && (antiLeakWebView == null
                                    || antiLeakWebView.get() != wv)) {
                                installAntiLeak(wv);
                            }
                        } catch (Throwable ignored) {}
                    });
                    // Mismo payload que el camino normal — result.socks/
                    // http llegaban undefined a JS por el fast-path.
                    call.resolve(new JSObject().put("status", "connected")
                            .put("socks", socksAddr()).put("http", httpProxyAddr()));
                    return;
                }
                // Parar el proceso viejo fuera del lock y del hilo del bridge:
                // waitFor(5s) aquÃ­ es tolerable (hilo propio), no en el caller.
                if (needsStop && !stopAether(generation)) {
                    throw new InterruptedException("connect cancelled");
                }
                // Igual con una sesiÃ³n SSH zombi: puede seguir viva con el
                // estado marcado caÃ­do; si no se cierra antes, el nuevo
                // forward choca en 127.0.0.1:1819/1820 con EADDRINUSE.
                // MODO REMOTO PLANO (legacy): un proxy externo ya accesible
                // en :1819/:1820 da salida a TODO el trÃ¡fico â€” no hay
                // aether local en este modo.
                // Try the remembered working protocol first, then bounded fallbacks.
                String requestedExit = exitSpec();
                boolean fixedExit = requestedExit != null && !requestedExit.isEmpty()
                        && !"auto".equalsIgnoreCase(requestedExit);
                Exception lastErr = null;
                boolean started = false;
                boolean psiphonTried = false;
                // Una salida fijada que no levanta túnel dejaba WARP muerto
                // para siempre (exitLoc persiste entre sesiones): si toda la
                // cadena falla con salida fija, se vuelve a "auto" y se
                // reintenta una vez con la cadena completa. Con salida AUTO
                // el segundo pase es literalmente la misma cadena otra vez
                // (~300s, el doble del presupuesto y de EXIT_CONNECT_MAX_MS).
                Process startedProc = null;
                for (int exitAttempt = 0; exitAttempt < (fixedExit ? 2 : 1) && !started; exitAttempt++) {
                if (exitAttempt == 1) {
                    Log.w(TAG, "fixed exit '" + requestedExit + "' no validó — cayendo a auto");
                    setWarpExitLoc("auto");
                }
                boolean tryFixed = fixedExit && exitAttempt == 0;
                String[] chain = tryFixed
                        ? new String[] { "mim", "gool" }
                        : new String[] { "masque", "masque-h2", "mim", "gool" };
                String preferred = preferredWarpProtocol();
                if (tryFixed && ("masque".equals(preferred) || "masque-h2".equals(preferred))) preferred = "mim";
                int startIdx = 0;
                for (int i = 0; i < chain.length; i++) {
                    if (chain[i].equals(preferred)) { startIdx = i; break; }
                }
                // Orden efectivo: preferido primero, psiphon SEGUNDO (si el
                // WARP preferido cae, psiphon suele levantar antes que el
                // scan del resto de la cadena), después el resto de
                // protocolos WARP en orden.
                java.util.List<String> order = new java.util.ArrayList<>();
                for (int i = 0; i < chain.length; i++) {
                    order.add(chain[(startIdx + i) % chain.length]);
                }
                if (!tryFixed) order.add(1, "psiphon");
                long connectionDeadline = android.os.SystemClock.elapsedRealtime()
                        + CONNECT_PROTOCOL_BUDGET_MS;
                masquePeerOverride = null;
                protocolAttempts:
                for (int oi = 0; oi < order.size() && !started; oi++) {
                    String proto = order.get(oi);
                    boolean unpinnedRetry = false;
                    int masquePeerIdx = 0;
                    // masque-h2 comparte el pool de peers MASQUE (mismo TCP 443).
                    boolean masqueFamily = "masque".equals(proto) || "masque-h2".equals(proto);
                    // Cada protocolo arranca en el peer primario — la rotación
                    // de masque no debe heredar el último peer fallido en h2.
                    masquePeerOverride = null;
                    while (true) {
                        // Reintentos de rotación de peer con presupuesto
                        // reducido: un peer bloqueado por el ISP suele caer por
                        // timeout y cada intento extra no debe costar los 40s
                        // completos antes de saltar al siguiente rango.
                        long protocolBudgetMs = masqueFamily
                                ? (masquePeerIdx == 0 ? 40_000L : 22_000L) : 55_000L;
                        long protocolDeadline = Math.min(connectionDeadline,
                                android.os.SystemClock.elapsedRealtime() + protocolBudgetMs);
                        try {
                            if ("psiphon".equals(proto)) {
                                psiphonTried = true;
                                startedProc = startPsiphon(generation, protocolDeadline);
                            } else {
                                startedProc = startAether(proto, generation, protocolDeadline);
                                rememberWarpProtocol(proto);
                            }
                            started = true;
                            break;
                } catch (Exception err) {
                    lastErr = err;
                    // Un interrupt real (no solo cambio de generación) no es
                    // un fallo de peer: rotar peers/protocolos alargaba un
                    // connect ya condenado hasta agotar el presupuesto.
                    if (err instanceof InterruptedException) throw err;
                    Log.w(TAG, "egress " + proto + " failed (" + err.getMessage() + ") â€” trying next");
                    if (!stopAether(generation)) {
                        throw new InterruptedException("connect cancelled");
                    }
                            if (android.os.SystemClock.elapsedRealtime() >= connectionDeadline) {
                                lastErr = new java.net.SocketTimeoutException(
                                        "WARP protocol fallback budget exceeded");
                                break protocolAttempts;
                            }
                            // Sticky exit: si el edge interior fijado muriÃ³,
                            // una segunda oportunidad sin Ã©l antes de caer
                            // al siguiente protocolo de la cadena.
                            // Bloqueo de rangos (LaLiga): el peer fijado de
                            // masque puede caer dentro de un rango bloqueado
                            // mientras otros rangos de edge siguen abiertos —
                            // rotar por los candidatos antes de pagar el scan
                            // del siguiente protocolo de la cadena.
                            if (masqueFamily && masquePeerIdx < MASQUE_PEERS.length - 1) {
                                masquePeerIdx++;
                                masquePeerOverride = MASQUE_PEERS[masquePeerIdx];
                                Log.w(TAG, "masque peer posiblemente bloqueado — rotando a " + masquePeerOverride);
                                continue;
                            }
                            if ("gool".equals(proto) && !unpinnedRetry && !wiwInner().isEmpty()) {
                                Log.w(TAG, "pinned inner peer dead â€” retrying gool unpinned");
                                setWiwInner("");
                                unpinnedRetry = true;
                                continue;
                            }
                            break;
                        }
                    }
                }
                // Memoria del edge interior que funcionÃ³ (salida pegajosa).
                if (started && "gool".equals(preferredProtocol)) learnInnerPeer();
                } // exitAttempt
                if (!started && !psiphonTried) {
                    // Salida fijada (tryFixed): psiphon no va en la cadena
                    // corta mim/gool — se conserva como ultimo plano aqui.
                    Log.w(TAG, "WARP chain exhausted — trying psiphon fallback plane");
                    try {
                        // Cola acotada: el presupuesto de la cadena ya se
                        // agotó — darle su propio tramo y no otro ciclo de
                        // CONNECT_PROTOCOL_BUDGET_MS completo.
                        startedProc = startPsiphon(generation,
                                android.os.SystemClock.elapsedRealtime() + 90_000L);
                        started = true;
                    } catch (Exception perr) {
                        Log.e(TAG, "psiphon fallback failed: " + perr.getMessage());
                        throw lastErr != null ? lastErr
                                : new RuntimeException("no aether protocol worked");
                    }
                }
                // Cadena + psiphon agotados sin éxito: sin este throw el
                // flujo continuaba a setAppProxy con startedProc=null —
                // instalaba el proxy muerto de balde y rechazaba con un
                // mensaje genérico en vez del lastErr real.
                if (!started) {
                    throw lastErr != null ? lastErr
                            : new RuntimeException("no aether protocol worked");
                }
                // startedProc es NUESTRO proceso (devuelto por start*) — no
                // re-leer el campo fuera del lock: si una generación nueva ya
                // publicó el suyo, el get devolvía ese proceso ajeno, se
                // limpiaba el campo Y se destruía el proceso sano de la
                // generación nueva (TOCTOU que tumbaba el connect siguiente).
                boolean cancelled;
                synchronized (PROCESS_LOCK) {
                    cancelled = generation != connectionGeneration;
                    if (cancelled) {
                        // Solo desregistrar si el campo sigue siendo nuestro
                        // — si la nueva generación ya publicó el suyo no se
                        // toca. Además limpiar el plano psiphon completo: el
                        // código viejo solo limpiaba aetherProcess y dejaba
                        // psiphonActive=true apuntando a un proceso muerto.
                        if (aetherProcess == startedProc) aetherProcess = null;
                        if (psiphonProcess == startedProc) {
                            psiphonProcess = null;
                            psiphonActive = false;
                            psiphonTunnelUp = false;
                        }
                    }
                }
                if (cancelled) {
                    // Esta conexiÃ³n fue reemplazada â€” matar NUESTRO proceso
                    // (waitFor fuera del lock, como en el resto de rutas).
                    if (startedProc != null) {
                        try {
                            startedProc.destroy();
                            if (!startedProc.waitFor(5, java.util.concurrent.TimeUnit.SECONDS)
                                    && startedProc.isAlive()) {
                                startedProc.destroyForcibly();
                            }
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            startedProc.destroyForcibly();
                        }
                    }
                    call.reject("WARP connection cancelled");
                    return;
                }
                // Route all app traffic through WARP (change IP). Resolve only
                // after the WebView proxy and anti-leak hooks are installed.
                setAppProxy(() -> {
                    synchronized (PROCESS_LOCK) {
                        if (generation != connectionGeneration) {
                            call.reject("WARP connection cancelled");
                            return;
                        }
                        // webViewProxyFailed: sin override del WebView NO se
                        // puede declarar connected — la app creería WARP
                        // arriba mientras fetch/XHR salen por la IP real.
                        connected = !webViewProxyFailed && (psiphonActive
                                ? (psiphonProcess != null && psiphonProcess.isAlive())
                                : (aetherProcess != null && aetherProcess.isAlive()));
                        connecting = false;
                        if (connected) connectedSince = System.currentTimeMillis();
                    }
                    if (connected) {
                        refreshExitInfo();
                        call.resolve(new JSObject()
                            .put("status", "connected")
                            .put("socks", socksAddr()).put("http", httpProxyAddr()));
                    } else {
                        // Mismo fail-closed que el catch del worker: con
                        // kill-switch el proxy muerto se conserva — limpiarlo
                        // aquí abría la red aunque el usuario pidió strict.
                        if (!strictKill) clearAppProxy();
                        else holdDeadProxy();
                        call.reject(lastError != null ? lastError : "WARP process stopped before proxy setup completed");
                    }
                }, generation);
            // Throwable, no Exception: un Error (OOM en setAppProxy,
            // StackOverflow en la cadena) salía del hilo con connecting
            // clavado true ~480s hasta el sweep y el PluginCall colgado
            // sin resolve/reject para siempre.
            } catch (Throwable e) {
                Log.e(TAG, "Failed to start Aether: " + e.getMessage(), e);
                boolean own;
                synchronized (PROCESS_LOCK) {
                    own = generation == connectionGeneration;
                    if (own) {
                        lastError = e.getMessage();
                        connected = false;
                        connecting = false;
                    }
                }
                // stopAether (waitFor 5s) y clearAppProxy FUERA del lock â€”
                // retener PROCESS_LOCK segundos congela el fast-path de
                // connect() y las sondas de ExoPlayer.
                if (own) {
                    stopAether(generation);
                    // Con kill-switch estricto el proxy muerto se conserva
                    // (fail-closed) â€” sin Ã©l se abre la red para no dejar
                    // la app colgada si el usuario decide seguir sin WARP.
                    if (!strictKill) clearAppProxy();
                    else holdDeadProxy();
                    stopAetherGuard();
                }
                call.reject("Failed to start WARP proxy: " + e.getMessage());
            }
        }, "aether-connect").start();
    }

    /**
     * Disconnects from Cloudflare WARP by stopping the Aether binary.
     * @param keepProxy if true, keep proxy settings pointing to dead port
     *                  (blocks requests instead of leaking real IP).
     *                  Used for battery-save background disconnect.
     */
    public void disconnect(boolean keepProxy) {
        Log.i(TAG, "disconnect() called (keepProxy=" + keepProxy + ")");
        final long generation;
        synchronized (PROCESS_LOCK) {
            generation = ++connectionGeneration;
            connecting = false;
            connected = false;
            // keepProxy: marcar el retén ANTES del teardown — durante los
            // ~10s de stopAether, connected=false + proxyHeld=false hacían
            // getHttpProxy() devolver null → ExoPlayer/OkHttp abrían
            // conexiones EN CLARO justo en la ventana que keepProxy
            // prometía bloquear.
            if (keepProxy) setProxyHeld(true);
            // Estado de sesión: consistente con markDisconnected() — sin
            // esto getStatus seguía reportando protocol/exitIp/exitCountry
            // de la sesión muerta tras el disconnect del usuario.
            currentProtocol = null;
            sessionExitIp = "";
            sessionExitCountry = "";
            sessionExitColo = "";
            tunnelFailStreak = 0;
            lastError = null;
        }
        stopAether(generation);
        synchronized (PROCESS_LOCK) {
            if (generation != connectionGeneration) return;
        }
        stopAetherGuard();
        if (!keepProxy) {
            // User explicitly disconnected â†’ clear proxy (allow direct traffic)
            clearAppProxy();
        } else {
            // Background/battery-save disconnect â†’ keep proxy pointing to dead port
            // so requests FAIL instead of leaking the real IP.
            // holdDeadProxy() completo (no solo el flag): si el plano nunca
            // llegó a aplicarse o el override persistido se perdió, el
            // WebView y HttpURLConnection saldrían EN CLARO en la ventana
            // que keepProxy existe para bloquear.
            holdDeadProxy();
            Log.i(TAG, "Proxy kept (dead) to prevent IP leak during reconnect");
        }
    }

    /**
     * Disconnects from Cloudflare WARP (user-initiated).
     * Clears proxy â†’ allows direct traffic.
     */
    @PluginMethod
    public void disconnect(PluginCall call) {
        // stopAether() does process.waitFor(5s) which would block the main
        // (Capacitor plugin) thread â†’ ANR risk. Run on a background thread
        // and resolve immediately so the JS side doesn't wait.
        new Thread(() -> {
            try {
                disconnect(false);
            } catch (Throwable t) {
                Log.e(TAG, "disconnect failed: " + t.getMessage());
            }
            // Resolver SIEMPRE: una excepción dentro de disconnect dejaba el
            // PluginCall colgado para siempre en el lado JS.
            call.resolve(new JSObject().put("status", "disconnected"));
        }, "aether-disconnect").start();
    }

    /**
     * Background/battery-save disconnect.
     * Stops Aether but keeps proxy pointing to dead port â†’ requests fail
     * instead of leaking the real IP during the reconnect window.
     */
    @PluginMethod
    public void disconnectBackground(PluginCall call) {
        new Thread(() -> {
            try {
                disconnect(true); // keep proxy (dead) to prevent leaks
            } catch (Throwable t) {
                Log.e(TAG, "disconnectBackground failed: " + t.getMessage());
            }
            call.resolve(new JSObject().put("status", "disconnected"));
        }, "aether-disconnect-bg").start();
    }

    /**
     * Returns the current connection status and SOCKS5 proxy address.
     */
    // Single-flight: cada getStatus() lanzaba un hilo que corre TCP + SOCKS5
    // + TLS e2e (~19s peor caso con un proxy zombi que gotea bytes). Un
    // poller a 1Hz durante un túnel muerto mantenía ~15-20 hilos de sonda
    // concurrentes — y statusMisses++ iba POR SONDA, no por ronda: 3 sondas
    // concurrentes en un solo stall de ~8s alcanzaban el umbral.
    private static final Object STATUS_PROBE_LOCK = new Object();
    private static boolean statusProbeRunning = false;

    @PluginMethod
    public void getStatus(PluginCall call) {
        synchronized (STATUS_PROBE_LOCK) {
            if (statusProbeRunning) {
                // Sondeo ya en vuelo: responder el estado conocido sin
                // lanzar otro hilo — los callers comparten la misma ronda.
                getStatusSync(call, false);
                return;
            }
            statusProbeRunning = true;
        }
        try {
            // Las sondas (TCP + SOCKS5 + TLS e2e) NO pueden correr en el
            // hilo del bridge — un túnel medio muerto (justo el caso que
            // detectan) congelaba TODAS las llamadas plugin mientras el
            // indicador UI y los waiters lo sondeaban.
            new Thread(() -> {
                try { getStatusSync(call, true); }
                finally {
                    synchronized (STATUS_PROBE_LOCK) { statusProbeRunning = false; }
                }
            }, "warp-status").start();
        } catch (Throwable spawnErr) {
            // Si start() lanza (OOM/límite de hilos), el flag quedaba true
            // para siempre → todos los getStatus caían al snapshot y el
            // túnel muerto nunca se declaraba.
            synchronized (STATUS_PROBE_LOCK) { statusProbeRunning = false; }
            call.reject("getStatus: " + spawnErr.getMessage());
        }
    }

    private void getStatusSync(PluginCall call) { getStatusSync(call, true); }

    private void getStatusSync(PluginCall call, boolean probe) {
        try {
        // A protocol fallback is bounded globally; stale worker cleanup uses the same ceiling.
        // Solo en la ronda de sondeo real: en el snapshot (probe=false) el
        // sweep corría en el hilo del BRIDGE con destroy()+waitFor(2s) ×2
        // ~4s — la ronda de sondeo en vuelo ya lo barre por su cuenta.
        long connectStale = EXIT_CONNECT_MAX_MS;
        if (probe && connecting && android.os.SystemClock.elapsedRealtime() - connectingSince > connectStale) {
            boolean swept = false;
            long sweptGen = -1;
            Process sweptAether = null, sweptPsi = null;
            // Además del flag hay que INVALIDAR al worker: sin el bump seguía
            // vivo compartiendo campos con el connect nuevo (masquePeerOverride,
            // preferredProtocol…) y podía completar su startAether después de
            // haber sido declarado muerto → dos workers coexistiendo.
            synchronized (PROCESS_LOCK) {
                // Re-check dentro del lock: entre la condición de fuera y el
                // lock puede haber arrancado un connect NUEVO — bump sin
                // revalidar mataba esa generación recién nacida.
                if (connecting
                        && android.os.SystemClock.elapsedRealtime() - connectingSince > connectStale) {
                    connecting = false;
                    connectionGeneration++;
                    sweptGen = connectionGeneration;
                    // El proceso registrado pertenece al connect barrido:
                    // sin matarlo aquí quedaba vivo con puertos 1819/1820 y
                    // el túnel arriba mientras la app creía WARP apagado —
                    // el worker barrido solo se autolimpia si aún corre, y
                    // si estaba sentado en setAppProxy esperando el callback
                    // nadie lo reclamaba nunca.
                    sweptAether = aetherProcess; aetherProcess = null;
                    sweptPsi = psiphonProcess; psiphonProcess = null;
                    psiphonActive = false;
                    psiphonTunnelUp = false;
                    swept = true;
                }
            }
            // destroy+waitFor fuera del lock (como el resto de rutas).
            for (Process sp : new Process[] { sweptAether, sweptPsi }) {
                if (sp == null) continue;
                try {
                    sp.destroy();
                    if (!sp.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)
                            && sp.isAlive()) {
                        sp.destroyForcibly();
                    }
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    sp.destroyForcibly();
                } catch (Exception ignored) {}
            }
            if (swept) {
                // El worker barrido ya no es dueño (own=false en su catch):
                // sin reconciliar el plano proxy aquí, las props/override de
                // la sesión anterior quedaban apuntando a puerto muerto con
                // proxyHeld=false — red wedged en modo no-strict. La generación
                // evita reconciliar sobre un connect NUEVO que hubiera
                // arrancado en el hueco.
                markDisconnected(sweptGen);
            }
        }
        // Snapshot de generación ANTES de sondear: las sondas tardan ~5-19s.
        // Si un connect/disconnect nuevo corre mientras medimos, nuestro
        // probeUp obsoleto no debe cobrar misses contra la sesión nueva —
        // 3 sondas viejas aterrizando tras un connect exitoso flipaban
        // connected=false sobre un túnel sano.
        final long statusGen;
        synchronized (PROCESS_LOCK) { statusGen = connectionGeneration; }
        boolean processAlive = psiphonActive
                ? psiphonProcess != null && psiphonProcess.isAlive()
                : aetherProcess != null && aetherProcess.isAlive();
        // Puerto + data-plane: un aether zombi escucha en 1819/1820 con el
        // tÃºnel muerto â€” solo el handshake SOCKS real distingue ambos casos.
        boolean probeUp = probe && connected && processAlive && isSocksProxyUp() && isTunnelAlive();
        // Un fallo transitorio de la sonda no debe tumbar la sesiÃ³n: en
        // hardware lento el socket de 500ms falla a veces y un solo miss
        // antes dejaba connected=false para siempre aunque el tÃºnel siguiera
        // vivo (overlay "Conectando WARP" permanente). Exige 3 sondeos
        // fallidos seguidos (~30s) para dar el tÃºnel por caÃ­do.
        boolean declaredDead = false;
        if (probe) {
            if (connected && !processAlive) {
                synchronized (PROCESS_LOCK) {
                    if (statusGen == connectionGeneration) {
                        connected = false;
                        statusMisses = 0;
                        declaredDead = true;
                    }
                }
            } else if (connected && !probeUp) {
                // ++ dentro del lock: el ++ suelto sobre un volatile pierde
                // incrementos con sondeos concurrentes (UI + waiters).
                synchronized (PROCESS_LOCK) {
                    if (statusGen == connectionGeneration && ++statusMisses >= 3) {
                        connected = false;
                        statusMisses = 0;
                        declaredDead = true;
                    }
                }
            } else if (probeUp) {
                // Reset bajo lock: el ++ de otro sondeo concurrente podía
                // perderse contra un volatile write suelto.
                synchronized (PROCESS_LOCK) {
                    if (statusGen == connectionGeneration) statusMisses = 0;
                }
            }
        }
        // Muerte declarada → reconciliar el plano proxy como el resto de
        // paths de caída (markDisconnected: strict→holdDeadProxy/fail-closed,
        // si no → clear). Sin esto quedaba el split-brain: props+override
        // wedged a puerto muerto mientras getHttpProxy() devolvía null →
        // consumidores Java (ExoPlayer/OkHttp) salían EN CLARO.
        // Con generación: un connect NUEVO completado entre el check y
        // aquí vería su plano proxy desmontado sobre un túnel sano.
        if (declaredDead) markDisconnected(statusGen);
        // El estado reportado es el creÃ­do (con histÃ©resis), no la sonda
        // instantÃ¡nea â€” evita parpadeo del overlay ante misses sueltos.
        boolean isConnected = connected && processAlive;
        JSObject result = new JSObject();
        result.put("connected", isConnected);
        result.put("connecting", connecting);
        result.put("socks", isConnected ? socksAddr() : "");
        result.put("http", isConnected ? httpProxyAddr() : "");
        result.put("error", lastError != null ? lastError : "");
        // Para el indicador UI: transporte activo (masque/masque-h2/wg),
        // si el guardiÃ¡n foreground estÃ¡ arriba y racha de muertes del
        // tÃºnel (0 = estable; crece mientras se decide la escalada).
        result.put("protocol", currentProtocol != null ? currentProtocol : "");
        result.put("guard", AetherGuardService.isRunning());
        result.put("tunnelFails", tunnelFailStreak);
        result.put("strict", strictKill);
        result.put("reconnects", sessionReconnects);
        result.put("uptimeMs", isConnected && connectedSince > 0
                ? System.currentTimeMillis() - connectedSince : 0);
        // UbicaciÃ³n de salida: modo pedido (auto/random/ISO) + exit real
        // observado por el trace (ip paÃ­s y colo) cuando ya se midiÃ³.
        result.put("exitLoc", warpExitLoc());
        result.put("exitIp", sessionExitIp);
        result.put("exitCountry", sessionExitCountry);
        result.put("exitColo", sessionExitColo);
        call.resolve(result);
        } catch (Throwable t) {
            // Contención: una excepción suelta (SecurityException de
            // System.setProperty, linkage de AetherGuardService…) dejaba
            // el PluginCall colgado sin resolver/rechazar para siempre.
            try { call.reject("getStatus error: " + t.getMessage()); }
            catch (Exception ignored) {}
        }
    }

    /**
     * Devuelve el proxy HTTP CONNECT local ("127.0.0.1:1820") o null si WARP
     * no estÃ¡ conectado. A pesar del nombre legacy {@code getSocksProxy}, los
     * consumidores (ExoPlayer DataSource, OkHttp) lo usan como Proxy.Type.HTTP.
     */
    public static String getHttpProxy() {
        // keepProxy retiene el proxy muerto a propósito (fail-closed) — los
        // consumidores Java (ExoPlayer DataSource, OkHttp) también deben
        // fallar, no salir en claro: con `connected` solo salían directos
        // justo en la ventana en que el kill-switch prometía bloquear.
        return (connected || proxyHeld) ? httpProxyAddr() : null;
    }

    /** La direcciÃ³n del proxy efectivo (local o remoto) aunque el estado
     * estÃ© marcado caÃ­do â€” para URLs que DEBEN salir por WARP. */
    public static String getHttpProxyAddr() {
        return httpProxyAddr();
    }

    /**
     * Proxy HTTP del VPS (forward SSH 127.0.0.1:2820) para trÃ¡fico debrid.
     * Null sin sesiÃ³n SSH viva â€” el caller cae al proxy WARP normal, nunca
     * a la red fÃ­sica (un enlace desbloqueado IP-bound a la salida del VPS
     * puede fallar por WARP, pero jamÃ¡s sale en claro).
     */
    public static boolean isLocalProxyUp() {
        // Un TCP connect a loopback de 400ms puede fallar aunque el proxy
        // siga vivo si aether tiene la cola de accept saturada (tÃºnel
        // reconectando con CONNECTs pendientes). Un reintento corto separa
        // "muerto de verdad" (connection refused, instantÃ¡neo) de un
        // momento de saturaciÃ³n â€” antes un solo timeout marcaba todo el
        // estado WARP caÃ­do hasta reabrir la app.
        for (int attempt = 0; attempt < 2; attempt++) {
            try (java.net.Socket s = new java.net.Socket()) {
                s.connect(new java.net.InetSocketAddress(proxyHost(), HTTP_PROXY_PORT),
                        proxyHost().equals("127.0.0.1") ? 400 : 1500);
                // Puerto arriba no basta: tÃºnel zombi (acepta CONNECT que
                // nunca salen). El handshake SOCKS e2e es la prueba real â€”
                // un stream enrutado a un tÃºnel muerto colgaba ~15s.
                return isTunnelAlive();
            } catch (Exception e) {
                if (attempt == 0) {
                    try { Thread.sleep(200); } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Sonda end-to-end del data-plane: handshake SOCKS5 REAL a travÃ©s de
     * aether hacia cloudflare.com:443 (DNS remoto en el extremo WARP â€” sin
     * fuga DNS local). Los puertos locales de un aether zombi siguen
     * aceptando conexiones con el tÃºnel muerto; solo una conexiÃ³n que
     * atraviesa el tÃºnel prueba que sigue vivo. Es el port del
     * isAetherTunnelAlive() de electron/main.cjs â€” hasta ahora Android
     * solo miraba puertos y un tÃºnel colgado se reportaba "connected".
     */
    public static boolean isTunnelAlive() {
        return isTunnelAlive(proxyHost(), SOCKS_PORT);
    }

    /** Variante por host/puerto: sonda tambiÃ©n los forwards SSH del VPS
     *  (127.0.0.1:2819) sin tocar el plano del trÃ¡fico general. */
    public static boolean isTunnelAlive(String proxyAddr, int proxyPort) {
        java.net.Socket s = null;
        javax.net.ssl.SSLSocket tls = null;
        try {
            // Deadline ACUMULATIVO: setSoTimeout es por-read — un proxy
            // zombi que gotee 1 byte cada ~1.8s podía retener la sonda
            // minutos (skip loop = hasta 258 reads × timeout) y con el
            // single-flight TODAS las rondas de status quedaban ciegas.
            long deadline = android.os.SystemClock.elapsedRealtime() + 12_000L;
            s = new java.net.Socket();
            s.connect(new java.net.InetSocketAddress(proxyAddr, proxyPort), 1200);
            s.setSoTimeout(1800);
            java.io.OutputStream out = s.getOutputStream();
            java.io.InputStream in = s.getInputStream();
            // SOCKS5 greeting: versiÃ³n 5, 1 mÃ©todo, sin auth.
            out.write(new byte[] { 0x05, 0x01, 0x00 });
            out.flush();
            if (in.read() != 0x05 || in.read() != 0x00) return false;
            // CONNECT cloudflare.com:443 â€” ATYP dominio (0x03).
            byte[] host = "cloudflare.com".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
            java.io.ByteArrayOutputStream req = new java.io.ByteArrayOutputStream();
            req.write(new byte[] { 0x05, 0x01, 0x00, 0x03, (byte) host.length });
            req.write(host);
            req.write(new byte[] { 0x01, (byte) 0xBB });
            out.write(req.toByteArray());
            out.flush();
            // Respuesta: VER REP RSV ATYP BND.ADDR BND.PORT â€” REP 0x00 = Ã©xito.
            if (in.read() != 0x05) return false;
            int rep = in.read();
            if (in.read() < 0) return false; // RSV
            int atyp = in.read();
            int skip = atyp == 0x01 ? 4
                    : atyp == 0x03 ? (in.read() & 0xff)
                    : atyp == 0x04 ? 16 : -1;
            if (skip < 0) return false;
            for (int i = 0; i < skip + 2; i++) {
                if (android.os.SystemClock.elapsedRealtime() > deadline
                        || in.read() < 0) return false;
            }
            if (rep != 0x00) return false;
            if (android.os.SystemClock.elapsedRealtime() > deadline) return false;

            // A successful SOCKS CONNECT alone can be returned before the
            // upstream tunnel is actually passing data. Complete TLS and read
            // the HTTP status line so zombie listeners do not report healthy.
            tls = (javax.net.ssl.SSLSocket)
                    ((javax.net.ssl.SSLSocketFactory) javax.net.ssl.SSLSocketFactory.getDefault())
                            .createSocket(s, "cloudflare.com", 443, true);
            tls.setSoTimeout(3500);
            javax.net.ssl.SSLParameters sslParams = tls.getSSLParameters();
            sslParams.setEndpointIdentificationAlgorithm("HTTPS");
            tls.setSSLParameters(sslParams);
            tls.startHandshake();
            tls.getOutputStream().write(
                    ("GET /cdn-cgi/trace HTTP/1.1\r\n"
                    + "Host: cloudflare.com\r\n"
                    + "Connection: close\r\n\r\n")
                    .getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            String status = new java.io.BufferedReader(new java.io.InputStreamReader(
                    tls.getInputStream(), java.nio.charset.StandardCharsets.US_ASCII)).readLine();
            if (status == null || !TUNNEL_STATUS_OK.matcher(status).matches()) {
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            try { if (tls != null) tls.close(); } catch (Exception ignored) {}
            try { if (s != null) s.close(); } catch (Exception ignored) {}
        }
    }

    /** Activa/desactiva el kill-switch estricto (fail-closed total). */
    @PluginMethod
    public void setStrictMode(PluginCall call) {
        strictKill = call.getBoolean("enabled", false);
        try {
            getContext().getSharedPreferences(PREFS_WARP, 0).edit()
                    .putBoolean("strictKill", strictKill).apply();
        } catch (Exception ignored) {}
        Log.i(TAG, "strict kill-switch: " + strictKill);
        // Reconciliar: al DESactivar con un proxy muerto retenido hay que
        // liberarlo — si no, el usuario pedía explícitamente abrir la red y
        // se quedaba bloqueado hasta el próximo connect/disconnect.
        // La lectura va bajo lock: un holdDeadProxy() concurrente podía
        // escribir proxyHeld=true después de nuestro check → el clear no
        // corría NUNCA y la red quedaba wedged con strict=false.
        boolean needsClear;
        synchronized (PROCESS_LOCK) {
            needsClear = !strictKill && !connected && !connecting && proxyHeld;
        }
        if (needsClear) clearAppProxy();
        call.resolve(new JSObject().put("enabled", strictKill));
    }

    /**
     * Host del proxy remoto/VPS a usar en vez del aether local
     * ("" = modo local). Se aplica en el prÃ³ximo connect() â€” el caller debe
     * reconectar si hay tÃºnel vivo.
     */
    public static void markDisconnected() { markDisconnected(-1L); }

    // Variante con generación: un caller que capturó la generación antes de
    // sondear/esperar (getStatusSync, worker de protocol-switch, sweep) no
    // debe reconciliar contra una sesión NUEVA — un connect completado en
    // el hueco vería su plano proxy desmontado sobre un túnel sano
    // (fail-open real). gen<0 = sin guardia (ExoPlayer flaps, task-removed).
    private static void markDisconnected(long gen) {
        synchronized (PROCESS_LOCK) {
            if (gen >= 0 && gen != connectionGeneration) return;
            connected = false;
            statusMisses = 0;
            currentProtocol = null;
            if (connecting) {
                // Un connect en vuelo es dueño del estado del proxy: limpiar
                // props/override ahora pisa la sesión que está levantando
                // (su propio camino de fallo ya reconcilia el plano proxy).
                // El flag connected ya quedó abajo — eso sí es información
                // válida para el caller (sonda de ExoPlayer).
                return;
            }
        }
        if (strictKill) {
            // Fail-closed: el proxy sigue apuntando al puerto muerto â€” las
            // peticiones FALLAN en vez de salir por la IP real hasta que
            // el tÃºnel reconecte.
            holdDeadProxy();
            Log.i(TAG, "markDisconnected: kill-switch estricto â€” proxy muerto conservado");
            return;
        }
        // CRÃTICO: tambiÃ©n limpiar el proxy del sistema. Si solo se cambia el
        // flag, http.proxyHost sigue apuntando al listener muerto y TODA la
        // red "directa" (DefaultHttpDataSource del stream, CapacitorHttp) va
        // igualmente al puerto muerto â€” bytes truncados que se manifestaban
        // como errores de decoder (FfmpegAudioRenderer audio/ac3). El
        // fail-closed de JS no se rompe: waitForWarp ya gatea las peticiones.
        // Bajo lock: las 6 props son una unidad — un clear intercalado con
        // el apply de otro path (setStrictMode reconcile, holdDeadProxy)
        // dejaba estado rasgado (http sí + https no = half fail-open).
        synchronized (PROCESS_LOCK) {
            setProxyHeld(false);
            System.clearProperty("http.proxyHost");
            System.clearProperty("http.proxyPort");
            System.clearProperty("https.proxyHost");
            System.clearProperty("https.proxyPort");
            System.clearProperty("http.nonProxyHosts");
            System.clearProperty("https.nonProxyHosts");
        }
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            // Re-check al ejecutar: un holdDeadProxy racing (strict-off/on
            // o disconnect(keepProxy)) dejaba este clear aterrizar después
            // del dead-override → fail-open bajo retención.
            synchronized (PROCESS_LOCK) {
                if (proxyHeld) return;
            }
            try {
                if (androidx.webkit.WebViewFeature.isFeatureSupported(
                        androidx.webkit.WebViewFeature.PROXY_OVERRIDE)) {
                    ProxyController.getInstance().clearProxyOverride(DIRECT_EXECUTOR, () -> {});
                }
            // Sin log: si el provider no está listo el override persistido
            // quedaba a puerto muerto silenciosamente (app wedged).
            } catch (Exception e) {
                Log.w(TAG, "clearProxyOverride failed (provider not ready?): " + e.getMessage());
            }
            // Mismo desmontaje que clearAppProxy: sin retirar el handler, el
            // script siguió deshabilitando WebRTC en toda navegación futura
            // aunque WARP estuviera apagado.
            try {
                if (antiLeakScriptHandler != null) {
                    antiLeakScriptHandler.remove();
                    antiLeakScriptHandler = null;
                }
                antiLeakScriptInstalled = false;
                antiLeakWebView = null;
            } catch (Exception ignored) {}
        });
    }

    /** @deprecated usar {@link #getHttpProxy()} â€” nunca devolviÃ³ el puerto SOCKS. */
    @Deprecated
    public static String getSocksProxy() {
        return getHttpProxy();
    }

    /**
     * Routes ALL app traffic through the WARP HTTP proxy.
     * This changes the app's external IP for both:
     * - HttpURLConnection (CapacitorHttp API calls, EPG, etc.)
     * - WebView (fetch, XHR, images loaded via <img> tags)
     * ExoPlayer streams already use the proxy separately.
     */
    // Props de proxy para HttpURLConnection (CapacitorHttp, EPG, etc.).
    // Compartido por setAppProxy, load() y holdDeadProxy (rearme
    // fail-closed). Las 6 escrituras van bajo PROCESS_LOCK: son una unidad
    // — un clear intercalado de otro path dejaba estado rasgado (http
    // proxied + https directo = half fail-open). PROCESS_LOCK es reentrante
    // (setAppProxy ya lo sostiene al llamar).
    private static void applySystemProxyProps() {
        synchronized (PROCESS_LOCK) {
            System.setProperty("http.proxyHost", proxyHost());
            System.setProperty("http.proxyPort", String.valueOf(HTTP_PROXY_PORT));
            System.setProperty("https.proxyHost", proxyHost());
            System.setProperty("https.proxyPort", String.valueOf(HTTP_PROXY_PORT));
            // Don't proxy localhost/127.0.0.1 (app assets, Capacitor bridge)
            // ni la LAN privada: el escaneo/envio a otros OctoStream
            // (192.168.x.x, 10.x.x.x, 172.16-31.x.x, link-local 169.254.x.x)
            // debe ir directo o daria timeout. [::1]/fe80::* = loopback y
            // link-local IPv6 (sync LAN), también directos.
            String directHosts = "localhost|127.0.0.1|*.local|::1|[::1]|fe80::*"
                    + "|192.168.*|10.*|169.254.*"
                    + "|172.16.*|172.17.*|172.18.*|172.19.*|172.20.*|172.21.*|172.22.*|172.23.*"
                    + "|172.24.*|172.25.*|172.26.*|172.27.*|172.28.*|172.29.*|172.30.*|172.31.*";
            System.setProperty("http.nonProxyHosts", directHosts);
            System.setProperty("https.nonProxyHosts", directHosts);
        }
    }

    // Mismo ProxyConfig para setAppProxy y el rearme fail-closed de load().
    private static ProxyConfig buildProxyConfig() {
        return new ProxyConfig.Builder()
            .addProxyRule(proxyAddrHost() + ":" + HTTP_PROXY_PORT)
            .addBypassRule("localhost")
            .addBypassRule("127.0.0.1")
            .addBypassRule("*.local")
            // IPv6 loopback: directo (al proxy muerto = timeout, por WARP
            // = sin salida). OJO: ProxyConfig NO admite wildcards IPv6 —
            // "fe80::*" lanzaba "Invalid bypass rule" y tumbaba TODO el
            // setProxyOverride → WARP no conectaba. Link-local queda
            // cubierto por http.nonProxyHosts (system props).
            .addBypassRule("::1")
            .addBypassRule("[::1]")
            // LAN privada: SyncServer/descubrimiento OctoStream va directo
            .addBypassRule("192.168.*")
            .addBypassRule("10.*")
            .addBypassRule("169.254.*")
            .addBypassRule("172.16.*")
            .addBypassRule("172.17.*")
            .addBypassRule("172.18.*")
            .addBypassRule("172.19.*")
            .addBypassRule("172.20.*")
            .addBypassRule("172.21.*")
            .addBypassRule("172.22.*")
            .addBypassRule("172.23.*")
            .addBypassRule("172.24.*")
            .addBypassRule("172.25.*")
            .addBypassRule("172.26.*")
            .addBypassRule("172.27.*")
            .addBypassRule("172.28.*")
            .addBypassRule("172.29.*")
            .addBypassRule("172.30.*")
            .addBypassRule("172.31.*")
            .build();
    }

    private void setAppProxy(Runnable onReady, long generation) {
        // Check + escritura de props ATÓMICOS en el mismo lock: un
        // disconnect() que corría tras el check y antes de las escrituras
        // dejaba el proxy muerto reinstalado sobre la sesión cerrada (red
        // wedged), y con disconnect(keepProxy) el proxyHeld=false pisaba
        // el fail-closed que disconnect acababa de fijar.
        synchronized (PROCESS_LOCK) {
            if (generation != connectionGeneration) {
                if (onReady != null) onReady.run();
                return;
            }
            setProxyHeld(false);
            webViewProxyFailed = false;
            // 1. System properties for HttpURLConnection (CapacitorHttp)
            // These affect all HTTP/HTTPS requests via HttpURLConnection
            applySystemProxyProps();
        }
        Log.i(TAG, "System proxy set: " + httpProxyAddr());

        // 2. WebView proxy via ProxyController (API 29+)
        // This routes fetch/XHR/img requests through the WARP HTTP proxy
        // Must run on a thread with a Looper (main thread)
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            // Guard de generación DENTRO del runnable: un post de connect
            // que aterriza tras el clearProxyOverride de disconnect() dejaba
            // el override aplicado al final — WebView proxyando hacia un
            // puerto muerto (o al siguiente proceso que bindeara :1820).
            synchronized (PROCESS_LOCK) {
                if (generation != connectionGeneration) {
                    if (onReady != null) onReady.run();
                    return;
                }
            }
            // 3. Anti-leak ANTES del override: el callback de
            // setProxyOverride (DIRECT_EXECUTOR) puede resolver "connected"
            // en cuanto el provider aplique — una navegación en ese hueco
            // filtraba STUN porque el script document-start aún no estaba.
            try {
                android.webkit.WebView webView = getBridge().getWebView();
                if (webView != null) installAntiLeak(webView);
            } catch (Exception e) {
                Log.e(TAG, "Failed to disable WebRTC: " + e.getMessage());
            }
            // Exactly-once + watchdog: si setProxyOverride no llama su
            // callback ni lanza (quirk del provider de algunos WebView), el
            // PluginCall quedaba colgado PARA SIEMPRE y `connecting` clavado
            // hasta el sweep de 420s. 15s bastan para el callback real.
            final java.util.concurrent.atomic.AtomicBoolean readyFired =
                    new java.util.concurrent.atomic.AtomicBoolean(false);
            final Runnable fireReady = () -> {
                if (readyFired.compareAndSet(false, true) && onReady != null) onReady.run();
            };
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                if (readyFired.compareAndSet(false, true)) {
                    // Gen-check: un watchdog stale de un connect superseded
                    // escribía webViewProxyFailed sobre la generación NUEVA
                    // → su onReady veía el flag y rechazaba un connect sano
                    // (y luego clearAppProxy = override limpiado con aether
                    // vivo = fail-open).
                    synchronized (PROCESS_LOCK) {
                        if (generation != connectionGeneration) {
                            if (onReady != null) onReady.run(); // su gen-check rechaza
                            return;
                        }
                        webViewProxyFailed = true;
                    }
                    Log.e(TAG, "setProxyOverride callback never arrived — treating as failed");
                    new Thread(() -> stopAether(generation), "aether-stop").start();
                    if (onReady != null) onReady.run();
                }
            }, 15_000L);
            try {
                if (androidx.webkit.WebViewFeature.isFeatureSupported(
                        androidx.webkit.WebViewFeature.PROXY_OVERRIDE)) {
                    ProxyConfig proxyConfig = buildProxyConfig();
                    ProxyController.getInstance().setProxyOverride(proxyConfig, DIRECT_EXECUTOR, () -> {
                        Log.i(TAG, "WebView proxy set: " + httpProxyAddr());
                        // onReady SOLO cuando el override ya está aplicado —
                        // resolver antes dejaba un hueco en que JS creía WARP
                        // arriba y el WebView seguía sin proxy.
                        fireReady.run();
                    });
                } else {
                    lastError = "WebView proxy override is not supported on this device";
                    Log.e(TAG, lastError);
                    webViewProxyFailed = true;
                    // waitFor(5s) en main thread = ANR — teardown en background.
                    // Con la generación propia: stopAether(-1) mataría el
                    // proceso de un connect posterior que sí tuvo éxito.
                    new Thread(() -> stopAether(generation), "aether-stop").start();
                    fireReady.run();
                }
            } catch (Exception e) {
                lastError = "Failed to set WebView proxy: " + e.getMessage();
                Log.e(TAG, lastError);
                webViewProxyFailed = true;
                new Thread(() -> stopAether(generation), "aether-stop").start();
                fireReady.run();
            }
            // onReady NO va aquí: en la rama soportada corre dentro del
            // callback de setProxyOverride (override ya aplicado); en las
            // ramas de fallo corre tras marcar webViewProxyFailed.
        });
    }

    /**
     * Script anti-leak compartido: neutraliza RTCPeerConnection y getUserMedia
     * para que ningÃºn documento (incluidos embeds de terceros) pueda revelar
     * la IP real vÃ­a STUN/TURN mientras WARP estÃ¡ activo.
     * Expuesto como static para que otros plugins (ExoPlayer: embed/relay
     * WebViews) apliquen la misma protecciÃ³n a sus WebViews auxiliares.
     */
    public static final String ANTI_LEAK_SCRIPT =
        "try {" +
        "  if (window.RTCPeerConnection) { window.RTCPeerConnection = undefined; }" +
        "  if (window.webkitRTCPeerConnection) { window.webkitRTCPeerConnection = undefined; }" +
        "  if (window.mozRTCPeerConnection) { window.mozRTCPeerConnection = undefined; }" +
        "  if (window.RTCDataChannel) { window.RTCDataChannel = undefined; }" +
        "  if (window.RTCIceCandidate) { window.RTCIceCandidate = undefined; }" +
        "  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {" +
        "    navigator.mediaDevices.getUserMedia = function() { return Promise.reject(new Error('WebRTC disabled')); };" +
        "  }" +
        "} catch(e) {}";

    /**
     * Aplica el blindaje anti-leak a un WebView cualquiera.
     * {@code documentStart}=true lo inyecta tambiÃ©n al inicio de cada documento
     * (persiste entre navegaciones); debe llamarse una sola vez por WebView.
     */
    public static void applyAntiLeak(android.webkit.WebView webView, boolean documentStart) {
        if (webView == null) return;
        webView.evaluateJavascript(ANTI_LEAK_SCRIPT, null);
        if (documentStart && androidx.webkit.WebViewFeature.isFeatureSupported(
                androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) {
            androidx.webkit.WebViewCompat.addDocumentStartJavaScript(
                webView,
                ANTI_LEAK_SCRIPT,
                java.util.Collections.singleton("*"));
        }
    }

    /**
     * Anti-leak WebRTC sobre el WebView del bridge. Reinstala el handler
     * document-start si el flag está apagado O si el WebView cambió
     * (recreación del bridge — el handler viejo murió con la instancia).
     * Llamar SIEMPRE en el hilo principal.
     */
    private void installAntiLeak(android.webkit.WebView webView) {
        webView.evaluateJavascript(ANTI_LEAK_SCRIPT, null);
        // El handler va ligado al WebView donde se instaló: tras una
        // recreación del bridge el flag seguía true y el WebView nuevo
        // quedaba SIN el script document-start (WebRTC/STUN leak en
        // navegaciones futuras).
        if ((!antiLeakScriptInstalled || antiLeakWebView == null
                || antiLeakWebView.get() != webView)
                && androidx.webkit.WebViewFeature.isFeatureSupported(
                    androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try { if (antiLeakScriptHandler != null) antiLeakScriptHandler.remove(); }
            catch (Exception ignored) {}
            antiLeakScriptHandler = androidx.webkit.WebViewCompat.addDocumentStartJavaScript(
                webView, ANTI_LEAK_SCRIPT, java.util.Collections.singleton("*"));
        }
        antiLeakScriptInstalled = true;
        antiLeakWebView = new java.lang.ref.WeakReference<>(webView);
        Log.i(TAG, "WebRTC disabled in WebView (anti-leak)");
    }

    /**
     * Removes the app-wide proxy routing.
     */
    private void clearAppProxy() {
        // 1. Clear system properties — bajo lock: las 6 props son una
        // unidad atómica frente a applySystemProxyProps de otros paths.
        synchronized (PROCESS_LOCK) {
            setProxyHeld(false);
            System.clearProperty("http.proxyHost");
            System.clearProperty("http.proxyPort");
            System.clearProperty("https.proxyHost");
            System.clearProperty("https.proxyPort");
            System.clearProperty("http.nonProxyHosts");
            System.clearProperty("https.nonProxyHosts");
        }
        Log.i(TAG, "System proxy cleared");

        // 2. Clear WebView proxy (must run on main thread)
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            // Re-check al ejecutar: un holdDeadProxy posteado después de un
            // strict-off racing dejaba el clear aterrizar DESPUÉS del
            // dead-override → WebView sin proxy con props a puerto muerto.
            synchronized (PROCESS_LOCK) {
                if (proxyHeld) return;
            }
            try {
                if (androidx.webkit.WebViewFeature.isFeatureSupported(
                        androidx.webkit.WebViewFeature.PROXY_OVERRIDE)) {
                    ProxyController.getInstance().clearProxyOverride(DIRECT_EXECUTOR, () -> {
                        Log.i(TAG, "WebView proxy cleared");
                    });
                }
            } catch (Exception e) {
                Log.e(TAG, "Failed to clear WebView proxy: " + e.getMessage());
            }

            // 3. Quitar el script anti-leak inyectado al inicio de cada
            // documento â€” si no se retira, el ScriptHandler sigue deshabilitando
            // WebRTC en TODAS las navegaciones futuras aunque WARP estÃ© apagado
            // (rompÃ­a embeds con WebRTC hasta reiniciar la app).
            try {
                if (antiLeakScriptHandler != null) {
                    antiLeakScriptHandler.remove();
                    antiLeakScriptHandler = null;
                }
                antiLeakScriptInstalled = false;
                antiLeakWebView = null;
            } catch (Exception e) {
                Log.e(TAG, "Failed to remove anti-leak script: " + e.getMessage());
            }
        });
    }

    /**
     * Starts the Aether binary as a background process.
     * The binary is bundled as libaether.so in jniLibs.
     */
    // Peers MASQUE rotativos en rangos de red distintos: los bloqueos de
    // operador (LaLiga) caen sobre rangos concretos de Cloudflare y rara vez
    // sobre todos a la vez — si el peer principal está en un rango bloqueado,
    // rotar a otro rango conecta en segundos sin pagar el scan completo de
    // mim/gool (que queda como red de seguridad en la cadena de protocolos).
    private static final String[] MASQUE_PEERS = {
            "162.159.198.1:443",   // histórico de la app
            "188.114.97.1:443",    // rango 188.114.x — suele sobrevivir cuando 162.159.x cae
            "162.159.193.1:443",   // otra /24 distinta dentro de 162.159
    };
    private volatile String masquePeerOverride = null;

    private String masquePeer() {
        String p = masquePeerOverride;
        return p != null ? p : MASQUE_PEERS[0];
    }

    private Process startAether(String protocol, long generation, long deadlineElapsed) throws Exception {
        synchronized (PROCESS_LOCK) {
            if (!connecting || generation != connectionGeneration) {
                throw new InterruptedException("connect cancelled");
            }
        }
        // Orphan cleanup: a previous libaether process can outlive the app
        // (Android doesn't always reap children on process death) and keep
        // ports 1819/1820 bound â€” every subsequent connect() would then time
        // out forever. killall works without root for same-uid processes.
        // `psiphonProcess == null` también: un psiphon registrado y VIVO
        // sosteniendo los puertos era volado por el killall de libpsiphon
        // aunque perteneciera a la sesión actual.
        if (aetherProcess == null && psiphonProcess == null && isSocksProxyUp()) {
            Log.w(TAG, "Stale Aether holding proxy ports â€” killing orphan");
            try {
                new ProcessBuilder("killall", "-9", "libaether.so").start()
                    .waitFor(3, java.util.concurrent.TimeUnit.SECONDS);
                // Un psiphon huerfano tambien retiene los mismos puertos.
                new ProcessBuilder("killall", "-9", "libpsiphon.so").start()
                    .waitFor(3, java.util.concurrent.TimeUnit.SECONDS);
            } catch (Exception e) {
                Log.w(TAG, "killall libaether failed: " + e.getMessage());
            }
            for (int i = 0; i < 20 && isSocksProxyUp(); i++) {
                try { Thread.sleep(150); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
        }

        // Find the aether binary in nativeLibraryDir
        String nativeLibDir = getContext().getApplicationInfo().nativeLibraryDir;
        File executable = new File(nativeLibDir, "libaether.so");
        if (!executable.isFile()) {
            throw new IllegalStateException("Aether binary not found: " + executable.getAbsolutePath());
        }

        Log.i(TAG, "Starting Aether: " + executable.getAbsolutePath());

        ProcessBuilder builder = new ProcessBuilder(executable.getAbsolutePath());
        builder.directory(getContext().getFilesDir());
        builder.redirectErrorStream(true);

        // Environment variables for Aether - optimized for battery
        Map<String, String> env = builder.environment();
        // "masque-h2" = MASQUE sobre HTTP/2 (TCP 443): parece HTTPS normal y
        // sobrevive a redes que bloquean o ahogan UDP/QUIC. El protocolo que
        // recibe el binario sigue siendo "masque".
        boolean isH2 = "masque-h2".equals(protocol);
        boolean isMasque = isH2 || "masque".equals(protocol);
        // Doble salto (IP del primer paÃ­s del usuario enmascarada detrÃ¡s de
        // otra salida Cloudflare): gool = WireGuard-en-WARP, mim =
        // MASQUE-en-MASQUE. El binario los resuelve como protocolos propios.
        boolean isExitChain = "gool".equals(protocol) || "mim".equals(protocol);
        env.put("AETHER_PROTOCOL", isH2 ? "masque" : protocol);
        if (isExitChain) {
            String spec = exitSpec();
            // Con paÃ­s fijado, aether valida el exit contra cdn-cgi/trace y
            // rechaza/reintenta salidas que no coincidan (DE, DE,NL, !ES).
            if (!spec.isEmpty()) env.put("AETHER_EXIT_LOC", spec);
            // Exit pegajoso: reutilizar el edge interior que funcionÃ³ la
            // Ãºltima vez â†’ mismo colo/pool de salida entre sesiones.
            String inner = wiwInner();
            if (!inner.isEmpty()) env.put("AETHER_WIW_INNER_PEER", inner);
        }
        // ironclad: full tunnel + real HTTP request per candidate (most secure scan)
        env.put("AETHER_SCAN", "ironclad");
        env.put("AETHER_IP", "v4");
        // aggressive: pads/reshapes handshake to defeat fingerprinting
        env.put("AETHER_NOIZE", "aggressive");
        // Reduce log level to warn (less CPU on log processing)
        env.put("AETHER_LOG_LEVEL", "warn");
        // Solo loopback: ningÃºn tÃºnel local se expone a la LAN.
        env.put("AETHER_SOCKS", SOCKS_ADDR);
        env.put("AETHER_CONFIG", new File(getContext().getFilesDir(), "aether.toml").getAbsolutePath());
        env.put("TMPDIR", getContext().getCacheDir().getAbsolutePath());
        // Quick reconnect to reuse last known good endpoint
        env.put("AETHER_QUICK_RECONNECT", "1");
        if (isH2) {
            // Transporte HTTP/2 sobre TCP con peer fijado (sin scan).
            env.put("AETHER_MASQUE_HTTP2", "1");
            env.put("AETHER_MASQUE_H2_PEER", masquePeer());
        } else if (isMasque) {
            // Endpoint MASQUE fijado para saltarse el scan de 120s â€” solo vale
            // para QUIC/443; en WG los endpoints son otros puertos (908â€¦).
            env.put("AETHER_PEER", masquePeer());
            // Enable QUIC v2 opener (helps on networks that block QUIC v1)
            env.put("AETHER_QUIC_V2", "1");
        }
        // Also start HTTP CONNECT proxy (better for OkHttp - does remote DNS)
        env.put("AETHER_HTTP_PROXY", HTTP_PROXY_ADDR);
        // Route sniff: read SNI from first bytes for smarter routing
        env.put("AETHER_ROUTE_SNIFF", "1");

        final Process spawned = builder.start();
        Log.i(TAG, "Aether process started");

        // Registrar el proceso y comprobar cancelaciÃ³n ATÃ“MICAMENTE: si
        // disconnect() corre entre el builder.start() y la asignaciÃ³n, su
        // stopAether() ya leyÃ³ aetherProcess (viejo/nulo) y NADIE matarÃ­a al
        // proceso reciÃ©n creado â†’ aether huÃ©rfano con los puertos ocupados
        // y el tÃºnel vivo aunque la app crea que WARP estÃ¡ apagado.
        boolean staleSpawn;
        synchronized (PROCESS_LOCK) {
            staleSpawn = !connecting || generation != connectionGeneration;
            if (!staleSpawn) {
                aetherProcess = spawned;
                // Estado de sesión solo tras registro exitoso: escribirlo
                // antes de start() reportaba el protocolo INTENTADO (no el
                // real) en getStatus y borraba el streak de la sesión viva
                // cuando start() lanzaba. sessionExit* se limpia para TODOS
                // los protocolos — un masque tras un gool reportaba la
                // salida vieja del gool.
                currentProtocol = protocol;
                tunnelFailStreak = 0;
                sessionExitIp = "";
                sessionExitCountry = "";
                sessionExitColo = "";
            }
        }
        if (staleSpawn) {
            // Fuera del lock: destroy() es async — sin waitFor ni drainer el
            // hijo ignoraba SIGTERM con el pipe lleno y quedaba huérfano
            // reteniendo 1819/1820.
            spawned.destroy();
            try {
                if (!spawned.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)
                        && spawned.isAlive()) {
                    spawned.destroyForcibly();
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                spawned.destroyForcibly();
            }
            throw new InterruptedException("connect cancelled");
        }

        // Read logs in a background thread. OJO: capturar el proceso local,
        // no el campo â€” si un connect posterior lo reemplaza, este hilo debe
        // seguir drenando ESTE proceso; si nadie drena su stdout el pipe de
        // 64KB se llena y el hijo se congela escribiendo (zombie colgado).
        new Thread(() -> readAetherLogs(spawned), "aether-logs").start();

        // CÃ³digo de salida al morir: 137=SIGKILL (phantom killer de Android
        // mata los hijos que queman CPU con la app en segundo plano),
        // 143=SIGTERM (nuestro destroy), 0/otro = saliÃ³ solo. El phantom
        // kill es invisible en logcat si no â€” el proceso desaparece sin
        // log y sin tombstone.
        new Thread(() -> {
            try {
                int code = spawned.waitFor();
                Log.w(TAG, "Aether process exited, code=" + code);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
            }
        }, "aether-exit-watch").start();

        try {
        // Wait only within the remaining total WARP connection budget.
        int attempts = 0;
        int maxAttempts = isExitChain ? 360 : (isMasque ? 70 : 120); // protocol-specific cap
        while (!isSocksProxyUp() && attempts < maxAttempts
                && android.os.SystemClock.elapsedRealtime() < deadlineElapsed) {
            synchronized (PROCESS_LOCK) {
                if (!connecting || generation != connectionGeneration) {
                    throw new InterruptedException("connect cancelled");
                }
            }
            Process p = aetherProcess;
            if (p == null || !p.isAlive()) break;
            Thread.sleep(500);
            attempts++;
        }

        if (!isSocksProxyUp()) {
            if (android.os.SystemClock.elapsedRealtime() >= deadlineElapsed) {
                throw new java.net.SocketTimeoutException("WARP connection budget exceeded");
            }
            throw new RuntimeException("Aether proxy not responding (SOCKS " + socksAddr() + " or HTTP " + httpProxyAddr() + ") after " + (attempts * 0.5) + "s");
        }
        // Puerto arriba no basta: algunos arranques exponen los listeners
        // antes de que el data-plane responda. Esperar un handshake SOCKS
        // e2e evita marcar "connected" sobre un tÃºnel zombi.
        for (int i = 0; i < 30 && !isTunnelAlive()
                && android.os.SystemClock.elapsedRealtime() < deadlineElapsed; i++) {
            synchronized (PROCESS_LOCK) {
                if (!connecting || generation != connectionGeneration) {
                    throw new InterruptedException("connect cancelled");
                }
            }
            Process p = aetherProcess;
            if (p == null || !p.isAlive()) break;
            Thread.sleep(500);
        }
        if (!isTunnelAlive()) {
            if (android.os.SystemClock.elapsedRealtime() >= deadlineElapsed) {
                throw new java.net.SocketTimeoutException("WARP data-plane validation budget exceeded");
            }
            throw new RuntimeException("Aether tunnel not passing traffic through SOCKS " + socksAddr());
        }
        Log.i(TAG, "Aether proxies up: SOCKS " + socksAddr() + ", HTTP " + httpProxyAddr());
        return spawned;
        } catch (Exception e) {
            // Cualquier error post-registro (cancel por generación stale,
            // timeout, validación de data-plane) dejaba el proceso
            // REGISTRADO si el caller ya no es dueño: el catch del worker
            // con own=false salta stopAether y el proceso quedaba corriendo
            // indefinidamente (CPU/batería + puertos 1819/1820 retenidos).
            // Aquí sí tenemos la referencia `spawned`: desregistrar si
            // sigue siendo nuestro y matarlo. Un stopAether posterior es
            // idempotente (campos ya nulos).
            boolean ours;
            synchronized (PROCESS_LOCK) {
                ours = aetherProcess == spawned;
                if (ours) aetherProcess = null;
            }
            if (ours) {
                spawned.destroy();
                try {
                    if (!spawned.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
                            && spawned.isAlive()) {
                        spawned.destroyForcibly();
                    }
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    spawned.destroyForcibly();
                }
            }
            throw e;
        }
    }

    /**
     * Consulta la IP de salida A TRAVÃ‰S del propio SOCKS5 del tÃºnel y la
     * cachea para getStatus.
     */
    private void refreshExitInfo() {
        new Thread(() -> {
            java.net.HttpURLConnection c = null;
            try {
                java.net.Proxy p = new java.net.Proxy(java.net.Proxy.Type.SOCKS,
                        new java.net.InetSocketAddress("127.0.0.1", SOCKS_PORT));
                String traceUrl = "https://cloudflare.com/cdn-cgi/trace";
                c = (java.net.HttpURLConnection)
                        new java.net.URL(traceUrl).openConnection(p);
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                String body;
                try (java.io.InputStream in = c.getInputStream()) {
                    // Un solo read() puede devolver el body a medias (SOCKS
                    // + TLS + chunked sobre el túnel): loc=/colo= quedaban
                    // truncados y la exit info vacía o mal.
                    java.io.ByteArrayOutputStream bos =
                            new java.io.ByteArrayOutputStream(8192);
                    byte[] buf = new byte[8192];
                    for (int n; (n = in.read(buf)) > 0 && bos.size() < 64 * 1024;)
                        bos.write(buf, 0, n);
                    body = bos.toString("UTF-8");
                }
                {
                    for (String line : body.split("\n")) {
                        if (line.startsWith("ip=")) sessionExitIp = line.substring(3).trim();
                        else if (line.startsWith("loc=")) sessionExitCountry = line.substring(4).trim();
                        else if (line.startsWith("colo=")) sessionExitColo = line.substring(5).trim();
                    }
                }
                Log.i(TAG, "WARP exit: ip=" + sessionExitIp + " loc=" + sessionExitCountry
                        + " colo=" + sessionExitColo);
            } catch (Throwable t) {
                Log.w(TAG, "exit trace failed: " + t.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }, "aether-exit-trace").start();
    }

    /** Sube el guardiÃ¡n foreground â€” inmune a phantom-kill de aether. */
    /**
     * Plano fallback psiphon-tunnel-core: userspace SOCKS5+HTTP CONNECT en
     * los mismos puertos que aether (1819/1820), disenado para redes que
     * bloquean Cloudflare entero. Red publica de Psiphon con el canal
     * generico FFFF (el mismo que usa Aether para --handshake-via) y su
     * server_list firmada. El binario va parcheado en fuente:
     * DNSResolverAlternateServers = 8.8.8.8/1.1.1.1/9.9.9.9/8.8.4.4 porque
     * Android no tiene /etc/resolv.conf y el resolver Go sin CGO no lee
     * net.dns1 — sin el parche no resuelve nada (verificado en dispositivo).
     */
    private Process startPsiphon(long generation, long deadlineElapsed) throws Exception {
        synchronized (PROCESS_LOCK) {
            if (!connecting || generation != connectionGeneration) {
                throw new InterruptedException("connect cancelled");
            }
        }
        // Limpieza de huefanos: mismo patron que con libaether.
        try {
            new ProcessBuilder("killall", "-9", "libpsiphon.so").start()
                .waitFor(3, java.util.concurrent.TimeUnit.SECONDS);
        } catch (Exception e) {
            Log.w(TAG, "killall libpsiphon failed: " + e.getMessage());
        }

        String nativeLibDir = getContext().getApplicationInfo().nativeLibraryDir;
        File executable = new File(nativeLibDir, "libpsiphon.so");
        if (!executable.isFile()) {
            throw new IllegalStateException("psiphon binary not found: " + executable.getAbsolutePath());
        }

        // Config JSON — replica de la que genera Aether (aether/src/psiphon.rs),
        // con protocolos vigentes (los CDN/TAPDANCE/CONJURE ya no existen
        // upstream) y los puertos compartidos del plano de egress.
        File stateDir = new File(getContext().getFilesDir(), "psi-state");
        stateDir.mkdirs();
        String listUrl = "https://s3.amazonaws.com//psiphon/web/mjr4-p23r-puwl/server_list_compressed";
        String listUrlB64 = android.util.Base64.encodeToString(
                listUrl.getBytes(StandardCharsets.UTF_8), android.util.Base64.NO_WRAP);
        org.json.JSONObject cfg = new org.json.JSONObject();
        cfg.put("PropagationChannelId", "FFFFFFFFFFFFFFFF");
        cfg.put("SponsorId", "FFFFFFFFFFFFFFFF");
        cfg.put("ClientPlatform", "Android_octostream");
        cfg.put("ClientVersion", "1");
        cfg.put("RemoteServerListURLs", new org.json.JSONArray()
                .put(new org.json.JSONObject().put("URL", listUrlB64)));
        cfg.put("RemoteServerListSignaturePublicKey",
            "MIICIDANBgkqhkiG9w0BAQEFAAOCAg0AMIICCAKCAgEAt7Ls+/39r+T6zNW7GiVpJfzq/xvL9SBH"
            + "5rIFnk0RXYEYavax3WS6HOD35eTAqn8AniOwiH+DOkvgSKF2caqk/y1dfq47Pdymtwzp9ikpB1C5"
            + "OfAysXzBiwVJlCdajBKvBZDerV1cMvRzCKvKwRmvDmHgphQQ7WfXIGbRbmmk6opMBh3roE42Kcot"
            + "LFtqp0RRwLtcBRNtCdsrVsjiI1Lqz/lH+T61sGjSjQ3CHMuZYSQJZo/KrvzgQXpkaCTdbObxHqb6"
            + "+i1qaVOfEsvjoiyzTxJADvSytVtcTjijhPEV6XskJVHE1Zgl+7rATr/pDQkw6DPCNBS1+Y6fy7G"
            + "stZALQXwEDN/qhQI9kWkHijT8ns+i1vGg00Mk/6J75arLhqcodWsdeG/M/moWgqQAnlZAGVtJI1O"
            + "geF5fsPpXu4kctOfuZlGjVZXQNW34aOzm8r8S0eVZitPlbhcPiR4gT/aSMz/wd8lZlzZYsje/Jr8"
            + "u/YtlwjjreZrGRmG8KMOzukV3lLmMppXFMvl4bxv6YFEmIuTsOhbLTwFgh7KYNjodLj/LsqRVfwz"
            + "31PgWQFTEPICV7GCvgVlPRxnofqKSjgTWI4mxDhBpVcATvaoBl1L/6WLbFvBsoAUBItWwctO2xal"
            + "KxF5szhGm8lccoc5MZr8kfE0uxMgsxz4er68iCID+rsCAQM=");
        cfg.put("InproxyTunnelProtocolPreferProbability", 0.0);
        cfg.put("InproxyTunnelProtocolSelectionProbability", 0.0);
        cfg.put("LimitTunnelProtocols", new org.json.JSONArray()
                .put("SSH").put("OSSH").put("TLS-OSSH")
                .put("UNFRONTED-MEEK-OSSH").put("UNFRONTED-MEEK-HTTPS-OSSH")
                .put("UNFRONTED-MEEK-SESSION-TICKET-OSSH").put("QUIC-OSSH")
                .put("SHADOWSOCKS-OSSH").put("FRONTED-MEEK-OSSH")
                .put("FRONTED-MEEK-HTTP-OSSH").put("FRONTED-MEEK-QUIC-OSSH"));
        cfg.put("DataRootDirectory", stateDir.getAbsolutePath());
        cfg.put("LocalSocksProxyPort", SOCKS_PORT);
        cfg.put("LocalHttpProxyPort", HTTP_PROXY_PORT);
        cfg.put("EmitDiagnosticNotices", true);
        File cfgFile = new File(getContext().getFilesDir(), "psi-config.json");
        // Escritura atómica (tmp+rename) — la misma clase de corrupción que
        // psi-servers.txt: morir a mitad dejaba un JSON truncado y psiphon
        // fallaba al parsear -config en todos los arranques siguientes.
        File cfgTmp = new File(getContext().getFilesDir(), "psi-config.tmp");
        try (java.io.FileOutputStream fos = new java.io.FileOutputStream(cfgTmp)) {
            fos.write(cfg.toString().getBytes(StandardCharsets.UTF_8));
        }
        if (!cfgTmp.renameTo(cfgFile)) {
            try (java.io.FileInputStream in = new java.io.FileInputStream(cfgTmp);
                 java.io.FileOutputStream out = new java.io.FileOutputStream(cfgFile)) {
                byte[] b = new byte[8192]; int n;
                while ((n = in.read(b)) != -1) out.write(b, 0, n);
            }
            cfgTmp.delete();
        }

        // Server entries embebidas (extraidas de la server_list firmada de
        // la red publica): arranque en ~3s sin depender de la descarga
        // remota — que ademas en contexto de app llegaba corrupta
        // (base64 ilegal, resume download) y nunca validaba. La descarga
        // remota sigue corriendo en background y actualiza las entries.
        File serversFile = new File(getContext().getFilesDir(), "psi-servers.txt");
        try {
            // Copia ATÓMICA (tmp+rename) y solo si hace falta: escribir sobre
            // el fichero en uso dejaba una server_list truncada si el proceso
            // moría a mitad — psiphon arrancaba con la lista corrupta.
            long assetLen = -1;
            try (android.content.res.AssetFileDescriptor afd =
                    getContext().getAssets().openFd("psi-servers.txt")) {
                assetLen = afd.getLength();
            } catch (Exception ignored) {}
            if (serversFile.length() <= 0
                    || (assetLen > 0 && serversFile.length() != assetLen)) {
                File tmp = new File(getContext().getFilesDir(), "psi-servers.tmp");
                try (java.io.InputStream in = getContext().getAssets().open("psi-servers.txt");
                     java.io.FileOutputStream out = new java.io.FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                }
                if (!tmp.renameTo(serversFile)) {
                    try (java.io.InputStream in = new java.io.FileInputStream(tmp);
                         java.io.FileOutputStream out = new java.io.FileOutputStream(serversFile)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                    }
                    tmp.delete();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "psi-servers asset copy failed: " + e.getMessage());
        }

        Log.i(TAG, "Starting psiphon: " + executable.getAbsolutePath());
        ProcessBuilder builder = new ProcessBuilder(
                executable.getAbsolutePath(), "-config", cfgFile.getAbsolutePath(),
                "-serverList", serversFile.getAbsolutePath());
        builder.directory(getContext().getFilesDir());
        builder.redirectErrorStream(true);
        Map<String, String> env = builder.environment();
        env.put("TMPDIR", getContext().getCacheDir().getAbsolutePath());

        final Process spawned = builder.start();
        boolean staleSpawn;
        synchronized (PROCESS_LOCK) {
            staleSpawn = !connecting || generation != connectionGeneration;
            // psiphonTunnelUp dentro del lock junto al registro: un reset
            // suelto antes del staleSpawn-check podía apagar el flag de un
            // psiphon NUEVO que acababa de levantar túnel.
            if (!staleSpawn) {
                psiphonProcess = spawned;
                psiphonTunnelUp = false;
            }
        }
        if (staleSpawn) {
            spawned.destroy();
            try {
                if (!spawned.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)
                        && spawned.isAlive()) {
                    spawned.destroyForcibly();
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                spawned.destroyForcibly();
            }
            throw new InterruptedException("connect cancelled");
        }

        try {
        // Drenar logs + detectar el tunel: el listener local sube al
        // instante pero el data-plane solo vive tras "Tunnels count >= 1"
        // (iteracion de servidores: 30-120s la primera vez, menos con el
        // cache de psi-state ya poblado).
        new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(spawned.getInputStream()))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    // Los notices solo mutan el estado si `spawned` sigue
                    // siendo el proceso actual: un psiphon viejo muriendo en
                    // background emitía notices que flipaban el flag de la
                    // sesión nueva. Recheck + write bajo lock — la ventana
                    // entre el check suelto y la escritura flipaba el flag
                    // del proceso nuevo.
                    if (psiphonProcess != spawned) break;
                    if (line.contains("\"noticeType\":\"Tunnels\"")) {
                        // Regex, no substring: "count":0 con espacio u otro
                        // orden de claves no casaba y un notice count:0 se
                        // leía como túnel arriba.
                        boolean zero = PSI_ZERO_TUNNELS.matcher(line).find();
                        synchronized (PROCESS_LOCK) {
                            if (psiphonProcess != spawned) break;
                            if (!zero) {
                                if (!psiphonTunnelUp) Log.i(TAG, "psiphon tunnel established");
                                psiphonTunnelUp = true;
                            } else {
                                psiphonTunnelUp = false;
                            }
                        }
                    } else if (line.contains("\"noticeType\":\"Error\"")
                            || line.contains("\"noticeType\":\"Warning\"")) {
                        Log.d(TAG, "psiphon: " + line.substring(0, Math.min(900, line.length())));
                    }
                }
            } catch (Exception e) {
                Log.e(TAG, "psiphon log reader error: " + e.getMessage());
            }
        }, "psiphon-logs").start();

        new Thread(() -> {
            try {
                int code = spawned.waitFor();
                Log.w(TAG, "psiphon process exited, code=" + code);
                // Solo limpiar si sigue siendo nuestro proceso — un watch
                // tardío de un psiphon sustituido apagaba el flag del nuevo.
                if (psiphonProcess == spawned) psiphonTunnelUp = false;
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
            }
        }, "psiphon-exit-watch").start();

        // Presupuesto heredado del caller (el de la cadena o una cola
        // acotada de 90s) — antes siempre eran 150s frescos y un connect
        // lento podía durar el doble del presupuesto documentado.
        while (!psiphonTunnelUp && android.os.SystemClock.elapsedRealtime() < deadlineElapsed) {
            synchronized (PROCESS_LOCK) {
                if (!connecting || generation != connectionGeneration) {
                    throw new InterruptedException("connect cancelled");
                }
            }
            Process p = psiphonProcess;
            if (p == null || !p.isAlive()) break;
            Thread.sleep(500);
        }
        if (!psiphonTunnelUp) {
            throw new RuntimeException("psiphon tunnel not established within budget");
        }
        if (!isSocksProxyUp()) {
            throw new RuntimeException("psiphon proxy ports not listening");
        }
        synchronized (PROCESS_LOCK) {
            // psiphonActive=true suelto podía resucitar el flag sobre un
            // proceso ya muerto si disconnect() corría entre el tunnel-up y
            // esta asignación (stopAether lo limpiaba y aquí se volvía a
            // poner). Mismo check de generación que el resto de la función.
            if (!connecting || generation != connectionGeneration) {
                throw new InterruptedException("connect cancelled");
            }
            psiphonActive = true;
        }
        currentProtocol = "psiphon";
        tunnelFailStreak = 0;
        Log.i(TAG, "psiphon fallback plane ACTIVE on " + socksAddr() + " / " + httpProxyAddr());
        return spawned;
        } catch (Exception e) {
            // Igual que startAether: con generación stale el caller no
            // ejecuta stopAether y el proceso registrado quedaba huérfano.
            boolean ours;
            synchronized (PROCESS_LOCK) {
                ours = psiphonProcess == spawned;
                if (ours) {
                    psiphonProcess = null;
                    psiphonActive = false;
                    psiphonTunnelUp = false;
                }
            }
            if (ours) {
                spawned.destroy();
                try {
                    if (!spawned.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
                            && spawned.isAlive()) {
                        spawned.destroyForcibly();
                    }
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    spawned.destroyForcibly();
                }
            }
            throw e;
        }
    }

    private void startAetherGuard() {
        try {
            android.content.Context ctx = getContext();
            android.content.Intent i = new android.content.Intent(ctx, AetherGuardService.class);
            // Un start tras un requestStop consume la parada pendiente —
            // si no, el servicio recién pedido se auto-pararía al subir.
            AetherGuardService.clearStopRequest();
            if (android.os.Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception e) {
            // Sin el guardiÃ¡n aether funciona igual â€” solo vuelve a ser
            // vulnerable al phantom killer en segundo plano. No es fatal.
            Log.w(TAG, "aether guard no pudo arrancar: " + e.getMessage());
        }
    }

    private void stopAetherGuard() {
        try {
            android.content.Context ctx = getContext();
            // Si el servicio aún no llegó a startForeground (start→stop en
            // <5s, carrera pause/resume), stopService() dispara
            // ForegroundServiceDidNotStartInTimeException y mata el
            // proceso. En su lugar se marca requestStop y el servicio se
            // auto-para tras cumplir el startForeground obligatorio.
            if (AetherGuardService.isRunning()) {
                ctx.stopService(new android.content.Intent(ctx, AetherGuardService.class));
            } else {
                AetherGuardService.requestStop();
            }
        } catch (Exception ignored) {}
    }

    /** Mata al proceso aether desde fuera del plugin (AetherGuardService
     * onTaskRemoved: el usuario cerrÃ³ la app de recents). */
    public static void killAetherProcess() {
        Process p;
        Process psi;
        synchronized (PROCESS_LOCK) {
            p = aetherProcess;
            psi = psiphonProcess;
            aetherProcess = null;
            psiphonProcess = null;
            psiphonActive = false;
            psiphonTunnelUp = false;
            connectionGeneration++;
            connected = false;
            connecting = false;
            statusMisses = 0;
        }
        if (p != null) {
            p.destroy();
            try {
                if (!p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS) && p.isAlive()) {
                    p.destroyForcibly();
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                p.destroyForcibly();
            }
        }
        if (psi != null) {
            psi.destroy();
            try {
                if (!psi.waitFor(3, java.util.concurrent.TimeUnit.SECONDS) && psi.isAlive()) {
                    psi.destroyForcibly();
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                psi.destroyForcibly();
            }
        }
        // Matar el proceso sin reconciliar el plano proxy dejaba las props
        // del sistema y el override persistido del WebView apuntando a un
        // puerto muerto — relanzar la app daba "sin internet" con
        // getStatus reportando disconnected. markDisconnected aplica la
        // semántica correcta: clear si no strict, retener (proxyHeld) si sí.
        markDisconnected();
    }

    /** Stops the Aether binary. */
    private boolean stopAether(long expectedGeneration) {
        Process process;
        Process psiProcess;
        synchronized (PROCESS_LOCK) {
            if (expectedGeneration >= 0 && expectedGeneration != connectionGeneration) return false;
            process = aetherProcess;
            aetherProcess = null;
            psiProcess = psiphonProcess;
            psiphonProcess = null;
            psiphonActive = false;
            psiphonTunnelUp = false;
            connected = false;
        }
        if (psiProcess != null) {
            Log.i(TAG, "Stopping psiphon process");
            psiProcess.destroy();
        }
        if (process != null) {
            Log.i(TAG, "Stopping Aether process");
            process.destroy();
            try {
                if (!process.waitFor(5, java.util.concurrent.TimeUnit.SECONDS) && process.isAlive()) {
                    process.destroyForcibly();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                process.destroyForcibly();
            }
        }
        // Psiphon merece el mismo waitFor que aether: destroy() es async y en
        // una reconexión rápida el puerto seguía retenido (EADDRINUSE en el
        // nuevo proceso) mientras el listener viejo respiraba.
        if (psiProcess != null) {
            try {
                if (!psiProcess.waitFor(5, java.util.concurrent.TimeUnit.SECONDS) && psiProcess.isAlive()) {
                    psiProcess.destroyForcibly();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                psiProcess.destroyForcibly();
            }
        }
        return true;
    }

    /**
     * Reads Aether logs and logs them.
     * Only logs important lines (not every debug line) to save CPU/battery.
     */
    private void readAetherLogs(Process process) {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                // Only log important lines (errors, warnings, listening status)
                // Skip routine QUIC/MASQUE keepalive/debug lines to save CPU
                if (line.contains("listening") || line.contains("SOCKS") ||
                    line.contains("error") || line.contains("ERROR") ||
                    line.contains("warn") || line.contains("WARN") ||
                    line.contains("exposing")) {
                    Log.d(TAG, "Aether: " + line);
                    // Connection state is owned by connect()/disconnect(); log output
                    // must not resurrect a stopped session asynchronously.
                }
                // TÃºnel muerto a mitad de sesiÃ³n: los puertos del proxy
                // siguen aceptando aunque el data-plane estÃ© caÃ­do â€” es el
                // caso que corrompÃ­a los streams "directos" y el que nunca
                // disparaba la escalada de protocolo.
                if (line.contains("tunnel ended") || line.contains("tunnel failed")) {
                    onTunnelDied(process);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "Aether log reader error: " + e.getMessage());
        }
    }

    /**
     * Escalada de protocolo a mitad de sesiÃ³n: si el tÃºnel MASQUE se muere
     * repetidamente (racha de "tunnel ended/failed"), los proxies locales
     * quedan como listeners zombis â€” aceptan CONNECTs que nunca llegan al
     * upstream. El fallback masqueâ†’wg del arranque no cubre este caso, asÃ­
     * que aquÃ­ se reinicia aether con el siguiente protocolo de la cadena
     * (masque â†’ masque-h2 â†’ wg). En wg no hay mÃ¡s escalones â€” si Ã©l tambiÃ©n
     * tormenta se queda reintentando internamente, sin ping-pong.
     */
    private void onTunnelDied(Process process) {
        final long generation;
        final String next;
        synchronized (PROCESS_LOCK) {
            // Solo cuenta el proceso actual: logs de un proceso ya
            // sustituido o un connect() en vuelo no deben disparar nada.
            // NO exigir connected: la sonda de puertos marca
            // markDisconnected() en cuanto el tÃºnel se atraganta, y era
            // justo ese el caso que debe escalar â€” si la marca bloquea la
            // escalada, el estado queda "caÃ­do" con el tÃºnel zombi.
            if (aetherProcess != process || connecting) return;
            generation = connectionGeneration;
            // Bookkeeping del streak dentro del lock: el ++ suelto sobre
            // volatile perdía updates contra el reset del worker en finally.
            long now = System.currentTimeMillis();
            if (now - lastTunnelFailAt > 60000) tunnelFailStreak = 0;
            lastTunnelFailAt = now;
            tunnelFailStreak++;
            // ~5 muertes (~10s de tÃºnel invÃ¡lido) bastan para rendirse.
            if (tunnelFailStreak < 5 || protocolSwitching) return;
            // Escalate through the same order as initial connection:
            // masque -> masque-h2 -> mim -> gool.
            next = "masque".equals(currentProtocol) ? "masque-h2"
                    : "masque-h2".equals(currentProtocol) ? "mim"
                    : "mim".equals(currentProtocol) ? "gool" : null;
            if (next == null) return;
            protocolSwitching = true;
        }
        // preferredProtocol se fija DENTRO del worker tras el éxito —
        // declararlo aquí hacía preferir el protocolo escalado aunque el
        // switch fallara, contradiciendo la última escalada.
        Log.w(TAG, currentProtocol + " tunnel can't hold (" + tunnelFailStreak
                + " deaths) â€” restarting aether with " + next);
        new Thread(() -> {
            try {
                synchronized (PROCESS_LOCK) {
                    if (generation != connectionGeneration || aetherProcess != process) return;
                    // startAether aborta si connecting=false (connect
                    // cancelado); mantenerlo true durante el swap y que
                    // getStatus informe "connecting", no "down".
                    connecting = true;
                    connectingSince = android.os.SystemClock.elapsedRealtime();
                }
                if (!stopAether(generation)) {
                    // Generación ya stale: el disconnect/connect posterior
                    // es dueño de `connecting` — solo reasegurar si NADIE más
                    // reclamó la sesión Y seguimos siendo la generación viva
                    // (sin el check de gen, este worker pisaba el connecting
                    // de un connect nuevo a mitad de spawn).
                    synchronized (PROCESS_LOCK) {
                        if (generation == connectionGeneration
                                && aetherProcess == null && psiphonProcess == null) {
                            connecting = false;
                        }
                    }
                    return;
                }
                startAether(next, generation,
                        android.os.SystemClock.elapsedRealtime() + CONNECT_PROTOCOL_BUDGET_MS);
                rememberWarpProtocol(next);
                boolean own;
                synchronized (PROCESS_LOCK) {
                    own = generation == connectionGeneration;
                    if (own) {
                        connected = psiphonActive ? (psiphonProcess != null && psiphonProcess.isAlive()) : (aetherProcess != null && aetherProcess.isAlive());
                        connecting = false;
                    }
                }
                if (!own) return; // el nuevo connect es dueño del estado
                if (connected) {
                    preferredProtocol = next;
                    connectedSince = System.currentTimeMillis();
                    sessionReconnects++;
                    refreshExitInfo();
                    if ("gool".equals(next)) learnInnerPeer();
                    Log.i(TAG, "Aether restarted with " + next + " after tunnel storm");
                } else {
                    markDisconnected(generation);
                }
            // Throwable, no Exception (mismo criterio que el connect
            // worker): un Error dejaba connecting clavado ~480s y el plano
            // proxy sin reconciliar, y además era invisible en log.
            } catch (Throwable e) {
                Log.e(TAG, "Protocol switch to " + next + " failed: " + e.getMessage());
                // Sin guard de generación este worker pisaba `connecting` y
                // llamaba a markDisconnected sobre la sesión de un connect
                // nuevo — y el clear del proxy aterrizaba sobre props ajenas.
                boolean ownFail;
                synchronized (PROCESS_LOCK) {
                    ownFail = generation == connectionGeneration;
                    if (ownFail) connecting = false;
                }
                if (ownFail) markDisconnected(generation);
            } finally {
                synchronized (PROCESS_LOCK) {
                    // protocolSwitching siempre se libera (un solo switch
                    // worker puede existir a la vez — el flag lo garantiza);
                    // el streak solo se resetea si seguimos siendo la
                    // generación viva — un worker stale borraba el streak
                    // que la sesión nueva acababa de acumular.
                    protocolSwitching = false;
                    if (generation == connectionGeneration) tunnelFailStreak = 0;
                }
            }
        }, "aether-protocol-switch").start();
    }

    /**
     * Checks if the SOCKS5 proxy is responding.
     */
    // TV georestricted domains use the physical network; other app traffic
    // goes through the Aether/WARP HTTP proxy.
    private static final java.util.regex.Pattern GEO_HOST = java.util.regex.Pattern.compile(
        "(^|\\.)(" +
        "tdtspain\\.com|tdtchannels\\.com|rtve\\.es|mediaset\\.net|mediasetinfinity\\.es|" +
        "atresplayer\\.com|atresmedia\\.com|dai\\.google\\.com|doubleclick\\.net|" +
        // YouTube: la IP que resuelve (NewPipe, red fÃ­sica) debe ser la misma
        // que reproduce (googlevideo firma la URL con esa IP); por el tÃºnel
        // ademÃ¡s YouTube dispara el bot-check LOGIN_REQUIRED.
        "youtube\\.com|youtu\\.be|youtube-nocookie\\.com|googlevideo\\.com|" +
        "youtubei\\.googleapis\\.com|youtube\\.googleapis\\.com|ytimg\\.com|ggpht\\.com)$",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    public static boolean isGeoBypassHost(String url) {
        try {
            // MISMO parser que abre la conexión (java.net.URL): Uri vs URL
            // divergían en autoridades con userinfo/@ raros y el allowlist
            // validaba un host distinto del que se conectaba.
            String host = new java.net.URL(url).getHost();
            return host != null && GEO_HOST.matcher(host).find();
        } catch (Exception e) { return false; }
    }

    /**
     * Destino público (no loopback/LAN/link-local/ULA) — barrera SSRF para
     * directFetch con bypassVpn, cuya URL viene de listas scrapeadas:
     * sin ella un host remoto podía leer 127.0.0.1:1820 (nuestro CONNECT
     * proxy → exfiltración por WARP), el sync LAN :8765 o el router.
     * Resuelve TODAS las A/AAAA: basta una privada para rechazar.
     * NOTA residual: TOCTOU de DNS rebinding inherente (el host se
     * re-resuelve al conectar) — mitigarlo requeriría conectar al IP
     * validado conservando Host/SNI; aceptado por bajo impacto práctico.
     */
    // Rangos IPv4 no públicos que InetAddress.isXxx NO cubre: CGNAT
    // 100.64/10 (¡la red celular real de physicalNetwork()!), "this" 0/8,
    // docs/benchmarking/reservados.
    private static boolean isPrivateV4(int a0, int a1) {
        if (a0 == 0 || a0 == 10 || a0 == 127) return true;              // 0/8, 10/8, 127/8
        if (a0 == 100 && (a1 & 0xC0) == 0x40) return true;              // CGNAT 100.64/10
        if (a0 == 169 && a1 == 254) return true;                        // link-local
        if (a0 == 172 && (a1 & 0xF0) == 0x10) return true;              // 172.16/12
        if (a0 == 192 && (a1 == 0 || a1 == 168)) return true;           // 192.0/24 + 192.168/16
        if (a0 == 198 && (a1 == 18 || a1 == 19 || a1 == 51)) return true; // bench + doc
        if (a0 == 203 && a1 == 0) return true;                          // doc 203.0.113
        if (a0 >= 224) return true;                                     // multicast + reservado
        return false;
    }

    private static boolean isPublicDestination(String urlStr) {
        try {
            // MISMO parser que el que abre la conexión (java.net.URL) — dos
            // parsers distintos (Uri vs URL) divergían en autoridades con
            // backslash/userinfo raros y el check validaba un host distinto
            // del que se conectaba.
            String host = new java.net.URL(urlStr).getHost();
            if (host == null || host.isEmpty()) return false;
            for (java.net.InetAddress a : java.net.InetAddress.getAllByName(host)) {
                byte[] b = a.getAddress();
                if (a.isAnyLocalAddress() || a.isLoopbackAddress()
                        || a.isLinkLocalAddress() || a.isSiteLocalAddress()
                        || a.isMulticastAddress()) return false;
                if (b.length == 4 && isPrivateV4(b[0] & 0xff, b[1] & 0xff)) return false;
                // IPv6 ULA fc00::/7 — isSiteLocalAddress no lo cubre.
                if (b.length == 16 && (b[0] & 0xfe) == 0xfc) return false;
                // IPv4-mapped (::ffff:192.168.x): evaluar los 4 bytes finales
                // con la misma denylist — isSiteLocal no lo cubre siempre.
                // Exige bytes 0-9 cero: una IPv6 pública legit que acabara
                // en :ffff:c0a8:1 era falsamente rechazada.
                if (b.length == 16 && b[0] == 0 && b[1] == 0 && b[2] == 0 && b[3] == 0
                        && b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0
                        && b[8] == 0 && b[9] == 0
                        && b[10] == (byte) 0xff && b[11] == (byte) 0xff
                        && isPrivateV4(b[12] & 0xff, b[13] & 0xff)) return false;
                // NAT64 64:ff9b::/96 embebiendo IPv4 privada (bytes 4-11
                // cero — scoping para no pisar el prefijo /48 de abajo).
                if (b.length == 16 && b[0] == 0x00 && b[1] == 0x64
                        && (b[2] & 0xff) == 0xff && (b[3] & 0xff) == 0x9b
                        && b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0
                        && b[8] == 0 && b[9] == 0 && b[10] == 0 && b[11] == 0
                        && isPrivateV4(b[12] & 0xff, b[13] & 0xff)) return false;
                // NAT64 de uso local 64:ff9b:1::/48 (RFC 8215): la IPv4 va
                // embebida en bytes 6-9 según RFC 6052.
                if (b.length == 16 && b[0] == 0x00 && b[1] == 0x64
                        && (b[2] & 0xff) == 0xff && (b[3] & 0xff) == 0x9b
                        && b[4] == 0x00 && b[5] == 0x01
                        && isPrivateV4(b[6] & 0xff, b[7] & 0xff)) return false;
                // 6to4 2002::/16: la IPv4 del gateway va en bytes 2-5.
                if (b.length == 16 && b[0] == 0x20 && b[1] == 0x02
                        && isPrivateV4(b[2] & 0xff, b[3] & 0xff)) return false;
            }
            return true;
        } catch (Exception e) { return false; }
    }

    /** Rede fÃ­sica (WiFi/dados/ethernet) â€” nunca a prÃ³pria VPN. */
    public static android.net.Network physicalNetwork(android.content.Context ctx) {
        try {
            android.net.ConnectivityManager cm =
                (android.net.ConnectivityManager) ctx.getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            android.net.Network cell = null;
            for (android.net.Network n : cm.getAllNetworks()) {
                android.net.NetworkCapabilities nc = cm.getNetworkCapabilities(n);
                // Sin NET_CAPABILITY_INTERNET la red no vale â€” la IMS
                // (ipsec91, VoWiFi) tiene TRANSPORT_CELLULAR pero no
                // INTERNET y atarle los sockets mata el stream.
                if (nc == null || nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)
                    || !nc.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue;
                if (nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                    || nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) return n;
                if (cell == null && nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) cell = n;
            }
            return cell; // WiFi/ethernet primero; celular de respaldo
        } catch (Exception ignored) {}
        return null;
    }

    public static javax.net.SocketFactory physicalSocketFactory(android.content.Context ctx) {
        android.net.Network n = physicalNetwork(ctx);
        return n == null ? null : n.getSocketFactory();
    }

    /**
     * Fetch fora do tÃºnel: para hosts com geobloqueio a ligaÃ§Ã£o Ã© aberta
     * na rede fÃ­sica (requer allowBypass no VpnService.Builder).
     */
    @PluginMethod
    public void directFetch(PluginCall call) {
        final String url = call.getString("url");
        final String method = call.getString("method", "GET");
        final JSObject headers = call.getObject("headers");
        Object dataRaw = call.getData() != null ? call.getData().opt("data") : null;
        // JSONObject.NULL serializaba a la cadena "null" como body.
        final Object data = (dataRaw == null || dataRaw == org.json.JSONObject.NULL) ? null : dataRaw;
        final String responseType = call.getString("responseType", "text");
        // bypassVpn (resolve TDT): URLs assinadas ligam-se ao IP que resolve â€”
        // qualquer host pode precisar de sair pela rede fÃ­sica.
        final boolean bypassVpn = call.getBoolean("bypassVpn", false);
        // bypassVpn NO es un comodín SSRF: la URL viene de listas scrapeadas
        // y un host malicioso podía apuntar a 127.0.0.1:1820 (nuestro propio
        // CONNECT proxy → pivotar por WARP), al sync LAN :8765 o al router.
        // La validación de IP (isPublicDestination) se exige en AMBOS modos:
        // el geo-allowlist es por sufijo de dominio y un host permitido con
        // DNS split-horizon/wildcard →127.0.0.1 pasaba sin ningún check IP.
        // Se re-valida además en cada salto del redirect loop.
        new Thread(() -> {
            java.net.HttpURLConnection c = null;
            try {
                // La validación corre AQUÍ (hilo propio): isPublicDestination
                // hace DNS bloqueante (getAllByName) — en el hilo del bridge
                // congelaba todas las llamadas plugin con un resolver
                // lento/muerto.
                if (url == null || !isPublicDestination(url)
                        || (!bypassVpn && !isGeoBypassHost(url))) {
                    call.reject("directFetch: host not in geo-bypass list");
                    return;
                }
                // Cap de body: data es un string JS arbitrario y el write()
                // al socket no admite timeout — un peer con ventana TCP 0
                // colgaba el hilo para siempre. 4M chars acotan el daño.
                if (data != null && String.valueOf(data).length() > 4 * 1024 * 1024) {
                    call.reject("directFetch: request body too large");
                    return;
                }
                android.net.Network net = physicalNetwork(getContext());
                if (net == null) {
                    // u.openConnection() honraría http.proxyHost: con WARP
                    // activo la request "directa" salía por el túnel (geo
                    // bypass derrotado) y con proxy muerto retenido caía al
                    // puerto muerto. Fail-closed.
                    call.reject("directFetch: no physical network available");
                    return;
                }
                // Clamp: 0 = timeout INFINITO en HttpURLConnection → hilo
                // "direct-fetch" colgado para siempre y PluginCall que nunca
                // resuelve (y se acumulan uno por llamada).
                int ct = Math.max(1000, Math.min(call.getInt("connectTimeout", 15000), 60_000));
                int rt = Math.max(1000, Math.min(call.getInt("readTimeout", 20000), 60_000));
                // Redirects manuales acotados: instanceFollowRedirects no
                // tiene lÃ­mite y un bucle 301/302 colgaba el hilo. MÃ¡x. 5
                // saltos; cada Location se re-abre en la misma red fÃ­sica.
                // Deadline GLOBAL para todo el loop: cada hop renovaba ct+rt
                // frescos → una cadena 3xx lenta mantenía el hilo ~12min
                // aunque el caller JS ya hubiera abandonado la promesa.
                long fetchDeadline = android.os.SystemClock.elapsedRealtime()
                        + Math.min(120_000L, (long) ct + rt + 30_000L);
                String firstHost = null, firstScheme = null;
                int firstPort = -1;
                try {
                    java.net.URL fu = new java.net.URL(url);
                    firstHost = fu.getHost();
                    firstScheme = fu.getProtocol();
                    firstPort = fu.getPort() == -1 ? fu.getDefaultPort() : fu.getPort();
                } catch (Exception ignored) {}
                String current = url;
                String curMethod = method;
                Object curData = data;
                // Cookie carry-over POR ORIGEN: las cadenas de redirect de
                // los endpoints geo/CDN fijan cookies de sesión/anti-bot en
                // un salto y las esperan en el siguiente. Jar por origen —
                // un jar único con clear() borraba las cookies del origen A
                // cuando el salto B (SSO/anti-bot) fijaba las suyas, y la
                // vuelta a A salía sin Cookie = auth loop roto.
                java.util.Map<String, java.util.Map<String, String>> hopCookies =
                        new java.util.LinkedHashMap<>();
                int hops = 0;
                int code;
                for (;;) {
                    java.net.URL u = new java.net.URL(current);
                    long remaining = fetchDeadline - android.os.SystemClock.elapsedRealtime();
                    if (remaining <= 500) {
                        throw new java.net.SocketTimeoutException("redirect budget exceeded");
                    }
                    // Solo http(s): un esquema con handler propio (ftp:)
                    // pasaba isPublicDestination (que solo mira el host) y
                    // reventaba el cast a HttpURLConnection.
                    if (!"http".equalsIgnoreCase(u.getProtocol())
                            && !"https".equalsIgnoreCase(u.getProtocol())) {
                        throw new SecurityException("non-http scheme");
                    }
                    if (c != null) c.disconnect();
                    c = (java.net.HttpURLConnection) net.openConnection(u);
                    c.setConnectTimeout((int) Math.min(ct, remaining));
                    c.setReadTimeout((int) Math.min(rt, remaining));
                    c.setInstanceFollowRedirects(false);
                    c.setRequestMethod(curMethod);
                    // Headers solo al MISMO ORIGEN (host+esquema+puerto):
                    // reenviarlos a otro host tras redirect filtraba
                    // Authorization/cookies; un redirect same-host a otro
                    // puerto o a http:// los exponía igualmente.
                    int uPort = u.getPort() == -1 ? u.getDefaultPort() : u.getPort();
                    boolean sameOrigin = firstHost != null
                            && firstHost.equalsIgnoreCase(u.getHost())
                            && firstScheme != null
                            && firstScheme.equalsIgnoreCase(u.getProtocol())
                            && firstPort == uPort;
                    String uOrigin = u.getProtocol() + "://"
                            + u.getHost().toLowerCase(java.util.Locale.ROOT) + ":" + uPort;
                    java.util.Map<String, String> uCookies = hopCookies.get(uOrigin);
                    boolean hasJarCookies = uCookies != null && !uCookies.isEmpty();
                    if (headers != null && (hops == 0 || sameOrigin)) {
                        java.util.Iterator<String> it = headers.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            // Blocklist: Accept-Encoding hace que
                            // HttpURLConnection NO descomprima (el body gzip
                            // llegaba corrupto como String); los de framing/
                            // hop-by-hop los debe fijar la conexión; Cookie
                            // va por el jar propio.
                            if ("accept-encoding".equalsIgnoreCase(k)
                                    || "content-length".equalsIgnoreCase(k)
                                    || "host".equalsIgnoreCase(k)
                                    || "connection".equalsIgnoreCase(k)
                                    || "transfer-encoding".equalsIgnoreCase(k)
                                    // Cookie del caller cede al jar del
                                    // chain SOLO si el jar tiene cookies
                                    // para este origen — un 301 same-origin
                                    // sin Set-Cookie dejaba la sesión del
                                    // caller caída en el segundo salto.
                                    || ("cookie".equalsIgnoreCase(k) && hops > 0
                                            && hasJarCookies)) continue;
                            // opt() y no getString(): un número/booleano lanzaba
                            // y el header desaparecía en silencio.
                            try {
                                Object v = headers.opt(k);
                                if (v != null && v != org.json.JSONObject.NULL)
                                    c.setRequestProperty(k, String.valueOf(v));
                            } catch (Exception ignored) {}
                        }
                    }
                    // Cookies del chain, solo al origen que las fijó.
                    // En try/catch: un Set-Cookie hostil con CR/LF hace
                    // que setRequestProperty lance IllegalArgumentException
                    // → sin guard abortaba el fetch entero (DoS).
                    try {
                        if (hasJarCookies) {
                            StringBuilder sb = new StringBuilder();
                            for (java.util.Map.Entry<String, String> e : uCookies.entrySet()) {
                                if (sb.length() > 0) sb.append("; ");
                                sb.append(e.getKey()).append('=').append(e.getValue());
                            }
                            c.setRequestProperty("Cookie", sb.toString());
                        }
                    } catch (Exception ignored) {}
                    // Body solo en métodos que lo llevan — setDoOutput en
                    // HEAD/OPTIONS convertía la request y algunos edge la
                    // rechazaban.
                    boolean bodyMethod = "POST".equalsIgnoreCase(curMethod) || "PUT".equalsIgnoreCase(curMethod)
                            || "PATCH".equalsIgnoreCase(curMethod) || "DELETE".equalsIgnoreCase(curMethod);
                    // El body también se gatea al mismo origen: un POST que
                    // 302→host ajeno reenviaba las credenciales del cuerpo.
                    if (curData != null && bodyMethod && (hops == 0 || sameOrigin)) {
                        byte[] bytes = String.valueOf(curData).getBytes("UTF-8");
                        c.setDoOutput(true);
                        c.getOutputStream().write(bytes);
                    }
                    code = c.getResponseCode();
                    // Acumular Set-Cookie del salto (scope = su origen).
                    // Lookup case-insensitive: el mapa de headerFields
                    // conserva el casing literal del servidor.
                    try {
                        java.util.List<String> sc = null;
                        java.util.Map<String, java.util.List<String>> hf = c.getHeaderFields();
                        if (hf != null) {
                            for (java.util.Map.Entry<String, java.util.List<String>> e : hf.entrySet()) {
                                if (e.getKey() != null && "set-cookie".equalsIgnoreCase(e.getKey())) {
                                    sc = e.getValue();
                                    break;
                                }
                            }
                        }
                        if (sc != null && !sc.isEmpty()) {
                            // Merge por ORIGEN: sin clear — las cookies del
                            // origen A no deben borrarse porque el salto B
                            // (SSO/anti-bot) fije las suyas.
                            java.util.Map<String, String> jar = hopCookies.get(uOrigin);
                            if (jar == null) {
                                jar = new java.util.LinkedHashMap<>();
                                hopCookies.put(uOrigin, jar);
                            }
                            for (String s : sc) {
                                int semi = s.indexOf(';');
                                String pair = (semi >= 0 ? s.substring(0, semi) : s).trim();
                                int eq = pair.indexOf('=');
                                if (eq > 0) jar.put(pair.substring(0, eq).trim(),
                                        pair.substring(eq + 1).trim());
                            }
                        }
                    } catch (Exception ignored) {}
                    if (code < 300 || code >= 400 || ++hops > 5) break;
                    String loc = c.getHeaderField("Location");
                    if (loc == null || loc.isEmpty()) break;
                    current = new java.net.URL(u, loc).toString();
                    // El allowlist + la validación de IP se re-validan EN
                    // CADA salto: un open-redirect en un host permitido (o
                    // bypassVpn) podía pivotar a http://192.168.x.x / router
                    // y exfiltrar la respuesta al JS (SSRF por la red física).
                    if (!isPublicDestination(current)
                            || (!bypassVpn && !isGeoBypassHost(current))) {
                        throw new SecurityException("redirect to non-allowlisted host");
                    }
                    // 301/302/303 → GET sin body (spec y comportamiento de
                    // navegadores/OkHttp); solo 307/308 preservan método+body.
                    // Reenviar el POST tras un 303 post-login re-mandaba las
                    // credenciales otra vez — y muchos servers contestaban
                    // otro redirect o un 405: saltos quemados en balde.
                    if (code == 301 || code == 302 || code == 303) {
                        curMethod = "GET";
                        curData = null;
                    }
                }
                java.io.InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                boolean truncated = false;
                try {
                    if (in != null) {
                        byte[] buf = new byte[16384]; int n;
                        // Tope de 8 MB: una respuesta gigante inflaba el
                        // buffer sin lÃ­mite (OOM) y `in` nunca se cerraba.
                        while ((n = in.read(buf)) > 0) {
                            if (bos.size() + n > 8 * 1024 * 1024) {
                                bos.write(buf, 0, 8 * 1024 * 1024 - bos.size());
                                truncated = true;
                                break;
                            }
                            bos.write(buf, 0, n);
                        }
                    }
                } finally {
                    try { if (in != null) in.close(); } catch (Exception ignored) {}
                }
                byte[] raw = bos.toByteArray();
                JSObject ret = new JSObject();
                ret.put("status", code);
                // Sin el flag, un JSON cortado fallaba el parse downstream
                // como error opaco en vez de "respuesta truncada".
                ret.put("truncated", truncated);
                JSObject hh = new JSObject();
                for (java.util.Map.Entry<String, java.util.List<String>> e : c.getHeaderFields().entrySet()) {
                    if (e.getKey() != null && e.getValue() != null && !e.getValue().isEmpty())
                        // Todos los valores, no solo el primero — con get(0)
                        // se perdía todo Set-Cookie salvo el inicial.
                        hh.put(e.getKey(), String.join("; ", e.getValue()));
                }
                ret.put("headers", hh);
                ret.put("url", c.getURL().toString());
                ret.put("data", "blob".equals(responseType)
                    ? android.util.Base64.encodeToString(raw, android.util.Base64.NO_WRAP)
                    : new String(raw, java.nio.charset.StandardCharsets.UTF_8));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("directFetch: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }, "direct-fetch").start();
    }

    private boolean isSocksProxyUp() {
        return isSocksProxyUp(proxyHost(), SOCKS_PORT, HTTP_PROXY_PORT);
    }

    // Variante por host/puertos: sonda tambiÃ©n los forwards SSH del VPS
    // (127.0.0.1:2819/2820) sin tocar el plano del trÃ¡fico general.
    private boolean isSocksProxyUp(String host, int... ports) {
        // Check both SOCKS5 (1819) and HTTP CONNECT (1820) proxy ports on
        // the effective host (loopback, LAN remote, or SSH forward).
        int timeout = "127.0.0.1".equals(host) ? 500 : 1500;
        for (int port : ports) {
            try (java.net.Socket socket = new java.net.Socket()) {
                socket.connect(new java.net.InetSocketAddress(host, port), timeout);
            } catch (Exception e) {
                return false;
            }
        }
        return true;
    }
}
