package com.octostream.torrentengine;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.util.Log;

import org.libtorrent4j.FileStorage;
import org.libtorrent4j.Priority;
import org.libtorrent4j.SessionManager;
import org.libtorrent4j.SessionParams;
import org.libtorrent4j.SettingsPack;
import org.libtorrent4j.TorrentHandle;
import org.libtorrent4j.TorrentInfo;
import org.libtorrent4j.TorrentStatus;
import org.libtorrent4j.swig.settings_pack;
import org.libtorrent4j.swig.torrent_flags_t;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.octostream.cloudproxy.CloudProxyPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * P2P torrent streaming engine: jlibtorrent session + local HTTP server on
 * 127.0.0.1 that feeds ExoPlayer. Ranged requests gate on piece availability;
 * missing pieces get deadline-boosted so playback starts while the rest of the
 * file downloads in the background.
 */
@CapacitorPlugin(name = "TorrentEngine", permissions = {
        // Escritura fuera del sandbox para la carpeta de descarga elegida:
        // WRITE_EXTERNAL_STORAGE cubre API <= 29 (permiso runtime); en API
        // 30+ se usa el ajuste "Acceso a todos los archivos" (MANAGE_*).
        @Permission(alias = "storageWrite", strings = {
                Manifest.permission.WRITE_EXTERNAL_STORAGE })
})
public class TorrentEnginePlugin extends Plugin {

    private static final String TAG = "TorrentEngine";

    private static final int METADATA_TIMEOUT_S = 90;
    private static final int TORRENT_DL_TIMEOUT_MS = 30000;
    private static final int PIECE_TIMEOUT_MS = 60000;
    private static final int WINDOW_BYTES = 96 * 1024 * 1024;
    private static final int CHUNK = 128 * 1024;
    private static final int MAX_TORRENT_BYTES = 20 * 1024 * 1024;
    // Caché persistente de descargas parciales (tipo Stremio): los datos
    // sobreviven a stop() y reanudan al volver a abrir el mismo torrent.
    // Se poda por antigüedad y por tamaño total para no llenar el box.
    private static final long CACHE_MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000;
    private static final long CACHE_MAX_BYTES = 3L * 1024 * 1024 * 1024;
    // Caché de TorrentInfo para listFiles→start: sin ella el picker de
    // archivos pagaba el fetchMagnet (~hasta 90s) dos veces seguidas.
    private static final long TI_CACHE_MS = 5L * 60 * 1000;

    private SessionManager session;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    // Active torrent state (null when idle). volatile: los escribe el hilo
    // torrent-start y los leen los 8 hilos del pool HTTP — una conexión que
    // sobrevive a un stop()+start() podía mezclar campos de dos torrents.
    private volatile TorrentHandle th;
    private volatile TorrentInfo torrentInfo;
    private volatile File saveDir;
    private volatile File mediaFile;
    private volatile long fileOffset;
    private volatile long fileSize;
    private volatile int pieceLength;
    private volatile int lastFilePiece;
    private volatile int selectedFileIndex = -1;

    // HTTP server
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private ExecutorService pool;
    private int port = -1;

    // Deadline window bookkeeping
    private final Object windowLock = new Object();
    private final Set<Integer> deadlinePieces = new HashSet<>();
    private int windowPieces = 16;
    private volatile long servedPos = 0;
    private volatile boolean running = false;
    private Runnable progressRunnable;
    // currentStatus() hace handle.status() (JNI síncrono, puede tardar
    // segundos con swarms grandes) — NUNCA en el main thread.
    private final ExecutorService progressExec = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "torrent-progress");
        t.setDaemon(true);
        return t;
    });

    // Caché de TorrentInfo (listFiles → start comparten el fetch)
    private TorrentInfo cachedTi;
    private String cachedTiUrl;
    private long cachedTiAt;

    private TorrentInfo fetchTorrentInfo(String url, SessionManager sm) throws Exception {
        // El lock solo protege la pequeña caché. Antes era `synchronized` en
        // todo el método y un scrape lento de la lista (hasta 90s dentro de
        // fetchMagnet) bloqueaba el start/listFiles del torrent que el usuario
        // acababa de pulsar. Es preferible una petición duplicada ocasional
        // del mismo magnet a serializar todo el motor.
        synchronized (this) {
            if (cachedTi != null && url.equals(cachedTiUrl)
                    && System.currentTimeMillis() - cachedTiAt < TI_CACHE_MS) {
                return cachedTi;
            }
        }
        TorrentInfo ti;
        if (url.startsWith("magnet:")) {
            Log.i(TAG, "fetching magnet metadata…");
            // Diagnóstico del swarm durante el fetch: si dhtNodes se queda
            // en 0 la UDP del dispositivo está muerta (VPN/ISP) y ni
            // trackers ni DHT van a responder.
            Thread dbg = new Thread(() -> {
                try {
                    for (int i = 0; i < 9; i++) {
                        Thread.sleep(10000);
                        Log.i(TAG, "fetchMagnet dbg: dhtNodes=" + sm.dhtNodes()
                                + " dhtRunning=" + sm.isDhtRunning()
                                + " listen=" + sm.listenEndpoints());
                    }
                } catch (Throwable ignored) {}
            }, "torrent-dbg");
            dbg.setDaemon(true);
            dbg.start();
            // tempDir es obligatorio en libtorrent4j (hace getAbsolutePath()
            // sin null-check y el fetch muere al instante con NPE silencioso).
            File magnetDir = new File(getContext().getCacheDir(), "magnet-meta");
            magnetDir.mkdirs();
            byte[] data = sm.fetchMagnet(url, METADATA_TIMEOUT_S, magnetDir);
            dbg.interrupt();
            if (data == null || data.length == 0) throw new Exception("Timeout obteniendo metadatos del magnet");
            ti = TorrentInfo.bdecode(data);
        } else {
            ti = TorrentInfo.bdecode(downloadTorrentFile(url));
        }
        synchronized (this) {
            cachedTi = ti;
            cachedTiUrl = url;
            cachedTiAt = System.currentTimeMillis();
        }
        return ti;
    }

    // Gate WARP: todo el P2P va por el SOCKS5 de aether (SettingsPack de
    // ensureSession) — con el túnel caído ("Continuar sin WARP" o aether
    // muerto) el proxy es un puerto muerto y fetchMagnet expiraba a los
    // 90s con un "Timeout obteniendo metadatos" críptico. Rechazo rápido
    // y explícito antes de tocar la sesión o el swarm.
    // isLocalProxyUp hace una sonda e2e con I/O (~cacheada 5s) — llamarlo
    // SOLO desde hilos de fondo, nunca en el hilo UI.
    private void requireWarpTunnel() throws Exception {
        if (!CloudProxyPlugin.isLocalProxyUp()) {
            throw new Exception("WARP no está activo — los torrents van por el túnel");
        }
    }

    /**
     * Lista los archivos de vídeo de un torrent para que el usuario elija
     * (packs de temporada con varios .mkv). Solo lee metadatos — el TorrentInfo
     * queda cacheado y start() lo reutiliza si llega con fileIndex.
     */
    @PluginMethod
    public void listFiles(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Log.i(TAG, "listFiles: " + (url.startsWith("magnet") ? "magnet" : url.substring(0, Math.min(60, url.length()))));
        new Thread(() -> {
            try {
                requireWarpTunnel();
                SessionManager sm = ensureSession();
                TorrentInfo ti = fetchTorrentInfo(url, sm);
                FileStorage fs = ti.files();
                int n = fs.numFiles();
                JSArray files = new JSArray();
                for (int i = 0; i < n; i++) {
                    if (!isVideoFile(fs.fileName(i).toLowerCase(Locale.ROOT))) continue;
                    JSObject f = new JSObject();
                    f.put("index", i);
                    f.put("name", fs.filePath(i));
                    f.put("size", fs.fileSize(i));
                    files.put(f);
                }
                JSObject ret = new JSObject();
                ret.put("files", files);
                ret.put("infoHash", ti.infoHash().toHex());
                ret.put("numFiles", n);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "listFiles failed", e);
                call.reject("Torrent: " + e.getMessage());
            }
        }, "torrent-list").start();
    }

    private synchronized SessionManager ensureSession() {
        // logging=false: con true el alert_mask deja pasar session_log/
        // dht_log/peer_log/pkt — útil para diagnosticar binds, pero en
        // producción inunda logcat con miles de líneas por segundo.
        if (session == null) session = new SessionManager(false);
        if (!session.isRunning()) {
            SettingsPack sp = new SettingsPack();
            // Streaming en TV: suficiente subida para reciprocidad tit-for-tat
            // sin quemar datos; 64 conexiones bastan para una descarga
            // secuencial y ahorran CPU/memoria frente al default.
            sp.uploadRateLimit(256 * 1024);
            sp.connectionsLimit(128);
            // Sin listen_interfaces la sesión arranca SIN sockets UDP:
            // listenEndpoints() queda vacío, el DHT no bootstrappea
            // (dhtNodes=0) y los trackers udp:// ni siquiera emiten el
            // announce — fetchMagnet expiraba siempre a los 90s.
            sp.listenInterfaces("0.0.0.0:6881,[::]:6881");
            sp.setBoolean(settings_pack.bool_types.enable_dht.swigValue(), false);
            sp.setBoolean(settings_pack.bool_types.enable_lsd.swigValue(), false);
            sp.setBoolean(settings_pack.bool_types.enable_incoming_utp.swigValue(), false);
            sp.setBoolean(settings_pack.bool_types.enable_outgoing_utp.swigValue(), false);
            sp.setBoolean(settings_pack.bool_types.enable_upnp.swigValue(), false);
            sp.setBoolean(settings_pack.bool_types.enable_natpmp.swigValue(), false);
            // Anti-fuga IP: todo el tráfico P2P por el SOCKS5 de aether
            // (127.0.0.1:1819, puertos fijos también en modo remoto). Sin
            // proxy, swarm/DHT/trackers verían la IP real del usuario.
            // anonymous_mode apaga DHT/LSD/UPnP/NATPMP, oculta user-agent y
            // peer-id a trackers/peers y no acepta conexiones entrantes —
            // el SOCKS de aether no hace UDP-associate, así que el DHT no
            // podría tunelarse de todos modos. Con WARP caído el proxy es
            // un puerto muerto → fail-closed, coherente con el resto.
            sp.setInteger(settings_pack.int_types.proxy_type.swigValue(),
                    settings_pack.proxy_type_t.socks5.swigValue());
            sp.setString(settings_pack.string_types.proxy_hostname.swigValue(), "127.0.0.1");
            sp.setInteger(settings_pack.int_types.proxy_port.swigValue(), 1819);
            sp.setBoolean(settings_pack.bool_types.proxy_peer_connections.swigValue(), true);
            sp.setBoolean(settings_pack.bool_types.proxy_tracker_connections.swigValue(), true);
            sp.setBoolean(settings_pack.bool_types.proxy_hostnames.swigValue(), true);
            sp.setBoolean(settings_pack.bool_types.anonymous_mode.swigValue(), true);
            // Con DHT/UDP fuera del túnel, el descubrimiento depende de los
            // pocos trackers HTTP(S) alcanzables: anunciar a todos a la vez,
            // no solo al primero de cada tier, acorta el primer peer útil.
            sp.setBoolean(settings_pack.bool_types.announce_to_all_trackers.swigValue(), true);
            sp.setBoolean(settings_pack.bool_types.announce_to_all_tiers.swigValue(), true);
            session.start(new SessionParams(sp));
            // Si el SettingsPack no aplicó (listenEndpoints vacío), forzar el
            // rebinding directo sobre la sesión viva.
            if (session.listenEndpoints().isEmpty()) {
                session.listenInterfaces("0.0.0.0:6881,[::]:6881");
            }
            if (session.isPaused()) session.resume();
            Log.i(TAG, "torrent session started — listenIf=" + session.listenInterfaces()
                    + " endpoints=" + session.listenEndpoints()
                    + " paused=" + session.isPaused()
                    + " dht=" + session.isDhtRunning());
            // Diagnóstico: alerts de libtorrent (listen failed, udp errors,
            // tracker replies…) — sin ellos el fetchMagnet es una caja negra.
            session.addListener(new org.libtorrent4j.AlertListener() {
                @Override public int[] types() { return null; }
                @Override public void alert(org.libtorrent4j.alerts.Alert<?> a) {
                    String t = String.valueOf(a.type());
                    if (t.contains("STATS") || t.contains("PROGRESS") || t.contains("PIECE")
                            || t.contains("BLOCK") || t.contains("PERFORMANCE")
                            || t.contains("LOG") || t.contains("PKT")) return;
                    Log.i(TAG, "alert " + t + ": " + a);
                }
            });
        }
        return session;
    }

    @PluginMethod
    public void start(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        final Integer season = call.getInt("season");
        final Integer episode = call.getInt("episode");
        final Integer fileIndexArg = call.getInt("fileIndex");
        final String torrentUrl = url;
        Log.i(TAG, "start: " + (url.startsWith("magnet") ? "magnet" : url.substring(0, Math.min(60, url.length()))));

        new Thread(() -> {
            try {
                requireWarpTunnel();
                SessionManager sm = ensureSession();
                stopTorrentInternal();

                startProgressPoll();

                // 1. Obtain TorrentInfo (cached si listFiles lo trajo justo antes)
                TorrentInfo ti = fetchTorrentInfo(torrentUrl, sm);
                torrentInfo = ti;
                FileStorage fs = ti.files();

                // 2. Pick the file to stream — el usuario pudo haber elegido
                // uno concreto vía listFiles (fileIndex); si no, auto-pick.
                int idx = (fileIndexArg != null && fileIndexArg >= 0 && fileIndexArg < fs.numFiles())
                        ? fileIndexArg
                        : pickFileIndex(fs, season, episode);
                if (idx < 0) throw new Exception("El torrent no contiene un archivo de vídeo");
                selectedFileIndex = idx;
                fileOffset = fs.fileOffset(idx);
                fileSize = fs.fileSize(idx);
                pieceLength = ti.pieceLength();
                lastFilePiece = (int) ((fileOffset + fileSize - 1) / pieceLength);
                windowPieces = Math.max(8, Math.min(90, (int) (WINDOW_BYTES / pieceLength)));

                // 3. Add torrent with file priorities (only selected file)
                Priority[] pri = new Priority[fs.numFiles()];
                Arrays.fill(pri, Priority.IGNORE);
                pri[idx] = Priority.DEFAULT;
                // Caché de streaming en /data/data (interno, sin FUSE).
                // NO usar externalCacheDir: en Android 11+ Android/data va
                // por FUSE y cuando MediaProvider abre el .avi/.mkv que el
                // torrent tiene abierto, vold mata el proceso para romper
                // el deadlock ("vold: Sending Interrupt to pid").
                saveDir = new File(getContext().getCacheDir(), "torrents");
                saveDir.mkdirs();
                evictSaveDir(saveDir);

                sm.download(ti, saveDir, null, pri, null, new torrent_flags_t());

                // Wait for the handle to appear
                th = null;
                for (int i = 0; i < 100 && th == null; i++) {
                    th = sm.find(ti.infoHash());
                    if (th == null) Thread.sleep(100);
                }
                if (th == null) throw new Exception("No se pudo añadir el torrent a la sesión");
                th.resume();

                mediaFile = new File(saveDir, fs.filePath(idx));
                // Path traversal: filePath viene de metadatos del torrent.
                // libtorrent sanea "..", pero verificamos contención real —
                // el servidor local serviría cualquier archivo del dispositivo.
                String canonSave = saveDir.getCanonicalPath();
                if (!mediaFile.getCanonicalPath().startsWith(canonSave + File.separator)) {
                    throw new Exception("ruta de archivo fuera del directorio de descarga");
                }
                Log.i(TAG, "streaming file " + fs.filePath(idx) + " (" + fileSize + " bytes, pieceLen " + pieceLength + ")");

                updateWindow(th, (int) (fileOffset / pieceLength));

                // 4. Local HTTP server
                startHttpServer();
                running = true;

                JSObject ret = new JSObject();
                ret.put("url", "http://127.0.0.1:" + port + "/stream");
                ret.put("fileName", fs.fileName(idx));
                ret.put("sizeBytes", fileSize);
                ret.put("infoHash", ti.infoHash().toHex());
                ret.put("fileIndex", idx);
                ret.put("numFiles", fs.numFiles());
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "start failed", e);
                stopProgressPoll();
                cleanupTorrent();
                call.reject("Torrent: " + e.getMessage());
            }
        }, "torrent-start").start();
    }

    /**
     * Scrape de trackers para mostrar seeders en la lista de fuentes: descarga
     * los metadatos, anuncia el torrent con TODAS las piezas en IGNORE (sin
     * tráfico de piezas) y lee complete/incomplete del status tras el
     * announce. Resuelve {seeds, peers} — -1 si ningún tracker respondió.
     * Pensado para uso lazy por stream; cada llamada hace un announce.
     */
    @PluginMethod
    public void scrape(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        final String torrentUrl = url;
        new Thread(() -> {
            TorrentHandle scrapeTh = null;
            try {
                requireWarpTunnel();
                SessionManager sm = ensureSession();
                TorrentInfo ti = fetchTorrentInfo(torrentUrl, sm);
                // Si el torrent que se está reproduciendo es el mismo, añadirlo
                // otra vez no vale (y quitarlo después mataría el stream) —
                // leer su status en vivo directamente.
                if (th != null && th.isValid() && ti.infoHash().toHex().equals(th.infoHash().toHex())) {
                    TorrentStatus st = th.status();
                    JSObject ret = new JSObject();
                    ret.put("seeds", Math.max(st.numComplete(), st.listSeeds()));
                    ret.put("peers", Math.max(st.numIncomplete(), st.numPeers() - st.numSeeds()));
                    ret.put("infoHash", ti.infoHash().toHex());
                    call.resolve(ret);
                    return;
                }
                FileStorage fs = ti.files();
                Priority[] pri = new Priority[fs.numFiles()];
                Arrays.fill(pri, Priority.IGNORE);
                File scrapeDir = new File(getContext().getCacheDir(), "scrape-tmp");
                scrapeDir.mkdirs();
                sm.download(ti, scrapeDir, null, pri, null, new torrent_flags_t());
                for (int i = 0; i < 50 && scrapeTh == null; i++) {
                    scrapeTh = sm.find(ti.infoHash());
                    if (scrapeTh == null) Thread.sleep(100);
                }
                if (scrapeTh == null) throw new Exception("No se pudo añadir el torrent");
                // numComplete/numIncomplete se rellenan con el scrape del
                // tracker (el announce inicial también lo trae).
                scrapeTh.scrapeTracker();
                int seeds = -1;
                int peers = -1;
                long deadline = System.currentTimeMillis() + 14000;
                while (System.currentTimeMillis() < deadline) {
                    try {
                        TorrentStatus st = scrapeTh.status();
                        if (st.numComplete() >= 0) seeds = Math.max(seeds, st.numComplete());
                        if (st.numIncomplete() >= 0) peers = Math.max(peers, st.numIncomplete());
                        if (seeds >= 0 || peers >= 0) break;
                        // Fallback: sin scrape válido, lo que ve el swarm.
                        int ls = st.listSeeds();
                        int lp = st.listPeers();
                        if (ls > 0 || lp > 0) { seeds = Math.max(seeds, ls); peers = Math.max(peers, lp); break; }
                    } catch (Throwable ignored) {}
                    Thread.sleep(700);
                }
                JSObject ret = new JSObject();
                ret.put("seeds", seeds);
                ret.put("peers", peers);
                ret.put("infoHash", ti.infoHash().toHex());
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "scrape failed", e);
                call.reject("Scrape: " + e.getMessage());
            } finally {
                if (scrapeTh != null && scrapeTh.isValid()) {
                    try { sm_remove(scrapeTh); } catch (Throwable ignored) {}
                }
            }
        }, "torrent-scrape").start();
    }

    private void sm_remove(TorrentHandle h) {
        try { ensureSession().remove(h); } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopTorrentInternal();
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        // handle.status() es JNI síncrono y con swarms grandes tarda varios
        // segundos — no debe correr en el hilo del bridge (congela TODAS las
        // llamadas plugin, incluidas las de ExoPlayer).
        new Thread(() -> call.resolve(currentStatus()), "torrent-status").start();
    }

    // ------------------------------------------------------------------
    // Descarga offline: baja el archivo elegido al directorio persistente
    // <external-files>/downloads (no caché — no lo toca evictSaveDir).
    // Comparte el slot del motor: iniciar un stream otra descarga lo para.
    // El progreso sale por los eventos 'torrentProgress' de startProgressPoll.
    // ------------------------------------------------------------------

    // Carpeta de descarga elegida por el usuario. Dos modos:
    //  - "download_dir" (ruta real): ideal para jlibtorrent — exige all-files
    //    (API 30+) o WRITE_EXTERNAL_STORAGE (API <= 29).
    //  - "download_tree" (URI SAF): funciona sin permisos especiales; las
    //    descargas HTTP van directas vía ContentResolver y los torrents se
    //    copian al terminar desde el directorio interno.
    private static final String PREFS = "octostream_torrent_engine";

    private File downloadsDir() {
        String custom = getContext().getSharedPreferences(PREFS, 0)
                .getString("download_dir", null);
        if (custom != null) {
            File d = new File(custom);
            if (d.isDirectory() && d.canWrite()) return d;
        }
        // Interno por defecto: getExternalFilesDir vive en Android/data que
        // va por FUSE — cuando MediaProvider/SAF abre el archivo que el
        // torrent escribe, vold mata el proceso (mismo hazard que el caché
        // de streaming; ver AGENTS.md). El dir custom del usuario se respeta.
        return new File(getContext().getFilesDir(), "downloads");
    }

    private Uri downloadTree() {
        String t = getContext().getSharedPreferences(PREFS, 0)
                .getString("download_tree", null);
        return t != null ? Uri.parse(t) : null;
    }

    // TODAS las raíces donde puede haber descargas: downloadsDir() cambia de
    // raíz en caliente (custom ↔ interno según permiso/montaje) y un archivo
    // bajado antes del cambio quedaba invisible E imborrable ("ruta fuera
    // del directorio de descargas"). Listado y borrado cubren todas.
    private java.util.List<File> downloadRoots() {
        java.util.List<File> roots = new java.util.ArrayList<>();
        roots.add(downloadsDir());
        roots.add(new File(getContext().getFilesDir(), "downloads"));
        File legacyBase = getContext().getExternalFilesDir(null);
        if (legacyBase != null) roots.add(new File(legacyBase, "downloads"));
        String custom = getContext().getSharedPreferences(PREFS, 0)
                .getString("download_dir", null);
        if (custom != null) roots.add(new File(custom));
        return roots;
    }

    /** Carpeta de descarga actual + si es personalizada + acceso all-files. */
    @PluginMethod
    public void getDownloadDir(PluginCall call) {
        String custom = getContext().getSharedPreferences(PREFS, 0)
                .getString("download_dir", null);
        File d = downloadsDir();
        JSObject ret = new JSObject();
        ret.put("path", d.getAbsolutePath());
        ret.put("custom", custom != null && d.getAbsolutePath().equals(custom));
        boolean access = Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED;
        ret.put("allFilesAccess", access);
        ret.put("treeMode", downloadTree() != null);
        call.resolve(ret);
    }

    /** Consulta sin tocar rutas ni volúmenes (pueden bloquearse en USB/SD). */
    @PluginMethod
    public void getStorageAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** Vuelve al directorio privado de la app. */
    @PluginMethod
    public void resetDownloadDir(PluginCall call) {
        getContext().getSharedPreferences(PREFS, 0).edit()
                .remove("download_dir").remove("download_tree").apply();
        call.resolve();
    }

    /**
     * Lista los volúmenes con carpeta de la app escribible sin permisos
     * (getExternalFilesDirs → interno, SD, USB OTG). Cada entrada:
     * {label, path, removable, freeBytes, writable}. Es la vía garantizada
     * cuando el SAF tree picker no existe (algunas ROMs) o el sistema
     * rechaza la selección (raíz/Descargas no se pueden conceder).
     */
    /**
     * Pide explícitamente el acceso de escritura al almacenamiento:
     *  - API <= 29: diálogo runtime WRITE_EXTERNAL_STORAGE.
     *  - API 30+: pantalla de ajustes "Acceso a todos los archivos"
     *    (ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION). En GrapheneOS se
     *    muestra como Storage Scopes. Sin este gesto el sistema nunca pregunta
     *    nada y solo se podían usar las carpetas privadas de la app.
     */
    @PluginMethod
    public void requestStorageAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 30) {
            // Flujo de Kodi: primero el diálogo runtime del sistema
            // (WRITE_EXTERNAL_STORAGE sin maxSdk — "Archivos y multimedia"
            // en API 30-32, fotos/vídeos/audio en API 33+), después la
            // pantalla "Acceso a todos los archivos" si el acceso total
            // sigue sin concederse. En API 33+ WRITE_EXTERNAL_STORAGE queda
            // siempre denegado (solo concede media), así que la pantalla
            // se abre desde el callback igualmente.
            if (getPermissionState("storageWrite") != PermissionState.GRANTED) {
                requestPermissionForAlias("storageWrite", call, "storageAccessPermCallback");
                return;
            }
            if (Environment.isExternalStorageManager()) {
                JSObject ret = new JSObject();
                ret.put("granted", true);
                call.resolve(ret);
                return;
            }
            openAllFilesSettings(call);
            return;
        }
        if (getPermissionState("storageWrite") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("storageWrite", call, "storageAccessPermCallback");
    }

    // Cadena de intents: pantalla all-files específica de la app →
    // listado general all-files → ficha de la app (siempre existe;
    // en GrapheneOS/Storage Scopes el acceso se concede desde ahí).
    private void openAllFilesSettings(PluginCall call) {
        android.content.pm.PackageManager pm = getContext().getPackageManager();
        Intent app = new Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
        app.setData(Uri.parse("package:" + getContext().getPackageName()));
        Intent generic = new Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
        Intent details = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        details.setData(Uri.parse("package:" + getContext().getPackageName()));
        Intent chosen = null;
        for (Intent i : new Intent[] { app, generic, details }) {
            try {
                if (i.resolveActivity(pm) != null) { chosen = i; break; }
            } catch (Throwable ignored) {}
        }
        if (chosen == null) {
            call.reject("Este dispositivo no tiene pantalla de permisos de almacenamiento");
            return;
        }
        // startActivity normal, SIN activity-result: el canal de resultados
        // de este plugin no devuelve nada en algunas ROMs (por eso el
        // picker SAF vive en exoplayer) y la promesa quedaba colgada para
        // siempre con la UI girando. Se resuelve al abrir los ajustes y JS
        // re-comprueba el permiso con getDownloadDir al volver a la app.
        try {
            android.app.Activity act = getActivity();
            if (act != null) {
                act.startActivity(chosen);
            } else {
                chosen.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(chosen);
            }
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("granted", Environment.isExternalStorageManager());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("No se pudo abrir la pantalla de permisos: " + e.getMessage());
        }
    }

    @PermissionCallback
    private void storageAccessPermCallback(PluginCall call) {
        if (call == null) return;
        if (Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
            // El diálogo runtime ya se mostró; el acceso total falta → abrir
            // la pantalla de ajustes (segundo paso del flujo de Kodi).
            openAllFilesSettings(call);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @ActivityCallback
    private void storageAccessResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadVolumes(PluginCall call) {
        // La enumeración va en un hilo con timeout: StatFs/canWrite sobre un
        // montaje stale (SD/USB medio desconectado) puede bloquear el I/O de
        // forma irrecuperable y la promesa JS nunca resolvía — spinner
        // infinito en el selector de carpeta.
        java.util.concurrent.ExecutorService ex =
                java.util.concurrent.Executors.newSingleThreadExecutor();
        JSArray volumes;
        try {
            volumes = ex.submit(this::listWritableVolumes)
                    .get(4, java.util.concurrent.TimeUnit.SECONDS);
        } catch (Throwable t) {
            volumes = new JSArray();
        } finally {
            ex.shutdownNow();
        }
        JSObject ret = new JSObject();
        ret.put("volumes", volumes);
        call.resolve(ret);
    }

    // Enumera getExternalFilesDirs → {label, path, removable, freeBytes,
    // writable}. Sin mkdirs: crear la carpeta es trabajo de
    // setDownloadDirPath cuando el usuario elige el volumen (evita carpetas
    // huérfanas en volúmenes no elegidos y un punto menos de bloqueo).
    private JSArray listWritableVolumes() {
        JSArray volumes = new JSArray();
        android.os.storage.StorageManager sm =
                getContext().getSystemService(android.os.storage.StorageManager.class);
        File[] dirs = getContext().getExternalFilesDirs(null);
        for (File dir : dirs) {
            if (dir == null) continue;
            File dl = new File(dir, "downloads");
            JSObject v = new JSObject();
            v.put("path", dl.getAbsolutePath());
            String label = null;
            boolean removable = false;
            try {
                android.os.storage.StorageVolume vol =
                        sm != null ? sm.getStorageVolume(dir) : null;
                if (vol != null) {
                    label = vol.getDescription(getContext());
                    removable = vol.isRemovable();
                }
            } catch (Throwable ignored) {}
            if (label == null || label.isEmpty()) {
                label = removable ? "Externo" : "Interno";
            }
            v.put("label", label);
            v.put("removable", removable);
            long free = -1;
            try {
                android.os.StatFs st = new android.os.StatFs(dir.getAbsolutePath());
                free = st.getAvailableBytes();
            } catch (Throwable ignored) {}
            v.put("freeBytes", free);
            v.put("writable", dir.isDirectory() && dir.canWrite());
            volumes.put(v);
        }
        // Con acceso a todo el almacenamiento (o WRITE en API<=29) también
        // se ofrece la carpeta pública Download del sistema.
        boolean allFiles = Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED;
        if (allFiles) {
            try {
                File pub = new File(Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS), "OctoStream");
                JSObject v = new JSObject();
                v.put("path", pub.getAbsolutePath());
                v.put("label", "Descargas del sistema");
                v.put("removable", false);
                v.put("systemPublic", true);
                long free = -1;
                try {
                    android.os.StatFs st = new android.os.StatFs(
                            Environment.getExternalStorageDirectory().getAbsolutePath());
                    free = st.getAvailableBytes();
                } catch (Throwable ignored) {}
                v.put("freeBytes", free);
                v.put("writable", true); // la escritura se valida en setDownloadDirPath
                volumes.put(v);
            } catch (Throwable ignored) {}
        }
        return volumes;
    }

    /**
     * Fija la carpeta de descarga por ruta real (para las rutas de
     * downloadVolumes u otras que ya sean escribibles). No pide permisos:
     * valida mkdirs+canWrite y persiste en download_dir (modo ruta).
     */
    @PluginMethod
    public void setDownloadDirPath(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.reject("path vacío");
            return;
        }
        try {
            // mkdirs/canWrite en hilo con timeout: un volumen montado stale
            // (SD/USB zombi) bloquea el FS para siempre — rechazar en 3s en
            // vez de dejar la llamada pendiente y la UI girando.
            boolean[] ok = { false };
            Thread t = new Thread(() -> {
                try {
                    File d = new File(path);
                    d.mkdirs();
                    ok[0] = d.isDirectory() && d.canWrite();
                } catch (Throwable ignored) {}
            });
            t.setDaemon(true);
            t.start();
            try {
                t.join(3000);
            } catch (InterruptedException ignored) {}
            if (!ok[0]) {
                call.reject(t.isAlive()
                        ? "El almacenamiento no responde (volumen inaccesible)"
                        : "Sin permiso de escritura en " + path);
                return;
            }
            File d = new File(path);
            getContext().getSharedPreferences(PREFS, 0).edit()
                    .putString("download_dir", d.getAbsolutePath())
                    .remove("download_tree").apply();
            JSObject ret = new JSObject();
            ret.put("path", d.getAbsolutePath());
            ret.put("custom", true);
            ret.put("treeMode", false);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("No se pudo usar la carpeta: " + t.getMessage());
        }
    }

    /**
     * Selector de carpeta (SAF OPEN_DOCUMENT_TREE). Siempre va directo al
     * picker del sistema — sin pantallas de ajustes: en varios Android
     * (GrapheneOS/Storage Scopes, algunos fabricantes) la pantalla de
     * "acceso a todos los archivos" no existe o no devuelve resultado y
     * la llamada quedaba colgada. Si all-files está concedido, el modo de
     * ruta real se activa solo en pickDownloadDirResult.
     */
    @PluginMethod
    public void pickDownloadDir(PluginCall call) {
        if (Build.VERSION.SDK_INT < 30
                && getPermissionState("storageWrite") != PermissionState.GRANTED) {
            requestPermissionForAlias("storageWrite", call, "storagePermCallback");
            return;
        }
        launchDirPicker(call);
    }

    @PermissionCallback
    private void storagePermCallback(PluginCall call) {
        if (call == null) return;
        // Concedido o no, el picker se abre igualmente: sin permiso de
        // escritura se entra en modo SAF (funciona igual para descargas).
        launchDirPicker(call);
    }

    private void launchDirPicker(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickDownloadDirResult");
        } catch (Exception e) {
            // Sin DocumentsUI o intent no resoluble: reject siempre — una
            // llamada que no se resuelve deja la UI girando para siempre.
            call.reject("No hay selector de carpetas disponible: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickDownloadDirResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            Uri uri = result != null && result.getData() != null ? result.getData().getData() : null;
            Log.i(TAG, "pickDownloadDir result: uri=" + uri);
            if (uri == null) { call.reject("cancelled"); return; }
            try {
                getContext().getContentResolver().takePersistableUriPermission(uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) {}
            storeDownloadDir(uri, call);
        } catch (Throwable t) {
            // El callback nunca puede escapar sin resolver/rechazar.
            call.reject("No se pudo usar la carpeta: " + t.getMessage());
        }
    }

    /**
     * Persiste la carpeta elegida con un picker externo (el SAF tree picker
     * vive en el plugin exoplayer — su activity-result está probado en
     * dispositivos donde el de este plugin no devuelve resultado). Acepta
     * "treeUri" (content://.../tree/...): si hay acceso a rutas reales se
     * guarda la ruta; si no, la URI SAF en modo árbol.
     */
    @PluginMethod
    public void setDownloadDir(PluginCall call) {
        String treeUri = call.getString("treeUri");
        if (treeUri == null || !treeUri.startsWith("content://")) {
            call.reject("treeUri inválida");
            return;
        }
        try {
            storeDownloadDir(Uri.parse(treeUri), call);
        } catch (Throwable t) {
            call.reject("No se pudo usar la carpeta: " + t.getMessage());
        }
    }

    private void storeDownloadDir(Uri uri, PluginCall call) {
        String path = treeUriToPath(uri);
        boolean rawAccess = Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : getPermissionState("storageWrite") == PermissionState.GRANTED;
        android.content.SharedPreferences.Editor ed =
                getContext().getSharedPreferences(PREFS, 0).edit();
        JSObject ret = new JSObject();
        if (path != null && rawAccess) {
            // Validar la ruta en un hilo con timeout: en un montaje stale
            // (SD/USB que el sistema aún muestra pero que no responde)
            // mkdirs()/canWrite() bloquean para siempre y la llamada jamás
            // resolvía — la UI se quedaba girando sin mensaje. Si el FS no
            // contesta en 3s, se cae a modo árbol SAF, que no toca rutas.
            boolean[] ok = { false };
            Thread t = new Thread(() -> {
                try {
                    File dir = new File(path);
                    dir.mkdirs();
                    ok[0] = dir.isDirectory() && dir.canWrite();
                } catch (Throwable ignored) {}
            });
            t.setDaemon(true);
            t.start();
            try {
                t.join(3000);
            } catch (InterruptedException ignored) {}
            if (!ok[0]) {
                if (!t.isAlive()) {
                    call.reject("Sin permiso de escritura en esa carpeta");
                    return;
                }
                Log.w(TAG, "validación de carpeta sin respuesta (3s) — usando modo árbol SAF");
                t.interrupt();
                ed.putString("download_tree", uri.toString()).remove("download_dir").apply();
                ret.put("path", uri.toString());
                ret.put("treeMode", true);
            } else {
                ed.putString("download_dir", path).remove("download_tree").apply();
                ret.put("path", path);
                ret.put("treeMode", false);
            }
        } else {
            // Modo SAF: sin acceso a rutas reales — la URI persistida basta
            // para leer/escribir vía ContentResolver.
            ed.putString("download_tree", uri.toString()).remove("download_dir").apply();
            ret.put("path", uri.toString());
            ret.put("treeMode", true);
        }
        ret.put("custom", true);
        call.resolve(ret);
    }

    // content://…/tree/primary:Descargas/X → /storage/emulated/0/Descargas/X
    // …/tree/ABCD-1234:X → /storage/ABCD-1234/X (SD/USB OTG).
    private static String treeUriToPath(Uri uri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(uri);
            if (docId == null) return null;
            String[] parts = docId.split(":", 2);
            String rel = parts.length > 1 ? parts[1] : "";
            if ("primary".equalsIgnoreCase(parts[0])) {
                return new File(Environment.getExternalStorageDirectory(), rel).getAbsolutePath();
            }
            // Do not call exists()/isDirectory() here: a stale SD/USB mount
            // can block filesystem metadata calls indefinitely, before the
            // bounded writable-path validation below gets a chance to run.
            return new File("/storage/" + parts[0], rel).getAbsolutePath();
        } catch (Throwable ignored) {}
        return null;
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        final Integer season = call.getInt("season");
        final Integer episode = call.getInt("episode");
        final Integer fileIndexArg = call.getInt("fileIndex");
        final String torrentUrl = url;

        new Thread(() -> {
            try {
                requireWarpTunnel();
                SessionManager sm = ensureSession();
                stopTorrentInternal();
                httpDlCancel = false;
                startProgressPoll();

                TorrentInfo ti = fetchTorrentInfo(torrentUrl, sm);
                torrentInfo = ti;
                FileStorage fs = ti.files();
                int idx = (fileIndexArg != null && fileIndexArg >= 0 && fileIndexArg < fs.numFiles())
                        ? fileIndexArg
                        : pickFileIndex(fs, season, episode);
                if (idx < 0) throw new Exception("El torrent no contiene un archivo de vídeo");
                selectedFileIndex = idx;
                fileOffset = fs.fileOffset(idx);
                fileSize = fs.fileSize(idx);
                pieceLength = ti.pieceLength();
                lastFilePiece = (int) ((fileOffset + fileSize - 1) / pieceLength);

                File dir = downloadsDir();
                dir.mkdirs();
                // Torrents de un solo archivo caerían PLANOS en downloads/,
                // indistinguibles de un downloadHttp — se anidan bajo _t/
                // para que collectVideoFiles les exija el marcador .done
                // (un parcial abortado a medias no se lista como completo).
                String fp = fs.filePath(idx);
                saveDir = (fp.contains("/") || fp.contains("\\")) ? dir : new File(dir, "_t");
                saveDir.mkdirs();

                // Si ya está completo en disco, no añadir nada a la sesión.
                mediaFile = new File(saveDir, fp);
                String canonSave = dir.getCanonicalPath();
                if (!mediaFile.getCanonicalPath().startsWith(canonSave + File.separator)) {
                    throw new Exception("ruta de archivo fuera del directorio de descarga");
                }
                // length()==fileSize NO basta: libtorrent preasigna el fichero
                // (sparse) y una descarga a medias ya informa el tamaño final.
                // El marcador .done lo escribe currentStatus() al llegar a
                // progress==1 — solo él certifica que los bytes están todos.
                if (mediaFile.exists() && mediaFile.length() == fileSize && doneMarker(mediaFile).exists()) {
                    JSObject done = new JSObject();
                    done.put("name", fs.filePath(idx));
                    done.put("path", mediaFile.getAbsolutePath());
                    done.put("sizeBytes", fileSize);
                    done.put("infoHash", ti.infoHash().toHex());
                    done.put("fileIndex", idx);
                    done.put("complete", true);
                    call.resolve(done);
                    return;
                }

                Priority[] pri = new Priority[fs.numFiles()];
                Arrays.fill(pri, Priority.IGNORE);
                pri[idx] = Priority.DEFAULT;
                sm.download(ti, saveDir, null, pri, null, new torrent_flags_t());

                th = null;
                for (int i = 0; i < 100 && th == null; i++) {
                    th = sm.find(ti.infoHash());
                    if (th == null) Thread.sleep(100);
                }
                if (th == null) throw new Exception("No se pudo añadir el torrent a la sesión");
                th.resume();

                JSObject ret = new JSObject();
                ret.put("name", fs.filePath(idx));
                ret.put("path", mediaFile.getAbsolutePath());
                ret.put("sizeBytes", fileSize);
                ret.put("infoHash", ti.infoHash().toHex());
                ret.put("fileIndex", idx);
                ret.put("complete", false);
                call.resolve(ret);

                // Modo SAF: el motor solo puede escribir en disco real, así
                // que el archivo baja al interno y al completarse se copia
                // al árbol elegido por el usuario y se borra el original.
                final Uri tree = downloadTree();
                final File src = mediaFile;
                // Capturar el handle AHORA: leer el campo `th` dentro del hilo
                // observaría el torrent de una descarga posterior y el archivo
                // nunca se copiaría al árbol SAF.
                final TorrentHandle handle = th;
                if (tree != null) {
                    new Thread(() -> {
                        try {
                            // Deadline global: un torrent estancado al 99% no
                            // debe mantener el hilo vivo para siempre.
                            long deadline = System.currentTimeMillis() + 2L * 60 * 60 * 1000;
                            for (;;) {
                                if (handle == null || !handle.isValid() || httpDlCancel) return;
                                if (handle.status().progress() >= 1.0f) break;
                                if (System.currentTimeMillis() > deadline) {
                                    Log.w(TAG, "copia SAF: espera agotada (torrent estancado)");
                                    return;
                                }
                                Thread.sleep(2000);
                            }
                            android.content.ContentResolver cr = getContext().getContentResolver();
                            Uri parent = DocumentsContract.buildDocumentUriUsingTree(
                                    tree, DocumentsContract.getTreeDocumentId(tree));
                            String outName = src.getName();
                            Uri doc = DocumentsContract.createDocument(
                                    cr, parent, "application/octet-stream", outName);
                            if (doc == null) return;
                            try (InputStream cin = new java.io.FileInputStream(src);
                                 java.io.OutputStream cout = cr.openOutputStream(doc, "w")) {
                                byte[] cb = new byte[128 * 1024];
                                int crd;
                                while ((crd = cin.read(cb)) >= 0) cout.write(cb, 0, crd);
                            }
                            src.delete();
                            doneMarker(src).delete();
                        } catch (Throwable t) {
                            Log.e(TAG, "copia a carpeta SAF fallida (queda en interno)", t);
                        }
                    }, "torrent-tree-copy").start();
                }
            } catch (Exception e) {
                Log.e(TAG, "download failed", e);
                cleanupTorrent();
                call.reject("Torrent: " + e.getMessage());
            }
        }, "torrent-download").start();
    }

    /** Lista los vídeos completados o en progreso del directorio de descargas. */
    @PluginMethod
    public void listDownloads(PluginCall call) {
        JSArray files = new JSArray();
        String error = null;
        try {
            // Todas las raíces conocidas (ver downloadRoots): el dir activo,
            // el interno por si downloadsDir() apuntó a otro sitio, el legacy
            // getExternalFilesDir y la custom aunque ahora no sea escribible.
            java.util.Set<String> seenRoots = new HashSet<>();
            for (File root : downloadRoots()) {
                try {
                    if (!seenRoots.add(root.getCanonicalPath())) continue;
                    collectVideoFiles(root, root, files);
                } catch (Throwable ignored) {}
            }
            // La query del árbol SAF va al DocumentsProvider: un montaje
            // stale (SD/USB zombi) bloquea cr.query para siempre — hilo con
            // timeout como en downloadVolumes.
            java.util.concurrent.ExecutorService ex =
                    java.util.concurrent.Executors.newSingleThreadExecutor();
            try {
                ex.submit(() -> collectTreeVideos(files))
                        .get(4, java.util.concurrent.TimeUnit.SECONDS);
            } catch (java.util.concurrent.TimeoutException te) {
                Log.w(TAG, "listDownloads: query SAF no responde (montaje stale)");
                error = "La carpeta elegida no responde (almacenamiento inaccesible)";
            } catch (Exception e) {
                error = e.getMessage();
            } finally {
                ex.shutdownNow();
            }
        } catch (Throwable t) {
            error = t.getMessage();
        }
        JSObject ret = new JSObject().put("files", files);
        if (error != null) ret.put("error", error);
        call.resolve(ret);
    }

    // Vídeos dentro del árbol SAF elegido (modo sin all-files): se listan
    // por DocumentsContract y su "path" es la URI content:// — playLocalFile
    // ya sabe reproducir esas URIs.
    private void collectTreeVideos(JSArray out) {
        Uri tree = downloadTree();
        if (tree == null) return;
        try {
            android.content.ContentResolver cr = getContext().getContentResolver();
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(
                    tree, DocumentsContract.getTreeDocumentId(tree));
            try (android.database.Cursor c = cr.query(children, new String[] {
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
                if (c == null) return;
                while (c.moveToNext()) {
                    String name = c.getString(1);
                    long size = c.getLong(2);
                    if (name == null || !isMediaFile(name.toLowerCase(Locale.ROOT)) || size <= 0) continue;
                    Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0));
                    JSObject o = new JSObject();
                    o.put("name", name);
                    o.put("path", doc.toString());
                    o.put("size", size);
                    out.put(o);
                }
            }
        } catch (Throwable ignored) {}
    }

    private void collectVideoFiles(File root, File dir, JSArray out) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File f : children) {
            if (f.isDirectory()) { collectVideoFiles(root, f, out); continue; }
            String name = f.getName().toLowerCase(Locale.ROOT);
            if (!isMediaFile(name) || f.length() <= 0) continue;
            // Los archivos anidados los crea el motor torrent (layout del
            // torrent = subdir). Un parcial sparse sin .done NO se lista —
            // una descarga abortada a medias aparecía como completada.
            // Los archivos planos (downloadHttp, .part→rename) sí valen.
            if (!dir.equals(root) && !doneMarker(f).exists()) continue;
            JSObject o = new JSObject();
            String rel = root.toURI().relativize(f.toURI()).getPath();
            o.put("name", rel != null ? rel : f.getName());
            o.put("path", f.getAbsolutePath());
            o.put("size", f.length());
            out.put(o);
        }
    }

    /** Borra un archivo del directorio de descargas (path de listDownloads). */
    @PluginMethod
    public void deleteDownload(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.reject("path is required");
            return;
        }
        try {
            // URIs SAF (modo árbol): se borran por DocumentsContract.
            if (path.startsWith("content://")) {
                boolean deleted = DocumentsContract.deleteDocument(
                        getContext().getContentResolver(), Uri.parse(path));
                call.resolve(new JSObject().put("deleted", deleted));
                return;
            }
            File f = new File(path);
            String canonPath = f.getCanonicalPath();
            // Contención: solo dentro de alguna raíz de descargas conocida
            // (el dir activo, interno, legacy o la custom configurada — las
            // raíces alternan en caliente y el archivo puede vivir en otra).
            boolean inRoot = false;
            for (File root : downloadRoots()) {
                try {
                    String canon = root.getCanonicalPath();
                    if (canonPath.startsWith(canon + File.separator)
                            || canonPath.equals(canon)) {
                        inRoot = true;
                        break;
                    }
                } catch (Throwable ignored) {}
            }
            if (!inRoot) {
                call.reject("ruta fuera del directorio de descargas");
                return;
            }
            boolean deleted = f.exists() && f.delete();
            try { doneMarker(f).delete(); } catch (Throwable ignored) {}
            // Limpiar carpetas vacías del pack (sin salirse de la raíz).
            File parent = f.getParentFile();
            while (parent != null) {
                String pCanon = parent.getCanonicalPath();
                boolean isRoot = false;
                for (File root : downloadRoots()) {
                    try {
                        if (pCanon.equals(root.getCanonicalPath())) { isRoot = true; break; }
                    } catch (Throwable ignored) {}
                }
                if (isRoot || !parent.delete()) break;
                parent = parent.getParentFile();
            }
            call.resolve(new JSObject().put("deleted", deleted));
        } catch (Exception e) {
            call.reject("delete failed: " + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Descarga directa http(s): enlaces de vídeo progresivo (mp4/mkv/debrid
    // desbloqueado). Mismo directorio y eventos 'torrentProgress' que la
    // descarga torrent. HLS (m3u8) no aplica — solo archivos completos.
    // El .part evita que listDownloads lo muestre hasta terminar.
    // ------------------------------------------------------------------

    private volatile boolean httpDlCancel = false;

    private static String sanitizeName(String name) {
        if (name == null) return null;
        // Sin separadores de ruta ni caracteres que rompen filesystems.
        String s = name.replaceAll("[\\\\/:*?\"<>|]", " ").trim().replaceAll("\\s+", " ");
        if (s.isEmpty() || s.equals(".") || s.equals("..")) return null;
        if (s.length() > 120) s = s.substring(0, 120).trim();
        return s;
    }

    private static String basenameFromUrl(String url) {
        try {
            String p = new URL(url).getPath();
            int i = p.lastIndexOf('/');
            String b = i >= 0 ? p.substring(i + 1) : p;
            b = java.net.URLDecoder.decode(b, "UTF-8");
            return b.isEmpty() ? null : b;
        } catch (Throwable e) {
            return null;
        }
    }

    /** Marcador "<file>.done": lo crea currentStatus() cuando progress==1. */
    private static File doneMarker(File mediaFile) {
        return new File(mediaFile.getPath() + ".done");
    }

    private static String extOf(String name) {
        int i = name != null ? name.lastIndexOf('.') : -1;
        return (i > 0 && i < name.length() - 1) ? name.substring(i + 1).toLowerCase(Locale.ROOT) : null;
    }

    private void emitHttpProgress(String state, double progress, long done, long total, long rate, String fileName) {
        JSObject o = new JSObject();
        o.put("state", state);
        o.put("progress", progress);
        o.put("downloadRate", rate);
        o.put("uploadRate", 0);
        o.put("peers", 0);
        o.put("seeds", 0);
        o.put("totalDone", done);
        o.put("totalSize", total);
        o.put("fileName", fileName);
        try { notifyListeners("torrentProgress", o); } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void downloadHttp(PluginCall call) {
        final String url = call.getString("url");
        final String nameArg = call.getString("name");
        final String audioUrl = call.getString("audioUrl");
        final JSObject headers = call.getObject("headers");
        // direct=true: red física, ignorando el proxy WARP. YouTube lo exige:
        // la resolución NewPipe ya sale directa y googlevideo rechaza el
        // egress de Cloudflare (403 / cortes de stream).
        // direct clampeado bajo kill-switch: un `direct` durante fail-closed
        // salía con la IP real justo donde el usuario prometió bloquear.
        final boolean direct = call.getBoolean("direct") == Boolean.TRUE
                && !CloudProxyPlugin.isFailClosed();
        if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            call.reject("url http(s) requerida");
            return;
        }
        // Anti-SSRF: la URL puede venir de contenido remoto (debrid, página
        // scrapeada) — loopback/link-local nunca es una descarga legítima
        // (alcanzaría el sync-server :8765 o el propio servidor torrent).
        try {
            String dlHost = new java.net.URL(url).getHost().toLowerCase(java.util.Locale.ROOT).replaceAll("\\.$", "");
            if (dlHost.equals("localhost") || dlHost.equals("::1") || dlHost.equals("[::1]")
                    || dlHost.matches("^(127\\.|0\\.|169\\.254\\.).*")) {
                call.reject("url local no permitida");
                return;
            }
        } catch (Exception ignored) {}
        if (audioUrl != null && !audioUrl.startsWith("https://") && !audioUrl.startsWith("http://")) {
            call.reject("audioUrl http(s) requerida");
            return;
        }

        new Thread(() -> {
            File part = null;
            Uri partDoc = null;
            boolean finished = false;
            try {
                // Mismo slot único que download(): una cosa bajando a la vez.
                stopTorrentInternal();
                httpDlCancel = false;

                String fname = sanitizeName(nameArg);
                if (fname == null) fname = sanitizeName(basenameFromUrl(url));
                if (fname == null) fname = "video";
                // Extensión de vídeo garantizada (debrid URLs suelen acabar sin ella).
                String urlExt = extOf(sanitizeName(basenameFromUrl(url)));
                String nameExt = extOf(fname);
                if (nameExt == null || !isMediaFile("x." + nameExt)) {
                    fname = fname.replaceAll("\\.[^.]*$", "")
                            + "." + (urlExt != null && isMediaFile("x." + urlExt) ? urlExt : "mp4");
                }

                final Uri tree = downloadTree();
                File out = null;
                if (tree != null) {
                    // Modo SAF: .part para no listar descargas a medias, y
                    // renameDocument al final (mismo patrón que el archivo).
                    android.content.ContentResolver cr = getContext().getContentResolver();
                    Uri parent = DocumentsContract.buildDocumentUriUsingTree(
                            tree, DocumentsContract.getTreeDocumentId(tree));
                    partDoc = DocumentsContract.createDocument(
                            cr, parent, "application/octet-stream", fname + ".part");
                    if (partDoc == null) throw new Exception("no se pudo crear el archivo en la carpeta elegida");
                } else {
                    File dir = downloadsDir();
                    dir.mkdirs();
                    out = new File(dir, fname);
                    String canonSave = dir.getCanonicalPath();
                    if (!out.getCanonicalPath().startsWith(canonSave + File.separator)) {
                        throw new Exception("ruta de archivo fuera del directorio de descarga");
                    }
                    part = new File(dir, fname + ".part");
                }

                if (audioUrl != null) {
                    // Pareja video-only + audio-only (YouTube ya no sirve
                    // progresivos muxed a este cliente): dos bajadas a .part
                    // y MediaMuxer las junta en un mp4 con audio.
                    runHttpPairDownload(url, audioUrl, headers, fname, tree, out, call, direct);
                    return;
                }

                // Conexión (respeta el proxy de sistema — WARP — vía propiedades Java).
                HttpURLConnection conn = openHttpConn(url, headers);

                long total = conn.getContentLengthLong();
                if (out != null && out.exists() && total > 0 && out.length() == total) {
                    conn.disconnect();
                    JSObject done = new JSObject();
                    done.put("name", fname);
                    done.put("path", out.getAbsolutePath());
                    done.put("sizeBytes", out.length());
                    done.put("complete", true);
                    call.resolve(done);
                    return;
                }
                if (out != null && out.exists()) out.delete();
                if (part != null && part.exists()) part.delete();
                // Fallar pronto y con mensaje claro mejor que a mitad de 40 GB.
                if (part != null && total > 0
                        && part.getParentFile().getUsableSpace() < total + (100L << 20)) {
                    conn.disconnect();
                    throw new Exception("espacio insuficiente en el dispositivo");
                }

                emitHttpProgress("downloading", 0, 0, Math.max(total, 0), 0, fname);
                call.resolve(new JSObject()
                        .put("name", fname)
                        .put("path", tree != null ? partDoc.toString() : out.getAbsolutePath())
                        .put("sizeBytes", Math.max(total, 0))
                        .put("complete", false));

                InputStream in = conn.getInputStream();
                java.io.OutputStream fos = tree != null
                        ? getContext().getContentResolver().openOutputStream(partDoc, "w")
                        : new java.io.FileOutputStream(part);
                if (fos == null) throw new Exception("no se pudo abrir el destino de la descarga");
                byte[] buf = new byte[64 * 1024];
                long doneBytes = 0, lastEmit = 0, lastBytes = 0;
                int r;
                try {
                    while ((r = in.read(buf)) >= 0) {
                        if (httpDlCancel) throw new Exception("descarga cancelada");
                        fos.write(buf, 0, r);
                        doneBytes += r;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 1000) {
                            long rate = (doneBytes - lastBytes) * 1000 / Math.max(now - lastEmit, 1);
                            double prog = total > 0 ? Math.min(doneBytes / (double) total, 1.0) : 0;
                            emitHttpProgress("downloading", prog, doneBytes, Math.max(total, 0), rate, fname);
                            lastEmit = now; lastBytes = doneBytes;
                        }
                    }
                    fos.flush();
                } finally {
                    try { fos.close(); } catch (Throwable ignored) {}
                    try { in.close(); } catch (Throwable ignored) {}
                    conn.disconnect();
                }
                if (total > 0 && doneBytes < total) throw new Exception("descarga incompleta: " + doneBytes + " de " + total);
                if (tree != null) {
                    DocumentsContract.renameDocument(
                            getContext().getContentResolver(), partDoc, fname);
                } else if (!part.renameTo(out)) {
                    // renameTo falla en algunos filesystems: copiar + borrar.
                    try (InputStream pin = new java.io.FileInputStream(part);
                         java.io.FileOutputStream pout = new java.io.FileOutputStream(out)) {
                        byte[] cb = new byte[64 * 1024];
                        int cr;
                        while ((cr = pin.read(cb)) >= 0) pout.write(cb, 0, cr);
                    }
                    part.delete();
                }
                finished = true;
                emitHttpProgress("finished", 1.0, doneBytes, Math.max(total, doneBytes), 0, fname);
            } catch (Exception e) {
                Log.e(TAG, "downloadHttp failed: " + e.getMessage());
                emitHttpProgress("error", 0, 0, 0, 0, "");
                call.reject("Descarga: " + e.getMessage());
            } finally {
                // Un .part a medias (fallo/cancelación) no debe quedarse ocupando disco.
                if (!finished) {
                    try { if (part != null && part.exists()) part.delete(); } catch (Throwable ignored) {}
                    try {
                        if (partDoc != null) DocumentsContract.deleteDocument(
                                getContext().getContentResolver(), partDoc);
                    } catch (Throwable ignored) {}
                }
            }
        }, "http-download").start();
    }

    // Cliente OkHttp para descargas `direct` (red física): el proxySelector
    // NO_PROXY SÍ bypassa el ProxyController de WARP (URL.openConnection
    // (NO_PROXY) no bastaba — googlevideo seguía saliendo por el túnel).
    private static final okhttp3.OkHttpClient directHttpClient = new okhttp3.OkHttpClient.Builder()
            .proxySelector(new java.net.ProxySelector() {
                @Override
                public java.util.List<java.net.Proxy> select(java.net.URI uri) {
                    return java.util.Collections.singletonList(java.net.Proxy.NO_PROXY);
                }
                @Override
                public void connectFailed(java.net.URI uri, java.net.SocketAddress sa, java.io.IOException e) {}
            })
            .connectTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(30, java.util.concurrent.TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build();

    // Conexión con redirects manuales (así se controlan las cabeceras de auth)
    // — respeta el proxy de sistema (WARP) vía propiedades Java.
    private HttpURLConnection openHttpConn(String url, JSObject headers) throws Exception {
        String current = url;
        final String originHost = new URL(url).getHost();
        HttpURLConnection conn = null;
        for (int hop = 0; hop <= 5; hop++) {
            URL u = new URL(current);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");
            final boolean sameHost = originHost.equalsIgnoreCase(u.getHost());
            if (headers != null) {
                java.util.Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    // Nunca reenviar credenciales a otro host tras un redirect.
                    if (!sameHost && (k.equalsIgnoreCase("Authorization")
                            || k.equalsIgnoreCase("Cookie")
                            || k.equalsIgnoreCase("Proxy-Authorization"))) continue;
                    try {
                        String v = headers.getString(k);
                        if (v != null) conn.setRequestProperty(k, v);
                    } catch (Throwable ignored) {}
                }
            }
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null) throw new Exception("redirect sin Location");
                current = new URL(new URL(current), loc).toString();
                conn = null;
                continue;
            }
            if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
            break;
        }
        if (conn == null) throw new Exception("demasiados redirects");
        return conn;
    }

    // Baja una URL a un .part emitiendo progreso ponderado
    // (base + prog*scale — la pareja video+audio comparte la barra).
    private long fetchHttp(String url, JSObject headers, File part,
            double progBase, double progScale, String fname, boolean direct) throws Exception {
        return fetchHttp(url, headers, part, progBase, progScale, fname, direct, null, 0);
    }

    // Variante con slots de progreso compartido: cuando `pairProg` no es null,
    // cada stream escribe SOLO su fracción ponderada en su slot y el evento
    // emite la SUMA — así la barra de la pareja es monótona (sin saltos
    // 0↔86% al alternar emisores).
    private long fetchHttp(String url, JSObject headers, File part,
            double progBase, double progScale, String fname, boolean direct,
            double[] pairProg, int pairIdx) throws Exception {
        if (direct) return fetchHttpDirect(url, headers, part, progBase, progScale, fname, pairProg, pairIdx);
        HttpURLConnection conn = openHttpConn(url, headers);
        long total = conn.getContentLengthLong();
        if (part != null && total > 0
                && part.getParentFile().getUsableSpace() < total + (100L << 20)) {
            conn.disconnect();
            throw new Exception("espacio insuficiente en el dispositivo");
        }
        InputStream in = conn.getInputStream();
        java.io.OutputStream fos = new java.io.FileOutputStream(part);
        byte[] buf = new byte[64 * 1024];
        long doneBytes = 0, lastEmit = 0, lastBytes = 0;
        int r;
        try {
            while ((r = in.read(buf)) >= 0) {
                if (httpDlCancel) throw new Exception("descarga cancelada");
                fos.write(buf, 0, r);
                doneBytes += r;
                long now = System.currentTimeMillis();
                if (now - lastEmit >= 1000) {
                    long rate = (doneBytes - lastBytes) * 1000 / Math.max(now - lastEmit, 1);
                    double prog = total > 0 ? Math.min(doneBytes / (double) total, 1.0) : 0;
                    double shown;
                    if (pairProg != null) {
                        pairProg[pairIdx] = prog * progScale;
                        shown = progBase + pairProg[0] + pairProg[1];
                    } else {
                        shown = progBase + prog * progScale;
                    }
                    emitHttpProgress("downloading", shown,
                            doneBytes, Math.max(total, 0), rate, fname);
                    lastEmit = now; lastBytes = doneBytes;
                }
            }
            fos.flush();
        } finally {
            try { fos.close(); } catch (Throwable ignored) {}
            try { in.close(); } catch (Throwable ignored) {}
            conn.disconnect();
        }
        if (total > 0 && doneBytes < total) {
            throw new Exception("descarga incompleta: " + doneBytes + " de " + total);
        }
        return Math.max(total, doneBytes);
    }

    // Variante `direct` por OkHttp: red física garantizada (proxySelector
    // NO_PROXY bypassa el override de WARP — ver directHttpClient).
    // REANUDA con Range ante cortes: googlevideo cierra la conexión a mitad
    // de stream ("unexpected end of stream") — se reabre con
    // "Range: bytes=<done>-" y se sigue appendeando al .part.
    private long fetchHttpDirect(String url, JSObject headers, File part,
            double progBase, double progScale, String fname,
            double[] pairProg, int pairIdx) throws Exception {
        long doneBytes = 0, total = -1;
        long lastEmit = 0, lastBytes = 0;
        Exception lastErr = null;
        for (int attempt = 0; attempt < 10; attempt++) {
            if (httpDlCancel) throw new Exception("descarga cancelada");
            if (attempt > 0) {
                try { Thread.sleep(Math.min(1500L * attempt, 8000)); } catch (InterruptedException ignored) {}
            }
            okhttp3.Request.Builder rb = new okhttp3.Request.Builder().url(url)
                    .header("User-Agent", "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36")
                    .get();
            if (headers != null) {
                java.util.Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    try {
                        String v = headers.getString(k);
                        if (v != null) rb.header(k, v);
                    } catch (Throwable ignored) {}
                }
            }
            if (doneBytes > 0) rb.header("Range", "bytes=" + doneBytes + "-");
            try (okhttp3.Response resp = directHttpClient.newCall(rb.build()).execute()) {
                if (resp.code() == 416 && total > 0 && doneBytes >= total) break; // ya estaba entero
                if (!resp.isSuccessful()) throw new Exception("HTTP " + resp.code());
                if (resp.body() == null) throw new Exception("respuesta sin cuerpo");
                // 206 (Range) o 200 (reinicio): si el server ignora el Range,
                // se trunca el .part y se baja desde cero.
                boolean resumed = resp.code() == 206;
                if (!resumed) doneBytes = 0;
                long thisTotal = resp.body().contentLength();
                if (thisTotal > 0) total = resumed ? doneBytes + thisTotal : thisTotal;
                if (part != null && total > 0
                        && part.getParentFile().getUsableSpace() < total + (100L << 20)) {
                    throw new Exception("espacio insuficiente en el dispositivo");
                }
                okio.BufferedSource src = resp.body().source();
                java.io.OutputStream fos = new java.io.FileOutputStream(part, resumed);
                byte[] buf = new byte[64 * 1024];
                int r;
                try {
                    while ((r = src.read(buf)) >= 0) {
                        if (httpDlCancel) throw new Exception("descarga cancelada");
                        fos.write(buf, 0, r);
                        doneBytes += r;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 1000) {
                            long rate = (doneBytes - lastBytes) * 1000 / Math.max(now - lastEmit, 1);
                            double prog = total > 0 ? Math.min(doneBytes / (double) total, 1.0) : 0;
                            double shown;
                            if (pairProg != null) {
                                pairProg[pairIdx] = prog * progScale;
                                shown = progBase + pairProg[0] + pairProg[1];
                            } else {
                                shown = progBase + prog * progScale;
                            }
                            emitHttpProgress("downloading", shown,
                                    doneBytes, Math.max(total, 0), rate, fname);
                            lastEmit = now; lastBytes = doneBytes;
                        }
                    }
                    fos.flush();
                } finally {
                    try { fos.close(); } catch (Throwable ignored) {}
                }
            } catch (Exception e) {
                lastErr = e;
                String m = String.valueOf(e.getMessage());
                if (m.contains("cancelada") || m.contains("espacio insuficiente")
                        || m.matches("HTTP 4\\d\\d")) throw e;
                continue; // reintenta con Range desde doneBytes
            }
            if (total > 0 && doneBytes >= total) return doneBytes;
            if (total <= 0) return doneBytes;
            lastErr = new Exception("descarga incompleta: " + doneBytes + " de " + total);
        }
        throw lastErr != null ? lastErr : new Exception("descarga incompleta tras reintentos");
    }

    // Baja video-only + audio-only a .part y los junta en el destino con
    // MediaMuxer (mp4 — YouTube muxa-compatible: avc1/hevc + aac). El mux se
    // hace en cacheDir y luego se copia/renombra al destino real, que puede
    // ser un documento SAF sin path directo.
    private void runHttpPairDownload(String url, String audioUrl, JSObject headers,
            String fname, Uri tree, File out, PluginCall call, boolean direct) {
        File vPart = null, aPart = null, muxTmp = null;
        Uri outDoc = null;
        boolean finished = false;
        try {
            File cache = new File(getContext().getCacheDir(), "dlmux");
            cache.mkdirs();
            vPart = new File(cache, "v.part");
            aPart = new File(cache, "a.part");
            muxTmp = new File(cache, "mux.mp4");

            emitHttpProgress("downloading", 0, 0, 0, 0, fname);
            call.resolve(new JSObject()
                    .put("name", fname)
                    .put("path", out != null ? out.getAbsolutePath() : fname)
                    .put("sizeBytes", 0)
                    .put("complete", false));

            // Vídeo y audio EN PARALELO: googlevideo limita por conexión —
            // dos sockets casi duplican la velocidad total de la pareja.
            // Progreso combinado monótono: el vídeo pesa 85% de la barra y el
            // audio 12% (el 3% restante es el mux). Cada hilo escribe solo su
            // fracción en su slot y el evento emite la suma.
            final double[] pairProg = { 0.0, 0.0 };
            final Exception[] audioErr = { null };
            final long[] aBytesRef = { 0 };
            final File aPartF = aPart;
            Thread audioThread = new Thread(() -> {
                try {
                    aBytesRef[0] = fetchHttp(audioUrl, headers, aPartF, 0.0, 0.12, fname, direct, pairProg, 1);
                } catch (Exception e) {
                    audioErr[0] = e;
                }
            }, "http-download-audio");
            audioThread.setDaemon(true);
            audioThread.start();
            long vBytes;
            try {
                vBytes = fetchHttp(url, headers, vPart, 0.0, 0.85, fname, direct, pairProg, 0);
            } catch (Exception e) {
                // El vídeo falló → cortar también la bajada del audio.
                httpDlCancel = true;
                try { audioThread.join(30000); } catch (InterruptedException ignored) {}
                throw e;
            }
            try { audioThread.join(); } catch (InterruptedException ignored) {}
            if (audioErr[0] != null) throw audioErr[0];
            long aBytes = aBytesRef[0];
            emitHttpProgress("downloading", 0.97, 0, vBytes + aBytes, 0, fname);
            muxToMp4(vPart, aPart, muxTmp);

            if (tree != null) {
                android.content.ContentResolver cr = getContext().getContentResolver();
                Uri parent = DocumentsContract.buildDocumentUriUsingTree(
                        tree, DocumentsContract.getTreeDocumentId(tree));
                outDoc = DocumentsContract.createDocument(cr, parent, "video/mp4", fname);
                if (outDoc == null) throw new Exception("no se pudo crear el archivo en la carpeta elegida");
                try (InputStream in = new java.io.FileInputStream(muxTmp);
                     java.io.OutputStream os = cr.openOutputStream(outDoc, "w")) {
                    if (os == null) throw new Exception("no se pudo abrir el destino de la descarga");
                    byte[] b = new byte[64 * 1024];
                    int r;
                    while ((r = in.read(b)) >= 0) os.write(b, 0, r);
                }
            } else {
                if (out != null && out.exists()) out.delete();
                if (out == null || !muxTmp.renameTo(out)) {
                    // renameTo falla en algunos filesystems: copiar + borrar.
                    try (InputStream pin = new java.io.FileInputStream(muxTmp);
                         java.io.FileOutputStream pout = new java.io.FileOutputStream(out)) {
                        byte[] cb = new byte[64 * 1024];
                        int cr;
                        while ((cr = pin.read(cb)) >= 0) pout.write(cb, 0, cr);
                    }
                    muxTmp.delete();
                }
            }
            finished = true;
            long outSize = out != null && out.exists() ? out.length() : muxTmp.length();
            emitHttpProgress("finished", 1.0, outSize, Math.max(outSize, vBytes + aBytes), 0, fname);
        } catch (Exception e) {
            Log.e(TAG, "downloadHttp pair failed: " + e.getMessage());
            emitHttpProgress("error", 0, 0, 0, 0, "");
            // El call ya se resolvió al arrancar — el error llega por evento.
        } finally {
            try { if (vPart != null && vPart.exists()) vPart.delete(); } catch (Throwable ignored) {}
            try { if (aPart != null && aPart.exists()) aPart.delete(); } catch (Throwable ignored) {}
            try { if (muxTmp != null && muxTmp.exists()) muxTmp.delete(); } catch (Throwable ignored) {}
            if (!finished && outDoc != null) {
                try {
                    DocumentsContract.deleteDocument(getContext().getContentResolver(), outDoc);
                } catch (Throwable ignored) {}
            }
        }
    }

    private static int firstTrackOf(android.media.MediaExtractor ext, String prefix) {
        for (int i = 0; i < ext.getTrackCount(); i++) {
            String mime = ext.getTrackFormat(i).getString(android.media.MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith(prefix)) return i;
        }
        return -1;
    }

    private static void copyTrackToMuxer(android.media.MediaExtractor ext, int trackIdx,
            android.media.MediaMuxer muxer, int muxTrack) {
        ext.selectTrack(trackIdx);
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(512 * 1024);
        android.media.MediaCodec.BufferInfo info = new android.media.MediaCodec.BufferInfo();
        while (true) {
            info.offset = 0;
            int size = ext.readSampleData(buf, 0);
            if (size < 0) break;
            info.size = size;
            info.presentationTimeUs = ext.getSampleTime();
            info.flags = (ext.getSampleFlags()
                    & android.media.MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                            ? android.media.MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
            muxer.writeSampleData(muxTrack, buf, info);
            ext.advance();
        }
        ext.unselectTrack(trackIdx);
    }

    private static void muxToMp4(File videoFile, File audioFile, File out) throws Exception {
        android.media.MediaExtractor vExt = new android.media.MediaExtractor();
        android.media.MediaExtractor aExt = new android.media.MediaExtractor();
        android.media.MediaMuxer muxer = null;
        try {
            vExt.setDataSource(videoFile.getAbsolutePath());
            aExt.setDataSource(audioFile.getAbsolutePath());
            int vIdx = firstTrackOf(vExt, "video/");
            int aIdx = firstTrackOf(aExt, "audio/");
            if (vIdx < 0 || aIdx < 0) throw new Exception("streams sin pistas válidas para juntar");
            muxer = new android.media.MediaMuxer(out.getAbsolutePath(),
                    android.media.MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int vTrack = muxer.addTrack(vExt.getTrackFormat(vIdx));
            int aTrack = muxer.addTrack(aExt.getTrackFormat(aIdx));
            muxer.start();
            copyTrackToMuxer(vExt, vIdx, muxer, vTrack);
            copyTrackToMuxer(aExt, aIdx, muxer, aTrack);
            muxer.stop();
        } finally {
            try { if (muxer != null) muxer.release(); } catch (Throwable ignored) {}
            try { vExt.release(); } catch (Throwable ignored) {}
            try { aExt.release(); } catch (Throwable ignored) {}
        }
    }

    @Override
    protected void handleOnPause() {
        // App en background: pausar el swarm. ExoPlayer ya pausó el vídeo;
        // seguir descargando/subiendo quemaría datos y batería.
        // JNI pause() puede tardar → fuera del hilo de lifecycle.
        new Thread(() -> {
            try {
                TorrentHandle handle = th;
                if (running && handle != null && handle.isValid()) handle.pause();
            } catch (Throwable ignored) {}
        }, "torrent-pause").start();
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        new Thread(() -> {
            try {
                TorrentHandle handle = th;
                if (handle != null && handle.isValid()) handle.resume();
            } catch (Throwable ignored) {}
        }, "torrent-resume").start();
        super.handleOnResume();
    }

    @Override
    protected void handleOnDestroy() {
        stopTorrentInternal();
        // session.stop() es JNI potencialmente bloqueante — fuera del hilo
        // de lifecycle (misma precaución que pause() en handleOnPause).
        final SessionManager sm = session;
        session = null;
        if (sm != null) {
            new Thread(() -> {
                try { sm.stop(); } catch (Throwable ignored) {}
            }, "torrent-destroy").start();
        }
        progressExec.shutdownNow();
        super.handleOnDestroy();
    }

    // ------------------------------------------------------------------
    // Torrent lifecycle
    // ------------------------------------------------------------------

    private void stopTorrentInternal() {
        running = false;
        httpDlCancel = true;
        stopProgressPoll();
        cleanupTorrent();
    }

    private void cleanupTorrent() {
        try {
            if (serverSocket != null) { serverSocket.close(); }
        } catch (Throwable ignored) {}
        serverSocket = null;
        try {
            if (acceptThread != null) { acceptThread.interrupt(); }
        } catch (Throwable ignored) {}
        acceptThread = null;
        try {
            if (pool != null) { pool.shutdownNow(); }
        } catch (Throwable ignored) {}
        pool = null;
        synchronized (windowLock) { deadlinePieces.clear(); }
        try {
            if (session != null && th != null && th.isValid()) {
                // Sin DELETE_FILES: las piezas parciales quedan en caché y la
                // próxima apertura del mismo torrent reanuda al instante
                // (comportamiento tipo Stremio). evictSaveDir() poda por
                // antigüedad/tamaño en el siguiente start().
                session.remove(th);
            }
        } catch (Throwable e) {
            Log.w(TAG, "remove torrent failed: " + e.getMessage());
        }
        th = null;
        torrentInfo = null;
        mediaFile = null;
        selectedFileIndex = -1;
        servedPos = 0;
    }

    private int pickFileIndex(FileStorage fs, Integer season, Integer episode) {
        int n = fs.numFiles();
        int best = -1;
        int bestScore = -1;
        for (int i = 0; i < n; i++) {
            String name = fs.fileName(i).toLowerCase(Locale.ROOT);
            if (!isVideoFile(name)) continue;
            int score = 1;
            if (season != null && episode != null) {
                if (name.matches("(?s).*s0*" + season + "e0*" + episode + "[^0-9].*")) score += 100;
                else if (name.matches("(?s).*[ .\\-_]0*" + season + "x0*" + episode + "[^0-9].*")) score += 100;
                else if (name.matches("(?s).*cap[ií]tulo?[ .\\-_]*0*" + episode + "[^0-9].*")) score += 40;
                else if (season == 1 && name.matches("(?s).*[ .\\-_]e?0*" + episode + "[ .\\-_].*")) score += 10;
            }
            if (score > bestScore || (score == bestScore && best >= 0 && fs.fileSize(i) > fs.fileSize(best))) {
                best = i;
                bestScore = score;
            }
        }
        if (best < 0) {
            // No video files — fall back to the largest file in the torrent
            for (int i = 0; i < n; i++) {
                if (best < 0 || fs.fileSize(i) > fs.fileSize(best)) best = i;
            }
        }
        return best;
    }

    private static void deleteEmptyDirs(File dir) {
        File[] children = dir.listFiles();
        if (children != null) {
            for (File c : children) {
                if (c.isDirectory()) deleteEmptyDirs(c);
            }
        }
        File[] left = dir.listFiles();
        if (left == null || left.length == 0) dir.delete();
    }

    private static long dirSize(File f) {
        if (f.isFile()) return f.length();
        long total = 0;
        File[] children = f.listFiles();
        if (children != null) for (File c : children) total += dirSize(c);
        return total;
    }

    private static void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) for (File c : children) deleteRecursive(c);
        }
        f.delete();
    }

    // Poda de la caché de torrents: borra entradas con más de CACHE_MAX_AGE_MS
    // y luego las más viejas hasta quedar por debajo de CACHE_MAX_BYTES.
    private static void evictSaveDir(File dir) {
        try {
            File[] entries = dir.listFiles();
            if (entries == null) return;
            long now = System.currentTimeMillis();
            long total = 0;
            java.util.List<File> kept = new java.util.ArrayList<>();
            for (File e : entries) {
                if (now - e.lastModified() > CACHE_MAX_AGE_MS) {
                    deleteRecursive(e);
                } else {
                    kept.add(e);
                    total += dirSize(e);
                }
            }
            kept.sort((a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (File e : kept) {
                if (total <= CACHE_MAX_BYTES) break;
                total -= dirSize(e);
                deleteRecursive(e);
            }
        } catch (Throwable t) {
            Log.w(TAG, "cache eviction failed: " + t.getMessage());
        }
    }

    private static boolean isVideoFile(String name) {
        return name.matches(".*\\.(mp4|mkv|avi|m4v|wmv|mov|ts|mpg|mpeg|webm|flv|vob|m2ts)$");
    }

    private static boolean isAudioFile(String name) {
        return name.matches(".*\\.(m4a|aac|mp3|ogg|opus|weba|wav|flac)$");
    }

    // Vídeo O audio: naming de downloadHttp y listado de Descargas (una
    // descarga "solo audio" de YouTube no debe quedar invisible ni renombrada
    // a .mp4). pickFileIndex del torrent sigue usando isVideoFile a secas —
    // en un pack mixto hay que preferir el archivo de vídeo.
    private static boolean isMediaFile(String name) {
        return isVideoFile(name) || isAudioFile(name);
    }

    private byte[] downloadTorrentFile(String url) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            String proto = u.getProtocol();
            if (!proto.equals("http") && !proto.equals("https")) {
                throw new Exception("esquema no permitido: " + proto);
            }
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(TORRENT_DL_TIMEOUT_MS);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");
            conn.setRequestProperty("Accept", "application/x-bittorrent,application/octet-stream,*/*");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 400) throw new Exception("HTTP " + code + " descargando el .torrent");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int total = 0, r;
            try (InputStream in = conn.getInputStream()) {
                while ((r = in.read(buf)) >= 0) {
                    total += r;
                    if (total > MAX_TORRENT_BYTES) throw new Exception(".torrent demasiado grande");
                    bos.write(buf, 0, r);
                }
            }
            byte[] data = bos.toByteArray();
            if (data.length < 20 || data[0] != 'd') throw new Exception("El archivo descargado no es un .torrent válido");
            return data;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // ------------------------------------------------------------------
    // Piece scheduling
    // ------------------------------------------------------------------

    private void updateWindow(TorrentHandle handle, int startPiece) {
        synchronized (windowLock) {
            if (handle == null || handle != th || !handle.isValid()) return;
            java.util.Iterator<Integer> pending = deadlinePieces.iterator();
            while (pending.hasNext()) {
                int p = pending.next();
                if (p < startPiece || (long) p >= (long) startPiece + windowPieces || handle.havePiece(p)) {
                    try {
                        handle.resetPieceDeadline(p);
                        handle.piecePriority(p, Priority.DEFAULT);
                    } catch (Throwable ignored) {}
                    pending.remove();
                }
            }
            for (int i = 0; i < windowPieces; i++) {
                int p = startPiece + i;
                if (p > lastFilePiece) break;
                try {
                    if (!deadlinePieces.contains(p) && !handle.havePiece(p)) {
                        handle.piecePriority(p, Priority.TOP_PRIORITY);
                        handle.setPieceDeadline(p, i * 100);
                        deadlinePieces.add(p);
                    }
                } catch (Throwable ignored) {}
            }
        }
    }

    private boolean ensurePiece(TorrentHandle handle, int piece) throws InterruptedException {
        if (handle == null || handle != th || !handle.isValid()) return false;
        if (handle.havePiece(piece)) return true;
        updateWindow(handle, piece);
        long deadline = System.currentTimeMillis() + PIECE_TIMEOUT_MS;
        while (running && handle == th && handle.isValid()) {
            if (handle.havePiece(piece)) return true;
            if (System.currentTimeMillis() > deadline) {
                Log.w(TAG, "piece " + piece + " timed out");
                return false;
            }
            Thread.sleep(40);
        }
        return false;
    }

    // ------------------------------------------------------------------
    // Local HTTP server (Range-aware, piece-gated)
    // ------------------------------------------------------------------

    private void startHttpServer() throws Exception {
        final ServerSocket ss = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        serverSocket = ss;
        port = ss.getLocalPort();
        final ExecutorService exec = Executors.newFixedThreadPool(8);
        pool = exec;
        running = true;
        acceptThread = new Thread(() -> {
            // Capturar ss/exec: cleanupTorrent() anula los campos mientras este
            // hilo sigue en el while — usar los campos provocaba un NPE fatal.
            while (!ss.isClosed()) {
                try {
                    Socket s = ss.accept();
                    exec.execute(() -> handleConnection(s));
                } catch (Exception e) {
                    if (!ss.isClosed()) Log.w(TAG, "accept failed: " + e.getMessage());
                }
            }
        }, "torrent-http-accept");
        acceptThread.start();
        Log.i(TAG, "torrent http server on 127.0.0.1:" + port);
    }

    private void handleConnection(Socket s) {
        final TorrentHandle handle = th;
        final File file = mediaFile;
        final long size = fileSize;
        final long offset = fileOffset;
        final int pieceBytes = pieceLength;
        try (Socket socket = s) {
            if (handle == null || file == null || size <= 0 || pieceBytes <= 0) return;
            socket.setSoTimeout(30000);
            InputStream in = socket.getInputStream();
            // Read request headers (cap 16KB)
            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
            int b;
            int matched = 0;
            byte[] end = {'\r', '\n', '\r', '\n'};
            while (headerBuf.size() < 16384 && (b = in.read()) >= 0) {
                headerBuf.write(b);
                matched = (b == end[matched]) ? matched + 1 : (b == '\r' ? 1 : 0);
                if (matched == 4) break;
            }
            String headers = headerBuf.toString("ISO-8859-1");
            String[] lines = headers.split("\r\n");
            if (lines.length == 0) return;
            String[] req = lines[0].split(" ");
            if (req.length < 2 || !req[0].equalsIgnoreCase("GET")) {
                writeResponse(socket, 405, null, 0, 0, 0);
                return;
            }
            // Solo /stream: el loopback es compartido entre apps — cualquier
            // GET servía el archivo (y ocupaba el pool) sin ni siquiera un
            // path correcto (paridad con el servidor desktop, que da 404).
            if (!"/stream".equals(req[1])) {
                writeResponse(socket, 404, null, 0, 0, 0);
                return;
            }

            long rangeStart = 0;
            long rangeEnd = size - 1;
            boolean partial = false;
            for (String line : lines) {
                if (line.regionMatches(true, 0, "Range:", 0, 6)) {
                    String v = line.substring(6).trim();
                    if (v.startsWith("bytes=")) {
                        partial = true;
                        String[] parts = v.substring(6).split("-", 2);
                        try {
                            if (parts.length != 2 || v.indexOf(',') >= 0
                                    || parts[0].trim().isEmpty() && parts[1].trim().isEmpty()) {
                                throw new NumberFormatException();
                            }
                            if (parts[0].isEmpty() && parts.length > 1 && !parts[1].isEmpty()) {
                                // Suffix range "bytes=-N" (RFC 7233): los
                                // ÚLTIMOS N bytes — ExoPlayer lo usa para el
                                // moov/footer del mp4. Antes servía los
                                // primeros N (rangeStart=0 → datos corruptos).
                                long n = Long.parseLong(parts[1].trim());
                                if (n <= 0) throw new NumberFormatException();
                                rangeStart = Math.max(0, size - n);
                                rangeEnd = size - 1;
                            } else {
                                if (!parts[0].isEmpty()) rangeStart = Long.parseLong(parts[0].trim());
                                if (parts.length > 1 && !parts[1].isEmpty()) rangeEnd = Long.parseLong(parts[1].trim());
                            }
                        } catch (NumberFormatException ignored) {
                            writeResponse(socket, 416, null, 0, 0, size);
                            return;
                        }
                    }
                }
            }
            if (rangeEnd >= size) rangeEnd = size - 1;
            if (rangeStart < 0 || rangeStart > rangeEnd) {
                writeResponse(socket, 416, null, 0, 0, size);
                return;
            }
            if (handle != th || !file.exists() && !waitForFile(handle, file, (int) ((offset + rangeStart) / pieceBytes))) return;
            servedPos = rangeStart;

            java.io.OutputStream out = socket.getOutputStream();
            writeResponse(socket, partial ? 206 : 200, out, rangeStart, rangeEnd, size);

            RandomAccessFile raf = new RandomAccessFile(file, "r");
            try {
                byte[] buf = new byte[CHUNK];
                long pos = rangeStart;
                int lastWindowStart = -1;
                while (pos <= rangeEnd && running && handle == th) {
                    int piece = (int) ((offset + pos) / pieceBytes);
                    if (!ensurePiece(handle, piece)) break;
                    if (piece != lastWindowStart) {
                        lastWindowStart = piece;
                        updateWindow(handle, piece);
                    }
                    long pieceFileEnd = Math.min(size, ((long) (piece + 1) * pieceBytes) - offset);
                    long chunkEnd = Math.min(rangeEnd, Math.min(pos + CHUNK - 1, pieceFileEnd - 1));
                    int len = (int) (chunkEnd - pos + 1);
                    if (len <= 0) break;
                    raf.seek(pos);
                    raf.readFully(buf, 0, len);
                    out.write(buf, 0, len);
                    out.flush();
                    pos = chunkEnd + 1;
                    servedPos = pos;
                }
            } finally {
                raf.close();
            }
        } catch (Exception e) {
            // Client disconnects and piece timeouts are normal — log short
            if (running) Log.d(TAG, "conn closed: " + e.getMessage());
        }
    }

    // Media files only materialize once their first piece lands
    private boolean waitForFile(TorrentHandle handle, File file, int firstPiece) {
        // Acelerar la cabecera: sin deadlines, la primera pieza del archivo
        // dependía del orden arbitrario del swarm y con swarm lento el
        // servidor devolvía 416 permanente aunque el torrent estuviera sano.
        try { updateWindow(handle, firstPiece); } catch (Throwable ignored) {}
        long deadline = System.currentTimeMillis() + PIECE_TIMEOUT_MS;
        while (running && handle == th && !file.exists()) {
            if (System.currentTimeMillis() > deadline) return false;
            try { Thread.sleep(100); } catch (InterruptedException e) { return false; }
        }
        return running && handle == th && file.exists();
    }

    private void writeResponse(Socket socket, int code, java.io.OutputStream out,
                             long rangeStart, long rangeEnd, long total) {
        try {
            java.io.OutputStream o = out != null ? out : socket.getOutputStream();
            String status = code == 206 ? "206 Partial Content" : code == 200 ? "200 OK" : code == 416 ? "416 Range Not Satisfiable" : code == 404 ? "404 Not Found" : "405 Method Not Allowed";
            StringBuilder sb = new StringBuilder();
            sb.append("HTTP/1.1 ").append(status).append("\r\n");
            if (code == 206 || code == 200) {
                sb.append("Content-Type: video/mp4\r\n");
                sb.append("Accept-Ranges: bytes\r\n");
                sb.append("Content-Length: ").append(rangeEnd - rangeStart + 1).append("\r\n");
                if (code == 206) sb.append("Content-Range: bytes ").append(rangeStart).append('-').append(rangeEnd).append('/').append(total).append("\r\n");
            }
            if (code == 416) {
                sb.append("Content-Range: bytes */").append(total).append("\r\n");
                sb.append("Content-Length: 0\r\n");
            }
            sb.append("Connection: close\r\n\r\n");
            o.write(sb.toString().getBytes("ISO-8859-1"));
            o.flush();
        } catch (Exception ignored) {}
    }

    // ------------------------------------------------------------------
    // Progress events
    // ------------------------------------------------------------------

    private void startProgressPoll() {
        stopProgressPoll();
        progressRunnable = new Runnable() {
            @Override
            public void run() {
                try {
                    progressExec.execute(() -> {
                        boolean done = false;
                        try {
                            JSObject st = currentStatus();
                            notifyListeners("torrentProgress", st);
                            // Descarga terminada y sin streaming activo:
                            // parar el poll (JNI cada 2s indefinido = drain).
                            double p = st.has("progress") ? st.getDouble("progress") : 0;
                            done = !running && p >= 1.0;
                        } catch (Throwable ignored) {}
                        if (!done) mainHandler.postDelayed(progressRunnable, 2000);
                    });
                } catch (Throwable rejected) {
                    // executor caído (destroy): reprogramar por el camino viejo
                    mainHandler.postDelayed(this, 2000);
                }
            }
        };
        mainHandler.postDelayed(progressRunnable, 2000);
    }

    private void stopProgressPoll() {
        if (progressRunnable != null) {
            mainHandler.removeCallbacks(progressRunnable);
            progressRunnable = null;
        }
    }

    private JSObject currentStatus() {
        JSObject o = new JSObject();
        TorrentHandle handle = th;
        if (handle == null || !handle.isValid()) {
            o.put("state", torrentInfo == null ? "metadata" : "connecting");
            o.put("progress", 0);
            o.put("downloadRate", 0);
            o.put("uploadRate", 0);
            o.put("peers", 0);
            o.put("seeds", 0);
            o.put("totalDone", 0);
            o.put("totalSize", 0);
            o.put("fileName", "");
            return o;
        }
        try {
            TorrentStatus st = handle.status();
            o.put("state", st.state() != null ? st.state().name().toLowerCase(Locale.ROOT) : "unknown");
            o.put("progress", st.progress());
            o.put("downloadRate", st.downloadRate());
            o.put("uploadRate", st.uploadRate());
            o.put("peers", st.numPeers());
            o.put("seeds", st.numSeeds());
            o.put("totalDone", st.totalDone());
            o.put("totalSize", fileSize);
            o.put("fileName", mediaFile != null ? mediaFile.getName() : "");
            // Marcador de completitud: download() lo exige para el early-exit
            // de "ya está en disco" — sin él un sparse file a medias se daba
            // por terminado.
            if (st.progress() >= 1.0f && mediaFile != null) {
                try {
                    File dm = doneMarker(mediaFile);
                    if (!dm.exists()) dm.createNewFile();
                } catch (Throwable ignored) {}
            }
        } catch (Throwable e) {
            o.put("state", "error");
            o.put("progress", 0);
            o.put("downloadRate", 0);
            o.put("uploadRate", 0);
            o.put("peers", 0);
            o.put("seeds", 0);
            o.put("totalDone", 0);
            o.put("totalSize", fileSize);
            o.put("fileName", "");
        }
        return o;
    }
}
