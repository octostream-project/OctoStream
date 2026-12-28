package com.octostream.exoplayer;

import com.octostream.exoplayer.R;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.media.AudioManager;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import android.media.audiofx.LoudnessEnhancer;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.os.Handler;
import android.text.TextUtils;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.GestureDetector;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.animation.Animation;
import android.view.animation.AnimationUtils;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.Format;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy;
import androidx.media3.datasource.cronet.CronetDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.NextRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.ExoMediaDrm;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.MergingMediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.source.SingleSampleMediaSource;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.chromium.net.CronetEngine;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;

import androidx.activity.result.ActivityResult;

import com.google.android.gms.cast.framework.CastButtonFactory;
import com.google.android.gms.cast.framework.CastContext;
import com.google.android.gms.cast.framework.CastSession;
import com.google.android.gms.cast.framework.SessionManager;
import com.google.android.gms.cast.framework.SessionManagerListener;
import com.google.android.gms.cast.framework.media.RemoteMediaClient;
import com.google.android.gms.cast.MediaMetadata;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Dns;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okio.BufferedSink;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
@CapacitorPlugin(name = "ExoPlayer", permissions = {
        // Descubrimiento WiFi Direct (Miracast): NEARBY_WIFI_DEVICES solo
        // existe en API 33+; en versiones anteriores hace falta ubicación.
        @Permission(alias = "wfdScan33", strings = {
                android.Manifest.permission.NEARBY_WIFI_DEVICES }),
        @Permission(alias = "wfdScanLegacy", strings = {
                android.Manifest.permission.ACCESS_FINE_LOCATION,
                android.Manifest.permission.ACCESS_COARSE_LOCATION })
})
public class ExoPlayerPlugin extends Plugin {

    private static final String TAG = "ExoPlayerPlugin";
    private static final int ACCENT_COLOR = 0xFF7B5BF5; // morado estilo Stremio
    private ExoPlayer player = null;
    private PlayerView playerView = null;
    private Dialog dialog = null;
    private int previousRequestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private boolean landscapeLockedForPlayback = false;

    // Mini-player PiP: un segundo ExoPlayer ligero en una vista flotante
    // (decorView cuando el player está cerrado, rootLayout cuando está
    // abierto). Regla de audio: el mini siempre suena; el principal queda
    // muteado mientras haya PiP activo.
    private ExoPlayer pipPlayer = null;
    private FrameLayout pipLayout = null;
    private PlayerView pipView = null;
    private String pipUrl = null;
    private String pipType = "hls";
    private String pipTitle = "";
    private Map<String, String> pipHeaders = new HashMap<>();
    private boolean pipDirect = false;
    // Sello de ruta del mini: swapPip intercambia contenido main↔pip y sin
    // estos campos el boundToWarp/lastSourceUsedWarp del main describían el
    // stream ANTERIOR — un URL tunnel-bound heredaba el sello "directo" del
    // stream viejo y el recovery lo reconstruía en claro.
    private Boolean pipWarpBound = null;
    private boolean pipUsedWarp = false;
    // Subs del contenido en el mini — viajan con el stream en el swap igual
    // que los stamps warp (los globals providerSubConfigs/externalSubUrl
    // siempre describen el contenido de MAIN).
    private List<MediaItem.SubtitleConfiguration> pipSubConfigs = null;
    private String pipExtSubUrl = null;
    private String pipExtSubMime = null;
    private float mainVolBeforePip = 1f;
    // Estado de pausa del usuario al ir a background — handleOnResume solo
    // reanuda si sonaba por voluntad propia antes del pause.
    private boolean resumePlayWhenReady = false;
    private boolean resumePipPlayWhenReady = false;
    // Stream principal actual (para swap/minimizar a PiP).
    private Map<String, String> currentHeaders = new HashMap<>();
    private String currentStreamType = "hls";
    private boolean currentDirect = false;
    private boolean currentBypassVpn = false;
    private final java.util.concurrent.atomic.AtomicLong playRequestId = new java.util.concurrent.atomic.AtomicLong();
    // Ruta con la que JS resolvió el enlace (null = sin marcar): si salió
    // por WARP la URL quedó ligada a la IP de salida del túnel y debe
    // reproducirse por el proxy aunque la sonda falle; si salió por la
    // física, directo aunque el proxy esté vivo.
    private Boolean boundToWarp = null;
    // True for a short window after closePlayer() so the dialog's
    // dispatchKeyEvent can swallow the leaked ACTION_UP/ACTION_DOWN of the
    // same Back press that closed the dialog. Without this, the leaked key
    // reaches the Capacitor BridgeActivity and fires backButton, which races
    // with the native 'closed' event and can reopen the channel.
    private boolean suppressBackUntilOpen = false;
    // Salir del player exige dos pulsaciones de Back seguidas (evita salidas
    // accidentales con el mando). La primera muestra un aviso; la segunda,
    // dentro de la ventana, cierra.
    private long backExitPressedAt = 0;
    private long lastBackHandledAt = 0;
    private static final long BACK_EXIT_WINDOW_MS = 3000;
    // dispatchKeyEvent y onBackPressed disparan ambos para una misma pulsación
    // (predictive back en Android 13+): sin este debounce la 2ª invocación
    // cumpliría la condición de doble-Back y cerraría en una sola pulsación.
    private static final long BACK_DEBOUNCE_MS = 400;
    private LoudnessEnhancer loudnessEnhancer = null;
    private ImageButton boostButton = null;
    private SeekBar boostSeek = null;
    private LinearLayout volumePopup = null;
    private LinearLayout boostPopup = null;
    private LinearLayout brightnessPopup = null;
    private TextView boostValueTv = null;
    // Percentage (100% = no boost, up to 300%), mapped continuously to the
    // vertical amplifier slider instead of a fixed 3-option menu.
    private int boostPercent = 100;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WebView resolverWebView = null;
    private Dialog embedDialog = null;
    private String embedReferer = null;
    private String embedCookies = null;
    private View embedOverlay = null;
    // Cursor virtual para mando a distancia (D-pad): Android TV no tiene ratón
    // y el WebView del embed necesita clicks reales (captcha en iframe
    // cross-origin no responde a element.click() por JS).
    private View embedCursor = null;
    private float embedCursorX = 0f, embedCursorY = 0f;

    // Headless WebView resolver ("FlareSolverr ligero"): carga el embed en un
    // WebView invisible enganchado al decorView, deja correr el challenge JS de
    // Cloudflare/captcha y devuelve la URL de vídeo interceptada a JS.
    private WebView headlessWebView = null;
    private boolean headlessBusy = false;
    private Runnable headlessTimeout = null;
    private Dialog overlayDialog = null;
    private Runnable positionUpdateRunnable = null;
    private long pendingSeekMs = 0;
    // Next episode popup (Netflix-style): shown 30s before end with countdown
    private View nextEpPopupView = null;
    private Runnable nextEpCountdownRunnable = null;
    private int nextEpCountdown = 0;
    private boolean nextEpShown = false;
    // Temporizador de apagado (estilo TV): cierra la app por completo —
    // player, WebView, aether y el túnel SSH mueren con el proceso.
    private Runnable sleepTimerRunnable = null;
    private int sleepTimerMinutes = 0;
    private long sleepTimerAtMs = 0;
    // When true, closePlayer() will NOT emit a "closed" event. Used by
    // openPlayer() so the JS side doesn't unmount the VideoPlayer when
    // switching episodes (closePlayer + openPlayer = seamless transition).
    private boolean suppressClosedEvent = false;
    private String nextEpTitle = "";
    private String nextEpSeriesName = "";
    private int nextEpSeason = 0;
    private int nextEpEpisode = 0;
    private String nextEpPosterUrl = "";
    private boolean nextEpAutoPlay = true;
    // Check de buffering programado en mainHandler: ExoPlayer exige el hilo
    // main (applicationLooper) — antes corría en un ScheduledExecutorService
    // donde getPlaybackState()/closePlayer() lanzaban IllegalStateException
    // y el executor tragaba la excepción sin log (los stalls nunca disparaban
    // ni error ni reintento).
    private Runnable bufferingCheckRunnable = null;
    // Reintento automático ante stalls de buffering (directos que se quedan
    // cargando de noche por congestión del ISP / playlist HLS colgada).
    // Se re-asigna el MediaSource (fuerza recarga de la playlist) antes de
    // rendirse con error. lastMediaSource se guarda en cada setMediaSource.
    private int bufferingRetries = 0;
    private int behindLiveRetries = 0;
    private int sourceErrorRetries = 0;
    private int decodeErrorRetries = 0;
    // true si lastMediaSource está enrutado por el proxy WARP local — permite
    // al retry de IO error distinguir "el proxy está caído" de un fallo normal
    // de red y reconstruir en directo en vez de repetir el mismo factory roto.
    private boolean lastSourceUsedWarp = false;
    private MediaSource lastMediaSource = null;
    private DefaultTrackSelector trackSelector = null;
    // Rebuffer crónico: READY→BUFFERING repetido en ciclos cortos ("se para
    // cada pocos segundos"). Cada pausa es breve y el watchdog de 20s nunca
    // salta — sin contador de tasa esto era irrecuperable en TVs débiles.
    // La tasa sola se escapa del patrón "para cada ~40s" (dos stalls no
    // llegan a 3 en la ventana de 60s y el tercero resetea): bufferedAccumMs
    // acumula el tiempo total parado dentro de la ventana como segundo
    // criterio (ver onRebuffer).
    private boolean wasPlayingReady = false;
    private int rebufferCount = 0;
    private long rebufferWindowStart = 0;
    private long bufferEnteredAtMs = 0;   // inicio del stall en curso (0 = no hay)
    private long bufferedAccumMs = 0;     // ms en BUFFERING acumulados en la ventana
    private boolean warpBypassedAfterRebuffer = false;
    private boolean qualityCapped = false;
    // Dispositivo débil (TV Box antigua): isLowRamDevice o sin ABI 64-bit.
    // Ajusta buffers para no asfixiar 1GB de RAM con 50MB de vídeo.
    private boolean lowEndDevice = false;

    // Cliente OkHttp compartido para peticiones puntuales (búsqueda de
    // subtítulos, etc.). Cada `new OkHttpClient()` crea su propio dispatcher
    // (pool de hilos) y connection pool — reutilizar evita fugas de hilos.
    private OkHttpClient sharedHttpClient = null;
    private synchronized OkHttpClient sharedOkHttpClient() {
        if (sharedHttpClient == null) sharedHttpClient = new OkHttpClient();
        return sharedHttpClient;
    }

    // --- Live TV zapping state ---
    private JSONArray liveChannels = null;   // channel names for display
    private int channelIndex = -1;
    private String currentChannelName = "";   // título/nombre del canal en reproducción
    private String currentUrl = "";
    // URL original del stream cuando currentUrl es la del relay loopback
    // (127.0.0.1:port/relay?u=…) — Cast/DLNA no pueden alcanzar loopback del
    // teléfono, necesitan la URL pública. null = currentUrl es casteable.
    private String castUrl = null;
    private String epgNow = null;
    private String epgNext = null;
    // Explicit playback mode: live, vod, or youtube.
    private String playerMode = "vod";
    private long epgNowStart = 0;  // epoch s — barra de progreso del programa
    private long epgNowEnd = 0;
    // Debounce del evento channelZap: al zapping rápido, el overlay se
    // actualiza al instante pero el evento a JS (que dispara switchChannel)
    // se retrasa ~400ms tras la última tecla. Así solo hay UN switchChannel
    // por ráfaga, evitando audio colgado y desincronización canal/player.
    private Runnable zapDebounceRunnable = null;
    private int pendingZapIndex = -1;
    private LinearLayout channelListPanel = null;
    private LinearLayout channelListContainer = null;

    // --- Lista de episodios de la temporada (series VOD) ---
    private JSONArray episodeList = null;      // [{name, season, episode, watched}]
    private int episodeIndex = -1;
    // Torrents/P2P: la fuente local puede tardar mucho en producir bytes
    // (espera de piezas). longBuffering amplía timeout y reintentos.
    private boolean longBuffering = false;
    // fastStart (YouTube/CDN adaptativo rápido): reduce el buffer exigido
    // para el primer frame y tras rebuffer.
    private boolean fastStart = false;
    private String streamLoadingText = "Cargando enlace…";
    private LinearLayout episodeListPanel = null;
    private LinearLayout episodeListContainer = null;
    private ImageButton octoEpisodesBtn = null;
    // Catálogo de temporadas: chips T1/T2… encima de la lista de episodios —
    // cambio de temporada dentro del player sin salir (estilo Stremio).
    private JSONArray seasonList = null;   // [{season:1},...] o [1,2,...]
    private int displayedSeason = 0;       // temporada mostrada en el panel
    private LinearLayout seasonChipsRow = null;

    // Aceleración del seek con D-pad: pulsaciones repetidas en la misma
    // dirección aumentan el salto (10s → 15s → 30s → 60s → 90s → 120s).
    private long lastSeekAtMs = 0;
    private int seekStreak = 0;
    private int lastSeekDir = 0;

    // Scrub pendiente en la barra de progreso: ←/→ con el foco en el seek
    // mueven un destino visible (posición + delta) sin saltar el vídeo; se
    // confirma con OK, al perder el foco o tras ~1,2s sin pulsar.
    private boolean scrubActive = false;
    private long scrubBaseMs = 0;
    private long scrubTargetMs = 0;
    private int scrubStreak = 0;
    private int scrubDir = 0;
    private long scrubLastAtMs = 0;
    private long quickSeekAccumMs = 0; // delta acumulado de seeks instantáneos
    private TextView octoSeekDelta = null;
    private final Runnable commitScrubRunnable = this::commitScrub;
    private final Runnable clearSeekDeltaRunnable = () -> {
        if (octoSeekDelta != null) octoSeekDelta.setText("");
    };

    // --- Controles propios (sin PlayerControlView de Media3) ---
    private LinearLayout controlsOverlay = null;
    private ImageButton octoFullscreenBtn = null;
    // Insets de las barras del sistema: el diálogo es fullscreen y la barra
    // de navegación/gestos puede dibujarse sobre los controles inferiores.
    private int systemInsetTop = 0;
    private int systemInsetBottom = 0;
    private int systemInsetLeft = 0;
    private int systemInsetRight = 0;
    // Pantalla completa "forzada": las barras del sistema permanecen
    // ocultas incluso con los controles visibles (toggle del botón).
    private boolean immersiveMode = false;
    private SeekBar octoSeek = null;
    // Marcadores guardados del medio actual (segundos) — se dibujan como
    // puntos en la seekbar cuando se conoce la duración.
    private final List<Long> bookmarkSecs = new ArrayList<>();
    private long bookmarksAppliedForDur = -1;
    private TextView octoPosition = null;
    private TextView octoDuration = null;
    private TextView octoEndsAt = null;
    private LinearLayout centerTransport = null;
    private ImageButton centerPlayBtn = null;
    private ImageButton centerRewBtn = null;
    private ImageButton centerFfwdBtn = null;
    private ImageButton centerStopBtn = null;
    private TextView octoLiveBadge = null;
    private ImageButton octoPlayBtn = null;
    private ImageButton octoStopBtn = null;
    private ImageButton octoChannelsBtn = null;
    private LinearLayout octoInfoRow = null;
    private android.widget.ImageView octoLogo = null;

    private TextView octoNowTv = null;
    private TextView octoNextTv = null;
    private android.widget.ProgressBar octoProg = null;
    private TextView octoEpgStartTv = null;
    private TextView octoEpgEndTv = null;
    private ImageButton octoCastBtn = null;
    private ImageButton octoPipBtn = null;
    private ImageButton octoSleepBtn = null;
    private CastContext castContext = null;
    private SessionManagerListener<CastSession> castSessionListener = null;
    private String currentLogoUrl = null;
    private String channelLogoFallback = null;
    // Desfase de subtítulos en microsegundos (misma semántica que el
    // subDelay del reproductor web): positivo = aparecen después (retraso),
    // negativo = aparecen antes (adelanto). Se aplica en
    // OffsetSubtitleDecoder/OffsetSubtitleBuffer, no en el renderer.
    // volatile: se lee desde el hilo de render y se escribe en el UI thread.
    private volatile long subtitleOffsetUs = 0;
    // IMDB/temporada/episodio del contenido actual: permite buscar subtítulos
    // online en el addon de Stremio (opensubtitles-v3, sin API key) desde el
    // menú CC nativo.
    private String mediaImdbId = "";
    private int mediaSeason = 0;
    private int mediaEpisode = 0;
    // Subtítulo externo (side-loaded) aplicado al MediaItem actual.
    private String externalSubUrl = null;
    private String externalSubLang = "es";
    private boolean pendingSelectExternalSub = false;
    // Subtítulos del proveedor (p.ej. YouTube TTML/VTT): se cargan
    // side-loaded vía MergingMediaSource junto al source principal.
    private List<MediaItem.SubtitleConfiguration> providerSubConfigs = null;
    // Contexto guardado para reconstruir el MediaSource al aplicar/quitar
    // un subtítulo externo sin cerrar el player.
    private DataSource.Factory lastDataSourceFactory = null;
    private String lastStreamType = "hls";
    private DrmSessionManager lastDrmSessionManager = null;
    private String lastLicenseUrl = null;
    // Factory que envuelve los decoders de subtítulos por defecto para
    // aplicar subtitleOffsetUs a los tiempos de los cues. Al desplazar en el
    // decoder sirve en ambas direcciones y para todos los MediaSource
    // (HLS, DASH, MP4 y pistas side-loaded).
    private final androidx.media3.exoplayer.text.SubtitleDecoderFactory subtitleOffsetDecoderFactory =
            new androidx.media3.exoplayer.text.SubtitleDecoderFactory() {
                @Override
                public boolean supportsFormat(Format format) {
                    return androidx.media3.exoplayer.text.SubtitleDecoderFactory.DEFAULT
                            .supportsFormat(format);
                }

                @Override
                public androidx.media3.extractor.text.SubtitleDecoder createDecoder(Format format) {
                    return new OffsetSubtitleDecoder(
                            androidx.media3.exoplayer.text.SubtitleDecoderFactory.DEFAULT
                                    .createDecoder(format));
                }
            };
    private static final java.util.Map<String, android.graphics.Bitmap> logoCache =
            java.util.Collections.synchronizedMap(new java.util.LinkedHashMap<String, android.graphics.Bitmap>(32, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(java.util.Map.Entry<String, android.graphics.Bitmap> eldest) {
                    return size() > 32;
                }
            });
    private boolean controlsSeeking = false;
    private final Runnable hideControlsRunnable = new Runnable() {
        @Override public void run() {
            if (controlsSeeking) {
                mainHandler.postDelayed(this, 4000);
                return;
            }
            hideControls();
        }
    };
    private final Runnable controlsTickRunnable = new Runnable() {
        @Override public void run() {
            updateControlsUi();
            if (isControlsVisible()) mainHandler.postDelayed(this, 500);
        }
    };

    // --- Volume / speed controls ---
    private SeekBar volumeSeek = null;
    private SeekBar brightnessSeek = null;
    private int brightnessPercent = 100;
    private TextView speedLabel = null;
    private float currentSpeed = 1f;

    // --- Relación de aspecto (modos AspectRatioFrameLayout) ---
    private TextView aspectLabel = null;
    private int aspectModeIdx = 0;
    private static final int[] ASPECT_MODES = {
            AspectRatioFrameLayout.RESIZE_MODE_FIT,
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
            AspectRatioFrameLayout.RESIZE_MODE_FILL,
            AspectRatioFrameLayout.RESIZE_MODE_FIXED_WIDTH,
            AspectRatioFrameLayout.RESIZE_MODE_FIXED_HEIGHT};
    private static final String[] ASPECT_LABELS = {
            "Ajustar (original)", "Zoom (recortar)", "Llenar (estirar)",
            "Ancho fijo", "Alto fijo"};
    private static final String[] ASPECT_SHORT = {"Fit", "Zoom", "Full", "Ancho", "Alto"};

    // --- Top bar estilo Stremio (atrás + título + info) ---
    private LinearLayout topBar = null;
    private TextView playerTitleView = null;
    private TextView playerSubtitleView = null;
    private TextView clockView = null;
    private final java.text.SimpleDateFormat clockFormat =
            new java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault());

    // Apply focus scale animation to a view (grows when D-pad focuses it)
    private void applyFocusScale(View view) {
        if (view == null) return;
        view.setOnFocusChangeListener((v, hasFocus) -> {
            // Sin animación de escala — fillAfter=true con scale 1.4 causaba
            // que los iconos se desplazaran visualmente. Solo cambio de color.
            boolean isPlay = v.getId() == R.id.octo_play;
            if (!isPlay && v instanceof ImageButton) {
                ((ImageButton) v).setColorFilter(hasFocus ? ACCENT_COLOR : Color.WHITE);
            } else if (!isPlay && v instanceof TextView) {
                ((TextView) v).setTextColor(hasFocus ? ACCENT_COLOR : Color.WHITE);
            }
            // Escala suave sin fillAfter (no afecta el layout)
            if (hasFocus) {
                v.animate().scaleX(1.2f).scaleY(1.2f).setDuration(100).start();
            } else {
                v.animate().scaleX(1f).scaleY(1f).setDuration(100).start();
            }
        });
    }

    // Los sliders de volumen/amplificador se abren con OK (click) sobre el
    // icono, no al enfocar. No se usa applyFocusScaleWithSeek.

    // Apply focus scale to all focusable children of a view group.
    // Excluye los SeekBars de volumen/amplificador (tienen su propio foco).
    private void applyFocusScaleToAll(ViewGroup group) {
        if (group == null) return;
        for (int i = 0; i < group.getChildCount(); i++) {
            View child = group.getChildAt(i);
            int id = child.getId();
            if (id == R.id.octo_volume_seek || id == R.id.octo_boost_seek) continue;
            if (child.isFocusable()) {
                applyFocusScale(child);
            }
            if (child instanceof ViewGroup) {
                applyFocusScaleToAll((ViewGroup) child);
            }
        }
    }

    /**
     * Show an embed page in a visible WebView.
     * The user can interact with the page (solve captchas, click play).
     * When a direct video URL (.mp4/.m3u8) is detected, the WebView closes
     * and playback switches to ExoPlayer automatically.
     * Notifies JS via 'playbackState' events:
     *   { state: 'embed_resolved', url, streamType } - video URL found, switching to ExoPlayer
     *   { state: 'embed_closed' } - user closed the WebView
     */
    @PluginMethod
    public void playEmbed(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri parsedEmbed = Uri.parse(url);
        String embedScheme = parsedEmbed.getScheme();
        if (embedScheme == null || !(embedScheme.equalsIgnoreCase("http") || embedScheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        String embedTitle = call.getString("title", "");
        String embedRefererArg = call.getString("referer");
        final boolean playbackMode = call.getBoolean("playback", false);
        final boolean noPromote = call.getBoolean("noPromote", false);
        Long wu = call.getLong("waitUntil", 0L);
        final long waitUntilMs = wu != null ? wu : 0L;

        // Try native HTTP resolution first for Voe, Vidmoly, Doodstream and Waaw
        // (AniWorld extractors: direct HTTP bypasses the embed player page)
        if (!playbackMode && (isVoeUrl(url) || isWaawUrl(url) || isVidmolyUrl(url) || isDoodstreamUrl(url))) {
            new Thread(() -> {
                try {
                    String directUrl = isVoeUrl(url) ? resolveVoeNative(url)
                            : isVidmolyUrl(url) ? resolveVidmolyNative(url)
                            : isDoodstreamUrl(url) ? resolveDoodstreamNative(url)
                            : resolveWaawNative(url);
                    if (directUrl != null && !directUrl.isEmpty() && isVideoUrl(directUrl)) {
                        Log.d(TAG, "Native resolve success: " + hostOf(directUrl));
                        String st = getStreamType(directUrl);
                        // Close any existing embed dialog and start playback —
                        // same contract as checkVideoUrl: resolve the call AND
                        // open ExoPlayer, otherwise JS would just sit on a
                        // black screen.
                        JSObject notify = new JSObject();
                        notify.put("state", "embed_resolved");
                        notify.put("url", directUrl);
                        notify.put("streamType", st);
                        notifyListeners("playbackState", notify);
                        JSObject result = new JSObject();
                        result.put("status", "resolved");
                        result.put("url", directUrl);
                        result.put("streamType", st);
                        call.resolve(result);
                        mainHandler.post(() -> {
                            try { if (embedDialog != null) embedDialog.dismiss(); } catch (Exception ignored) {}
                            embedDialog = null;
                            cleanupResolver();
                            JSObject headers = new JSObject();
                            headers.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                            if (embedRefererArg != null && embedRefererArg.startsWith("http")) {
                                String origin = embedRefererArg;
                                try {
                                    java.net.URL u = new java.net.URL(embedRefererArg);
                                    origin = u.getProtocol() + "://" + u.getHost();
                                } catch (Exception ignored) {}
                                headers.put("Referer", origin + "/");
                                headers.put("Origin", origin);
                            }
                            currentBypassVpn = false;
                            boundToWarp = null;
                            openPlayer(directUrl, st, false, null, headers, new JSObject(), embedTitle, "vod", null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
                        });
                        return;
                    }
                    Log.d(TAG, "Native resolve failed, falling back to WebView");
                } catch (Throwable e) {
                    // Throwable, no Exception: un StackOverflowError de un
                    // resolver recursivo también debe caer al WebView — si el
                    // hilo muere sin captura, la PluginCall queda colgada.
                    Log.e(TAG, "Native resolve error: " + e.getMessage());
                }
                // Fall back to WebView — use last working mirror, not dead voe.sx
                String wvUrl = (lastVoeMirrorUrl != null && !lastVoeMirrorUrl.isEmpty())
                    ? lastVoeMirrorUrl : url;
                // Dominio definitivamente muerto (voe.sx = parked 404): no hay
                // nada interactuable — la página de parking solo sirve ads
                // porno. Mejor rechazar: el JS muestra "enlace caído" y el
                // usuario prueba otra fuente.
                if (lastVoeMirrorUrl == null && isDeadEmbedHost(url)) {
                    call.reject("El enlace está caído (el host ya no existe)");
                    return;
                }
                mainHandler.post(() -> {
                    try {
                        showEmbedWebView(call, wvUrl, embedTitle, embedRefererArg, false, waitUntilMs, false);
                    } catch (Exception e) {
                        Log.e(TAG, "Error showing embed WebView", e);
                        call.reject("Failed to show embed: " + e.getMessage());
                    }
                });
            }).start();
            return;
        }

        mainHandler.post(() -> {
            try {
                showEmbedWebView(call, url, embedTitle, embedRefererArg, playbackMode, waitUntilMs, noPromote);
            } catch (Exception e) {
                Log.e(TAG, "Error showing embed WebView", e);
                call.reject("Failed to show embed: " + e.getMessage());
            }
        });
    }

    /**
     * Headless embed resolver ("FlareSolverr ligero").
     * Loads the embed URL in an INVISIBLE WebView attached to the decorView,
     * lets anti-bot JS (Cloudflare, ALTCHA, fingerprint) run, auto-clicks the
     * play button, and intercepts the media URL from network requests.
     * Resolves with { status:'resolved', url, streamType, referer, cookies }
     * or { status:'failed' } after the timeout. Serialized — one at a time.
     */
    @PluginMethod
    public void resolveEmbed(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri parsedRes = Uri.parse(url);
        String resScheme = parsedRes.getScheme();
        if (resScheme == null || !(resScheme.equalsIgnoreCase("http") || resScheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        final int timeoutMs = Math.max(5000, call.getInt("timeout", 20000));
        final String referer = call.getString("referer");
        mainHandler.post(() -> {
            if (headlessBusy) {
                call.resolve(new JSObject().put("status", "busy"));
                return;
            }
            startHeadlessResolve(call, url, timeoutMs, referer);
        });
    }

    /**
     * Reproduce un media URL resuelto de un embed cuyo CDN solo lo sirve a la
     * propia página del proveedor (p. ej. tiestep). Levanta el relay local
     * (WebView oculto en el origen del referer + servidor loopback) y abre
     * ExoPlayer contra http://127.0.0.1/relay?u=... — cada petición de
     * playlist/segmento se reenvía a un fetch() dentro del WebView.
     * Resuelve { status:'playing' } o { status:'failed' } si el relay no arranca.
     */
    @PluginMethod
    public void playRelay(PluginCall call) {
        final String url = call.getString("url");
        final String referer = call.getString("referer");
        final String title = call.getString("title", "");
        final String mode = call.getString("mode", "live");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri parsedRelay = Uri.parse(url);
        String relayScheme = parsedRelay.getScheme();
        if (relayScheme == null || !(relayScheme.equalsIgnoreCase("http") || relayScheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        String origin = originOf(referer != null && referer.startsWith("http") ? referer : url);
        if (origin == null) {
            call.resolve(new JSObject().put("status", "failed"));
            return;
        }
        final String originF = origin;
        mainHandler.post(() -> {
            final boolean[] done = {false};
            final Runnable timeout = () -> {
                if (done[0]) return;
                done[0] = true;
                call.resolve(new JSObject().put("status", "failed"));
            };
            mainHandler.postDelayed(timeout, 12000);
            startEmbedRelay(originF, () -> {
                if (done[0]) return;
                done[0] = true;
                mainHandler.removeCallbacks(timeout);
                String relayUrl = relayUrlFor(url);
                if (relayUrl == null) {
                    call.resolve(new JSObject().put("status", "failed"));
                    return;
                }
                relayKeepAlive = true;
                try {
                    currentBypassVpn = false;
                    boundToWarp = null;
                    openPlayer(relayUrl, "hls", false, null, new JSObject(), new JSObject(),
                            title, mode, null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
                    // Tras openPlayer (su closePlayer interno resetea castUrl):
                    // la URL real, no el loopback del relay.
                    castUrl = url;
                } finally {
                    relayKeepAlive = false;
                }
                call.resolve(new JSObject().put("status", "playing"));
            });
        });
    }

    private void startHeadlessResolve(PluginCall call, String url, int timeoutMs, String referer) {
        headlessBusy = true;
        Context context = getContext();
        final boolean[] done = {false};
        final String[] refererRef = {referer};

        try {
            headlessWebView = new WebView(context);
            // Casi invisible pero renderizando: alpha 0.01 + tamaño real para
            // que el JS anti-bot vea un viewport y un compositor normales.
            headlessWebView.setAlpha(0.01f);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT);
            ViewGroup decor = (ViewGroup) getActivity().getWindow().getDecorView().getRootView();
            // Índice 0 (debajo del contenido de la app): añadido encima
            // interceptaba TODOS los toques durante la resolución — la app
            // parecía congelada hasta timeoutMs sin Back ni taps.
            decor.addView(headlessWebView, 0, lp);
            headlessWebView.setOnTouchListener((v, e) -> true);

            WebSettings s = headlessWebView.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            // Contenido de terceros: sin acceso a archivos ni providers locales.
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            s.setLoadWithOverviewMode(true);
            s.setUseWideViewPort(true);
            android.webkit.CookieManager.getInstance().setAcceptCookie(true);
            android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(headlessWebView, true);

            // Anti-leak: el documento del embed ejecuta JS de terceros que
            // podría usar WebRTC (STUN) para revelar la IP real del usuario,
            // saltándose WARP. Mismo blindaje que el WebView principal.
            com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(headlessWebView, true);
            applySandboxPatchDocumentStart(headlessWebView);
            // Autoplay también en los iframes cross-origin (embedsports y
            // afines): injectHeadlessAutoplay por evaluateJavascript solo
            // alcanza el main frame, y sin click/play() el player no pide
            // el m3u8 y la extracción no ocurre.
            addDocumentStartScript(headlessWebView, INJECTED_AUTOPLAY_BODY_JS);

            final String[] lastPageUrl = {url};
            final Runnable[] finishRef = new Runnable[1];
            finishRef[0] = () -> {
                if (done[0]) return;
                done[0] = true;
                cleanupHeadless();
                call.resolve(new JSObject().put("status", "failed"));
            };
            final Runnable finishFn = finishRef[0];

            // ID del embed (último segmento del path, sin extensión) — los
            // mirrors rotan de dominio pero conservan el ID (voe.sx→johnfullwonder,
            // powvideo→powwideo, vidhidepro→vidhidefast).
            String embedId = "";
            try {
                String path = android.net.Uri.parse(url).getLastPathSegment();
                if (path != null) embedId = path.replaceFirst("\\.html?$", "");
            } catch (Exception ignored) {}
            final String embedIdF = embedId;

            // El Referer que el CDN espera es el de la página que pidió el
            // stream (el iframe del player, p.ej. tiestep.top/e/…), no la
            // página top — se captura del header de la propia petición.
            final String[] videoReferer = {null};
            // Cross-thread: shouldInterceptRequest escribe desde el hilo IO
            // del WebView y foundRaw lee desde el hilo del bridge JS.
            final java.util.Map<String, String> videoHeaders =
                new java.util.concurrent.ConcurrentHashMap<>();
            // foundRaw resuelve sin pasar por isVideoUrl: el sniffer de
            // respuestas reporta URLs sin extensión que ya SABE que sirvieron
            // un playlist (#EXTM3U) — p.ej. APIs tipo /api/stream de FCTV.
            java.util.function.BiConsumer<String, String> foundRaw = (u, forcedType) -> {
                if (done[0] || u == null) return;
                done[0] = true;
                Log.d(TAG, "Headless resolved: " + hostOf(u));
                String cookies = null;
                try { cookies = android.webkit.CookieManager.getInstance().getCookie(u); } catch (Exception ignored) {}
                String ref = videoReferer[0] != null ? videoReferer[0] : lastPageUrl[0];
                JSObject out = new JSObject()
                    .put("status", "resolved")
                    .put("url", u)
                    .put("streamType", forcedType != null ? forcedType : getStreamType(u))
                    .put("referer", ref);
                // Headers originales de la petición (Cookie/UA/Origin) — los
                // CDN firmados los exigen de vuelta en ExoPlayer.
                if (!videoHeaders.isEmpty()) {
                    JSObject h = new JSObject();
                    for (java.util.Map.Entry<String, String> e : videoHeaders.entrySet()) {
                        String k = e.getKey();
                        if (k != null && e.getValue() != null) h.put(k, e.getValue());
                    }
                    out.put("requestHeaders", h);
                }
                if (cookies != null && !cookies.isEmpty()) out.put("cookies", cookies);
                // shouldInterceptRequest corre fuera del main thread — el
                // destroy del WebView debe hacerse en el hilo principal.
                mainHandler.post(() -> {
                    cleanupHeadless();
                    call.resolve(out);
                });
            };
            java.util.function.Consumer<String> found = u -> {
                if (u == null || !isVideoUrl(u)) return;
                foundRaw.accept(u, null);
            };
            // .torrent/magnet capturado sin interacción: el caller JS arranca
            // el engine P2P con la URL (status 'torrent', no 'resolved').
            java.util.function.Consumer<String> foundTorrent = u -> {
                if (done[0] || u == null) return;
                done[0] = true;
                Log.d(TAG, "Headless resolved torrent: " + hostOf(u));
                JSObject out = new JSObject()
                    .put("status", "torrent")
                    .put("url", u);
                mainHandler.post(() -> {
                    cleanupHeadless();
                    call.resolve(out);
                });
            };

            headlessWebView.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void onVideoFound(String u) {
                    mainHandler.post(() -> found.accept(u));
                }
                @android.webkit.JavascriptInterface
                public void onPlaylistFound(String u) {
                    // El bridge es visible para TODOS los frames (iframes de
                    // ads incluidos): validar como mínimo esquema http(s) y
                    // descartar LAN/loopback/bait — foundRaw no pasa isVideoUrl.
                    mainHandler.post(() -> {
                        if (u == null) return;
                        String l = u.toLowerCase(java.util.Locale.ROOT);
                        if ((!l.startsWith("http://") && !l.startsWith("https://"))
                                || isLanUrl(u) || isLoopbackUrl(u) || isBaitUrl(u)) return;
                        foundRaw.accept(u, "hls");
                    });
                }
            }, "AndroidVideoResolver");

            headlessWebView.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                    String u = req.getUrl().toString();
                    if (isTorrentUrl(u)) { foundTorrent.accept(u); return true; }
                    if (isVideoUrl(u)) { found.accept(u); return true; }
                    // Bloquea popups/navegación a dominios ajenos (anuncios)
                    String host = req.getUrl().getHost();
                    String cur = null;
                    try { cur = android.net.Uri.parse(lastPageUrl[0]).getHost(); } catch (Exception ignored) {}
                    if (host != null && cur != null && !host.equalsIgnoreCase(cur)) {
                        // Ads primero: los trackers llevan el ID del embed
                        // como parámetro y se colaban por el bypass de mirror.
                        if (isAdRequest(u)) {
                            Log.d(TAG, "Headless blocked ad nav: " + hostOf(u));
                            return true;
                        }
                        // Match por etiqueta de dominio, no substring:
                        // "notchallenges.evil.com" o "cloudflare.bad.tld" no
                        // deben colarse como challenge legítimo.
                        boolean challenge = hostHasLabel(host, "recaptcha") || hostHasLabel(host, "hcaptcha")
                            || hostHasLabel(host, "altcha") || hostHasLabel(host, "cloudflare")
                            || hostHasLabel(host, "datadome")
                            || hostIsOrSubdomainOf(host, "captcha-delivery.com");
                        // Rotación de mirrors: permitir si conserva el ID del embed
                        boolean sameEmbed = embedIdF.length() >= 4 && u.contains(embedIdF);
                        if (!challenge && !sameEmbed) {
                            Log.d(TAG, "Headless blocked nav: " + hostOf(u));
                            return true;
                        }
                        Log.d(TAG, "Headless allow mirror/challenge nav: " + hostOf(u));
                    }
                    // Anti-iframe buster: players como tiestep.top hacen
                    // `if (window==top) location="/"` para escapar del embed.
                    // Como top page esa fuga mata el player — bloquear la nav
                    // a la raíz del propio host mantiene la página en /e/<id>.
                    try {
                        android.net.Uri pu = android.net.Uri.parse(u);
                        String p = pu.getPath();
                        if ((p == null || p.equals("/") || p.isEmpty())
                            && !u.equals(lastPageUrl[0])) {
                            Log.d(TAG, "Headless blocked root escape: " + hostOf(u));
                            return true;
                        }
                    } catch (Exception ignored) {}
                    return false;
                }
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    String u = request.getUrl().toString();
                    // Service worker tiers : bloque le script pour empecher
                    // l'enregistrement d'un SW qui intercepterait ensuite
                    // toutes les navigations de l'origine (matchora).
                    if (isSwScript(u)) return emptyAdResponse();
                    if (isTorrentUrl(u) && request.isForMainFrame()) {
                        foundTorrent.accept(u);
                        return new WebResourceResponse("text/plain", "utf-8",
                            new java.io.ByteArrayInputStream(new byte[0]));
                    }
                    if (isVideoUrl(u)) {
                        try {
                            java.util.Map<String, String> hh = request.getRequestHeaders();
                            if (hh != null) for (String k : new String[]{"User-Agent", "Referer", "Origin", "Cookie"}) {
                                String v = hh.get(k);
                                if (v == null) v = hh.get(k.toLowerCase());
                                if (v != null) videoHeaders.put(k, v);
                            }
                            videoReferer[0] = videoHeaders.get("Referer");
                        } catch (Exception ignored) {}
                        found.accept(u);
                        // Respuesta vacía: el token del m3u8 puede ser de un
                        // solo uso — si el WebView lo consume, ExoPlayer
                        // recibiría 403 al pedir la misma URL.
                        return new WebResourceResponse("text/plain", "utf-8",
                            new java.io.ByteArrayInputStream(new byte[0]));
                    }
                    // Bloqueo uBlock: anuncios/trackers no se cargan en el
                    // headless — acelera la resolución y evita popunders.
                    if (isAdRequest(u)) return emptyAdResponse();
                    // Hosts con WAF que rechazan el fingerprint del WebView
                    // (403 al instante) pero aceptan el stack HTTP nativo —
                    // se sirven por proxy (p.ej. tiestep.top de DaddyLive).
                    if (isProxyEmbedHost(u)) {
                        WebResourceResponse proxied = proxyEmbedGet(u, refererRef[0], request.getRequestHeaders());
                        if (proxied != null) return proxied;
                    }
                    // DEBUG: log non-asset requests to trace player traffic
                    if (!u.matches(".*\\.(js|css|png|jpe?g|svg|woff2?|ico|gif|webp)(\\?.*)?$"))
                        Log.d(TAG, "HL req: " + hostOf(u));
                    // Sonda async de playlist: requests sin extensión (iframe
                    // cross-origin de FCTV/IframePlayer, APIs SPA) — el
                    // wrapper JS no llega al contexto del iframe.
                    if (!request.isForMainFrame() && "GET".equalsIgnoreCase(request.getMethod()))
                        probePlaylist(u, request.getRequestHeaders(), videoHeaders, videoReferer, foundRaw, done);
                    // Bloqueo ISP (LaLiga): igual que en el embed playback —
                    // la pagina headless carga los hosts bloqueados por WARP.
                    if ("GET".equalsIgnoreCase(request.getMethod()) && shouldWarpWebView(u)) {
                        WebResourceResponse w = warpWebViewGet(u, request.getRequestHeaders());
                        if (w != null) return w;
                    }
                    return null;
                }
                @Override
                public void onPageStarted(WebView view, String pageUrl, android.graphics.Bitmap favicon) {
                    Log.d(TAG, "Headless page started: " + hostOf(pageUrl));
                }
                @Override
                public void onReceivedError(WebView view, WebResourceRequest req, android.webkit.WebResourceError error) {
                    if (req.isForMainFrame()) {
                        Log.d(TAG, "Headless page error: " + hostOf(req.getUrl() != null ? req.getUrl().toString() : null) + " code=" + error.getErrorCode() + " " + error.getDescription());
                    }
                }
                @Override
                public void onPageFinished(WebView view, String pageUrl) {
                    Log.d(TAG, "Headless page finished: " + hostOf(pageUrl));
                    lastPageUrl[0] = pageUrl;
                    injectHeadlessAutoplay(view);
                    injectResponseSniffer(view);
                    unregisterServiceWorkers(view);
                    // Si la página es un captcha no hay nada que resolver en
                    // headless — terminar ya para que el caller abra el
                    // WebView visible al instante en vez de esperar el timeout.
                    Runnable captchaCheck = () -> {
                        if (done[0] || headlessWebView == null) return;
                        view.evaluateJavascript(
                            "(function(){return document.querySelector('iframe[src*=captcha],iframe[src*=turnstile],"
                            + "iframe[src*=recaptcha],iframe[src*=hcaptcha],iframe[src*=\"challenges.cloudflare\"],"
                            + "iframe[src*=datadome],.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-stage,"
                            + "form[action*=verify],form[action*=check]')?1:0})()",
                            v -> {
                                if ("1".equals(v) && !done[0]) {
                                    done[0] = true;
                                    Log.d(TAG, "Headless captcha detected: " + hostOf(pageUrl));
                                    cleanupHeadless();
                                    call.resolve(new JSObject().put("status", "captcha"));
                                }
                            });
                    };
                    captchaCheck.run();
                    mainHandler.postDelayed(captchaCheck, 2000);
                }
            });
            headlessWebView.setWebChromeClient(new android.webkit.WebChromeClient() {
                @Override
                public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
                    String m = msg.message() != null ? msg.message() : "";
                    if (m.contains("altcha") || m.contains("Altcha") || m.contains("error") || m.contains("Error"))
                        Log.d(TAG, "HeadlessConsole: " + m.substring(0, Math.min(m.length(), 200)));
                    return true;
                }
            });

            // Descargas (Content-Disposition / a[download]): el .torrent de un
            // flujo de descarga no pasa por shouldOverrideUrlLoading.
            headlessWebView.setDownloadListener((dlUrl, userAgent, contentDisposition, mimetype, contentLength) -> {
                String cd = contentDisposition != null ? contentDisposition.toLowerCase(java.util.Locale.ROOT) : "";
                if (isTorrentUrl(dlUrl) || "application/x-bittorrent".equalsIgnoreCase(mimetype) || cd.contains(".torrent")) {
                    foundTorrent.accept(dlUrl);
                }
            });

            headlessTimeout = finishFn;
            mainHandler.postDelayed(finishFn, timeoutMs);
            if (referer != null && referer.startsWith("http")) {
                java.util.Map<String, String> hdrs = new java.util.HashMap<>();
                hdrs.put("Referer", referer);
                headlessWebView.loadUrl(url, hdrs);
            } else {
                headlessWebView.loadUrl(url);
            }
        } catch (Exception e) {
            Log.e(TAG, "Headless resolver error", e);
            cleanupHeadless();
            call.resolve(new JSObject().put("status", "failed"));
        }
    }

    // Hosts de embed cuyo WAF (nginx/cloudflare) rechaza el fingerprint del
    // WebView — la petición nativa (HttpURLConnection) sí pasa. Rotan de
    // dominio; se mantienen los conocidos de la cadena DaddyLive.
    private static final String[] EMBED_PROXY_HOSTS = {
        "tiestep.top",
    };

    // Parche para el anti-bot "Sandbox not allowed" de players tipo tiestep:
    // crean un <object data="data:application/pdf;base64,..."> y si onerror
    // salta (el WebView no renderiza PDF) bloquean el vídeo. Se intercepta la
    // carga del objeto para que nunca falle y se declara pdfViewerEnabled.
    private static final String SANDBOX_PATCH_BODY_JS =
        "(function(){"
        // NUNCA ejecutar en iframes de challenge/captcha (Cloudflare Turnstile
        // verifica la integridad de funciones nativas como insertAdjacentHTML
        // y falla si están parcheadas).
        + "try{var h=location.hostname||'';if(h.indexOf('challenges.cloudflare')>=0||h.indexOf('recaptcha')>=0||h.indexOf('hcaptcha')>=0||h.indexOf('datadome')>=0)return;}catch(e){}"
        // Guardia de idempotencia: en playback el script corre dos veces
        // (WebViewCompat document-start en todos los frames + el documento
        // servido por serveInjectedDocument/proxyEmbedGet).
        + "if(window.__spx)return;window.__spx=1;"
        + "try{Object.defineProperty(navigator,'pdfViewerEnabled',{get:function(){return true}});}catch(e){}"
        + "var oc=document.createElement.bind(document);"
        + "document.createElement=function(t){"
        + "  var el=oc(t);"
        + "  var tag=String(t).toLowerCase();"
        + "  if(tag==='object'||tag==='embed'){"
        + "    var sa=el.setAttribute.bind(el);"
        + "    el.setAttribute=function(n,v){"
        + "      if(n==='data'||n==='src'){"
        + "        setTimeout(function(){if(el.onload){try{el.onload()}catch(_){}}},0);"
        + "        return;"
        + "      }"
        + "      sa(n,v);"
        + "    };"
        + "    try{Object.defineProperty(el,'data',{configurable:true,"
        + "      set:function(){setTimeout(function(){if(el.onload){try{el.onload()}catch(_){}}},0);},"
        + "      get:function(){return ''}});}catch(e){}"
        + "  }"
        + "  return el;"
        + "};"
        // embedsports.me (cadena DaddyLive actual): el objeto PDF se inserta
        // con insertAdjacentHTML — fuera del alcance del parche createElement.
        // Se neutraliza ese vector y se pre-registra sandDetect como noop con
        // setter ignorado: la reasignación del player no surte efecto y el
        // onerror del objeto cae en saco roto (sin setter nunca lanza, ni en
        // strict mode — la asignación simplemente no hace nada).
        + "try{Object.defineProperty(window,'sandDetect',{configurable:false,"
        + "get:function(){return function(){}},set:function(){}});}catch(e){}"
        + "try{"
        + "var iah=Element.prototype.insertAdjacentHTML;"
        + "Element.prototype.insertAdjacentHTML=function(p,h){"
        + "  if(typeof h==='string'&&h.indexOf('application/pdf')>=0)return;"
        + "  return iah.call(this,p,h);"
        + "};"
        + "}catch(e){}"
        // El player arranca muteado por la política de autoplay y muestra
        // "CLICK TO UNMUTE" — desmutear programáticamente y ocultar el overlay.
        + "var __mu=function(){var v=document.querySelector('video');"
        + "if(v){try{v.muted=false;v.volume=1;}catch(e){}}"
        + "var us=document.querySelectorAll('[class*=unmute],[id*=unmute],[class*=mute-overlay]');"
        + "for(var i=0;i<us.length;i++)us[i].style.display='none';};"
        + "setInterval(__mu,1200);setTimeout(__mu,300);"
        + "})();";

    // Versión HTML (<script>…</script>) para inyectar en documentos servidos
    // por proxy (serveInjectedDocument / proxyEmbedGet).
    private static final String SANDBOX_PATCH_JS = "<script>" + SANDBOX_PATCH_BODY_JS + "</script>";

    // Inyección document-start en TODOS los frames del WebView (incluidos
    // iframes cross-origin — donde evaluateJavascript no llega). Es la vía
    // robusta para embedsports.me: no depende de que el fetch nativo del
    // documento (serveInjectedDocument) supere el WAF; aunque el iframe
    // cargue directo, el anti-bot del PDF queda neutralizado antes de que
    // corra cualquier script de la página.
    private static void addDocumentStartScript(WebView wv, String js) {
        try {
            if (androidx.webkit.WebViewFeature.isFeatureSupported(
                    androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) {
                androidx.webkit.WebViewCompat.addDocumentStartJavaScript(wv, js,
                    java.util.Collections.singleton("*"));
            }
        } catch (Throwable t) {
            Log.d(TAG, "document-start script no disponible: " + t.getMessage());
        }
    }

    private static void applySandboxPatchDocumentStart(WebView wv) {
        addDocumentStartScript(wv, SANDBOX_PATCH_BODY_JS);
    }

    private boolean isProxyEmbedHost(String u) {
        try {
            String h = android.net.Uri.parse(u).getHost();
            if (h == null) return false;
            h = h.toLowerCase();
            for (String p : EMBED_PROXY_HOSTS) {
                if (h.equals(p) || h.endsWith("." + p)) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    // GET síncrono vía stack nativo para servirlo al WebView. Corre dentro de
    // shouldInterceptRequest (hilo de red de WebView — bloquear está OK).
    // Sonda de playlist para iframes cross-origin: el fetch del playlist del
    // player ocurre en el contexto del iframe, fuera del alcance de los
    // wrappers JS de fetch/XHR (FCTV IframePlayer pide el stream a una URL
    // tokenizada tipo /token-<b64>a/... sin extensión .m3u8). El request sí
    // pasa por shouldInterceptRequest — se relanza el GET en segundo plano
    // con los headers originales y se mira si el cuerpo es #EXTM3U (o un
    // texto con una URL .m3u8). La página hace su propia petición igual; la
    // sonda es una copia pasiva (deduplicada, ≤8KB leídos).
    private final java.util.Set<String> playlistProbed =
        java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    // URLs de media ya promovidas playback→ExoPlayer en este proceso — el
    // reintento del usuario tras un fallo no debe volver a promover la
    // misma URL o entraría en bucle embed→player→embed.
    private final java.util.Set<String> playbackPromoted =
        java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    private final ExecutorService playlistProbePool = Executors.newFixedThreadPool(3);

    // Playlists y contenedores que ExoPlayer sabe abrir — los segmentos
    // sueltos (.ts/.m4s) no: promoverlos daría un stream de un solo chunk.
    private static boolean isPromotableMedia(String u) {
        if (u == null) return false;
        if (u.matches("(?i).*\\.(m3u8|mpd|mp4)([?#].*)?$")) return true;
        // FCTV/RBTV: playlist firmado "/token-<b64>/<canal>/index.m3u8W" —
        // el sufijo W rompe el patrón de extensión.
        return u.contains("/token-") && u.toLowerCase().contains("m3u8");
    }

    // Playlists que solo son reproducibles a través del relay CSL: sus
    // líneas de segmento son punteros _ctump/_ctuph que el CDN rechaza en
    // fetch directo con HTTP 487.
    private static boolean needsCslRelay(String u) {
        return u != null && (u.contains("/token-")
                || u.contains("_ctump=") || u.contains("_ctuph="));
    }

    private void probePlaylist(String u, java.util.Map<String, String> reqHeaders,
                               java.util.Map<String, String> videoHeaders,
                               String[] videoReferer,
                               java.util.function.BiConsumer<String, String> resolved,
                               boolean[] done) {
        try {
            if (done != null && done[0]) return;
            if (u == null || !(u.startsWith("http://") || u.startsWith("https://"))) return;
            String path = android.net.Uri.parse(u).getPath();
            if (path == null) path = "";
            // Estáticos y segmentos conocidos: no son playlists.
            if (path.matches("(?i).*\\.(js|css|png|jpe?g|svg|webp|gif|ico|woff2?|ttf|otf|json|xml|txt|map|html?|php|wasm|mp3|mp4|m4s|ts|aac|vtt|srt|m3u|pdf)$")) return;
            synchronized (playlistProbed) {
                if (playlistProbed.size() > 400) playlistProbed.clear();
                if (!playlistProbed.add(u)) return;
            }
            playlistProbePool.execute(() -> {
                java.net.HttpURLConnection conn = null;
                try {
                    // La URL de la sonda sale de manifiestos/páginas remotas —
                    // nada de LAN/metadata.
                    if (isLanUrl(u) || isLoopbackUrl(u)) return;
                    conn = (java.net.HttpURLConnection) new java.net.URL(u).openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(8000);
                    conn.setInstanceFollowRedirects(true);
                    String ua = reqHeaders != null ? pickHeader(reqHeaders, "User-Agent") : null;
                    conn.setRequestProperty("User-Agent", ua != null ? ua
                        : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                    if (reqHeaders != null) {
                        for (String k : new String[]{"Referer", "Origin", "Accept", "Accept-Language", "Cookie"}) {
                            String v = pickHeader(reqHeaders, k);
                            if (v != null) conn.setRequestProperty(k, v);
                        }
                    }
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) { conn.disconnect(); return; }
                    byte[] buf = new byte[8192];
                    int n;
                    try (java.io.InputStream in = conn.getInputStream()) { n = in.read(buf); }
                    if (n <= 0 || (done != null && done[0])) return;
                    String head = new String(buf, 0, n, java.nio.charset.StandardCharsets.UTF_8)
                        .replaceFirst("^\\s+", "");
                    String hit = null;
                    if (head.startsWith("#EXTM3U")) {
                        hit = u;
                    } else if (head.length() < 200000) {
                        java.util.regex.Matcher m = java.util.regex.Pattern
                            .compile("https?://[^\"'\\s<>]+\\.m3u8[^\"'\\s<>]*")
                            .matcher(head);
                        if (m.find()) hit = m.group(0);
                    }
                    if (hit == null || (done != null && done[0])) return;
                    Log.d(TAG, "Probe playlist hit: " + hostOf(hit));
                    if (reqHeaders != null && videoHeaders != null) {
                        synchronized (videoHeaders) {
                            for (String k : new String[]{"User-Agent", "Referer", "Origin", "Cookie"}) {
                                String v = pickHeader(reqHeaders, k);
                                if (v != null) videoHeaders.put(k, v);
                            }
                        }
                    }
                    if (videoReferer != null) {
                        String ref = reqHeaders != null ? pickHeader(reqHeaders, "Referer") : null;
                        if (ref != null) videoReferer[0] = ref;
                    }
                    // done[] se escribe en el hilo main sin volatile — una
                    // lectura stale aquí promovía una playlist tras el
                    // resolve/timeout. Re-chequear EN main, donde también
                    // corre el consumidor del resultado.
                    if (done == null) {
                        resolved.accept(hit, "hls");
                    } else {
                        final String hitF = hit;
                        mainHandler.post(() -> {
                            if (!done[0]) resolved.accept(hitF, "hls");
                        });
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        } catch (Exception ignored) {}
    }

    private static String pickHeader(java.util.Map<String, String> h, String name) {
        if (h == null) return null;
        String v = h.get(name);
        if (v == null) v = h.get(name.toLowerCase());
        if (v == null) {
            for (java.util.Map.Entry<String, String> e : h.entrySet()) {
                if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
            }
        }
        return v;
    }

    private WebResourceResponse proxyEmbedGet(String u, String fallbackReferer, java.util.Map<String, String> reqHeaders) {
        java.net.HttpURLConnection conn = null;
        try {
            if (!u.startsWith("http://") && !u.startsWith("https://")) return null;
            // WAF-hosts durante el bloqueo LaLiga: inalcanzables en directo —
            // por el proxy WARP si esta vivo (TDT/geoip nunca llega aqui:
            // esta lista es de hosts de embed deportivo/ streaming pirata).
            // getHttpProxy() devuelve la addr solo si el proxy está ARMADO
            // (connected || proxyHeld || proxyPlaneArmed) — antes un miss
            // transitorio de la sonda caía a NO_PROXY explícito y el host
            // del embed veía la IP real aunque el plano siguiera fail-closed.
            java.net.Proxy wvProxy = java.net.Proxy.NO_PROXY;
            String armed = com.octostream.cloudproxy.CloudProxyPlugin.getHttpProxy();
            if (armed != null && !isChallengeHost(u)) {
                try {
                    String[] pp = armed.split(":", 2);
                    wvProxy = new java.net.Proxy(java.net.Proxy.Type.HTTP,
                            new java.net.InetSocketAddress(pp[0], Integer.parseInt(pp[1])));
                } catch (Exception ignored) {}
            }
            // Redirects manuales con re-validación por hop: con
            // setInstanceFollowRedirects(true) un Location a
            // 127.0.0.1/192.168.x se seguía sin filtrar (SSRF) y una
            // Location a un challenge host podía saltar al camino directo.
            String cur = u;
            int code = 0;
            for (int hops = 0; ; hops++) {
                if (isLanUrl(cur) || isLoopbackUrl(cur)) {
                    if (conn != null) conn.disconnect();
                    return null;
                }
                conn = (java.net.HttpURLConnection) new java.net.URL(cur).openConnection(wvProxy);
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(12000);
                conn.setInstanceFollowRedirects(false);
                // pickHeader (case-insensitive): WebView/Chromium entrega
                // las claves en casing variable y get() exacto perdía el
                // UA/Referer reales → WAF 403 intermitentes.
                String ua = reqHeaders != null ? pickHeader(reqHeaders, "User-Agent") : null;
                conn.setRequestProperty("User-Agent", ua != null ? ua
                    : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
                String ref = reqHeaders != null ? pickHeader(reqHeaders, "Referer") : null;
                if (ref == null || ref.isEmpty()) ref = fallbackReferer;
                if (ref != null && ref.startsWith("http")) conn.setRequestProperty("Referer", ref);
                code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || hops >= 5) return null;
                    try {
                        cur = new java.net.URL(new java.net.URL(cur), loc).toString();
                    } catch (Exception bad) { return null; }
                    if (!cur.startsWith("http://") && !cur.startsWith("https://")) return null;
                    continue;
                }
                break;
            }
            if (code < 200 || code >= 400) {
                Log.d(TAG, "ProxyEmbed " + hostOf(u) + " -> " + code);
                conn.disconnect();
                return null; // deja que el WebView lo intente normal
            }
            String mime = conn.getContentType();
            String encoding = "utf-8";
            if (mime != null) {
                int ci = mime.indexOf("charset=");
                if (ci >= 0) encoding = mime.substring(ci + 8).trim();
                mime = mime.split(";")[0].trim();
            }
            if (mime == null || mime.isEmpty()) {
                String p = android.net.Uri.parse(u).getPath();
                mime = p != null && p.endsWith(".js") ? "application/javascript"
                     : p != null && p.endsWith(".css") ? "text/css" : "text/html";
            }
            java.io.InputStream body = conn.getInputStream();
            // HTML: inyectar el parche anti-PDF-check. Players como tiestep
            // crean un <object data="data:application/pdf;base64,..."> y si
            // dispara onerror (WebView no renderiza PDF) bloquean el vídeo
            // con "Sandbox not allowed". El iframe es cross-origin, así que
            // el parche va dentro del propio HTML servido.
            if (mime.toLowerCase().contains("text/html")) {
                try {
                    java.util.Scanner sc = new java.util.Scanner(body, encoding).useDelimiter("\\A");
                    String html = sc.hasNext() ? sc.next() : "";
                    conn.disconnect();
                    conn = null;
                    String inject = SANDBOX_PATCH_JS;
                    int hi = html.indexOf("<head");
                    if (hi >= 0) {
                        int gt = html.indexOf('>', hi);
                        if (gt >= 0) html = html.substring(0, gt + 1) + inject + html.substring(gt + 1);
                        else html = inject + html;
                    } else {
                        html = inject + html;
                    }
                    body = new java.io.ByteArrayInputStream(html.getBytes(encoding));
                } catch (Exception e) {
                    Log.d(TAG, "ProxyEmbed html patch fail: " + e.getMessage());
                }
            }
            java.util.Map<String, String> respHeaders = new java.util.HashMap<>();
            respHeaders.put("Access-Control-Allow-Origin", "*");
            Log.d(TAG, "ProxyEmbed served " + hostOf(u) + " (" + mime + ")");
            return new WebResourceResponse(mime, encoding, code, "OK", respHeaders, body);
        } catch (Exception e) {
            Log.d(TAG, "ProxyEmbed fail " + hostOf(u) + ": " + e.getMessage());
            if (conn != null) conn.disconnect();
            return null;
        }
    }

    // GET del WebView servido a traves del proxy WARP local
    // (127.0.0.1:1820). Durante el bloqueo LaLiga los hosts de embed son
    // inalcanzables en directo y el WebView ignora el proxy de la app —
    // sin esto cualquier embed muere por timeout aunque WARP este arriba.
    // Paso fiel de bytes y headers de respuesta (CSP incluida) para no
    // invalidar Turnstile; Accept-Encoding NO se reenvia (OkHttp gestiona
    // gzip transparente y los bytes deben llegar al WebView sin comprimir).
    // El cuerpo se entrega como stream sin copiar — los segmentos de video
    // no cabrian en memoria de golpe ni conviene buferizarlos.
    private volatile OkHttpClient warpWebViewClient;

    private OkHttpClient warpWebViewClient() {
        if (warpWebViewClient == null) {
            synchronized (this) {
                if (warpWebViewClient == null) {
                    String addr = com.octostream.cloudproxy.CloudProxyPlugin.getHttpProxyAddr();
                    String[] parts = addr.split(":", 2);
                    warpWebViewClient = new OkHttpClient.Builder()
                            .proxy(new java.net.Proxy(java.net.Proxy.Type.HTTP,
                                    new java.net.InetSocketAddress(parts[0], Integer.parseInt(parts[1]))))
                            .connectTimeout(12, TimeUnit.SECONDS)
                            .readTimeout(30, TimeUnit.SECONDS)
                            .followRedirects(true)
                            .followSslRedirects(true)
                            .build();
                }
            }
        }
        return warpWebViewClient;
    }

    // true si el request del WebView debe cruzar por WARP: externo, no TDT/
    // geoip, no LAN/loopback y el proxy local vivo. Los hosts de challenge
    // pasan en directo — alterar su respuesta invalida el ticket aunque el
    // contenido sea byte-identico (huella de conexion).
    private boolean shouldWarpWebView(String u) {
        if (!com.octostream.cloudproxy.CloudProxyPlugin.isLocalProxyUp()) return false;
        if (isTdtSpainDomain(u) || isYouTubeDomain(u) || isLoopbackUrl(u) || isLanUrl(u)) return false;
        if (isChallengeHost(u)) return false;
        return u.startsWith("http://") || u.startsWith("https://");
    }

    private WebResourceResponse warpWebViewGet(String u, java.util.Map<String, String> reqHeaders) {
        try {
            Request.Builder rb = new Request.Builder().url(u).get();
            if (reqHeaders != null) {
                for (java.util.Map.Entry<String, String> e : reqHeaders.entrySet()) {
                    String k = e.getKey();
                    String lk = k.toLowerCase(java.util.Locale.US);
                    // Hop-by-hop y negociacion de contenido los rehace OkHttp;
                    // Host lo fija la propia URL.
                    if (lk.equals("accept-encoding") || lk.equals("connection")
                            || lk.equals("host") || lk.equals("content-length")) continue;
                    String v = e.getValue();
                    if (v != null) rb.header(k, v);
                }
            }
            okhttp3.Response resp = warpWebViewClient().newCall(rb.build()).execute();
            int code = resp.code();
            if (code < 200 || code >= 400) {
                Log.d(TAG, "WarpWV " + hostOf(u) + " -> " + code);
                resp.close();
                return null; // el WebView lo intenta en directo
            }
            String contentType = resp.header("Content-Type");
            String mime = null, encoding = "utf-8";
            if (contentType != null) {
                int ci = contentType.toLowerCase(java.util.Locale.US).indexOf("charset=");
                if (ci >= 0) encoding = contentType.substring(ci + 8).split(";")[0].trim();
                mime = contentType.split(";")[0].trim();
            }
            if (mime == null || mime.isEmpty()) {
                String p = android.net.Uri.parse(u).getPath();
                mime = p != null && p.endsWith(".js") ? "application/javascript"
                     : p != null && p.endsWith(".css") ? "text/css"
                     : p != null && p.endsWith(".m3u8") ? "application/vnd.apple.mpegurl"
                     : "text/html";
            }
            java.util.Map<String, String> respHeaders = new java.util.HashMap<>();
            for (String name : resp.headers().names()) {
                String ln = name.toLowerCase(java.util.Locale.US);
                // Content-Length/Encoding ya no describen los bytes tras la
                // descompresion transparente de OkHttp; transfer-encoding y
                // connection no aplican al stream entregado.
                if (ln.equals("content-length") || ln.equals("content-encoding")
                        || ln.equals("transfer-encoding") || ln.equals("connection")) continue;
                respHeaders.put(name, resp.header(name));
            }
            String reason = resp.message().isEmpty() ? "OK" : resp.message();
            Log.d(TAG, "WarpWV served " + hostOf(u) + " (" + mime + ")");
            // NO cerrar resp: byteStream() debe seguir vivo hasta que el
            // WebView termine de consumirlo.
            return new WebResourceResponse(mime, encoding, code, reason, respHeaders,
                    resp.body().byteStream());
        } catch (Exception e) {
            Log.d(TAG, "WarpWV fail " + hostOf(u) + ": " + e.getMessage());
            return null;
        }
    }

    // Sniffer de respuestas fetch/XHR: players SPA (FCTV Nuxt, etc.) piden el
    // playlist a una API SIN extensión .m3u8 — shouldInterceptRequest no ve el
    // cuerpo. Esto envuelve fetch/XHR: si la respuesta empieza por #EXTM3U la
    // URL ES el playlist (onPlaylistFound, bypass de isVideoUrl), y si es un
    // JSON/texto con una URL .m3u8 dentro se reporta esa.
    private void injectResponseSniffer(WebView view) {
        view.evaluateJavascript(
            "(function(){"
            + "if(window.__sniff)return;window.__sniff=1;"
            + "function abs(u){try{return new URL(u,location.href).href;}catch(e){return u;}}"
            + "function rep(u){if(!u)return;u=abs(String(u));try{"
            + "if(window.AndroidVideoResolver){"
            + "if(window.AndroidVideoResolver.onPlaylistFound)window.AndroidVideoResolver.onPlaylistFound(u);"
            + "else if(window.AndroidVideoResolver.onVideoFound)window.AndroidVideoResolver.onVideoFound(u);}"
            + "}catch(e){}}"
            + "function sniffText(t,u){try{"
            + "if(!t||t.length>3000000)return;"
            + "var tr=t.replace(/^\\s+/,'');"
            + "if(tr.indexOf('#EXTM3U')===0){rep(u);return;}"
            + "var m=t.match(/https?:\\/\\/[^\"'\\\\\\s<>]+\\.m3u8[^\"'\\\\\\s<>]*/);"
            + "if(m)rep(m[0]);}catch(e){}}"
            + "var of=window.fetch;"
            + "if(of){window.fetch=function(){var args=arguments,u='';"
            + "try{u=String(args[0]&&(args[0].url||args[0]));}catch(e){}"
            + "return of.apply(this,args).then(function(r){"
            + "try{var ct=r.headers.get('content-type')||'';"
            + "if(/mpegurl|vnd\\.apple/i.test(ct))rep(u);"
            + "else if(/\\.m3u8([?#]|$)/i.test(u))rep(u);"
            + "else if(/json|text|xml|javascript|html/i.test(ct))r.clone().text().then(function(t){sniffText(t,u);}).catch(function(){});"
            + "}catch(e){}return r;});};}"
            + "var OX=XMLHttpRequest.prototype.open,OS=XMLHttpRequest.prototype.send;"
            + "XMLHttpRequest.prototype.open=function(m,u){this.__snUrl=u;return OX.apply(this,arguments);};"
            + "XMLHttpRequest.prototype.send=function(){var x=this;"
            + "x.addEventListener('load',function(){try{"
            + "var ct=x.getResponseHeader('content-type')||'';"
            + "if(/mpegurl|vnd\\.apple/i.test(ct)){rep(x.__snUrl||x.responseURL);return;}"
            + "if((x.responseType===''||x.responseType==='text')&&typeof x.responseText==='string'){"
            + "sniffText(x.responseText,x.__snUrl||x.responseURL);}"
            + "}catch(e){}});"
            + "return OS.apply(this,arguments);};"
            + "})();", null);
    }

    // Modo playback: igual que el autoplay headless pero sin reportar URLs —
    // solo fuerza el arranque del player embebido (players que exigen gesto:
    // big play button, video.play() silenciado, jwplayer play).
    private void injectPlaybackAutoplay(WebView view) {
        view.evaluateJavascript(
            "(function(){"
            + "if(window.__pb)return;window.__pb=1;"
            + "var sels=['.jw-icon-playback','.vjs-big-play-button','#play','.play','button.play',"
            + "'[id*=playbtn]','[class*=playbtn]','button[class*=play]','a[class*=play]',"
            + "'.plyr__control--overlaid','.plyr__control','[class*=play-button]'];"
            + "var n=0;"
            + "function tickPb(){"
            + "  try{if(window.jwplayer){var jp=jwplayer();if(jp.getState&&jp.getState()!=='playing')jp.play(true);}}catch(e){}"
            + "  var v=document.querySelector('video');"
            + "  if(v){if(v.paused){try{v.muted=true;v.__om=1;v.play();}catch(e){}}else if(v.__om){v.__om=0;try{v.muted=false;}catch(e){}}}"
            + "  try{var aw=document.querySelector('altcha-widget');"
            + "  if(aw&&aw.shadowRoot){var cb=aw.shadowRoot.querySelector('input[type=checkbox]');if(cb&&!cb.checked)cb.click();}"
            + "  var cb2=document.querySelector('#altcha_checkbox,input[name=altcha]');"
            + "  if(cb2&&!cb2.checked)cb2.click();}catch(e){}"
            + "  for(var i=0;i<sels.length;i++){"
            + "    var els=document.querySelectorAll(sels[i]);"
            + "    for(var j=0;j<els.length;j++){var b=els[j];var r=b.getBoundingClientRect();"
            + "      if(r.width>0&&r.height>0){try{b.click();}catch(e){}}}"
            + "  }"
            + "  if(++n<60)setTimeout(tickPb,1500);"
            + "}"
            + "tickPb();"
            + "})();", null);
    }

    // Documento de player en iframe cross-origin (dembed/daddy y similares):
    // el autoplay de evaluateJavascript solo corre en el main frame y no
    // alcanza al player real — se sirve el documento por la red nativa con
    // los headers del request original (cookies incluidas) y el script de
    // arranque inyectado dentro. Se fuerza Accept-Encoding identity para
    // poder modificar el HTML y se eliminan las cabeceras CSP (bloquearían
    // el inline script; son restrictivas, quitarlas nunca rompe nada).
    // Hosts de challenges/captcha (turnstile, recaptcha…): NUNCA servir por
    // proxy ni inyectar — el challenge detecta cualquier manipulación del
    // documento y no emite el token (dembed/daddy lo exige para el media).
    // La etiqueta debe ser el dominio de segundo nivel: "a.b.datadome.co" y
    // "recaptcha.net" sí; "recaptcha.evil.com" y "x.datadome.evil.com" no —
    // antes startsWith(label+".")/contains("."+label+".") clasificaban esos
    // squats como hosts de challenge legítimos (nav permitida en el WebView
    // resolver y, peor, bypass NO_PROXY en proxyEmbedGet bajo strict).
    private static boolean hostHasLabel(String h, String label) {
        if (h == null || label == null || label.isEmpty()) return false;
        int i = h.lastIndexOf('.');
        if (i < 0) return false;                    // sin TLD → no casa
        String rest = h.substring(0, i);            // "<...>label" antes del TLD
        return rest.equals(label) || rest.endsWith("." + label);
    }

    // Dominio exacto o subdominio de un dominio dado ("api.voe.sx" sí,
    // "voe.sx.evil.com" no).
    private static boolean hostIsOrSubdomainOf(String h, String domain) {
        if (h == null || domain == null) return false;
        return h.equals(domain) || h.endsWith("." + domain);
    }

    private static boolean isChallengeHost(String u) {
        try {
            String h = android.net.Uri.parse(u).getHost();
            if (h == null) return false;
            h = h.toLowerCase();
            return hostIsOrSubdomainOf(h, "challenges.cloudflare.com")
                    || hostIsOrSubdomainOf(h, "recaptcha.net")
                    || hostIsOrSubdomainOf(h, "recaptcha.com")
                    || hostIsOrSubdomainOf(h, "hcaptcha.com")
                    || hostIsOrSubdomainOf(h, "datadome.co")
                    || hostIsOrSubdomainOf(h, "captcha-delivery.com")
                    || hostIsOrSubdomainOf(h, "arkoselabs.com");
        } catch (Exception e) { return false; }
    }

    private static boolean isPlayerishDocument(String u) {
        if (u == null) return false;
        String path = android.net.Uri.parse(u).getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) return true;
        if (path.matches("(?i).*\\.(php|html?|aspx?|jsp)$")) return true;
        String last = path.substring(path.lastIndexOf('/') + 1);
        return !last.contains(".");
    }

    private static final String INJECTED_AUTOPLAY_BODY_JS =
        "(function(){"
        + "try{var h=location.hostname||'';if(h.indexOf('challenges.cloudflare')>=0||h.indexOf('recaptcha')>=0||h.indexOf('hcaptcha')>=0||h.indexOf('datadome')>=0)return;}catch(e){}"
        + "if(window.__pb)return;window.__pb=1;"
        + "var sels=['.jw-icon-playback','.vjs-big-play-button','#play','.play','button.play',"
        + "'[id*=playbtn]','[class*=playbtn]','button[class*=play]','a[class*=play]',"
        + "'.plyr__control--overlaid','.plyr__control','[class*=play-button]'];"
        + "var n=0;"
        + "function tickPb(){"
        + "  try{if(window.jwplayer){var jp=jwplayer();if(jp.getState&&jp.getState()!=='playing')jp.play(true);}}catch(e){}"
        + "  var v=document.querySelector('video');"
        + "  if(v){if(v.paused){try{v.muted=true;v.__om=1;var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});}catch(e){}}else if(v.__om){v.__om=0;try{v.muted=false;}catch(e){}}}"
        + "  try{var aw=document.querySelector('altcha-widget');"
        + "  if(aw&&aw.shadowRoot){var cb=aw.shadowRoot.querySelector('input[type=checkbox]');if(cb&&!cb.checked)cb.click();}"
        + "  var cb2=document.querySelector('#altcha_checkbox,input[name=altcha]');"
        + "  if(cb2&&!cb2.checked)cb2.click();}catch(e){}"
        + "  for(var i=0;i<sels.length;i++){"
        + "    var els=document.querySelectorAll(sels[i]);"
        + "    for(var j=0;j<els.length;j++){var b=els[j];var r=b.getBoundingClientRect();"
        + "      if(r.width>0&&r.height>0){try{b.click();}catch(e){}}}"
        + "  }"
        + "  if(++n<80)setTimeout(tickPb,1500);"
        + "}"
        + "tickPb();"
        + "})();";

    private static final String INJECTED_AUTOPLAY_JS =
        "<script>" + INJECTED_AUTOPLAY_BODY_JS + "</scr" + "ipt>";

    private WebResourceResponse serveInjectedDocument(String u, java.util.Map<String, String> reqHeaders) {
        // La página embebida elige qué iframes cargar — sin este filtro un
        // iframe a http://192.168.x.x/ se fetchea nativamente, se le quita la
        // CSP y se le inyecta el autoplay JS (SSRF + ejecución inyectada).
        if (isLanUrl(u) || isLoopbackUrl(u)) return null;
        java.net.HttpURLConnection conn = null;
        try {
            // Redirects manuales: followRedirects ciego seguía un Location a
            // 127.0.0.1/LAN sin re-validar (SSRF con HTML inyectado).
            String cur = u;
            for (int hops = 0; ; hops++) {
                if (isLanUrl(cur) || isLoopbackUrl(cur)) {
                    if (conn != null) conn.disconnect();
                    return null;
                }
                conn = (java.net.HttpURLConnection) new java.net.URL(cur).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                conn.setInstanceFollowRedirects(false);
                if (reqHeaders != null) {
                    for (java.util.Map.Entry<String, String> e : reqHeaders.entrySet()) {
                        String k = e.getKey();
                        if (k == null) continue;
                        String kl = k.toLowerCase(java.util.Locale.ROOT);
                        // No reenviar encoding (forzamos identity para poder
                        // modificar) ni cabeceras hop-by-hop/invalidas.
                        if (kl.equals("accept-encoding") || kl.equals("host")
                                || kl.equals("connection") || kl.startsWith(":")) continue;
                        conn.setRequestProperty(k, e.getValue());
                    }
                }
                conn.setRequestProperty("Accept-Encoding", "identity");
                int rc = conn.getResponseCode();
                if (rc >= 300 && rc < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || hops >= 5) return null;
                    try {
                        cur = new java.net.URL(new java.net.URL(cur), loc).toString();
                    } catch (Exception bad) { return null; }
                    if (!cur.startsWith("http://") && !cur.startsWith("https://")) return null;
                    continue;
                }
                if (rc != 200) return null;
                break;
            }
            String ct = conn.getContentType();
            if (ct == null || !ct.toLowerCase(java.util.Locale.ROOT).contains("text/html")) return null;
            java.io.InputStream in = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0 && bos.size() < 1024 * 1024) bos.write(buf, 0, n);
            String html = new String(bos.toByteArray(), "utf-8");
            // CSP por meta tag tambien bloquearia el inline: fuera.
            html = html.replaceAll("(?i)<meta[^>]+http-equiv=[\"']?content-security-policy[\"']?[^>]*>", "");
            // Anti-sandbox lo antes posible (embedsports/tiestep): el check
            // del objeto PDF corre en DOMContentLoaded, pero parte del anti-bot
            // puede registrar antes — inyectar tras <head> o al inicio del doc.
            String lower = html.toLowerCase(java.util.Locale.ROOT);
            int hi = lower.indexOf("<head");
            if (hi >= 0) {
                int gt = html.indexOf('>', hi);
                if (gt >= 0) html = html.substring(0, gt + 1) + SANDBOX_PATCH_JS + html.substring(gt + 1);
                else html = SANDBOX_PATCH_JS + html;
            } else {
                html = SANDBOX_PATCH_JS + html;
            }
            int idx = html.toLowerCase(java.util.Locale.ROOT).indexOf("</body>");
            if (idx >= 0) html = html.substring(0, idx) + INJECTED_AUTOPLAY_JS + html.substring(idx);
            else html = html + INJECTED_AUTOPLAY_JS;
            byte[] body = html.getBytes("utf-8");
            java.util.Map<String, String> respHeaders = new java.util.HashMap<>();
            respHeaders.put("Access-Control-Allow-Origin", "*");
            WebResourceResponse resp = new WebResourceResponse("text/html", "utf-8",
                    200, "OK", respHeaders,
                    new java.io.ByteArrayInputStream(body));
            Log.d(TAG, "injected autoplay into player doc: " + hostOf(u));
            return resp;
        } catch (Exception e) {
            Log.d(TAG, "serveInjectedDocument skip: " + hostOf(u) + " — " + e.getMessage()
                + " [proxy=" + System.getProperty("https.proxyHost") + ":" + System.getProperty("https.proxyPort") + "]");
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // Inyecta clicks automáticos en botones de play, detectores de <video> y un
    // solver ALTCHA (proof-of-work PBKDF2 — se auto-resuelve sin usuario).
    private void injectHeadlessAutoplay(WebView view) {
        view.evaluateJavascript(
            "(function(){" +
            "if(window.__hl)return;window.__hl=1;" +
            "function h2b(h){var a=new Uint8Array(h.length/2);for(var i=0;i<a.length;i++)a[i]=parseInt(h.substr(i*2,2),16);return a;}" +
            "function b2h(b){return Array.prototype.map.call(b,function(x){return ('0'+x.toString(16)).slice(-2);}).join('');}" +
            // Solver ALTCHA: fetch challenge, PBKDF2(nonce+counter) hasta que la
            // clave derive con keyPrefix, payload b64 en input[altcha], submit.
            "window.__solveAltcha=function(w){" +
            "  var chal=w.getAttribute('challenge');var form=w.closest('form');" +
            "  if(!chal||!form)return;" +
            "  fetch(chal,{credentials:'include'}).then(function(r){return r.json();}).then(function(c){" +
            "    var p=c.parameters;var nonce=h2b(p.nonce),salt=h2b(p.salt);" +
            "    var pbytes=(p.keyPrefix.length%2===0)?h2b(p.keyPrefix):null;" +
            "    var counter=0,t0=performance.now();" +
            "    function done(n,hex){" +
            "      var took=Math.round(performance.now()-t0);" +
            "      var pl=btoa(JSON.stringify({challenge:{parameters:p,signature:c.signature},solution:{counter:n,derivedKey:hex,time:took}}));" +
            "      var inp=form.querySelector('input[name=altcha]');" +
            "      if(!inp){inp=document.createElement('input');inp.type='hidden';inp.name='altcha';form.appendChild(inp);}" +
            "      inp.value=pl;form.submit();" +
            "    }" +
            "    function next(){" +
            "      var pw=new Uint8Array(nonce.length+4);pw.set(nonce);" +
            "      new DataView(pw.buffer).setUint32(nonce.length,counter,false);" +
            "      crypto.subtle.importKey('raw',pw,{name:'PBKDF2'},false,['deriveBits']).then(function(k){" +
            "        return crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt,iterations:p.cost},k,p.keyLength*8);" +
            "      }).then(function(bits){" +
            "        var dk=new Uint8Array(bits);var ok=true;" +
            "        if(pbytes){for(var i=0;i<pbytes.length;i++){if(dk[i]!==pbytes[i]){ok=false;break;}}}" +
            "        else{ok=b2h(dk).indexOf(p.keyPrefix)===0;}" +
            "        if(ok){done(counter,b2h(dk));}else{counter++;if(counter<500000)next();}" +
            "      }).catch(function(){});" +
            "    }" +
            "    next();" +
            "  }).catch(function(){});" +
            "};" +
            "function tick(){" +
            "  var v=document.querySelector('video');" +
            "  var vsrc=v&&(v.currentSrc||v.src);" +
            // Un <video> esqueleto sin src tiene currentSrc === location.href:
            // reportarlo "resuelve" la propia página (HTML) como media.
            "  if(vsrc&&vsrc.indexOf('blob:')!==0&&vsrc!==location.href){" +
            // Report src of a playing video element as a last resort
            "    if(window.AndroidVideoResolver)window.AndroidVideoResolver.onVideoFound(vsrc);" +
            "  }" +
            // jwplayer (VOE y otros): leer la URL del playlist directamente y
            // forzar play — con autostart:false nunca llega petición de red.
            // El file de la config va DESNUDO (sin ?t=/firma que el loader del
            // player añade por petición — p.ej. dembed.st playlist-token). Se
            // reporta con retardo: si la petición real con token llega antes,
            // shouldInterceptRequest gana con la URL firmada.
            "  try{if(window.jwplayer){var jp=jwplayer();" +
            "    var pl=jp.getPlaylist&&jp.getPlaylist();" +
            "    if(pl&&pl[0]){var jf=pl[0].file||(pl[0].sources&&pl[0].sources[0]&&pl[0].sources[0].file);" +
            "      if(jf&&window.AndroidVideoResolver&&!window.__jfQueued){window.__jfQueued=1;" +
            "        try{jf=new URL(jf,location.href).href;}catch(e){}" +
            "        var jfD=jf;setTimeout(function(){" +
            "          if(window.AndroidVideoResolver)window.AndroidVideoResolver.onVideoFound(jfD);},2500);}}" +
            "    if(jp.getState&&jp.getState()!=='playing'){jp.play(true);}" +
            "  }}catch(e){}" +
            // ALTCHA gate (VOE): try the widget's checkbox first, fall back to
            // solving the PoW ourselves if the shadow DOM is closed.
            "  var aw=document.querySelector('altcha-widget');" +
            "  if(aw){try{" +
            "    var sr=aw.shadowRoot;" +
            "    var cb=sr?sr.querySelector('input[type=checkbox],input,button,[role=checkbox]'):null;" +
            "    if(cb){if(!cb.checked&&!cb.disabled){cb.click();window.__altchaBusy=1;}}" +
            "    else if(!window.__altchaBusy){window.__altchaBusy=1;window.__solveAltcha(aw);}" +
            "  }catch(e){if(!window.__altchaBusy){window.__altchaBusy=1;window.__solveAltcha(aw);}}}" +
            "  var sels=['#play','.play','button.play','.jw-icon-playback','.vjs-big-play-button'," +
            "    '[id*=playbtn]','[class*=playbtn]','button[class*=play]','a[class*=play]'," +
            "    'button','input[type=submit]','.plyr__control--overlaid'];" +
            "  for(var i=0;i<sels.length;i++){" +
            "    var els=document.querySelectorAll(sels[i]);" +
            "    for(var j=0;j<els.length;j++){" +
            "      var b=els[j];var r=b.getBoundingClientRect();" +
            "      if(r.width>0&&r.height>0){try{b.click();}catch(e){}}" +
            "    }" +
            "  }" +
            "}" +
            "tick();setInterval(tick,1500);" +
            "})();", null);
    }

    private void cleanupHeadless() {
        if (headlessTimeout != null) {
            mainHandler.removeCallbacks(headlessTimeout);
            headlessTimeout = null;
        }
        if (headlessWebView != null) {
            try {
                headlessWebView.stopLoading();
                ViewGroup parent = (ViewGroup) headlessWebView.getParent();
                if (parent != null) parent.removeView(headlessWebView);
                headlessWebView.destroy();
            } catch (Exception ignored) {}
            headlessWebView = null;
        }
        headlessBusy = false;
    }

    private boolean isVoeUrl(String url) {
        if (url == null) return false;
        String l = url.toLowerCase();
        return l.contains("voe.sx") || l.contains("voe-unblock") || l.contains("voeunblock")
            || l.contains("/e/") && (l.contains("johnfullwonder") || l.contains("voe"));
    }

    private boolean isWaawUrl(String url) {
        // WAAW domain is dead (waaw.to → 127.0.0.1, waaw.tv → waaw.to)
        // Don't try native resolution or WebView - just fail fast.
        return false;
    }

    private boolean isVidmolyUrl(String url) {
        if (url == null) return false;
        String l = url.toLowerCase();
        return l.contains("vidmoly.me") || l.contains("vidmoly.to")
            || l.contains("vidmoly.net") || l.contains("vidmoly.biz");
    }

    private boolean isDoodstreamUrl(String url) {
        if (url == null) return false;
        String l = url.toLowerCase();
        return l.contains("dood.") || l.contains("doodstream.") || l.contains("doodsearch.");
    }

    // Vidmoly (AniWorld vidmoly.py): GET embed page con Referer vidmoly.biz,
    // extrae file: "...m3u8" de los <script> del player.
    private String resolveVidmolyNative(String embedUrl) {
        try {
            String html = httpGetText(embedUrl, "https://vidmoly.biz");
            if (html == null || html.isEmpty()) return null;
            // file: "..." dentro de bloques <script>
            java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                "file\\s*:\\s*[\"']([^\"']+\\.m3u8[^\"']*)[\"']").matcher(html);
            while (m.find()) {
                String u = m.group(1);
                if (u.startsWith("http")) return u;
            }
            // Fallback: cualquier m3u8/mp4 en la página
            m = java.util.regex.Pattern.compile(
                "(https?://[^\"'\\s<>]+\\.(?:m3u8|mp4)[^\"'\\s<>]*)").matcher(html);
            if (m.find()) return m.group(1);
        } catch (Exception e) {
            Log.e(TAG, "Vidmoly native resolve error: " + e.getMessage());
        }
        return null;
    }

    // Doodstream (AniWorld doodstream.py): handshake con pass_md5.
    // 1) GET embed → extrae /pass_md5/... y token=xxx
    // 2) GET pass_md5 → devuelve la base URL del vídeo
    // 3) directUrl = base + random10 + "?token=" + token + "&expiry=" + ts
    private String resolveDoodstreamNative(String embedUrl) {
        try {
            String html = httpGetText(embedUrl, embedUrl);
            if (html == null || html.isEmpty()) return null;

            // Seguir redirect JS si lo hay
            java.util.regex.Matcher rm = java.util.regex.Pattern.compile(
                "window\\.location\\.href\\s*=\\s*['\"]([^'\"]+)['\"]").matcher(html);
            if (rm.find()) {
                String redir = rm.group(1);
                if (!redir.startsWith("http")) {
                    redir = new java.net.URL(new java.net.URL(embedUrl), redir).toString();
                }
                html = httpGetText(redir, redir);
                if (html == null) return null;
                embedUrl = redir;
            }

            String passMd5 = null;
            java.util.regex.Matcher pm = java.util.regex.Pattern.compile(
                "\\$\\.get\\(['\"]([^'\"]*pass_md5[^'\"]*)['\"]").matcher(html);
            if (pm.find()) passMd5 = pm.group(1);
            if (passMd5 == null) {
                pm = java.util.regex.Pattern.compile(
                    "(https?://[^'\"]*pass_md5[^'\"]+)").matcher(html);
                if (pm.find()) passMd5 = pm.group(1);
            }
            if (passMd5 == null) return null;
            if (!passMd5.startsWith("http")) {
                passMd5 = new java.net.URL(new java.net.URL(embedUrl), passMd5).toString();
            }

            java.util.regex.Matcher tm = java.util.regex.Pattern.compile(
                "token=([a-zA-Z0-9]+)").matcher(html);
            if (!tm.find()) return null;
            String token = tm.group(1);

            String base = httpGetText(passMd5, embedUrl);
            if (base == null || base.trim().isEmpty()) return null;

            String chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
            StringBuilder rnd = new StringBuilder();
            java.security.SecureRandom sr = new java.security.SecureRandom();
            for (int i = 0; i < 10; i++) rnd.append(chars.charAt(sr.nextInt(chars.length())));

            return base.trim() + rnd + "?token=" + token + "&expiry=" + (System.currentTimeMillis() / 1000);
        } catch (Exception e) {
            Log.e(TAG, "Doodstream native resolve error: " + e.getMessage());
        }
        return null;
    }

    // GET sencillo que devuelve el cuerpo como texto (para resolvers de embeds).
    private String httpGetText(String urlStr, String referer) {
        // SSRF ciego: URLs derivadas de páginas de embed no deben pegar a
        // LAN/metadata (169.254.169.254, routers…) aunque la respuesta no
        // salga al atacante — mismo filtro que el relay (3985).
        if (isLanUrl(urlStr) || isLoopbackUrl(urlStr)) return null;
        java.net.HttpURLConnection conn = null;
        try {
            String cur = urlStr;
            // Redirects manuales por hop: con followRedirects ciego un
            // Location a 127.0.0.1/metadata se seguía sin revalidar — el
            // mismo SSRF que el filtro de entrada pretendía cerrar.
            for (int hops = 0; ; hops++) {
                if (isLanUrl(cur) || isLoopbackUrl(cur)) {
                    if (conn != null) conn.disconnect();
                    return null;
                }
                conn = (java.net.HttpURLConnection) new java.net.URL(cur).openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
                if (referer != null) conn.setRequestProperty("Referer", referer);
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || hops >= 5) return null;
                    try {
                        cur = new java.net.URL(new java.net.URL(cur), loc).toString();
                    } catch (Exception bad) { return null; }
                    if (!cur.startsWith("http://") && !cur.startsWith("https://")) return null;
                    continue;
                }
                if (code != 200) return null;
                break;
            }
            java.io.InputStream is = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            // Cap 2MB: estas páginas son HTML de resolución, nada legítimo
            // supera eso — sin tope un servidor hostil agota la memoria.
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 2 * 1024 * 1024) { is.close(); return null; }
            }
            is.close();
            return bos.toString("UTF-8");
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String resolveWaawNative(String embedUrl) {
        Log.d(TAG, "resolveWaawNative start: " + hostOf(embedUrl));
        java.util.Map<String, java.util.List<String>> cookieMap = new java.util.HashMap<>();
        try {
            // Replace waaw.to with waaw.tv (waaw.to resolves to 127.0.0.1)
            String fetchUrl = embedUrl.replaceAll("(?i)waaw\\.to", "waaw.tv");
            if (!fetchUrl.equals(embedUrl)) {
                Log.d(TAG, "Waaw: rewrote waaw.to -> waaw.tv: " + hostOf(fetchUrl));
            }

            java.net.HttpURLConnection conn = null;
            int code;
            int redirectCount = 0;

            do {
                // Filtro por hop: un redirect a LAN/metadata no se sigue.
                if (isLanUrl(fetchUrl) || isLoopbackUrl(fetchUrl)) return null;
                java.net.URL url = new java.net.URL(fetchUrl);
                conn = (java.net.HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8");
                conn.setRequestProperty("Accept-Language", "en-US,en;q=0.5");
                // Send collected cookies for this domain
                String host = url.getHost().toLowerCase();
                String cookies = getCookiesForHost(cookieMap, host);
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                    Log.d(TAG, "Waaw sending cookies for " + host + " (" + (cookies != null ? cookies.length() : 0) + " chars)");
                }

                code = conn.getResponseCode();
                Log.d(TAG, "Waaw HTTP " + code + " for " + hostOf(fetchUrl));

                // Collect Set-Cookie headers
                java.util.Map<String, java.util.List<String>> headerFields = conn.getHeaderFields();
                if (headerFields != null && headerFields.containsKey("Set-Cookie")) {
                    for (String cookie : headerFields.get("Set-Cookie")) {
                        parseSetCookie(cookie, cookieMap);
                    }
                }

                if (code >= 300 && code < 400) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.isEmpty()) return null;
                    if (!location.startsWith("http")) {
                        location = new java.net.URL(url, location).toString();
                    }
                    // Replace waaw.to with waaw.tv in redirect
                    location = location.replaceAll("(?i)waaw\\.to", "waaw.tv");
                    Log.d(TAG, "Waaw following redirect: " + hostOf(location));
                    fetchUrl = location;
                    redirectCount++;
                } else {
                    break;
                }
            } while (code >= 300 && code < 400 && redirectCount < 5);

            if (code != 200) {
                if (conn != null) conn.disconnect();
                return null;
            }

            java.io.InputStream is = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 2 * 1024 * 1024) { is.close(); conn.disconnect(); return null; }
            }
            is.close();
            conn.disconnect();

            String html = new String(bos.toByteArray(), "UTF-8");
            Log.d(TAG, "Waaw HTML len=" + html.length());

            // Extract video URL
            String source = extractWaawSourceFromHtml(html);
            if (source != null && !isBaitUrl(source)) {
                Log.d(TAG, "Waaw source found: " + hostOf(source));
                return source;
            }

            return null;
        } catch (Exception e) {
            Log.e(TAG, "Waaw native resolve error: " + e.getMessage());
            return null;
        }
    }

    private void parseSetCookie(String setCookie, java.util.Map<String, java.util.List<String>> cookieMap) {
        if (setCookie == null || setCookie.isEmpty()) return;
        // Extract name=value; ignore attributes
        int semi = setCookie.indexOf(';');
        String nv = semi > 0 ? setCookie.substring(0, semi).trim() : setCookie.trim();
        if (!nv.contains("=")) return;
        int eq = nv.indexOf('=');
        String name = nv.substring(0, eq).trim();
        String value = nv.substring(eq + 1).trim();
        // Extract domain from attributes
        String domain = "";
        java.util.regex.Matcher dm = java.util.regex.Pattern.compile("[Dd]omain\\s*=\\s*([^;]+)").matcher(setCookie);
        if (dm.find()) {
            domain = dm.group(1).trim();
        }
        // Store cookie for domain (default to .waaw.tv if empty)
        if (domain.isEmpty()) domain = ".waaw.tv";
        domain = domain.toLowerCase();
        java.util.List<String> list = cookieMap.computeIfAbsent(domain, k -> new java.util.ArrayList<>());
        list.add(name + "=" + value);
        Log.d(TAG, "Waaw cookie stored: " + name + " for " + domain);
    }

    private String getCookiesForHost(java.util.Map<String, java.util.List<String>> cookieMap, String host) {
        java.util.Set<String> names = new java.util.HashSet<>();
        java.util.List<String> result = new java.util.ArrayList<>();
        for (java.util.Map.Entry<String, java.util.List<String>> e : cookieMap.entrySet()) {
            String domain = e.getKey();
            boolean matches = domain.startsWith(".")
                ? host.endsWith(domain) || ("." + host).endsWith(domain)
                : host.equals(domain);
            if (matches) {
                for (String cookie : e.getValue()) {
                    String name = cookie.split("=", 2)[0];
                    if (!names.contains(name)) {
                        names.add(name);
                        result.add(cookie);
                    }
                }
            }
        }
        return result.isEmpty() ? null : String.join("; ", result);
    }

    private String extractWaawSourceFromHtml(String html) {
        // Method 1: video/source tags
        java.util.regex.Matcher videoM = java.util.regex.Pattern.compile(
            "<(?:video|source)[^>]+src=[\"']([^\"']+)[\"']").matcher(html);
        if (videoM.find() && videoM.group(1).matches(".*\\.(m3u8|mp4).*")) return videoM.group(1);

        // Method 2: sources array in JS
        java.util.regex.Matcher sourcesM = java.util.regex.Pattern.compile(
            "sources\\s*:\\s*\\[([^\\]]+)\\]").matcher(html);
        if (sourcesM.find()) {
            java.util.regex.Matcher urlM = java.util.regex.Pattern.compile(
                "[\"'](https?://[^\"']+)[\"']").matcher(sourcesM.group(1));
            while (urlM.find()) {
                if (urlM.group(1).matches(".*\\.(m3u8|mp4).*")) return urlM.group(1);
            }
        }

        // Method 3: "file": "..." pattern
        java.util.regex.Matcher fileM = java.util.regex.Pattern.compile(
            "[\"']file[\"']\\s*:\\s*[\"']([^\"']+)[\"']").matcher(html);
        if (fileM.find() && fileM.group(1).startsWith("http")) return fileM.group(1);

        // Method 4: direct MP4 URL
        java.util.regex.Matcher mp4M = java.util.regex.Pattern.compile(
            "(https?://[^\"'\\s<>]+\\.mp4[^\"'\\s<>]*)").matcher(html);
        if (mp4M.find()) return mp4M.group(1);

        // Method 5: direct M3U8 URL
        java.util.regex.Matcher m3u8M = java.util.regex.Pattern.compile(
            "(https?://[^\"'\\s<>]+\\.m3u8[^\"'\\s<>]*)").matcher(html);
        if (m3u8M.find()) return m3u8M.group(1);

        return null;
    }

    private boolean isBaitUrl(String url) {
        if (url == null) return false;
        String l = url.toLowerCase();
        return l.contains("test-videos") || l.contains("big_buck_bunny") || l.contains("buckbunny")
            || l.contains("sample-videos") || l.contains("example.com") || l.contains("testvideo");
    }

    private String lastVoeMirrorUrl = null; // last working mirror for WebView fallback

    // Hosts de embed definitivamente muertos (dominio parked/404 siempre).
    // No merece abrir el WebView: solo hay una landing de parking con ads.
    private boolean isDeadEmbedHost(String url) {
        String h = hostOf(url);
        if (h == null) return false;
        return hostIsOrSubdomainOf(h, "voe.sx")
            || hostIsOrSubdomainOf(h, "voe-unblock.net")
            || hostIsOrSubdomainOf(h, "waaw.to")
            || h.matches("(?i)ww\\d+\\..+");
    }

    // Página parked (dominio expirado: Bodis/Sedo/parkingcrew, host wwN.) o
    // "file deleted" del hoster — no es un player, no hay nada que mostrar.
    private boolean isDeadEmbedPage(String html, String finalUrl) {
        if (finalUrl != null && finalUrl.matches("(?i)https?://ww\\d+\\..*")) return true;
        if (html == null) return false;
        return html.contains("gdprAppliesGlobally") || html.contains("cmp_id")
            || html.contains("sedoparking") || html.contains("parkingcrew")
            || html.contains("bodisparking") || html.contains("cashparking")
            || html.contains("hugedomains") || html.contains("afternic")
            || html.contains("File is no longer available")
            || html.contains("expired or has been deleted");
    }

    private String resolveVoeNative(String embedUrl) {
        Log.d(TAG, "resolveVoeNative start: " + hostOf(embedUrl));
        lastVoeMirrorUrl = null;
        // If the URL is voe.sx (dead), try mirrors with the same video ID
        if (embedUrl.contains("voe.sx")) {
            String vid = extractVoeVideoId(embedUrl);
            if (vid != null) {
                String[] mirrors = {
                    "https://morencius.com/embed/" + vid,
                    "https://eugenemakedraw.com/embed/" + vid,
                    "https://jilliandescribecompany.com/embed/" + vid,
                    "https://chrisalthough.com/embed/" + vid,
                };
                for (String mirror : mirrors) {
                    String result = resolveVoeUrl(mirror);
                    if (result != null) return result;
                }
            }
        }
        if (lastVoeMirrorUrl == null) lastVoeMirrorUrl = embedUrl;
        return resolveVoeUrl(embedUrl);
    }

    private String extractVoeVideoId(String url) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("/(?:e|embed)/([^/?]+)").matcher(url);
        return m.find() ? m.group(1) : null;
    }

    private String resolveVoeUrl(String embedUrl) {
        return resolveVoeUrl(embedUrl, 0, new java.util.HashSet<String>());
    }

    private String resolveVoeUrl(String embedUrl, int depth, java.util.Set<String> visited) {
        // Redirects/iframes circulares: sin tope esto recursa hasta
        // StackOverflowError (un Error — el catch(Exception) no lo captura y la
        // PluginCall quedaba colgada para siempre).
        if (depth >= 4 || embedUrl == null || !visited.add(embedUrl)) return null;
        if (isLanUrl(embedUrl) || isLoopbackUrl(embedUrl)) return null;
        try {
            // Redirects manuales por hop (mismo patrón que httpGetText):
            // con followRedirects ciego un Location a LAN/metadata se
            // seguía sin revalidar — SSRF residual desde contenido remoto.
            String cur = embedUrl;
            java.net.HttpURLConnection conn = null;
            for (int hops = 0; ; hops++) {
                if (isLanUrl(cur) || isLoopbackUrl(cur)) {
                    if (conn != null) conn.disconnect();
                    return null;
                }
                conn = (java.net.HttpURLConnection) new java.net.URL(cur).openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8");
                conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
                conn.setRequestProperty("Sec-Fetch-Dest", "document");
                conn.setRequestProperty("Sec-Fetch-Mode", "navigate");
                conn.setRequestProperty("Sec-Fetch-Site", "none");
                conn.setRequestProperty("Upgrade-Insecure-Requests", "1");

                int code = conn.getResponseCode();
                Log.d(TAG, "Voe native HTTP " + code + " for " + hostOf(cur));
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || hops >= 5) return null;
                    try {
                        cur = new java.net.URL(new java.net.URL(cur), loc).toString();
                    } catch (Exception bad) { return null; }
                    if (!cur.startsWith("http://") && !cur.startsWith("https://")) return null;
                    continue;
                }
                if (code != 200) {
                    conn.disconnect();
                    return null;
                }
                break;
            }

            java.io.InputStream is = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 2 * 1024 * 1024) { is.close(); conn.disconnect(); return null; }
            }
            is.close();
            conn.disconnect();

            String html = new String(bos.toByteArray(), "UTF-8");
            String finalUrl = cur;
            Log.d(TAG, "Voe native HTML len=" + html.length() + " finalUrl=" + hostOf(finalUrl));

            // Gate ALTCHA (proof-of-work PBKDF2): soluble sin JS ni click —
            // challenge JSON → PoW → POST altcha → página real del player.
            // Sin esto el mirror caía al WebView visible (con sus ads).
            if (html.contains("altcha")) {
                String gated = solveAltchaGateNative(finalUrl, html);
                if (gated != null) html = gated;
            }

            // Dominio parked / video muerto: no es un player — no vale ni como
            // último espejo para el WebView (enseñaba la página de parking
            // llena de ads porno cuando el vídeo ya no existe).
            if (isDeadEmbedPage(html, finalUrl)) {
                Log.d(TAG, "Voe native: parked/dead page, no vale como fallback: " + hostOf(finalUrl));
                return null;
            }
            // Remember this URL responded — it's the best WebView fallback candidate
            lastVoeMirrorUrl = embedUrl;

            // Follow JS redirects (voe-dl approach)
            java.util.regex.Pattern[] redirectPatterns = {
                java.util.regex.Pattern.compile("window\\.location\\.href\\s*=\\s*['\"]([^'\"]+)['\"]"),
                java.util.regex.Pattern.compile("window\\.location\\s*=\\s*['\"]([^'\"]+)['\"]"),
                java.util.regex.Pattern.compile("location\\.href\\s*=\\s*['\"]([^'\"]+)['\"]"),
                java.util.regex.Pattern.compile("window\\.location\\.replace\\(['\"]([^'\"]+)['\"]\\)"),
            };
            for (java.util.regex.Pattern p : redirectPatterns) {
                java.util.regex.Matcher m = p.matcher(html);
                if (m.find()) {
                    String redirect = m.group(1);
                    if (!redirect.startsWith("http")) {
                        java.net.URL baseUrl = new java.net.URL(finalUrl);
                        redirect = new java.net.URL(baseUrl, redirect).toString();
                    }
                    if (!redirect.equals(embedUrl) && !redirect.equals(finalUrl)) {
                        Log.d(TAG, "Voe native following redirect: " + hostOf(redirect));
                        return resolveVoeUrl(redirect, depth + 1, visited);
                    }
                }
            }

            // Extract source using voe-dl methods
            String source = extractVoeSourceFromHtmlNative(html, finalUrl);
            if (source != null && !isBaitUrl(source)) {
                Log.d(TAG, "Voe native source found: " + hostOf(source));
                return source;
            }
            if (source != null) {
                Log.d(TAG, "Voe native source was bait, skipping: " + hostOf(source));
            }

            // Follow iframe (voe-dl iframe_fallback)
            java.util.regex.Matcher ifrM = java.util.regex.Pattern.compile("<iframe[^>]+src=[\"']([^\"']+)[\"']").matcher(html);
            if (ifrM.find()) {
                String ifrSrc = ifrM.group(1);
                if (!ifrSrc.startsWith("http")) {
                    java.net.URL baseUrl = new java.net.URL(finalUrl);
                    ifrSrc = new java.net.URL(baseUrl, ifrSrc).toString();
                }
                Log.d(TAG, "Voe native following iframe: " + hostOf(ifrSrc));
                return resolveVoeUrl(ifrSrc, depth + 1, visited);
            }

            return null;
        } catch (Throwable e) {
            Log.e(TAG, "Voe native resolve error: " + e.getMessage());
            return null;
        }
    }

    // Gate ALTCHA de los mirrors voe (mismo algoritmo que solveAltchaGate
    // del resolver JS): fetch del challenge JSON → PoW PBKDF2 (nonce +
    // counter uint32be, keyLength*8 bits, prefijo keyPrefix) → POST
    // _token+altcha(base64 payload) a la misma URL → HTML del player.
    private String solveAltchaGateNative(String pageUrl, String gateHtml) {
        try {
            java.util.regex.Matcher chalM = java.util.regex.Pattern
                .compile("challenge=\"([^\"]+)\"").matcher(gateHtml);
            java.util.regex.Matcher tokM = java.util.regex.Pattern
                .compile("name=\"_token\"[^>]*value=\"([^\"]+)\"").matcher(gateHtml);
            if (!chalM.find() || !tokM.find()) return null;
            String chalUrl = new java.net.URL(new java.net.URL(pageUrl), chalM.group(1)).toString();
            String token = tokM.group(1);

            String chalJson = httpGetText(chalUrl, pageUrl);
            if (chalJson == null) return null;
            JSONObject chal = new JSONObject(chalJson);
            JSONObject p = chal.optJSONObject("parameters");
            String signature = chal.optString("signature", null);
            if (p == null || signature == null) return null;
            String nonceHex = p.optString("nonce", "");
            String saltHex = p.optString("salt", "");
            String keyPrefix = p.optString("keyPrefix", "");
            if (nonceHex.length() > 256 || saltHex.length() > 256 || keyPrefix.length() > 64) return null;
            int cost = Math.min(Math.max(p.optInt("cost", 10000), 1), 100000);
            int keyLen = Math.min(Math.max(p.optInt("keyLength", 32), 8), 64);
            byte[] nonce = hexToBytes(nonceHex), salt = hexToBytes(saltHex);
            byte[] prefix = keyPrefix.length() % 2 == 0 ? hexToBytes(keyPrefix) : null;
            String hashName = p.optString("algorithm", "PBKDF2/SHA-256")
                .replace("PBKDF2/", "").replace("-", "");

            javax.crypto.SecretKeyFactory skf =
                javax.crypto.SecretKeyFactory.getInstance("PBKDF2WithHmac" + hashName);
            String derivedHex = null;
            long t0 = System.currentTimeMillis();
            int counter = 0;
            for (; counter < 500000; counter++) {
                if (System.currentTimeMillis() - t0 > 30000) return null;
                byte[] pw = new byte[nonce.length + 4];
                System.arraycopy(nonce, 0, pw, 0, nonce.length);
                pw[nonce.length]     = (byte) (counter >>> 24);
                pw[nonce.length + 1] = (byte) (counter >>> 16);
                pw[nonce.length + 2] = (byte) (counter >>> 8);
                pw[nonce.length + 3] = (byte) counter;
                javax.crypto.spec.PBEKeySpec spec =
                    new javax.crypto.spec.PBEKeySpec(new String(pw, java.nio.charset.StandardCharsets.ISO_8859_1).toCharArray(), salt, cost, keyLen * 8);
                byte[] dk = skf.generateSecret(spec).getEncoded();
                boolean ok = true;
                if (prefix != null) {
                    for (int i = 0; i < prefix.length && i < dk.length; i++) {
                        if (dk[i] != prefix[i]) { ok = false; break; }
                    }
                    if (prefix.length > dk.length) ok = false;
                } else {
                    String hex = bytesToHex(dk);
                    ok = hex.startsWith(keyPrefix);
                }
                if (ok) { derivedHex = bytesToHex(dk); break; }
            }
            if (derivedHex == null) return null;
            Log.d(TAG, "Voe ALTCHA solved (counter=" + counter + ", " + (System.currentTimeMillis() - t0) + "ms)");

            JSONObject sol = new JSONObject()
                .put("challenge", new JSONObject()
                    .put("parameters", p)
                    .put("signature", signature))
                .put("solution", new JSONObject()
                    .put("counter", counter)
                    .put("derivedKey", derivedHex)
                    .put("time", System.currentTimeMillis() - t0));
            String payload = android.util.Base64.encodeToString(
                sol.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8),
                android.util.Base64.NO_WRAP);
            String body = "_token=" + java.net.URLEncoder.encode(token, "UTF-8")
                + "&access=0&altcha=" + java.net.URLEncoder.encode(payload, "UTF-8");
            String real = httpPostText(pageUrl, body, pageUrl);
            if (real != null && !real.contains("altcha-widget")) return real;
        } catch (Throwable e) {
            Log.e(TAG, "Voe ALTCHA solve error: " + e.getMessage());
        }
        return null;
    }

    private String httpPostText(String urlStr, String body, String referer) throws Exception {
        if (isLanUrl(urlStr) || isLoopbackUrl(urlStr)) return null;
        // Redirects manuales por hop: 307/308 reenvían el body — sin
        // revalidación un Location a LAN/metadata recibía el POST entero.
        String cur = urlStr;
        String method = "POST";
        java.net.HttpURLConnection c = null;
        for (int hops = 0; ; hops++) {
            if (isLanUrl(cur) || isLoopbackUrl(cur)) {
                if (c != null) c.disconnect();
                return null;
            }
            c = (java.net.HttpURLConnection) new java.net.URL(cur).openConnection();
            c.setRequestMethod(method);
            c.setDoOutput("POST".equals(method));
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(12000);
            c.setReadTimeout(12000);
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            if (referer != null) c.setRequestProperty("Referer", referer);
            if ("POST".equals(method)) {
                byte[] b = body.getBytes("UTF-8");
                c.getOutputStream().write(b);
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                c = null;
                if (loc == null || hops >= 5) return null;
                try {
                    cur = new java.net.URL(new java.net.URL(cur), loc).toString();
                } catch (Exception bad) { return null; }
                if (!cur.startsWith("http://") && !cur.startsWith("https://")) return null;
                // 301/302/303 → GET; 307/308 reenvían el body (como un navegador)
                method = (code == 307 || code == 308) ? "POST" : "GET";
                continue;
            }
            if (code != 200) { c.disconnect(); return null; }
            break;
        }
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        java.io.InputStream is = c.getInputStream();
        while ((n = is.read(buf)) > 0) { bos.write(buf, 0, n); if (bos.size() > 2 * 1024 * 1024) break; }
        is.close(); c.disconnect();
        return bos.toString("UTF-8");
    }

    private static byte[] hexToBytes(String hex) {
        int len = hex.length() / 2;
        byte[] b = new byte[len];
        for (int i = 0; i < len; i++) b[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return b;
    }

    private static String bytesToHex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
        return sb.toString();
    }

    private String extractVoeSourceFromHtmlNative(String html, String baseUrl) {
        // Detect ALTCHA challenge page — can't extract source without JS execution
        if (html.contains("altcha-widget") || html.contains("altcha")
            || html.contains("Confirm you") || html.contains("human to start")) {
            Log.d(TAG, "Voe native: ALTCHA challenge page detected, skipping extraction");
            return null;
        }
        // Detect 503/error pages
        if (html.contains("503 Service Temporarily") || html.contains("502 Bad Gateway")
            || html.contains("504 Gateway Time-out")) {
            Log.d(TAG, "Voe native: error page detected, skipping extraction");
            return null;
        }
        // Method 1: JSON script with obfuscated content (voe-dl method8)
        java.util.regex.Matcher jsonM = java.util.regex.Pattern.compile(
            "<script[^>]*type=[\"']application/json[\"'][^>]*>([\\s\\S]*?)</script>").matcher(html);
        while (jsonM.find()) {
            String raw = jsonM.group(1).trim();
            if (raw.startsWith("[\"")) {
                // Try to decode using voe decode algorithm
                try {
                    String inner = raw.substring(2, raw.length() - 2);
                    String decoded = voeDecodeNative(inner);
                    if (decoded != null) {
                        java.util.regex.Matcher srcM = java.util.regex.Pattern.compile(
                            "\"source\"\\s*:\\s*\"([^\"]+)\"").matcher(decoded);
                        if (srcM.find()) return srcM.group(1);
                        java.util.regex.Matcher hlsM = java.util.regex.Pattern.compile(
                            "\"hls\"\\s*:\\s*\"([^\"]+)\"").matcher(decoded);
                        if (hlsM.find()) return hlsM.group(1);
                        java.util.regex.Matcher fileM = java.util.regex.Pattern.compile(
                            "\"file\"\\s*:\\s*\"([^\"]+)\"").matcher(decoded);
                        if (fileM.find()) return fileM.group(1);
                    }
                } catch (Exception ignored) {}
            }
        }

        // Method 2: var a168c (voe-dl method6)
        java.util.regex.Matcher a168cM = java.util.regex.Pattern.compile("var\\s+a168c\\s*=\\s*['\"]([^'\"]+)['\"]").matcher(html);
        if (a168cM.find()) {
            try {
                String decoded = voeDecodeNative(a168cM.group(1));
                if (decoded != null) {
                    java.util.regex.Matcher srcM = java.util.regex.Pattern.compile(
                        "\"source\"\\s*:\\s*\"([^\"]+)\"").matcher(decoded);
                    if (srcM.find()) return srcM.group(1);
                }
            } catch (Exception ignored) {}
        }

        // Method 3: HLS field
        java.util.regex.Matcher hlsM = java.util.regex.Pattern.compile(
            "hls[^a-zA-Z]*['\"]([^'\"]+\\.m3u8[^'\"]*)['\"]").matcher(html);
        if (hlsM.find()) return hlsM.group(1);

        // Method 4: mp4/hls direct patterns
        java.util.regex.Matcher mp4M = java.util.regex.Pattern.compile(
            "(?:mp4|hls)['\"]?\\s*:\\s*['\"]([^'\"]+)").matcher(html);
        if (mp4M.find() && mp4M.group(1).startsWith("http")) return mp4M.group(1);

        // Method 5: packed JS (eval(p,a,c,k,e,d)) — VOE/vidhide mirrors ship
        // sources inside packed JS instead of plain HTML.
        java.util.List<String> unpacked = unpackPackedScripts(html);
        for (String js : unpacked) {
            java.util.regex.Matcher hlsJs = java.util.regex.Pattern.compile(
                "https?://[^\\s\"'\\\\]+?\\.m3u8[^\\s\"'\\\\]*").matcher(js);
            if (hlsJs.find()) return hlsJs.group();
            java.util.regex.Matcher mp4Js = java.util.regex.Pattern.compile(
                "https?://[^\\s\"'\\\\]+?\\.mp4[^\\s\"'\\\\]*").matcher(js);
            if (mp4Js.find()) return mp4Js.group();
            java.util.regex.Matcher txtJs = java.util.regex.Pattern.compile(
                "https?://[^\\s\"'\\\\]+?master\\.txt[^\\s\"'\\\\]*").matcher(js);
            if (txtJs.find()) return txtJs.group();
        }

        // Method 6: any m3u8 URL
        java.util.regex.Matcher m3u8M = java.util.regex.Pattern.compile(
            "(https?://[^'\"\\s]+\\.m3u8[^'\"\\s]*)").matcher(html);
        if (m3u8M.find()) return m3u8M.group(1);

        // Method 7: any mp4 URL
        java.util.regex.Matcher mp4UrlM = java.util.regex.Pattern.compile(
            "(https?://[^'\"\\s]+\\.mp4[^'\"\\s]*)").matcher(html);
        if (mp4UrlM.find()) return mp4UrlM.group(1);

        // Method 8: video/source tags
        java.util.regex.Matcher videoSrcM = java.util.regex.Pattern.compile(
            "<(?:video|source)[^>]+src=[\"']([^\"']+)[\"']").matcher(html);
        if (videoSrcM.find() && videoSrcM.group(1).matches(".*\\.(m3u8|mp4).*")) return videoSrcM.group(1);

        return null;
    }

    // Unpack Dean Edwards p.a.c.k.e.r eval blocks (base-36).
    // VOE/vidhide mirrors embed video sources inside eval-packed JS.
    private java.util.List<String> unpackPackedScripts(String html) {
        java.util.List<String> results = new java.util.ArrayList<>();
        if (html == null) return results;
        java.util.regex.Pattern blockRe = java.util.regex.Pattern.compile(
            "eval\\(function\\(p,a,c,k,e,d\\)");
        java.util.regex.Matcher blockM = blockRe.matcher(html);
        while (blockM.find()) {
            int start = blockM.start();
            int end = html.indexOf("</script>", start);
            String block = end > start ? html.substring(start, end) : html.substring(start);
            java.util.regex.Matcher args = java.util.regex.Pattern.compile(
                "\\}\\('([\\s\\S]*)',\\s*(\\d+),\\s*(\\d+),\\s*'([\\s\\S]*?)'\\.split\\('\\|'\\)")
                .matcher(block);
            if (!args.find()) continue;
            String payload = args.group(1);
            int radix = Integer.parseInt(args.group(2));
            int count = Integer.parseInt(args.group(3));
            String[] keys = args.group(4).split("\\|");
            if (radix != 36 || count != keys.length) continue;
            // Build word→replacement map (base-36 index → key)
            String chars = "0123456789abcdefghijklmnopqrstuvwxyz";
            java.util.Map<String, String> dict = new java.util.HashMap<>();
            for (int i = count - 1; i >= 0; i--) {
                if (keys[i].isEmpty()) continue;
                int n2 = i;
                StringBuilder sb = new StringBuilder();
                do { sb.insert(0, chars.charAt(n2 % 36)); n2 /= 36; } while (n2 > 0);
                dict.put(sb.toString(), keys[i]);
            }
            StringBuilder unpacked = new StringBuilder();
            java.util.regex.Matcher wordM = java.util.regex.Pattern.compile("\\b\\w+\\b").matcher(payload);
            while (wordM.find()) {
                String w = wordM.group();
                wordM.appendReplacement(unpacked,
                    java.util.regex.Matcher.quoteReplacement(dict.getOrDefault(w, w)));
            }
            wordM.appendTail(unpacked);
            results.add(unpacked.toString());
        }
        return results;
    }

    private String voeDecodeNative(String encoded) {
        try {
            // ROT13
            StringBuilder rot13 = new StringBuilder();
            for (char c : encoded.toCharArray()) {
                if (c >= 'A' && c <= 'Z') rot13.append((char) ((c - 'A' + 13) % 26 + 'A'));
                else if (c >= 'a' && c <= 'z') rot13.append((char) ((c - 'a' + 13) % 26 + 'a'));
                else rot13.append(c);
            }
            String s1 = rot13.toString();

            // Remove junk patterns
            for (String pat : new String[]{"@$", "^^", "~@", "%?", "*~", "!!", "#&"}) {
                s1 = s1.replace(pat, "");
            }

            // Base64 decode (standard, not URL-safe)
            String s2 = s1;
            while (s2.length() % 4 != 0) s2 += "=";
            byte[] s3 = android.util.Base64.decode(s2, android.util.Base64.DEFAULT);
            String s3Str = new String(s3, "UTF-8");

            // Shift back by 3
            StringBuilder s4 = new StringBuilder();
            for (char c : s3Str.toCharArray()) s4.append((char) (c - 3));
            String s4Str = s4.toString();

            // Reverse
            String s5 = new StringBuilder(s4Str).reverse().toString();

            // Base64 decode again
            while (s5.length() % 4 != 0) s5 += "=";
            byte[] s6 = android.util.Base64.decode(s5, android.util.Base64.DEFAULT);
            return new String(s6, "UTF-8");
        } catch (Exception e) {
            return null;
        }
    }

    private void showEmbedWebView(PluginCall call, String url, String embedTitle, String embedRefererArg, boolean playbackMode, long waitUntilMs, boolean noPromote) {
        Log.d(TAG, "showEmbedWebView host=" + hostOf(url) + " playback=" + playbackMode);
        Context context = getContext();
        final boolean[] resolved = {false};
        // En modo playback el vídeo se reproduce DENTRO del WebView (el CDN
        // solo sirve a documentos del propio proveedor) — no se extrae URL.
        final boolean[] mediaStarted = {false};
        // En modo playback la página del proveedor nunca se muestra al
        // usuario: o el vídeo arranca (media) o el embed cierra por timeout.
        // Única excepción: un captcha/challenge que requiera interacción.
        final boolean[] challengeRevealed = {false};
        // Página de cuenta atrás pre-emisión (FCTV): el contador SÍ es
        // contenido legítimo — se revela y el embed espera al vídeo hasta
        // waitUntilMs en vez de cerrar por timeout.
        final boolean[] countdownSeen = {false};
        // Detector combinado: captcha → 'captcha'; cuenta atrás → 'countdown'.
        final String detectJs =
            "(function(){var c=document.querySelector('iframe[src*=captcha],"
            + "iframe[src*=turnstile],iframe[src*=recaptcha],iframe[src*=hcaptcha],"
            + "iframe[src*=altcha],.g-recaptcha,.h-captcha,.cf-turnstile,"
            + "#challenge-stage,altcha-widget,[class*=captcha],[id*=captcha],"
            + "[class*=challenge],[id*=challenge]');if(c)return 'captcha';"
            + "var cd=document.querySelector('[class*=countdown],[id*=countdown],"
            + "[class*=timer],[id*=timer],[class*=clock],[id*=clock],[class*=cuenta],"
            + "[id*=cuenta],[class*=t-minus],[id*=t-minus],[data-countdown],[data-timer]');"
            + "if(cd)return 'countdown';"
            // La cuenta atrás puede vivir en un iframe same-origin (el player
            // embebido) — los cross-origin lanzan y se ignoran.
            + "var fr=document.querySelectorAll('iframe');"
            + "for(var fi=0;fi<fr.length;fi++){try{var fd=fr[fi].contentDocument;"
            + "if(fd&&fd.querySelector&&fd.querySelector('[class*=countdown],[id*=countdown],"
            + "[class*=timer],[id*=timer],[class*=clock],[id*=clock],[data-countdown],[data-timer]'))"
            + "return 'countdown';}catch(e){}}"
            + "var b=document.body?document.body.innerText||'':'';"
            + "var els=document.querySelectorAll('div,span,p,time');"
            + "var timer=false;"
            + "for(var i=0;i<els.length;i++){var tx=els[i].innerText||'';"
            + "if(/^\\s*\\d{1,3}:\\d{2}(:\\d{2})?\\s*$/.test(tx)){timer=true;break;}}"
            + "if(timer&&/empieza|comienza|comenzar|starts|begin|directo|live|qued|pronto|soon|previo|previa/i.test(b))return 'countdown';"
            + "return 'none';})()";
        final boolean[] pageLoaded = {false};
        // ID del embed (último segmento del path) — los proveedores rotan de
        // dominio pero conservan el ID (powvideo→powwideo, voe.sx→johnfullwonder).
        // Sirve para permitir la navegación top al mirror en vez de bloquearla.
        String embedId = "";
        try {
            String path = android.net.Uri.parse(url).getLastPathSegment();
            if (path != null) embedId = path.replaceFirst("\\.html?$", "");
        } catch (Exception ignored) {}
        final String embedIdF = embedId;

        // Clean up any previous embed WebView
        cleanupResolver();
        if (embedDialog != null) {
            try { embedDialog.dismiss(); } catch (Exception ignored) {}
            embedDialog = null;
        }

        // Create a dialog that shows only the captcha area (not full screen)
        embedDialog = new Dialog(context, android.R.style.Theme_Black_NoTitleBar_Fullscreen) {
            @Override
            public boolean dispatchKeyEvent(KeyEvent e) {
                // D-pad → cursor virtual: sin esto el WebView no es usable
                // en Android TV (no hay ratón ni puntero táctil).
                if (embedCursor != null && resolverWebView != null) {
                    int kc = e.getKeyCode();
                    int dx = 0, dy = 0;
                    if (kc == KeyEvent.KEYCODE_DPAD_LEFT) dx = -1;
                    else if (kc == KeyEvent.KEYCODE_DPAD_RIGHT) dx = 1;
                    else if (kc == KeyEvent.KEYCODE_DPAD_UP) dy = -1;
                    else if (kc == KeyEvent.KEYCODE_DPAD_DOWN) dy = 1;
                    if (dx != 0 || dy != 0) {
                        if (e.getAction() == KeyEvent.ACTION_DOWN) {
                            embedCursorMove(dx, dy, e.getRepeatCount());
                        }
                        return true;
                    }
                    if (kc == KeyEvent.KEYCODE_DPAD_CENTER
                        || kc == KeyEvent.KEYCODE_ENTER
                        || kc == KeyEvent.KEYCODE_NUMPAD_ENTER) {
                        if (e.getAction() == KeyEvent.ACTION_UP) embedCursorClick();
                        return true;
                    }
                }
                return super.dispatchKeyEvent(e);
            }

            @Override
            public boolean onKeyDown(int keyCode, KeyEvent event) {
                if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        notifyState("embed_closed", null);
                        call.resolve(new JSObject().put("status", "closed"));
                    }
                    cleanupResolver();
                    dismiss();
                    return true;
                }
                return super.onKeyDown(keyCode, event);
            }
        };
        embedDialog.setCancelable(true);
        embedDialog.setOnDismissListener(d -> {
            if (!resolved[0]) {
                resolved[0] = true;
                notifyState("embed_closed", null);
                call.resolve(new JSObject().put("status", "closed"));
                cleanupResolver();
            }
        });

        FrameLayout container = new FrameLayout(context);
        container.setBackgroundColor(0xFF000000);
        container.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // WebView is full-screen and VISIBLE so anti-bot JS (ALTCHA, Cloudflare)
        // sees a real visible viewport and runs its challenge automatically.
        // A black overlay on top hides the page from the user.
        resolverWebView = new WebView(context);
        FrameLayout.LayoutParams webParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        webParams.gravity = Gravity.CENTER;
        resolverWebView.setLayoutParams(webParams);
        resolverWebView.setVisibility(View.VISIBLE);

        WebSettings settings = resolverWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Contenido de terceros: sin acceso a archivos ni providers locales.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        // Use a desktop Chrome User-Agent to avoid anti-bot detection
        settings.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        // Enable cookies for anti-bot persistence
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        android.webkit.CookieManager.getInstance().setAcceptCookie(true);
        android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(resolverWebView, true);

        // Anti-leak: la página del embed corre JS de terceros que podría usar
        // WebRTC (STUN) para revelar la IP real, saltándose WARP. Mismo
        // blindaje que el WebView principal.
        com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(resolverWebView, true);
        applySandboxPatchDocumentStart(resolverWebView);

        // Descargas del WebView (Content-Disposition attachment o a[download]):
        // un .torrent no llega por shouldOverrideUrlLoading si el servidor lo
        // sirve como adjunto — el listener captura esa vía hacia el engine P2P.
        resolverWebView.setDownloadListener((dlUrl, userAgent, contentDisposition, mimetype, contentLength) -> {
            String cd = contentDisposition != null ? contentDisposition.toLowerCase(java.util.Locale.ROOT) : "";
            if (isTorrentUrl(dlUrl) || "application/x-bittorrent".equalsIgnoreCase(mimetype) || cd.contains(".torrent")) {
                if (!resolved[0]) resolveEmbedTorrent(dlUrl, resolved, call);
            }
        });

        // En móvil/tablet la página del embed sale diminuta (está hecha para
        // escritorio): pinch-zoom táctil y la zona del captcha se agranda por
        // CSS al revelar la página. En TV no aplica (se usa el cursor D-pad).
        boolean embedIsTv = false;
        try {
            android.app.UiModeManager um =
                (android.app.UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
            embedIsTv = um != null
                && um.getCurrentModeType() == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION;
        } catch (Exception ignored) {}
        final boolean isTvEmbed = embedIsTv;
        if (!isTvEmbed) {
            settings.setSupportZoom(true);
            settings.setBuiltInZoomControls(true);
            settings.setDisplayZoomControls(false);
        }

        // JS bridge - called from injected JavaScript when a video URL is found
        class VideoResolverInterface {
            private void resolveEmbedVideo(String videoUrl, String st) {
                resolved[0] = true;
                Log.d(TAG, "Embed resolved (JS bridge): " + hostOf(videoUrl));
                        // Extract cookies from the WebView for the video URL's domain
                        try {
                            embedCookies = android.webkit.CookieManager.getInstance().getCookie(videoUrl);
                            if (embedCookies != null && !embedCookies.isEmpty()) {
                                Log.d(TAG, "Embed cookies extracted (" + embedCookies.length() + " chars)");
                            }
                        } catch (Exception ignored) {}
                        JSObject notify = new JSObject();
                        notify.put("state", "embed_resolved");
                        notify.put("url", videoUrl);
                        notify.put("streamType", st);
                        notifyListeners("playbackState", notify);
                        JSObject result = new JSObject();
                        result.put("status", "resolved");
                        result.put("url", videoUrl);
                        result.put("streamType", st);
                        call.resolve(result);
                        mainHandler.post(() -> {
                            if (embedDialog != null) {
                                try { embedDialog.dismiss(); } catch (Exception ignored) {}
                                embedDialog = null;
                            }
                            String ref = embedReferer;
                            String cookies = embedCookies;
                            cleanupResolver();
                            JSObject headers = new JSObject();
                            headers.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                            if (ref != null && !ref.isEmpty()) {
                                String origin = ref;
                                try {
                                    java.net.URL u = new java.net.URL(ref);
                                    origin = u.getProtocol() + "://" + u.getHost();
                                } catch (Exception ignored) {}
                                headers.put("Referer", origin + "/");
                                headers.put("Origin", origin);
                            }
                            // Pass cookies from WebView to ExoPlayer
                            if (cookies != null && !cookies.isEmpty()) {
                                headers.put("Cookie", cookies);
                            }
                            currentBypassVpn = false;
                            boundToWarp = null;
                            openPlayer(videoUrl, st, false, null, headers, new JSObject(), embedTitle, "vod", null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
                        });
            }

            // Promoción playback→ExoPlayer: la señal apareció DESPUÉS de la
            // fase resolver (p.ej. FCTV "señal procesándose" hasta el pitido
            // inicial). Cuando la sonda captura el playlist del iframe, el
            // embed visible entrega el vídeo a ExoPlayer con los headers del
            // request original (Referer/Origin del iframe, no del documento).
            private void promoteEmbedToPlayer(String videoUrl, String st, java.util.Map<String, String> reqHeaders) {
                resolved[0] = true;
                Log.d(TAG, "Embed promoted to ExoPlayer: " + hostOf(videoUrl));
                try {
                    embedCookies = android.webkit.CookieManager.getInstance().getCookie(videoUrl);
                } catch (Exception ignored) {}
                JSObject notify = new JSObject();
                notify.put("state", "embed_resolved");
                notify.put("url", videoUrl);
                notify.put("streamType", st);
                notifyListeners("playbackState", notify);
                String ref = pickHeader(reqHeaders, "Referer");
                String ua = pickHeader(reqHeaders, "User-Agent");
                String origin = pickHeader(reqHeaders, "Origin");
                String cookies = embedCookies;
                mainHandler.post(() -> {
                    if (embedDialog != null) {
                        try { embedDialog.dismiss(); } catch (Exception ignored) {}
                        embedDialog = null;
                    }
                    cleanupResolver();
                    // CDN Smart Link (FCTV): el playlist tokenizado solo es
                    // reproducible por el relay — sus segmentos son punteros
                    // _ctump/_ctuph que el CDN rechaza en directo con 487.
                    if (needsCslRelay(videoUrl)) {
                        String embOrigin = originOf(url);
                        if (embOrigin != null) {
                            // relayKeepAlive dentro del onReady: activarlo antes
                            // haría que el stopEmbedRelay() inicial de
                            // startEmbedRelay se saltara la limpieza del relay
                            // anterior (fuga de socket+WebView).
                            startEmbedRelay(embOrigin, () -> {
                                String relayUrl = relayUrlFor(videoUrl);
                                if (relayUrl != null) {
                                    relayKeepAlive = true;
                                    try {
                                        currentBypassVpn = false;
                                        boundToWarp = null;
                                        openPlayer(relayUrl, "hls", false, null,
                                                new JSObject(), new JSObject(), embedTitle, "live",
                                                null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
                                        castUrl = videoUrl; // no el loopback
                                    } finally {
                                        relayKeepAlive = false;
                                    }
                                }
                            });
                            // Si el bind falló startEmbedRelay sale sin llamar
                            // onReady — no dejar al usuario en pantalla negra.
                            if (relayPort > 0) {
                                return;
                            }
                            Log.w(TAG, "relay bind failed — direct fallback");
                        }
                    }
                    JSObject headers = new JSObject();
                    headers.put("User-Agent", ua != null ? ua
                        : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
                    if (ref != null && ref.startsWith("http")) headers.put("Referer", ref);
                    if (origin != null && origin.startsWith("http")) headers.put("Origin", origin);
                    if (cookies != null && !cookies.isEmpty()) headers.put("Cookie", cookies);
                    currentBypassVpn = false;
                    boundToWarp = null;
                    openPlayer(videoUrl, st, false, null, headers, new JSObject(), embedTitle, "live", null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
                });
            }

            @android.webkit.JavascriptInterface
            public void onVideoFound(String videoUrl) {
                // Mismo filtro que onPlaylistFound: el bridge es visible para
                // todos los frames (ads incluidos) — una página hostil podía
                // reportar http://192.168.x.x/ o el sync-server loopback y
                // ExoPlayer fetcheaba servicios locales.
                if (videoUrl != null && !videoUrl.isEmpty() && !resolved[0] && isVideoUrl(videoUrl)
                        && !isLanUrl(videoUrl) && !isLoopbackUrl(videoUrl) && !isBaitUrl(videoUrl)) {
                    resolveEmbedVideo(videoUrl, getStreamType(videoUrl));
                }
            }

            // El sniffer de respuestas reporta URLs sin extensión que ya
            // sirvieron un playlist (#EXTM3U) — bypass de isVideoUrl, pero el
            // bridge es visible para todos los frames (ads incluidos): esquema
            // http(s) obligatorio y nada de LAN/loopback/bait.
            @android.webkit.JavascriptInterface
            public void onPlaylistFound(String videoUrl) {
                if (videoUrl == null || videoUrl.isEmpty() || resolved[0]) return;
                String l = videoUrl.toLowerCase(java.util.Locale.ROOT);
                if ((!l.startsWith("http://") && !l.startsWith("https://"))
                        || isLanUrl(videoUrl) || isLoopbackUrl(videoUrl) || isBaitUrl(videoUrl)) return;
                resolveEmbedVideo(videoUrl, "hls");
            }

            // Modo playback: el helper inyectado avisa cuando un <video> de
            // la página realmente reproduce (cubre MSE/blob cuyas peticiones
            // de segmentos no llevan extensión reconocible).
            @android.webkit.JavascriptInterface
            public void onPlaybackStarted() {
                markEmbedPlaying(mediaStarted);
            }
        }

        // Headers del request del playlist capturado por la sonda playback —
        // se reutilizan al promover el stream a ExoPlayer. ConcurrentHashMap:
        // pickHeader() itera entrySet() desde el hilo del bridge mientras
        // shouldInterceptRequest escribe — con synchronizedMap la iteración
        // no es atómica (ConcurrentModificationException).
        final java.util.Map<String, String> promoHeaders =
            new java.util.concurrent.ConcurrentHashMap<>();
        final VideoResolverInterface videoBridge = new VideoResolverInterface();
        resolverWebView.addJavascriptInterface(videoBridge, "AndroidVideoResolver");

        resolverWebView.setWebViewClient(new WebViewClient() {
            private boolean isAllowedTopUrl(String u) {
                if (u == null) return false;
                if (isVideoUrl(u)) return true;
                String host = null;
                try {
                    host = android.net.Uri.parse(u).getHost();
                } catch (Exception ignored) {}
                if (host == null) return false;
                String h = host.toLowerCase();
                // Popunders: navegación top a dominios de anuncios — nunca.
                // Va ANTES del bypass por ID: los trackers de ads suelen
                // llevar el ID del embed como parámetro y se colaban.
                if (isAdRequest(u)) {
                    Log.d(TAG, "Blocked top nav to ad host: " + host);
                    return false;
                }
                // Rotación de mirrors: el proveedor cambia de dominio pero
                // conserva el ID del embed (powvideo.org→powwideo.org). Sin
                // esto la redirección se bloqueaba y la página quedaba negra.
                // Exige ID ≥4 chars y host distinto del actual.
                if (!playbackMode && embedIdF.length() >= 4 && u.contains(embedIdF)) {
                    try {
                        String curH = resolverWebView.getUrl() != null
                            ? android.net.Uri.parse(resolverWebView.getUrl()).getHost() : null;
                        if (curH == null || !curH.equalsIgnoreCase(h)) return true;
                    } catch (Exception ignored) {}
                }
                // Challenges anti-bot interactivos — el usuario debe poder
                // verlos y resolverlos (captcha, Cloudflare Turnstile…).
                // Por etiqueta/dominio, no substring: "google.com.evil.com"
                // y "notchallenges.evil.com" no pasan.
                if (hostHasLabel(h, "cloudflare") || hostHasLabel(h, "datadome")
                    || hostHasLabel(h, "recaptcha") || hostHasLabel(h, "hcaptcha")
                    || hostHasLabel(h, "altcha")) return true;
                // Allow known Voe/protection domains
                if (hostIsOrSubdomainOf(h, "voe.sx")
                    || hostIsOrSubdomainOf(h, "johnfullwonder.com")
                    || hostHasLabel(h, "voe-unblock")
                    || hostHasLabel(h, "voeunblock")
                    || hostIsOrSubdomainOf(h, "morencius.com")
                    || hostHasLabel(h, "eugenemakedraw")
                    || hostIsOrSubdomainOf(h, "waaw.tv")
                    || hostIsOrSubdomainOf(h, "waaw.to")
                    || hostHasLabel(h, "wolfstream")
                    // Acortador del flujo de descarga de wolfmax4k: los usuarios
                    // gratuitos pasan por enlacito.com/s.php antes del .torrent.
                    || hostIsOrSubdomainOf(h, "enlacito.com")
                    || hostIsOrSubdomainOf(h, "google.com")
                    || hostIsOrSubdomainOf(h, "gstatic.com")
                    || hostIsOrSubdomainOf(h, "googleapis.com")) return true;
                // Allow same-domain as current embed page
                try {
                    String curHost = android.net.Uri.parse(resolverWebView.getUrl()).getHost();
                    if (curHost != null && curHost.toLowerCase().equals(h)) return true;
                } catch (Exception ignored) {}
                // Allow Voe mirror domains (long unusual domain names that Voe uses)
                // Mirrors de dominio largo: solo en modo resolver — en
                // playback los dominios de ads también son largos y aleatorios.
                if (!playbackMode && h.length() > 15 && !h.contains("facebook") && !h.contains("twitter")
                    && !h.contains("instagram") && !h.contains("ads")
                    && !h.contains("analytics") && !h.contains("tracker")) return true;
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                Log.d(TAG, "Embed page started: " + hostOf(url));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String u) {
                if (isTorrentUrl(u) && !resolved[0]) {
                    resolveEmbedTorrent(u, resolved, call);
                    return true;
                }
                if (!playbackMode && isVideoUrl(u) && !resolved[0]) {
                    new VideoResolverInterface().onVideoFound(u);
                    return true;
                }
                if (playbackMode) {
                    if (isPlaybackNavBlocked(u, view.getUrl())) {
                        Log.d(TAG, "Playback blocked nav (ad/popunder): " + hostOf(u));
                        return true;
                    }
                    return false;
                }
                if (!isAllowedTopUrl(u)) {
                    Log.d(TAG, "Blocked top navigation: " + hostOf(u));
                    return true;
                }
                return false;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String u = request.getUrl().toString();
                if (isTorrentUrl(u) && !resolved[0]) {
                    resolveEmbedTorrent(u, resolved, call);
                    return true;
                }
                if (!playbackMode && isVideoUrl(u) && !resolved[0]) {
                    new VideoResolverInterface().onVideoFound(u);
                    return true;
                }
                if (playbackMode) {
                    if (isPlaybackNavBlocked(u, view.getUrl())) {
                        Log.d(TAG, "Playback blocked nav (ad/popunder): " + hostOf(u));
                        return true;
                    }
                    return false;
                }
                if (!isAllowedTopUrl(u)) {
                    Log.d(TAG, "Blocked top navigation: " + hostOf(u));
                    return true;
                }
                return false;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String u) {
                // Bloqueo uBlock: anuncios/trackers fuera (respuesta vacía).
                if (isAdRequest(u)) return emptyAdResponse();
                // Service worker tiers : meme blocage que ci-dessus.
                if (isSwScript(u)) return emptyAdResponse();
                // La propia URL del embed nunca es media (p.ej. /e/<id>/001.mp4).
                if (u.equals(url)) return null;
                if (playbackMode) {
                    if (isMediaRequest(u)) markEmbedPlaying(mediaStarted);
                    return null;
                }
                checkVideoUrl(u, resolved, call, embedTitle);
                return null;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String u = request.getUrl().toString();
                // Bloqueo uBlock: anuncios/trackers fuera (respuesta vacía).
                if (isAdRequest(u)) return emptyAdResponse();
                // Service worker tiers (matchora /sw.js intercepte les
                // navigations et sert une page promotionnelle).
                if (isSwScript(u)) return emptyAdResponse();
                if (playbackMode) {
                    // Hosts con WAF anti-WebView se sirven por proxy nativo
                    // (mismo mecanismo que el resolver headless) — incluye el
                    // documento principal del embed.
                    if (isProxyEmbedHost(u)) {
                        WebResourceResponse p = proxyEmbedGet(u, embedRefererArg, request.getRequestHeaders());
                        if (p != null) return p;
                    }
                    // NO interceptar con serveInjectedDocument si el host es
                    // dembed.st o daddy: romper la respuesta de red de Chromium
                    // altera los headers CSP/CORS que Cloudflare Turnstile
                    // exige para validar el ticket. addDocumentStartJavaScript
                    // ya inyecta el sandbox patch y el autoplay en todos los
                    // frames de forma nativa sin tocar la conexión HTTP.
                    if (!request.isForMainFrame() && "GET".equalsIgnoreCase(request.getMethod())
                            && isPlayerishDocument(u) && !isMediaRequest(u) && !isChallengeHost(u)
                            && !u.contains("dembed.st") && !u.contains("daddy.php")) {
                        WebResourceResponse inj = serveInjectedDocument(u, request.getRequestHeaders());
                        if (inj != null) return inj;
                    }
                    // La petición de media la hace el propio player de la
                    // página — se deja pasar y marca que el vídeo arrancó.
                    // La URL del main frame no cuenta: streamtape usa
                    // /e/<id>/001.mp4 como página del embed y se marcaría
                    // playback con una página HTML.
                    if (!request.isForMainFrame() && isMediaRequest(u)) {
                        markEmbedPlaying(mediaStarted);
                        // Playlists/contenedores reconocibles también se
                        // promueven a ExoPlayer (mismo mecanismo que la
                        // sonda): una vez por URL — si ExoPlayer falla y el
                        // usuario reabre el embed, la misma URL no vuelve a
                        // promoverse (evita el bucle embed→player→embed).
                        if (!noPromote && isPromotableMedia(u) && !resolved[0] && playbackPromoted.add(u)) {
                            // Snapshot por request: dos media concurrentes
                            // (playlist + variant) pisaban promoHeaders antes
                            // de que el runnable del primero lo leyera → la
                            // promoción salía con el Referer/Origin del otro.
                            final java.util.Map<String, String> snap =
                                new java.util.concurrent.ConcurrentHashMap<>(promoHeaders);
                            java.util.Map<String, String> rh = request.getRequestHeaders();
                            if (rh != null) { snap.putAll(rh); promoHeaders.putAll(rh); }
                            String st0 = getStreamType(u);
                            mainHandler.post(() -> {
                                if (!resolved[0]) videoBridge.promoteEmbedToPlayer(u, st0, snap);
                            });
                            return emptyAdResponse();
                        }
                    }
                    // Sonda de playlist en playback: si la señal aún no
                    // existía durante la fase resolver (FCTV "señal en vivo
                    // procesándose"), el playlist llega tarde — cuando el
                    // iframe lo pida, promover a ExoPlayer con los headers
                    // del propio request (Referer del iframe incluido).
                    if (!noPromote && !request.isForMainFrame() && "GET".equalsIgnoreCase(request.getMethod())) {
                        // Mismo snapshot por request — la sonda es asíncrona
                        // y leer promoHeaders al resolver era la misma carrera.
                        final java.util.Map<String, String> probeSnap =
                            new java.util.concurrent.ConcurrentHashMap<>(promoHeaders);
                        java.util.Map<String, String> prh = request.getRequestHeaders();
                        if (prh != null) { probeSnap.putAll(prh); promoHeaders.putAll(prh); }
                        probePlaylist(u, prh, probeSnap, null,
                            (hit, st) -> mainHandler.post(() -> {
                                if (!resolved[0]) videoBridge.promoteEmbedToPlayer(hit, st, probeSnap);
                            }), resolved);
                    }
                    // Bloqueo ISP (LaLiga): el WebView sale en directo y los
                    // hosts de embed son inalcanzables — servir el GET por
                    // WARP. TDT/geoip/LAN/challenges nunca se desvian.
                    if ("GET".equalsIgnoreCase(request.getMethod()) && shouldWarpWebView(u)) {
                        WebResourceResponse w = warpWebViewGet(u, request.getRequestHeaders());
                        if (w != null) return w;
                    }
                    return null;
                }
                // Igual en modo resolver: el main frame nunca es media.
                // Bloqueo ISP (LaLiga): el documento principal tampoco carga
                // en directo con el host bloqueado — se sirve por WARP.
                if (request.isForMainFrame()) {
                    if ("GET".equalsIgnoreCase(request.getMethod()) && shouldWarpWebView(u)) {
                        WebResourceResponse w = warpWebViewGet(u, request.getRequestHeaders());
                        if (w != null) return w;
                    }
                    return null;
                }
                // Log all requests to understand provider patterns
                if (u.contains("/stream/") || u.contains(".m3u8") || u.contains(".mp4")
                    || u.contains("/hls/") || u.contains("/dash/") || u.contains("master")) {
                    Log.d(TAG, "Intercept candidate: " + hostOf(u));
                }
                // Sonda async: playlist sin extensión dentro de iframe
                // cross-origin (FCTV IframePlayer) — el wrapper JS de
                // fetch/XHR solo vive en el documento top.
                if ("GET".equalsIgnoreCase(request.getMethod()))
                    probePlaylist(u, request.getRequestHeaders(), null, null,
                        (hit, st) -> mainHandler.post(() -> {
                            if (!resolved[0]) videoBridge.resolveEmbedVideo(hit, st);
                        }), resolved);
                checkVideoUrl(u, resolved, call, embedTitle);
                if ("GET".equalsIgnoreCase(request.getMethod()) && !isVideoUrl(u)
                        && shouldWarpWebView(u)) {
                    WebResourceResponse w = warpWebViewGet(u, request.getRequestHeaders());
                    if (w != null) return w;
                }
                return null;
            }

            @Override
            public void onPageFinished(WebView view, String pageUrl) {
                Log.d(TAG, "Embed page finished: " + hostOf(pageUrl));
                pageLoaded[0] = true;
                embedReferer = pageUrl;
                injectPlaybackAutoplay(view);
                if (!playbackMode) injectResponseSniffer(view);
                unregisterServiceWorkers(view);
                // Detect error pages (503, 404, file deleted) and close immediately
                view.evaluateJavascript(
                    "(function(){var t=document.body?document.body.innerText||'':'';" +
                    "var title=document.title||'';" +
                    // Check for 503/404/error pages
                    "if(/503|Service Temporarily|404|Not Found|Server Error|Bad Gateway/i.test(title)&&t.length<500)" +
                    "  return 'error:'+title;" +
                    // Check for file deleted
                    "if(/no longer available|has been deleted|expired or has been|file not found|not available/i.test(t)&&t.length<500)" +
                    "  return 'deleted';" +
                    "return 'ok';})()",
                    result -> {
                        if (resolved[0]) return;
                        String r = result != null ? result.replace("\"", "") : "ok";
                        if (r.startsWith("error:")) {
                            Log.d(TAG, "Embed error page: " + r + " for " + hostOf(pageUrl));
                            resolved[0] = true;
                            notifyState("embed_error", r.substring(6));
                            call.resolve(new JSObject().put("status", "error").put("message", r.substring(6)));
                            mainHandler.post(() -> {
                                if (embedDialog != null) { try { embedDialog.dismiss(); } catch (Exception ignored) {} embedDialog = null; }
                                cleanupResolver();
                            });
                            return;
                        }
                        if (r.equals("deleted")) {
                            Log.d(TAG, "Embed page says file deleted: " + hostOf(pageUrl));
                            resolved[0] = true;
                            notifyState("embed_deleted", null);
                            call.resolve(new JSObject().put("status", "deleted"));
                            mainHandler.post(() -> {
                                if (embedDialog != null) { try { embedDialog.dismiss(); } catch (Exception ignored) {} embedDialog = null; }
                                cleanupResolver();
                            });
                            return;
                        }
                        if (playbackMode) injectPlaybackHelper(view);
                        else injectVideoDetector(view);
                        injectAdBlocker(view);
                    });
                // Re-inject after delays for dynamic content
                mainHandler.postDelayed(() -> {
                    if (!resolved[0] && resolverWebView != null) {
                        if (playbackMode) injectPlaybackHelper(resolverWebView);
                        else injectVideoDetector(resolverWebView);
                        injectAdBlocker(resolverWebView);
                    }
                }, 2000);
                mainHandler.postDelayed(() -> {
                    if (!resolved[0] && resolverWebView != null) {
                        if (playbackMode) injectPlaybackHelper(resolverWebView);
                        else injectVideoDetector(resolverWebView);
                        injectAdBlocker(resolverWebView);
                    }
                }, 5000);
            }
        });

        resolverWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onConsoleMessage(String message, int lineNumber, String sourceID) {
                String m = message != null ? message : "";
                Log.d(TAG, "WebViewConsole: " + m.substring(0, Math.min(m.length(), 200)) + " (" + hostOf(sourceID) + ":" + lineNumber + ")");
            }
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage consoleMessage) {
                String m = consoleMessage.message() != null ? consoleMessage.message() : "";
                Log.d(TAG, "WebViewConsole: " + m.substring(0, Math.min(m.length(), 200)) + " (" + hostOf(consoleMessage.sourceId()) + ":" + consoleMessage.lineNumber() + ")");
                return true;
            }
        });
        resolverWebView.setInitialScale(100);

        // Branded OctoStream loading overlay on top of the WebView (logo +
        // spinner + text) — hides the page rendering/ads while resolving.
        // Instance field: markEmbedPlaying() lo retira al arrancar el vídeo.
        embedOverlay = buildLoadingOverlay("Resolviendo vídeo…");

        // Add a close button (top-right)
        ImageButton closeBtn = new ImageButton(context);
        closeBtn.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
        closeBtn.setBackgroundColor(0x88000000);
        closeBtn.setPadding(24, 24, 24, 24);
        int scale = (int) (context.getResources().getDisplayMetrics().density * 48);
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(scale, scale);
        closeParams.gravity = Gravity.TOP | Gravity.END;
        closeParams.setMargins(16, 16, 16, 16);
        closeBtn.setLayoutParams(closeParams);
        closeBtn.setOnClickListener(v -> {
            if (!resolved[0]) {
                resolved[0] = true;
                notifyState("embed_closed", null);
                call.resolve(new JSObject().put("status", "closed"));
            }
            if (embedDialog != null) {
                try { embedDialog.dismiss(); } catch (Exception ignored) {}
                embedDialog = null;
            }
            cleanupResolver();
        });

        // A los 18s sin resolver/arrancar media la página se revela sola:
        // el WebView visible es el fallback de reproducción y el usuario
        // interactúa con el cursor del mando (captcha, play…).
        final Runnable revealPage = () -> {
            // Remove the black overlay so user can see and interact with the page
            if (embedOverlay != null && embedOverlay.getParent() instanceof ViewGroup) {
                ((ViewGroup) embedOverlay.getParent()).removeView(embedOverlay);
                embedOverlay = null;
            }
            // El #resolver-overlay negro inyectado tapa la página real: al
            // revelar se elimina para que el usuario vea la página completa
            // (captcha en su sitio, botón de play, iframe del player…).
            // En móvil además se agrandan captcha/botones (~1.7×) porque la
            // página del proveedor está pensada para pantallas de escritorio.
            // El embed pudo cerrarse (cleanupResolver → resolverWebView=null)
            // mientras este runnable seguía en cola a los +30s — invalidate()
            // sobre null era un NPE fatal en main.
            if (resolverWebView == null) return;
            String revealJs =
                "javascript:(function(){var o=document.getElementById('resolver-overlay');"
                + "if(o)o.remove();"
                + (isTvEmbed ? "" :
                    "var c=document.querySelectorAll('iframe[src*=captcha],iframe[src*=turnstile],"
                    + ".g-recaptcha,.h-captcha,.cf-turnstile,#challenge-stage,altcha-widget,"
                    + "[class*=captcha],[id*=captcha]');"
                    + "for(var i=0;i<c.length;i++){c[i].style.transform='scale(1.7)';"
                    + "c[i].style.transformOrigin='center top';}"
                    + "var b=document.querySelectorAll('button,input[type=submit],[class*=play],[id*=play]');"
                    + "for(var j=0;j<b.length;j++){b[j].style.transform='scale(1.4)';}")
                + "})()";
            try {
                resolverWebView.evaluateJavascript(revealJs, null);
            } catch (Exception ignored) {}
            if (resolverWebView == null) return;
            closeBtn.bringToFront();
            resolverWebView.invalidate();
        };
        // Sondeo cada 7s hasta el timeout: la página del proveedor NO se
        // revela salvo captcha (interacción manual) o cuenta atrás pre-
        // emisión (FCTV — el contador es el contenido esperado). Sin vídeo,
        // captcha ni contador, el embed se queda oculto y cierra por timeout.
        final Runnable[] detect = new Runnable[1];
        detect[0] = () -> {
            if (resolved[0] || mediaStarted[0] || challengeRevealed[0]
                || countdownSeen[0] || embedOverlay == null || resolverWebView == null) return;
            resolverWebView.evaluateJavascript(detectJs, r -> {
                if (resolved[0] || mediaStarted[0]) return;
                if (r != null && r.contains("captcha")) {
                    Log.d(TAG, "Embed: captcha detected — revealing page");
                    challengeRevealed[0] = true;
                    revealPage.run();
                } else if (r != null && r.contains("countdown")) {
                    Log.d(TAG, "Embed: pre-match countdown — revealing and waiting");
                    countdownSeen[0] = true;
                    revealPage.run();
                } else {
                    mainHandler.postDelayed(detect[0], 7000);
                }
            });
        };
        mainHandler.postDelayed(detect[0], 7000);
        // Cursor virtual para D-pad: anillo visible que se mueve con las
        // flechas del mando; OK envía un toque real en su posición.
        final float density = context.getResources().getDisplayMetrics().density;
        final int cursorSize = (int) (density * 30);
        embedCursor = new View(context);
        android.graphics.drawable.GradientDrawable cursorBg = new android.graphics.drawable.GradientDrawable();
        cursorBg.setShape(android.graphics.drawable.GradientDrawable.OVAL);
        cursorBg.setColor(0x552196F3);
        cursorBg.setStroke((int) (density * 3), 0xFFFFFFFF);
        embedCursor.setBackground(cursorBg);
        // En móvil hay pantalla táctil — el cursor D-pad no se muestra.
        if (!isTvEmbed) embedCursor.setVisibility(View.GONE);
        FrameLayout.LayoutParams cursorLp = new FrameLayout.LayoutParams(cursorSize, cursorSize);
        container.addView(resolverWebView);
        container.addView(embedOverlay);  // Branded overlay hides the page
        container.addView(closeBtn);
        container.addView(embedCursor, cursorLp);
        embedDialog.setContentView(container);
        // Mantener la pantalla encendida: sin el flag el salvapantallas de
        // Android TV salta encima del vídeo/captcha del embed.
        embedDialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        embedDialog.show();
        // Posición inicial al centro (cuando el WebView ya tiene medidas).
        resolverWebView.getViewTreeObserver().addOnGlobalLayoutListener(
            new android.view.ViewTreeObserver.OnGlobalLayoutListener() {
                @Override
                public void onGlobalLayout() {
                    if (resolverWebView == null || embedCursor == null) return;
                    resolverWebView.getViewTreeObserver().removeOnGlobalLayoutListener(this);
                    embedCursorX = resolverWebView.getWidth() / 2f;
                    embedCursorY = resolverWebView.getHeight() / 2f;
                    embedCursor.setTranslationX(embedCursorX - embedCursor.getWidth() / 2f);
                    embedCursor.setTranslationY(embedCursorY - embedCursor.getHeight() / 2f);
                }
            });

        final Runnable closeWithTimeout = () -> {
            if (resolved[0] || mediaStarted[0]) return;
            Log.d(TAG, "Embed timeout — no media started, closing");
            resolved[0] = true;
            notifyState("embed_timeout", null);
            call.resolve(new JSObject().put("status", "timeout"));
            if (embedDialog != null) {
                try { embedDialog.dismiss(); } catch (Exception ignored) {}
                embedDialog = null;
            }
            cleanupResolver();
        };
        // 30s sin resolver ni arrancar media = sin vídeo — se cierra, la
        // página del proveedor no se muestra nunca. Excepciones: captcha
        // revelado (+60s para resolverlo a mano) y cuenta atrás pre-emisión
        // (FCTV): se mantiene el embed abierto hasta waitUntilMs, y cuando el
        // contador desaparece hay ~10 min de gracia para que arranque el
        // vídeo.
        final Runnable startWatch = () -> {
            final long deadline = waitUntilMs > 0
                ? waitUntilMs : System.currentTimeMillis() + 4L * 3600 * 1000;
            final int[] misses = {0};
            final Runnable[] watch = new Runnable[1];
            watch[0] = () -> {
                if (resolved[0] || mediaStarted[0]) return;
                if (System.currentTimeMillis() > deadline
                    || resolverWebView == null) {
                    closeWithTimeout.run();
                    return;
                }
                resolverWebView.evaluateJavascript(detectJs, r -> {
                    if (resolved[0] || mediaStarted[0]) return;
                    // 'none' = el contador/challenge ya no está — cuenta
                    // como fallo; 10 fallos (~10 min) sin vídeo → cerrar.
                    if (r != null && !r.contains("none")) {
                        misses[0] = 0;
                    } else if (++misses[0] >= 10) {
                        closeWithTimeout.run();
                        return;
                    }
                    mainHandler.postDelayed(watch[0], 60000);
                });
            };
            mainHandler.postDelayed(watch[0], 30000);
        };
        mainHandler.postDelayed(() -> {
            if (resolved[0] || mediaStarted[0]) return;
            if (challengeRevealed[0]) {
                mainHandler.postDelayed(closeWithTimeout, 60000);
            } else if (countdownSeen[0]) {
                startWatch.run();
            } else {
                // Nada detectado: la cuenta atrás puede estar dentro de un
                // iframe cross-origin (invisible para detectJs) o el player
                // espera un gesto — mostrar la página real en vez de cerrar
                // a ciegas. El usuario la ve (con su cuenta atrás/ads) y la
                // vigila el mismo watch de arriba.
                Log.d(TAG, "Embed: nothing detected — revealing page");
                revealPage.run();
                startWatch.run();
            }
        }, 30000);

        if (embedRefererArg != null && embedRefererArg.startsWith("http")) {
            java.util.Map<String, String> hdrs = new java.util.HashMap<>();
            hdrs.put("Referer", embedRefererArg);
            resolverWebView.loadUrl(url, hdrs);
        } else {
            resolverWebView.loadUrl(url);
        }
    }

    // En modo playback el vídeo ya corre dentro de la página del embed — no
    // existe navegación top legítima. Solo se permite recargar el MISMO
    // documento (mismo host + mismo path) y los challenges anti-bot; todo lo
    // demás es un popunder de ads (los players DLive/tiestep navegan la
    // página entera a trackers y se cargan la reproducción).
    private boolean isPlaybackNavBlocked(String u, String currentUrl) {
        if (u == null) return true;
        try {
            android.net.Uri nu = android.net.Uri.parse(u);
            String scheme = nu.getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return true;
            String uh = nu.getHost();
            if (uh == null) return true;
            String h = uh.toLowerCase(java.util.Locale.ROOT);
            // Challenges anti-bot: el usuario debe poder resolverlos.
            if (h.contains("cloudflare") || h.contains("recaptcha")
                || h.contains("hcaptcha") || h.contains("altcha")
                || h.contains("datadome") || h.contains("challenges.")) return false;
            android.net.Uri cu = currentUrl != null ? android.net.Uri.parse(currentUrl) : null;
            String ch = cu != null ? cu.getHost() : null;
            if (ch == null || !ch.equalsIgnoreCase(uh)) return true;
            // Mismo host: solo el mismo path (recarga con nueva query/token).
            String np = nu.getPath();
            String cp = cu.getPath();
            return np == null || cp == null || !np.equals(cp);
        } catch (Exception ignored) { return true; }
    }

    // Peticiones de media que indican que el player embebido arrancó:
    // manifiestos (.m3u8/.mpd), segmentos (.ts/.m4s/.key) o vídeo directo.
    private boolean isMediaRequest(String u) {
        if (u == null) return false;
        String path = u;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        String lp = path.toLowerCase();
        if (isVideoUrl(u)) return true;
        return lp.endsWith(".ts") || lp.endsWith(".m4s") || lp.endsWith(".m4v")
            || lp.endsWith(".m4a") || lp.endsWith(".mpd") || lp.endsWith(".key")
            || lp.endsWith(".aac") || lp.endsWith(".cmfv") || lp.endsWith(".cmfa");
    }

    // ─── Bloqueo de anuncios/trackers (estilo uBlock) ───
    // Dominios de redes publicitarias y tracking habituales en estos embeds.
    private static final java.util.Set<String> AD_HOSTS = new java.util.HashSet<>(java.util.Arrays.asList(
        "doubleclick.net", "googlesyndication.com", "google-analytics.com",
        "adservice.google.com", "adnxs.com", "adsrvr.org", "adform.net",
        "popads.net", "popcash.net", "popmyads.com", "propellerads.com",
        "adsterra.com", "adsterratoolkit.com", "exoclick.com", "juicyads.com",
        "trafficjunky.net", "tsyndicate.com", "hilltopads.net", "adcash.com",
        "admaven.com", "ad-maven.com", "onclickads.net", "onclicksuper.com",
        "directrev.com", "outbrain.com", "taboola.com", "zedo.com",
        "rubiconproject.com", "pubmatic.com", "openx.net", "criteo.com",
        "criteo.net", "scorecardresearch.com", "quantserve.com", "quantcount.com",
        "magsrv.com", "runad.co", "betweendigital.com", "bidswitch.net",
        "smartadserver.com", "advertising.com", "advertising.net",
        "plugrush.com", "whos.amung.us", "histats.com", "hotjar.com",
        "clarity.ms", "yadro.ru", "mc.yandex.ru", "top100.rambler.ru",
        "advane.net", "a-ads.com", "ad-media.io", "adsco.re",
        "trafficstars.com", "ero-advertising.com", "adxpansion.com",
        "trafficfactory.biz", "cdn4ads.com", "adcolony.com",
        "inmobi.com", "moloco.com", "applovin.com", "unityads.unity3d.com",
        "profitableratecpmnetwork.com", "xadsmart.com", "adexchangerapid.com",
        "protrafficinspector.com", "usrpubtrk.com", "luugy.com",
        "chatango.com", "st.chatango.com"
    ));

    // Patrones de URL típicos de anuncios/popunders independientemente del host.
    private static final java.util.regex.Pattern AD_PATH = java.util.regex.Pattern.compile(
        "(?:^|[/.-])(popads|popunder|popcash|onclick|adserver|adserver\\.|[/]ads[/]|ad\\.php|banner_ads|advert(?:isement)?[/._-]|vast[/.-]|syndication[/.-])",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    // Lista empaquetada (assets/ad_hosts.txt): ~3.5k dominios de ads/trackers
    // (base Peter Lowe — la misma fuente que usa uBlock Origin — más los hosts
    // de ads vistos en los embeds de DLive/tiestep). Se carga una vez.
    private static volatile java.util.Set<String> assetAdHosts = null;

    private java.util.Set<String> adHosts() {
        java.util.Set<String> s = assetAdHosts;
        if (s == null) {
            synchronized (ExoPlayerPlugin.class) {
                s = assetAdHosts;
                if (s == null) {
                    s = new java.util.HashSet<>(AD_HOSTS);
                    try (java.io.BufferedReader r = new java.io.BufferedReader(
                            new java.io.InputStreamReader(
                                getContext().getAssets().open("ad_hosts.txt")))) {
                        String line;
                        while ((line = r.readLine()) != null) {
                            line = line.trim().toLowerCase(java.util.Locale.ROOT);
                            if (!line.isEmpty() && !line.startsWith("#")) s.add(line);
                        }
                    } catch (Exception ignored) {}
                    assetAdHosts = s;
                }
            }
        }
        return s;
    }

    private boolean isAdRequest(String u) {
        if (u == null) return false;
        try {
            android.net.Uri uri = android.net.Uri.parse(u);
            String host = uri.getHost();
            if (host == null) return false;
            java.util.Set<String> hosts = adHosts();
            String h = host.toLowerCase(java.util.Locale.ROOT);
            if (h.startsWith("www.")) h = h.substring(4);
            if (hosts.contains(h)) return true;
            // Sufijos de dominio (subdominios de redes de ads)
            int dot = h.indexOf('.');
            while (dot > 0 && dot < h.length() - 1) {
                h = h.substring(dot + 1);
                if (hosts.contains(h)) return true;
                dot = h.indexOf('.');
            }
            if (AD_PATH.matcher(u).find()) return true;
        } catch (Exception ignored) {}
        return false;
    }

    private WebResourceResponse emptyAdResponse() {
        return new WebResourceResponse("text/plain", "utf-8",
            new java.io.ByteArrayInputStream(new byte[0]));
    }

    // Service workers des pages tierces : un provider peut enregistrer un
    // script (matchora.pro/sw.js) qui intercepte ensuite TOUTES les
    // navigations de son origine — en pratique il servait une page
    // promotionnelle "Watch free at matchora.st" a la place du player et
    // redirigeait vers des miroirs. La requete du script SW est servie
    // vide : register() aboutit, le SW installe n'a aucun handler fetch
    // et remplace l'ancien. Les scripts SW classiques sont couverts.
    private static final java.util.regex.Pattern SW_SCRIPT =
            java.util.regex.Pattern.compile("(?i).*/(sw|service-worker|serviceworker|service_worker|pwa-sw)\\.js([?#].*)?$");
    private boolean isSwScript(String u) {
        return u != null && SW_SCRIPT.matcher(u).matches();
    }

    // Des-registra los service workers del origen de la pagina cargada y
    // recarga una vez si habia alguno: un SW envenenado (matchora.pro/sw.js)
    // intercepta las navigations y sirve una page stub "Watch free at
    // matchora.st" en lugar del player. sessionStorage.__swu evita bucles
    // de recarga si el unregister no cuaja. Se llama desde onPageFinished
    // de cada WebView que carga paginas de terceros.
    private void unregisterServiceWorkers(WebView view) {
        if (view == null) return;
        try {
            view.evaluateJavascript(
                "(function(){if(!navigator.serviceWorker)return;"
                + "navigator.serviceWorker.getRegistrations().then(function(rs){"
                + "if(!rs.length)return;"
                + "Promise.all(rs.map(function(r){return r.unregister()})).then(function(){"
                + "if(!sessionStorage.getItem('__swu')){sessionStorage.setItem('__swu','1');"
                + "location.reload()}})}).catch(function(){})})()", null);
        } catch (Throwable ignored) {}
    }

    // Filtro cosmético + popup-killer inyectado en la página del embed:
    // neutraliza window.open/alert/confirm y elimina iframes y overlays de
    // anuncios. No toca <video> ni sus contenedores.
    private void injectAdBlocker(WebView view) {
        try {
            view.evaluateJavascript(
                "(function(){"
                + "try{window.open=function(){return null};"
                + "window.alert=function(){};window.confirm=function(){return true};"
                + "window.print=function(){};}catch(e){}"
                + "var AD=/popads|popcash|popunder|doubleclick|googlesyndication|adservice|adnxs|exoclick|juicyads|trafficjunky|tsyndicate|hilltopads|adsterra|admaven|onclick|outbrain|taboola|zedo|magsrv|runad|smartadserver|plugrush|adsco|propeller|exdynsrv|vastserv|vstserv|wpadmngr|mbidadm|servetraff|viewtraff|videosprofitnetwork|xtremeserve|tagbom|yomeno|ufouxbwn|megawebify|profitableexactly/i;"
                + "var kill=function(n){try{n.remove()}catch(e){}};"
                + "document.querySelectorAll('iframe').forEach(function(f){if(AD.test(f.src||''))kill(f)});"
                + "document.querySelectorAll('a[href]').forEach(function(a){var h=a.href||'';if(AD.test(h)&&!a.querySelector('video'))kill(a)});"
                + "document.querySelectorAll('.adsbygoogle,[id*=popunder],[class*=popunder],[id^=ad-],[class*=ad-banner],[data-ad],[id*=ad_overlay]').forEach(function(n){if(!n.querySelector('video')&&n.tagName!=='VIDEO')kill(n)});"
                + "if(!window.__octoAdBlock){window.__octoAdBlock=1;"
                + "new MutationObserver(function(ms){ms.forEach(function(m){m.addedNodes.forEach(function(n){"
                + "if(n.nodeType!==1)return;"
                + "if(n.tagName==='IFRAME'&&AD.test(n.src||''))kill(n);"
                + "if(n.matches&&n.matches('.adsbygoogle,[id*=popunder],[class*=popunder],[data-ad]')&&!n.querySelector('video'))kill(n);"
                + "})})}).observe(document.documentElement,{childList:true,subtree:true});}"
                + "return 1})()",
                null);
        } catch (Exception ignored) {}
    }

    // D-pad → movimiento del cursor virtual; al llegar al borde hace scroll
    // de la página en vez de salir de la pantalla.
    private void embedCursorMove(int dx, int dy, int repeat) {
        if (resolverWebView == null || embedCursor == null) return;
        float density = resolverWebView.getResources().getDisplayMetrics().density;
        int w = resolverWebView.getWidth(), h = resolverWebView.getHeight();
        // Paso por eje proporcional a la dimensión (~7%) + aceleración al
        // mantener pulsado hasta ~25% del eje. Atravesar la pantalla cuesta
        // ~14 pulsaciones cortas o ~4-5 manteniendo la tecla.
        float axis = dx != 0 ? w : h;
        float step = axis * 0.07f * (1f + repeat * 0.4f);
        float maxStep = axis * 0.25f;
        if (step > maxStep) step = maxStep;
        if (step < density * 45) step = density * 45;
        float nx = embedCursorX + dx * step;
        float ny = embedCursorY + dy * step;
        if (ny < 0) { resolverWebView.scrollBy(0, -(int) step); ny = 0; }
        else if (ny > h) { resolverWebView.scrollBy(0, (int) step); ny = h; }
        if (nx < 0) { resolverWebView.scrollBy(-(int) step, 0); nx = 0; }
        else if (nx > w) { resolverWebView.scrollBy((int) step, 0); nx = w; }
        embedCursorX = nx;
        embedCursorY = ny;
        embedCursor.setTranslationX(nx - embedCursor.getWidth() / 2f);
        embedCursor.setTranslationY(ny - embedCursor.getHeight() / 2f);
    }

    // OK del mando → toque real en la posición del cursor. Dispatch de
    // MotionEvent (no element.click()) porque los captchas viven en iframes
    // cross-origin que el JS de la página no puede tocar.
    private void embedCursorClick() {
        if (resolverWebView == null || embedCursor == null) return;
        long t = android.os.SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, embedCursorX, embedCursorY, 0);
        MotionEvent up = MotionEvent.obtain(t, t + 60, MotionEvent.ACTION_UP, embedCursorX, embedCursorY, 0);
        resolverWebView.dispatchTouchEvent(down);
        resolverWebView.dispatchTouchEvent(up);
        down.recycle();
        up.recycle();
    }

    // Modo playback: la primera petición de media significa que el player
    // embebido arrancó — quitar el overlay de marca y avisar al JS.
    private void markEmbedPlaying(boolean[] mediaStarted) {
        if (mediaStarted[0]) return;
        mediaStarted[0] = true;
        mainHandler.post(() -> {
            Log.d(TAG, "Embed playback started in WebView");
            if (embedOverlay != null && embedOverlay.getParent() instanceof ViewGroup) {
                try { ((ViewGroup) embedOverlay.getParent()).removeView(embedOverlay); } catch (Exception ignored) {}
                embedOverlay = null;
            }
            notifyState("embed_webview_playing", null);
        });
    }

    // ─── Relay local: fetch con origen del embed → HTTP para ExoPlayer ───
    // Ciertos CDN (tiestep) solo sirven el m3u8/segmentos a peticiones cuyo
    // origen es la propia página del embed y con stack TLS de Chromium. El
    // relay carga un documento stub en ese origen dentro de un WebView oculto
    // y sirve los bytes a ExoPlayer vía http://127.0.0.1:puerto/relay?u=<b64>.
    private WebView relayWebView = null;
    private java.net.ServerSocket relayServer = null;
    private Thread relayAcceptThread = null;
    private int relayPort = 0;
    private volatile boolean relayReady = false;
    private volatile boolean relayMainFrameFailed = false;
    // Token por sesión del relay: sin él cualquier página embebida (o proceso
    // local) podría usar /relay?u= de proxy abierto hacia hosts de la LAN.
    private volatile String relayToken = null;
    // Origen del documento que pidió el relay — Referer/UA para las
    // peticiones Java directas del camino CDN Smart Link (FCTV/RBTV).
    private volatile String relayReferer = null;
    // openPlayer() llama internamente a closePlayer() → stopEmbedRelay(); este
    // flag protege el relay durante ese openPlayer que precisamente lo usa.
    private boolean relayKeepAlive = false;
    private final java.util.Map<String, java.io.OutputStream> relaySinks =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.Set<String> relayBegun =
            java.util.concurrent.ConcurrentHashMap.newKeySet();

    private void stopEmbedRelay() {
        if (relayKeepAlive) return;
        relayReady = false;
        relayMainFrameFailed = false;
        relayToken = null;
        relayReferer = null;
        // Sin el reset, un startEmbedRelay() cuyo bind falla dejaba el
        // puerto de la sesión anterior → `relayPort > 0` trataba el relay
        // muerto como vivo y el play devolvía pantalla negra sin error.
        relayPort = 0;
        // Cerrar los streams, no solo limpiar el mapa: un clear() sin close
        // deja los sockets de ExoPlayer colgados hasta su timeout y fuga fd.
        for (java.io.OutputStream out : relaySinks.values()) {
            try { out.close(); } catch (Exception ignored) {}
        }
        relaySinks.clear();
        relayBegun.clear();
        if (relayServer != null) {
            try { relayServer.close(); } catch (Exception ignored) {}
            relayServer = null;
        }
        relayAcceptThread = null;
        if (relayWebView != null) {
            final WebView wv = relayWebView;
            relayWebView = null;
            mainHandler.post(() -> {
                try {
                    wv.stopLoading();
                    ViewGroup p = (ViewGroup) wv.getParent();
                    if (p != null) p.removeView(wv);
                    wv.destroy();
                } catch (Exception ignored) {}
            });
        }
    }

    private void startEmbedRelay(String originUrl, Runnable onReady) {
        stopEmbedRelay();
        // originUrl malformado (sin esquema http(s)): loadUrl no llega a
        // hacer request → ni intercept del stub ni onPageFinished → onReady
        // nunca corre pero relayPort>0 hacía return anticipado en el caller
        // → pantalla negra eterna. Validar antes de bindear: el caller cae
        // al fallback directo como en un bind fallido.
        if (originUrl == null || !(originUrl.startsWith("http://") || originUrl.startsWith("https://"))) {
            Log.w(TAG, "startEmbedRelay: originUrl inválida — fallback directo");
            return;
        }
        // originUrl es "scheme://host/__relay__": el Referer que el CDN Smart
        // Link exige es la raíz del origen ("scheme://host/").
        relayReferer = originUrl != null
                ? originUrl.replace("/__relay__", "/") : null;
        try {
            relayServer = new java.net.ServerSocket(0, 50,
                    java.net.InetAddress.getByName("127.0.0.1"));
            relayPort = relayServer.getLocalPort();
            relayToken = java.util.UUID.randomUUID().toString();
        } catch (Exception e) {
            Log.e(TAG, "startEmbedRelay bind failed: " + e);
            return;
        }
        final java.net.ServerSocket srv = relayServer;
        // Pool acotado: un thread por conexión sin límite permitía un slowloris
        // local (N sockets abiertos aguantando hasta el SoTimeout de 45s) que
        // agotaba threads — el token no ayuda porque el coste es pre-auth.
        final java.util.concurrent.ExecutorService relayPool =
                java.util.concurrent.Executors.newFixedThreadPool(16);
        relayAcceptThread = new Thread(() -> {
            try {
                while (!srv.isClosed()) {
                    final java.net.Socket sock = srv.accept();
                    try {
                        relayPool.execute(() -> handleRelaySocket(sock));
                    } catch (java.util.concurrent.RejectedExecutionException ree) {
                        try { sock.close(); } catch (Exception ignored) {}
                    }
                }
            } catch (Exception e) {
                // Cierre normal (srv.close()) no es un fallo; cualquier otra
                // causa mata el relay en silencio y el player se queda sin
                // segmentos — que al menos quede en logcat.
                if (!srv.isClosed()) Log.w(TAG, "relay accept loop died: " + e);
            } finally {
                relayPool.shutdownNow();
            }
        }, "embed-relay");
        relayAcceptThread.start();

        Context context = getContext();
        relayWebView = new WebView(context);
        relayWebView.setAlpha(0.01f);
        ViewGroup decor = (ViewGroup) getActivity().getWindow().getDecorView().getRootView();
        decor.addView(relayWebView, new FrameLayout.LayoutParams(1, 1));
        WebSettings s = relayWebView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        // Anti-leak: el documento relay corre en el origen del embed — mismo
        // blindaje WebRTC que el resto de WebViews.
        com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(relayWebView, true);

        // mime/clen vienen del JS de la página embebida y van interpolados en
        // la cabecera HTTP — sin sanitizar un \r\n partiría la respuesta.
        final java.util.function.Function<String, String> safeHdr = v ->
                v == null ? null : v.replaceAll("[\\r\\n]", "");
        relayWebView.addJavascriptInterface(new Object() {
            @android.webkit.JavascriptInterface
            public void relayData(String reqId, String b64, String mime) {
                java.io.OutputStream out = relaySinks.remove(reqId);
                if (out == null) { Log.w(TAG, "relayData: unknown reqId"); return; }
                try {
                    byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                    mime = safeHdr.apply(mime);
                    Log.d(TAG, "relayData: " + bytes.length + "B mime=" + mime);
                    String hdr = "HTTP/1.1 200 OK\r\nContent-Type: "
                            + (mime != null && !mime.isEmpty() ? mime : "application/octet-stream")
                            + "\r\nContent-Length: " + bytes.length + "\r\nConnection: close\r\n\r\n";
                    out.write(hdr.getBytes("ISO-8859-1"));
                    out.write(bytes);
                    out.flush();
                    out.close();
                } catch (Exception e) {
                    Log.e(TAG, "relayData write error: " + e);
                    try { out.close(); } catch (Exception ignored) {}
                }
            }
            // Entrega por streaming: el fetch del WebView va mandando chunks
            // según llegan (getReader) en vez de esperar al segmento entero.
            // Sin esto, un .ts de ~3MB tardaba >10s en verse (fetch + base64
            // completo en JS) y ExoPlayer abortaba el socket → reset storm.
            @android.webkit.JavascriptInterface
            public void relayBegin(String reqId, String mime, String clen) {
                java.io.OutputStream out = relaySinks.get(reqId);
                if (out == null) { Log.w(TAG, "relayBegin: unknown reqId"); return; }
                relayBegun.add(reqId);
                try {
                    mime = safeHdr.apply(mime);
                    clen = clen != null && clen.matches("\\d{1,12}") ? clen : null;
                    String hdr = "HTTP/1.1 200 OK\r\nContent-Type: "
                            + (mime != null && !mime.isEmpty() ? mime : "application/octet-stream")
                            + (clen != null ? "\r\nContent-Length: " + clen : "")
                            + "\r\nConnection: close\r\n\r\n";
                    out.write(hdr.getBytes("ISO-8859-1"));
                    out.flush();
                } catch (Exception e) {
                    relayBegun.remove(reqId);
                    relaySinks.remove(reqId);
                    try { out.close(); } catch (Exception ignored) {}
                    throw new RuntimeException("relayBegin write: " + e);
                }
            }
            @android.webkit.JavascriptInterface
            public void relayChunk(String reqId, String b64) {
                java.io.OutputStream out = relaySinks.get(reqId);
                if (out == null) throw new RuntimeException("relayChunk: closed");
                try {
                    byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                    out.write(bytes);
                    out.flush();
                } catch (Exception e) {
                    relayBegun.remove(reqId);
                    relaySinks.remove(reqId);
                    try { out.close(); } catch (Exception ignored) {}
                    throw new RuntimeException("relayChunk write: " + e);
                }
            }
            @android.webkit.JavascriptInterface
            public void relayEnd(String reqId) {
                relayBegun.remove(reqId);
                java.io.OutputStream out = relaySinks.remove(reqId);
                if (out == null) return;
                try { out.close(); } catch (Exception ignored) {}
            }
            @android.webkit.JavascriptInterface
            public void relayFail(String reqId, String msg) {
                Log.w(TAG, "relayFail: " + msg);
                boolean begun = relayBegun.remove(reqId);
                java.io.OutputStream out = relaySinks.remove(reqId);
                if (out == null) return;
                try {
                    if (!begun) {
                        byte[] e = "relay fetch failed".getBytes("utf-8");
                        out.write(("HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n"
                                + "Content-Length: " + e.length + "\r\nConnection: close\r\n\r\n")
                                .getBytes("ISO-8859-1"));
                        out.write(e);
                        out.flush();
                    }
                    out.close();
                } catch (Exception ignored) {}
            }
        }, "AndroidRelay");

        relayWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true; // el documento stub nunca navega
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (r.isForMainFrame()) {
                    String stub = "<html><body>relay</body></html>";
                    return new WebResourceResponse("text/html", "utf-8",
                            new java.io.ByteArrayInputStream(stub.getBytes()));
                }
                return null;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, android.webkit.WebResourceError err) {
                // onPageFinished se dispara incluso tras error del main frame
                // → relayReady=true con el documento en about:blank/origen
                // null y todos los fetch del relay muriendo por CORS (502
                // eterno a ExoPlayer). Marcar el fallo para no armar.
                if (r.isForMainFrame()) relayMainFrameFailed = true;
            }
            @Override
            public void onPageFinished(WebView v, String url) {
                if (relayMainFrameFailed) {
                    Log.w(TAG, "relay main frame error — no armado");
                    return;
                }
                relayReady = true;
                if (onReady != null) onReady.run();
            }
        });
        relayWebView.loadUrl(originUrl);
    }

    private void handleRelaySocket(java.net.Socket sock) {
        try {
            sock.setSoTimeout(45000);
            // Drenar la petición completa (request line + headers hasta la línea
            // vacía). Cerrar el socket con bytes sin leer provoca un TCP RST que
            // el cliente ve como "Connection reset" a mitad del cuerpo.
            java.io.InputStream in = sock.getInputStream();
            StringBuilder sb = new StringBuilder();
            int c;
            int matched = 0; // estado para detectar "\r\n\r\n"
            while ((c = in.read()) >= 0) {
                if (sb.length() < 8192) sb.append((char) c);
                if (c == '\r' || c == '\n') {
                    matched++;
                    if (matched >= 4) break;
                } else {
                    matched = 0;
                }
            }
            // Origin-form ("GET /relay?u=…") y absolute-form
            // ("GET http://127.0.0.1:port/relay?u=…") — algunos clientes
            // (mpv/curl con proxy) mandan la URL completa en la request line.
            java.util.regex.Matcher m = java.util.regex.Pattern
                    .compile("GET\\s+(?:\\w+://[^/\\s]+)?/relay\\?u=([^\\s&]+)")
                    .matcher(sb.toString());
            if (!m.find()) { sock.close(); return; }
            // Token obligatorio: peticiones sin él (páginas ajenas que hayan
            // visto el puerto) se cierran antes de hacer fetch alguno.
            java.util.regex.Matcher km = java.util.regex.Pattern
                    .compile("[?&]k=([^\\s&]+)")
                    .matcher(sb.toString());
            String tok = relayToken;
            if (tok == null || !km.find() || !tok.equals(km.group(1))) {
                sock.close();
                return;
            }
            String b64url = java.net.URLDecoder.decode(m.group(1), "utf-8");
            String target = new String(android.util.Base64.decode(b64url,
                    android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP
                            | android.util.Base64.NO_PADDING), "utf-8");
            if (!target.startsWith("http://") && !target.startsWith("https://")) {
                sock.close();
                return;
            }
            // SSRF: el playlist viene del proveedor y sus líneas se reescriben
            // a /relay?u= — un playlist hostil podría apuntar targets a la LAN
            // del dispositivo (router, sync-server 127.0.0.1, metadata cloud).
            // resolvesToPrivateIp cubre los nombres DNS que resuelven a
            // loopback/LAN (nip.io/lvh.me/rebinding) — los literales ya los
            // filtran isLanUrl/isLoopbackUrl.
            if (isLanUrl(target) || isLoopbackUrl(target) || resolvesToPrivateIp(target)) {
                sock.close();
                return;
            }
            Log.d(TAG, "relay req: " + hostOf(target) + (target.contains(".m3u8") ? " playlist" : " seg"));
            // CDN Smart Link (FCTV/RBTV): las líneas de segmento del playlist
            // son punteros cifrados — el host del playlist responde HTTP 487
            // y los bytes TS reales viven en hosts espejo que se descifran de
            // _ctump/_ctuph (bruDecode) y se firman con _s2=md5(seg,_ver,00).
            // La app oficial (com.rblive) hace exactamente esto en
            // CdnSmartLinkManager. Petición Java directa: solo exige el
            // Referer del dominio iframe — sin WebView ni CORS de por medio.
            if (target.contains("_ctump=") || target.contains("_ctuph=")) {
                if (serveCslTarget(sock, target)) return;
            } else if (target.contains("/token-")) {
                // Playlist firmado del mismo proveedor: también via Java
                // (el WebView tendría problemas de CORS con el host CDN);
                // las líneas se reescriben al relay igual que en serve().
                if (serveTokenPlaylist(sock, target)) return;
            }
            // dembed edge (DLive/DaddyLive premiumtv): playlist con token
            // t= minteado en /api/playlist-token y segmentos políglotas
            // (PNG/WebP con TS oculto) — todo por HTTP plano Java, sin
            // WebView (el edge no exige fingerprint de navegador, solo el
            // Origin/Referer del embed; mismo approach que los resolvers
            // de la comunidad en node). Los segmentos de CUALQUIER host se
            // benefician del unwrap: es passthrough para TS llano.
            if (serveDembedTarget(sock, target)) return;
            // Vía nativa genérica para todo lo demás: el relay-WebView es
            // vulnerable a CORS/mixed-content (FCTV segmentos llanos) — si
            // el CDN exige fingerprint de navegador, serveNativeTarget
            // devuelve false rápido y se usa el WebView como siempre.
            if (serveNativeTarget(sock, target)) return;
            final String reqId = java.util.UUID.randomUUID().toString();
            relaySinks.put(reqId, sock.getOutputStream());
            final String reqIdF = reqId;
            final String targetF = target;
            // Reaper: si el fetch inyectado nunca llama relayEnd/relayFail
            // (provider colgado), la entrada y el socket quedarían abiertos
            // para siempre. Cerrar el OutputStream también cierra el socket.
            mainHandler.postDelayed(() -> {
                java.io.OutputStream stuck = relaySinks.remove(reqIdF);
                relayBegun.remove(reqIdF);
                if (stuck != null) {
                    Log.w(TAG, "relay req sin respuesta — cerrando sink");
                    try { stuck.close(); } catch (Exception ignored) {}
                }
            }, 90000L);
            mainHandler.post(() -> {
                WebView wv = relayWebView;
                if (wv == null) {
                    java.io.OutputStream out0 = relaySinks.remove(reqIdF);
                    relayBegun.remove(reqIdF);
                    try { if (out0 != null) out0.close(); } catch (Exception ignored) {}
                    try { sock.close(); } catch (Exception ignored) {}
                    return;
                }
                // fetch dentro del origen del embed. Si la respuesta parece un
                // playlist se reescriben las URIs a este relay; si viene en
                // base64 (algunos CDN ofuscan el playlist) se decodifica.
                // CDNs estilo DLive/dembed protegen el playlist con un token
                // corto ligado a la IP (param t=): si el fetch devuelve 4xx con
                // un cuerpo que no es playlist, se pide uno a
                // /api/playlist-token?slug=<primer segmento del path> en el
                // mismo edge y se reintenta una vez. Esto además renueva el
                // token cuando caduca a mitad de sesión (TTL ~120s) — cada
                // reload del playlist de ExoPlayer pasa por aquí.
                String js = "(function(){var T=" + org.json.JSONObject.quote(targetF)
                        + ",P=" + relayPort + ",K=" + org.json.JSONObject.quote(relayToken != null ? relayToken : "")
                        + ",R='" + reqIdF + "';"
                        // Los segmentos de algunos CDN (DLive/dembed → edge.*)
                        // viajan envueltos como imagen u objeto binario para
                        // eludir filtros: PNG con TS tras IEND, WebP con EXIF,
                        // píxeles PNG (TPIX) o marcadores TIKTIKRAW/TSGZ. El
                        // player de la página los desenvuelve en JS — aquí va
                        // el mismo decoder; si el cuerpo ya es TS (0x47) o no
                        // es reconocible se sirve tal cual.
                        + "function gunz(g){var ds=new DecompressionStream('gzip');return new Response(new Blob([g]).stream().pipeThrough(ds)).arrayBuffer();}"
                        + "function inflz(b){var ds=new DecompressionStream('deflate');return new Response(new Blob([b]).stream().pipeThrough(ds)).arrayBuffer().then(function(o){return new Uint8Array(o)});}"
                        + "function paeth(a,b,c){var p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}"
                        + "var TSGZ=[84,73,75,84,73,75,84,83,71,90],TRAW=[84,73,75,84,73,75,82,65,87],TPIX=[84,73,75,84,73,75,80,88];"
                        + "function webpTs(b){if(b.length<16)return null;var A=function(i,n){return String.fromCharCode.apply(null,b.subarray(i,i+n))};"
                        + "if(A(0,4)!=='RIFF'||A(8,4)!=='WEBP')return null;var dv=new DataView(b.buffer,b.byteOffset,b.byteLength),off=12;"
                        + "while(off+8<=b.length){var tg=A(off,4),n=dv.getUint32(off+4,true);off+=8;if(n<0||off+n>b.length)return null;"
                        + "if(tg==='EXIF'){var d=b.subarray(off,off+n);return d.length>=188&&d[0]===0x47&&d[188]===0x47?d:null;}off+=n+(n&1);}return null;}"
                        + "function iendTs(b){if(b.length<16||b[0]!==0x89||b[1]!==0x50)return null;var dv=new DataView(b.buffer,b.byteOffset,b.byteLength),off=8;"
                        + "while(off+8<=b.length){var len=dv.getUint32(off);if(len>b.length-off-12)return null;"
                        + "var ty=String.fromCharCode(b[off+4],b[off+5],b[off+6],b[off+7]);off+=8+len+4;"
                        + "if(ty==='IEND'){return off<b.length&&b[off]===0x47&&off+188<b.length&&b[off+188]===0x47?b.subarray(off):null;}}return null;}"
                        + "function pngRGB(b){var dv=new DataView(b.buffer,b.byteOffset,b.byteLength),off=8,w=0,h=0,ct=0,il=0,dep=0,ids=[],i;"
                        + "while(off+8<=b.length){var len=dv.getUint32(off);if(len>b.length-off-12)return Promise.resolve(null);"
                        + "var ty=String.fromCharCode(b[off+4],b[off+5],b[off+6],b[off+7]),d=b.subarray(off+8,off+8+len);"
                        + "if(ty==='IHDR'){var hd=new DataView(d.buffer,d.byteOffset,d.byteLength);w=hd.getUint32(0);h=hd.getUint32(4);dep=d[8];ct=d[9];il=d[12];}"
                        + "else if(ty==='IDAT')ids.push(d);else if(ty==='IEND')break;off+=12+len;}"
                        + "if(!w||!h||dep!==8||il||(ct!==2&&ct!==6))return Promise.resolve(null);"
                        + "var zl=0;for(i=0;i<ids.length;i++)zl+=ids[i].length;var zb=new Uint8Array(zl),zo=0;"
                        + "for(i=0;i<ids.length;i++){zb.set(ids[i],zo);zo+=ids[i].length;}"
                        + "return inflz(zb).then(function(raw){var bpp=ct===6?4:3,stride=w*bpp,rgb=new Uint8Array(w*h*3),src=0,dst=0;"
                        + "var prev=new Uint8Array(stride);"
                        + "for(var y=0;y<h;y++){if(src+1+stride>raw.length)return null;var f=raw[src++],row=raw.subarray(src,src+stride);src+=stride;"
                        + "if(f===0){if(ct===2)rgb.set(row,dst);else for(var i2=0,o=dst;i2<stride;i2+=4){rgb[o++]=row[i2];rgb[o++]=row[i2+1];rgb[o++]=row[i2+2];}dst+=w*3;prev=row.slice(0,stride);continue;}"
                        + "var rec=new Uint8Array(stride);"
                        + "for(var i2=0;i2<stride;i2++){var a=i2>=bpp?rec[i2-bpp]:0,bb=prev[i2],c=i2>=bpp?prev[i2-bpp]:0,v=row[i2];"
                        + "if(f===1)v+=a;else if(f===2)v+=bb;else if(f===3)v+=(a+bb)>>1;else if(f===4)v+=paeth(a,bb,c);else return null;rec[i2]=v&255;}"
                        + "if(ct===2){rgb.set(rec,dst);dst+=stride;}else{for(i2=0;i2<stride;i2+=4){rgb[dst++]=rec[i2];rgb[dst++]=rec[i2+1];rgb[dst++]=rec[i2+2];}}prev=rec;}"
                        + "return rgb;});}"
                        + "function pxTs(b){return pngRGB(b).then(function(rgb){if(!rgb||rgb.length<12)return null;"
                        + "for(var k=0;k<8;k++)if(rgb[k]!==TPIX[k])return null;"
                        + "var n=new DataView(rgb.buffer,rgb.byteOffset+8,4).getUint32(0);if(n<=0||12+n>rgb.length)return null;"
                        + "var gz=rgb.subarray(12,12+n);if(gz.length<2||gz[0]!==0x1f||gz[1]!==0x8b)return null;"
                        + "return gunz(gz).then(function(o){var ts=new Uint8Array(o);return ts.length&&ts[0]===0x47?ts:null;});});}"
                        + "function unwrapSeg(b){try{"
                        + "var r=webpTs(b);if(r)return Promise.resolve(r);"
                        + "r=iendTs(b);if(r)return Promise.resolve(r);"
                        + "if(b.length>=8&&b[0]===0x89&&b[1]===0x50)return pxTs(b).then(function(t){return t?t:Promise.reject('px');});"
                        + "for(var i=0;i+TRAW.length<b.length;i++){var hit=1;for(var j=0;j<TRAW.length;j++)if(b[i+j]!==TRAW[j]){hit=0;break}"
                        + "if(hit){var t=b.subarray(i+TRAW.length);if(t.length&&t[0]===0x47)return Promise.resolve(t);}}"
                        + "for(i=0;i+TSGZ.length<b.length;i++){hit=1;for(j=0;j<TSGZ.length;j++)if(b[i+j]!==TSGZ[j]){hit=0;break}"
                        + "if(hit)return gunz(b.subarray(i+TSGZ.length)).then(function(o){return new Uint8Array(o)});}"
                        + "if(b.length&&b[0]===0x47)return Promise.resolve(b);"
                        + "}catch(e){}return Promise.reject('raw');}"
                        + "function serve(u){"
                        + "var sig=(typeof AbortSignal!=='undefined'&&AbortSignal.timeout)?AbortSignal.timeout(45000):undefined;"
                        + "fetch(u,{signal:sig}).then(function(r){var ct=r.headers.get('content-type')||'';"
                        + "var isList=/mpegurl|m3u8/i.test(ct)||/\\.m3u8(\\?|$)/i.test(u);"
                        + "if(isList){return r.text().then(function(t){"
                        + "if(t.indexOf('#EXT')<0&&r.status>=400&&!serve.retry){"
                        + "var m=u.match(/^(https?:\\/\\/[^/]+)\\/([^/?#]+)\\//);"
                        + "if(m){serve.retry=1;return fetch(m[1]+'/api/playlist-token?slug='+encodeURIComponent(m[2]))"
                        + ".then(function(r2){return r2.json()}).then(function(j){"
                        + "if(!j||!j.token){AndroidRelay.relayFail(R,'http '+r.status);return;}"
                        + "var u2=u.replace(/([?&])t=[^&]*&?/g,'$1').replace(/[?&]$/,'');"
                        + "u2+=(u2.indexOf('?')<0?'?':'&')+'t='+encodeURIComponent(j.token)+'&_='+Date.now();"
                        + "serve(u2);}).catch(function(){AndroidRelay.relayFail(R,'http '+r.status);});}}"
                        + "if(t.indexOf('#EXT')<0){try{t=atob(t.replace(/\\s/g,''))}catch(e){}}"
                        + "var lines=t.split(/\\r?\\n/).map(function(l){"
                        + "var mm=l.match(/URI=\"([^\"]+)\"/);"
                        + "if(mm){l=l.replace(mm[1],'http://127.0.0.1:'+P+'/relay?u='+btoa(new URL(mm[1],u).href).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')+'&k='+K);}"
                        + "else if(l.length&&l.charAt(0)!=='#'){l='http://127.0.0.1:'+P+'/relay?u='+btoa(new URL(l,u).href).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')+'&k='+K;}"
                        + "return l;});"
                        + "AndroidRelay.relayData(R,btoa(lines.join('\\n')),'application/vnd.apple.mpegurl');"
                        + "});}"
                        + "return r.arrayBuffer().then(function(b){var u8=new Uint8Array(b);"
                        + "return unwrapSeg(u8).then(function(ts){"
                        + "var bin='';for(var i=0;i<ts.length;i+=32768){bin+=String.fromCharCode.apply(null,ts.subarray(i,i+32768));}"
                        + "AndroidRelay.relayData(R,btoa(bin),ct||'video/mp2t');}"
                        + ",function(){var bin='';for(var i=0;i<u8.length;i+=32768){bin+=String.fromCharCode.apply(null,u8.subarray(i,i+32768));}"
                        + "AndroidRelay.relayData(R,btoa(bin),ct||'video/mp2t');});});"
                        + "}).catch(function(e){AndroidRelay.relayFail(R,''+e);});}"
                        + "serve(T);})()";
                wv.evaluateJavascript(js, null);
            });
        } catch (Exception e) {
            try { sock.close(); } catch (Exception ignored) {}
        }
    }

    // ── CDN Smart Link (FCTV/RBTV) ──────────────────────────────────────────
    // Port de CdnSmartLinkManager + RBCrypto.bruDecode de la app oficial:
    // quita 8 chars de prefijo, URL-decode, ROT13 y Base64.
    private static String bruDecode(String s) {
        if (s == null || s.length() <= 8) return null;
        s = s.substring(8);
        try { s = java.net.URLDecoder.decode(s, "utf-8"); } catch (Exception ignored) {}
        StringBuilder rot = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'm') || (c >= 'A' && c <= 'M')) rot.append((char) (c + 13));
            else if ((c >= 'n' && c <= 'z') || (c >= 'N' && c <= 'Z')) rot.append((char) (c - 13));
            else rot.append(c);
        }
        String b64 = rot.toString();
        byte[] raw;
        try {
            raw = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
        } catch (Exception e) {
            try {
                raw = android.util.Base64.decode(b64,
                        android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP);
            } catch (Exception e2) {
                return null;
            }
        }
        try { return new String(raw, "utf-8"); } catch (Exception e) { return null; }
    }

    private static String md5Hex(String s) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("MD5");
            byte[] d = md.digest(s.getBytes("utf-8"));
            StringBuilder h = new StringBuilder(d.length * 2);
            for (byte b : d) h.append(Character.forDigit((b >> 4) & 15, 16))
                    .append(Character.forDigit(b & 15, 16));
            return h.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String rawQueryParam(String url, String name) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("[?&]" + name + "=([^&#]*)").matcher(url);
        return m.find() ? m.group(1) : null;
    }

    // Decodifica un segmento puntero (_ctump/_ctuph) a URLs reales firmadas.
    // _ctump → "REGION:tipo@host,…" (WW = comodín mundial, va primero);
    // _ctuph → path real con _ver y _s1 ya incrustados (descarta el prefijo
    // binario hasta el primer '/'). Cada candidato lleva _s2=md5(file,_ver,00).
    private java.util.List<String> cslCandidates(String url) {
        java.util.List<String> out = new java.util.ArrayList<>();
        try {
            String mp = bruDecode(rawQueryParam(url, "_ctump"));
            String ph = bruDecode(rawQueryParam(url, "_ctuph"));
            if (mp == null || ph == null) return out;
            int slash = ph.indexOf('/');
            if (slash < 0) return out;
            ph = ph.substring(slash);
            java.util.List<String> ww = new java.util.ArrayList<>();
            java.util.List<String> rest = new java.util.ArrayList<>();
            for (String e : mp.split(",")) {
                java.util.regex.Matcher m = java.util.regex.Pattern
                        .compile("([A-Za-z]{2,3}):[a-zA-Z]+@\\s*(\\S+)$").matcher(e.trim());
                if (!m.find()) continue;
                String host = m.group(2).trim();
                if (host.isEmpty()) continue;
                if ("WW".equalsIgnoreCase(m.group(1))) ww.add(host); else rest.add(host);
            }
            ww.addAll(rest);
            for (String host : ww) {
                String real = "https://" + host + ph;
                // SSRF: el host espejo lo controla el CDN remoto vía _ctump —
                // sin filtro minteaba 192.168.x.x/127.0.0.1:8765 y el relay
                // fetcheaba la LAN con el Referer del embed incluido.
                if (isLanUrl(real) || isLoopbackUrl(real) || resolvesToPrivateIp(real)) continue;
                android.net.Uri ru = android.net.Uri.parse(real);
                String path = ru.getPath() != null ? ru.getPath() : "";
                String last = path.contains("/")
                        ? path.substring(path.lastIndexOf('/') + 1) : path;
                String ver = ru.getQueryParameter("_ver");
                String s2 = md5Hex(last + "," + (ver != null ? ver : "") + ",00");
                out.add(real + (real.contains("?") ? "&" : "?") + "_s2=" + s2);
            }
        } catch (Exception ignored) {}
        return out;
    }

    // Sirve un segmento CSL: prueba los hosts candidatos (oficial: máx. 2
    // reintentos) y vuelca los bytes TS al socket de ExoPlayer.
    private boolean serveCslTarget(java.net.Socket sock, String target) {
        java.util.List<String> cands = cslCandidates(target);
        if (cands.isEmpty()) return false;
        String ref = relayReferer;
        for (String cand : cands.subList(0, Math.min(3, cands.size()))) {
            java.net.HttpURLConnection conn = null;
            try {
                conn = (java.net.HttpURLConnection) new java.net.URL(cand).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("User-Agent", RELAY_FETCH_UA);
                if (ref != null) conn.setRequestProperty("Referer", ref);
                if (conn.getResponseCode() != 200) continue;
                java.io.InputStream in = conn.getInputStream();
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                int n;
                // Cap de 16MB como serveDembedTarget: un mirror hostil con
                // cuerpo infinito agotaba el heap (OOM no capturable).
                while ((n = in.read(buf)) > 0) {
                    bos.write(buf, 0, n);
                    if (bos.size() > 16 * 1024 * 1024) break;
                }
                byte[] body = bos.toByteArray();
                if (body.length == 0) continue;
                java.io.OutputStream out = sock.getOutputStream();
                String hdr = "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: "
                        + body.length + "\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes("ISO-8859-1"));
                out.write(body);
                out.flush();
                out.close();
                Log.d(TAG, "CSL seg served: " + body.length + "B");
                return true;
            } catch (Exception e) {
                Log.d(TAG, "CSL fetch failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return false;
    }

    // Sirve cualquier target del relay por petición Java nativa cuando es
    // posible: el relay-WebView muere con TypeError Failed to fetch en CDNs
    // que no devuelven ACAO (CORS) o cuando el segmento es http:// y la
    // página relay es https:// (mixed content) — el caso típico son los
    // segmentos llanos FCTV servidos por el propio host del playlist, que
    // no llevan punteros _ctump y caían al relay-WebView con 502 seguro.
    // Si el CDN exige fingerprint de navegador devuelve false y el flujo
    // cae al relay-WebView como antes.
    private boolean serveNativeTarget(java.net.Socket sock, String target) {
        java.net.HttpURLConnection conn = null;
        try {
            conn = (java.net.HttpURLConnection) new java.net.URL(target).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(25000);
            conn.setRequestProperty("User-Agent", RELAY_FETCH_UA);
            if (relayReferer != null) conn.setRequestProperty("Referer", relayReferer);
            int code = conn.getResponseCode();
            if (code != 200) {
                Log.d(TAG, "native relay skip: http " + code + " " + hostOf(target));
                return false;
            }
            java.io.InputStream in = conn.getInputStream();
            java.io.OutputStream out = sock.getOutputStream();
            String mime = conn.getContentType();
            if (mime == null || mime.isEmpty()) mime = "video/mp2t";
            int clen = conn.getContentLength();
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: " + mime
                    + (clen > 0 ? "\r\nContent-Length: " + clen : "")
                    + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes("ISO-8859-1"));
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
            out.close();
            Log.d(TAG, "native relay served: " + hostOf(target));
            return true;
        } catch (Exception e) {
            Log.d(TAG, "native relay skip: " + e.getMessage());
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // Sirve el playlist firmado /token-… por petición Java y reescribe las
    // líneas (segmentos y URI="…") a URLs loopback del relay — mismo
    // resultado que el serve() del WebView pero sin dependencia de CORS.
    private boolean serveTokenPlaylist(java.net.Socket sock, String target) {
        java.net.HttpURLConnection conn = null;
        try {
            conn = (java.net.HttpURLConnection) new java.net.URL(target).openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            conn.setRequestProperty("User-Agent", RELAY_FETCH_UA);
            if (relayReferer != null) conn.setRequestProperty("Referer", relayReferer);
            if (conn.getResponseCode() != 200) return false;
            java.io.InputStream in = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0 && bos.size() < 512 * 1024) bos.write(buf, 0, n);
            String body = new String(bos.toByteArray(), "utf-8");
            if (!body.contains("#EXT")) return false;
            java.net.URL base = new java.net.URL(target);
            StringBuilder rw = new StringBuilder(body.length() + 1024);
            for (String line : body.split("\r?\n", -1)) {
                java.util.regex.Matcher mm = java.util.regex.Pattern
                        .compile("URI=\"([^\"]+)\"").matcher(line);
                if (mm.find()) {
                    // data:/skd: y otros esquemas no-http — pasan sin tocar
                    // (java.net.URL lanzaría y mataría la playlist entera).
                    String uri = mm.group(1);
                    if (uri.matches("^[a-zA-Z][a-zA-Z0-9+.-]*:.*")
                            && !uri.startsWith("http://") && !uri.startsWith("https://")) {
                        rw.append(line).append('\n');
                        continue;
                    }
                    String abs = new java.net.URL(base, uri).toString();
                    String rel = relayUrlFor(abs);
                    rw.append(line.replace(uri, rel != null ? rel : abs)).append('\n');
                } else if (!line.isEmpty() && line.charAt(0) != '#') {
                    String segLine = line.trim();
                    if (segLine.matches("^[a-zA-Z][a-zA-Z0-9+.-]*:.*")
                            && !segLine.startsWith("http://") && !segLine.startsWith("https://")) {
                        rw.append(line).append('\n');
                        continue;
                    }
                    String abs = new java.net.URL(base, segLine).toString();
                    String rel = relayUrlFor(abs);
                    rw.append(rel != null ? rel : abs).append('\n');
                } else {
                    rw.append(line).append('\n');
                }
            }
            byte[] b = rw.toString().getBytes("utf-8");
            java.io.OutputStream out = sock.getOutputStream();
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: "
                    + b.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes("ISO-8859-1"));
            out.write(b);
            out.flush();
            out.close();
            Log.d(TAG, "token playlist served: " + b.length + "B");
            return true;
        } catch (Exception e) {
            Log.d(TAG, "token playlist fetch failed: " + e.getMessage());
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static final String RELAY_FETCH_UA =
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    // ── dembed edge (DLive/DaddyLive premiumtv) ─────────────────────────────
    // El CDN edge solo sirve el playlist con un token t= de vida corta
    // (~120s, ligado a la IP) minteado con un GET plano a
    // {edge}/api/playlist-token?slug={canal} con Origin/Referer del embed —
    // SIN Turnstile (el reto visual es cosa del player web; la API de tokens
    // es HTTP puro, igual que hacen los resolvers de la comunidad en node).
    // Los segmentos pueden viajar ofuscados como imágenes políglotas (PNG /
    // WebP con el MPEG-TS escondido) para eludir filtros de red.
    private static final String DEMBED_UA =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    // Token cacheado por edge|slug: se renueva a mitad de TTL — cada reload
    // del playlist de ExoPlayer pasa por aquí y mintear en todos ellos
    // martillearía la API (TTL ~120s, reload ~4-6s).
    private static final java.util.Map<String, String> dembedTokenVal =
            new java.util.concurrent.ConcurrentHashMap<>();
    private static final java.util.Map<String, Long> dembedTokenRenewAt =
            new java.util.concurrent.ConcurrentHashMap<>();

    private String dembedEmbedOrigin() {
        // relayReferer es "scheme://host/" del documento embed (dembed.st).
        String ref = relayReferer;
        if (ref == null) return null;
        try {
            java.net.URL u = new java.net.URL(ref);
            return u.getProtocol() + "://" + u.getHost();
        } catch (Exception e) { return null; }
    }

    private String mintDembedToken(String edge, String slug) {
        String key = edge + "|" + slug;
        Long renewAt = dembedTokenRenewAt.get(key);
        String cached = dembedTokenVal.get(key);
        if (cached != null && renewAt != null && System.currentTimeMillis() < renewAt) return cached;
        String origin = dembedEmbedOrigin();
        java.net.HttpURLConnection conn = null;
        try {
            conn = (java.net.HttpURLConnection) new java.net.URL(
                    edge + "/api/playlist-token?slug=" + java.net.URLEncoder.encode(slug, "utf-8"))
                    .openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("User-Agent", DEMBED_UA);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            if (origin != null) {
                conn.setRequestProperty("Origin", origin);
                conn.setRequestProperty("Referer", origin + "/");
            }
            if (conn.getResponseCode() != 200) {
                Log.d(TAG, "dembed mint http " + conn.getResponseCode() + " " + hostOf(edge));
                return cached; // token viejo mejor que nada
            }
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            java.io.InputStream in = conn.getInputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0 && bos.size() < 16384) bos.write(buf, 0, n);
            org.json.JSONObject j = new org.json.JSONObject(new String(bos.toByteArray(), "utf-8"));
            String token = j.optString("token", null);
            if (token == null || token.isEmpty()) return cached;
            int ttl = j.optInt("ttl", 120);
            if (ttl < 20) ttl = 120;
            dembedTokenVal.put(key, token);
            // renovar a mitad de vida — margen para no pillar la caducidad.
            dembedTokenRenewAt.put(key, System.currentTimeMillis() + ttl * 500L);
            Log.d(TAG, "dembed token minted " + hostOf(edge) + " slug=" + slug + " ttl=" + ttl);
            return token;
        } catch (Exception e) {
            Log.d(TAG, "dembed mint err: " + e.getMessage());
            return cached;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // Extracción edge+slug de la URL del playlist: ^host/<slug>/…
    private static String[] dembedEdgeSlug(String target) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("^(https?://[^/]+)/([^/?#]+)/").matcher(target);
        if (!m.find()) return null;
        return new String[]{m.group(1), m.group(2)};
    }

    private static String withDembedToken(String target, String token) {
        String u = target.replaceAll("([?&])t=[^&]*&?", "$1").replaceAll("[?&]$", "");
        if (token != null && !token.isEmpty()) {
            u += (u.contains("?") ? "&" : "?") + "t=" + token;
        }
        u += (u.contains("?") ? "&" : "?") + "_=" + System.currentTimeMillis();
        return u;
    }

    private java.net.HttpURLConnection dembedOpen(String url) throws Exception {
        java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty("User-Agent", DEMBED_UA);
        conn.setRequestProperty("Accept", "*/*");
        String origin = dembedEmbedOrigin();
        if (origin != null) {
            conn.setRequestProperty("Referer", origin + "/");
            conn.setRequestProperty("Origin", origin);
        } else if (relayReferer != null) {
            conn.setRequestProperty("Referer", relayReferer);
        }
        return conn;
    }

    // Playlist o segmento del edge dembed. Devuelve false solo si ni siquiera
    // hubo conexión — el fallback WebView sigue disponible en ese caso.
    private boolean serveDembedTarget(java.net.Socket sock, String target) {
        boolean isPlaylist = target.contains(".m3u8");
        String[] es = dembedEdgeSlug(target);
        java.net.HttpURLConnection conn = null;
        try {
            String fetchUrl = target;
            if (isPlaylist && es != null && es[1].startsWith("premium")) {
                // Proactivo: el edge dembed siempre exige token en playlists —
                // pedirlo antes ahorra el roundtrip del 403 en cada reload.
                String token = mintDembedToken(es[0], es[1]);
                if (token != null) fetchUrl = withDembedToken(target, token);
            }
            conn = dembedOpen(fetchUrl);
            int code = conn.getResponseCode();
            java.io.InputStream in;
            try {
                in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            } catch (Exception e) {
                in = null;
            }
            if (isPlaylist) {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                if (in != null) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0 && bos.size() < 512 * 1024) bos.write(buf, 0, n);
                }
                String body = new String(bos.toByteArray(), "utf-8");
                if (!body.contains("#EXT") && es != null) {
                    // Token inválido/caducado o el primero no venía — forzar
                    // re-minteo ignorando caché y un único reintento.
                    dembedTokenRenewAt.remove(es[0] + "|" + es[1]);
                    String token = mintDembedToken(es[0], es[1]);
                    if (token != null) {
                        conn.disconnect();
                        conn = dembedOpen(withDembedToken(target, token));
                        code = conn.getResponseCode();
                        bos.reset();
                        if (code < 400) {
                            in = conn.getInputStream();
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0 && bos.size() < 512 * 1024) bos.write(buf, 0, n);
                            body = new String(bos.toByteArray(), "utf-8");
                        }
                    }
                }
                if (!body.contains("#EXT")) {
                    Log.d(TAG, "dembed playlist no-playlist http " + code + " " + hostOf(target));
                    return false;
                }
                return servePlaylistRewritten(sock, target, body);
            }
            // Segmento/contenido binario: sniff de las primeras bytes — TS
            // llano (0x47) se sirve en streaming; políglota se bufferiza y
            // desenvuelve.
            if (code != 200 || in == null) {
                Log.d(TAG, "dembed seg http " + code + " " + hostOf(target));
                return false;
            }
            byte[] head = new byte[4096];
            int headLen = 0;
            while (headLen < 16) {
                int r = in.read(head, headLen, 16 - headLen);
                if (r < 0) break;
                headLen += r;
            }
            java.io.OutputStream out = sock.getOutputStream();
            String mime = conn.getContentType();
            if (mime == null || mime.isEmpty() || mime.contains("image")) mime = "video/mp2t";
            boolean plainMp4 = headLen > 8 && head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p';
            boolean plainEbml = headLen > 4 && (head[0] & 0xff) == 0x1a && (head[1] & 0xff) == 0x45
                    && (head[2] & 0xff) == 0xdf && (head[3] & 0xff) == 0xa3;
            if ((headLen >= 1 && head[0] == 0x47) || plainMp4 || plainEbml) {
                // TS llano / mp4 / mkv — streaming directo sin bufferizar.
                int clen = conn.getContentLength();
                String hdr = "HTTP/1.1 200 OK\r\nContent-Type: " + mime
                        + (clen > 0 ? "\r\nContent-Length: " + clen : "")
                        + "\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes("ISO-8859-1"));
                out.write(head, 0, headLen);
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush();
                out.close();
                return true;
            }
            // Políglota: bufferizar entero y desenvolver.
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            bos.write(head, 0, headLen);
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0 && bos.size() < 16 * 1024 * 1024) bos.write(buf, 0, n);
            byte[] raw = bos.toByteArray();
            byte[] ts = unwrapPolyglotTs(raw);
            byte[] payload = ts != null ? ts : raw;
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: "
                    + payload.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes("ISO-8859-1"));
            out.write(payload);
            out.flush();
            out.close();
            if (ts != null) Log.d(TAG, "dembed seg unwrapped: " + raw.length + "B → " + ts.length + "B " + hostOf(target));
            return true;
        } catch (Exception e) {
            Log.d(TAG, "dembed target skip: " + e.getMessage());
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // Reescribe las líneas del playlist (segmentos y URI="…") al loopback del
    // relay y lo sirve a ExoPlayer.
    private boolean servePlaylistRewritten(java.net.Socket sock, String target, String body) {
        try {
            java.net.URL base = new java.net.URL(target);
            StringBuilder rw = new StringBuilder(body.length() + 1024);
            for (String line : body.split("\r?\n", -1)) {
                java.util.regex.Matcher mm = java.util.regex.Pattern
                        .compile("URI=\"([^\"]+)\"").matcher(line);
                if (mm.find()) {
                    // URIs no-http absolutos (data: de claves inline, skd: de
                    // FairPlay): java.net.URL lanza MalformedURLException y
                    // el catch descartaba la playlist ENTERA — dejarlos pasar.
                    String uri = mm.group(1);
                    if (uri.matches("^[a-zA-Z][a-zA-Z0-9+.-]*:.*")
                            && !uri.startsWith("http://") && !uri.startsWith("https://")) {
                        rw.append(line).append('\n');
                        continue;
                    }
                    String abs = new java.net.URL(base, uri).toString();
                    String rel = relayUrlFor(abs);
                    rw.append(line.replace(uri, rel != null ? rel : abs)).append('\n');
                } else if (!line.isEmpty() && line.charAt(0) != '#') {
                    String segLine = line.trim();
                    if (segLine.matches("^[a-zA-Z][a-zA-Z0-9+.-]*:.*")
                            && !segLine.startsWith("http://") && !segLine.startsWith("https://")) {
                        rw.append(line).append('\n');
                        continue;
                    }
                    String abs = new java.net.URL(base, segLine).toString();
                    String rel = relayUrlFor(abs);
                    rw.append(rel != null ? rel : abs).append('\n');
                } else {
                    rw.append(line).append('\n');
                }
            }
            byte[] b = rw.toString().getBytes("utf-8");
            java.io.OutputStream out = sock.getOutputStream();
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: "
                    + b.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes("ISO-8859-1"));
            out.write(b);
            out.flush();
            out.close();
            Log.d(TAG, "dembed playlist served: " + b.length + "B");
            return true;
        } catch (Exception e) {
            Log.d(TAG, "dembed playlist serve err: " + e.getMessage());
            return false;
        }
    }

    // ── desenvoltura de segmentos políglotas (port de unwrap-webp-ts) ──────
    private static final byte[] TPIX = {84, 73, 75, 84, 73, 75, 80, 88};
    private static final byte[] TRAW = {84, 73, 75, 84, 73, 75, 82, 65, 87};
    private static final byte[] TSGZ = {84, 73, 75, 84, 73, 75, 84, 83, 71, 90};

    private static byte[] gunzip(byte[] data, int off) {
        try {
            java.util.zip.GZIPInputStream gz = new java.util.zip.GZIPInputStream(
                    new java.io.ByteArrayInputStream(data, off, data.length - off));
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = gz.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } catch (Exception e) { return null; }
    }

    private static byte[] inflate(byte[] data) {
        try {
            java.util.zip.Inflater inf = new java.util.zip.Inflater();
            inf.setInput(data);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            while (!inf.finished()) {
                int n = inf.inflate(buf);
                if (n <= 0) {
                    if (inf.needsInput() || inf.needsDictionary()) return null;
                    break;
                }
                bos.write(buf, 0, n);
            }
            inf.end();
            return bos.toByteArray();
        } catch (Exception e) { return null; }
    }

    private static boolean asciiEq(byte[] b, int off, String s, boolean le) {
        for (int i = 0; i < s.length(); i++) {
            if (off + i >= b.length || b[off + i] != (byte) s.charAt(i)) return false;
        }
        return true;
    }

    // WebP RIFF: chunk EXIF con el TS entero como payload.
    private static byte[] webpExifTs(byte[] b) {
        if (b.length < 20 || !asciiEq(b, 0, "RIFF", false) || !asciiEq(b, 8, "WEBP", false)) return null;
        int pos = 12;
        while (pos + 8 <= b.length) {
            int size = (b[pos + 4] & 0xff) | ((b[pos + 5] & 0xff) << 8)
                    | ((b[pos + 6] & 0xff) << 16) | ((b[pos + 7] & 0xff) << 24);
            int dataStart = pos + 8;
            int dataEnd = Math.min(dataStart + size, b.length);
            if (asciiEq(b, pos, "EXIF", false)) {
                if (dataEnd - dataStart > 188 && b[dataStart] == 0x47) {
                    return java.util.Arrays.copyOfRange(b, dataStart, dataEnd);
                }
                return null;
            }
            pos = dataEnd + (size & 1);
        }
        return null;
    }

    // PNG: TS concatenado tras el chunk IEND.
    private static byte[] pngIendTs(byte[] b) {
        if (b.length < 16 || (b[0] & 0xff) != 0x89 || (b[1] & 0xff) != 0x50) return null;
        int off = 8;
        while (off + 8 <= b.length) {
            long len = Integer.toUnsignedLong(readU32be(b, off));
            if (len > b.length - off - 12) return null;
            String type = new String(b, off + 4, 4, java.nio.charset.StandardCharsets.US_ASCII);
            off += 8 + (int) len + 4;
            if ("IEND".equals(type)) {
                if (off < b.length && b[off] == 0x47 && off + 188 < b.length && b[off + 188] == 0x47) {
                    return java.util.Arrays.copyOfRange(b, off, b.length);
                }
                return null;
            }
        }
        return null;
    }

    private static int readU32be(byte[] b, int off) {
        return ((b[off] & 0xff) << 24) | ((b[off + 1] & 0xff) << 16)
                | ((b[off + 2] & 0xff) << 8) | (b[off + 3] & 0xff);
    }

    private static int paeth(int a, int b, int c) {
        int p = a + b - c;
        int pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        if (pa <= pb && pa <= pc) return a;
        if (pb <= pc) return b;
        return c;
    }

    // PNG cuyos píxeles codifican "TPIX" + len + gzip(TS). Decode completo:
    // inflate de IDAT, desfiltrado por scanline y extracción RGB.
    private static byte[] pixelsTs(byte[] b) {
        if (b.length < 8 || (b[0] & 0xff) != 0x89 || (b[1] & 0xff) != 0x50) return null;
        int off = 8;
        int w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
        java.io.ByteArrayOutputStream idat = new java.io.ByteArrayOutputStream();
        while (off + 8 <= b.length) {
            int len = readU32be(b, off);
            if (len > b.length - off - 12) return null;
            String type = new String(b, off + 4, 4, java.nio.charset.StandardCharsets.US_ASCII);
            if ("IHDR".equals(type)) {
                w = readU32be(b, off + 8);
                h = readU32be(b, off + 12);
                depth = b[off + 16] & 0xff;
                ctype = b[off + 17] & 0xff;
                interlace = b[off + 20] & 0xff;
            } else if ("IDAT".equals(type)) {
                idat.write(b, off + 8, len);
            } else if ("IEND".equals(type)) {
                break;
            }
            off += 12 + len;
        }
        if (w == 0 || h == 0 || depth != 8 || interlace != 0 || (ctype != 2 && ctype != 6)) return null;
        // Cap de dimensiones ANTES de cualquier allocación: un IHDR hostil
        // (w=h=20000) asignaba >1GB por segmento → OutOfMemoryError (Error,
        // no capturable por catch(Exception)) = crash del proceso.
        if (w > 2048 || h > 2048) return null;
        byte[] raw = inflate(idat.toByteArray());
        if (raw == null) return null;
        int bpp = ctype == 6 ? 4 : 3;
        int stride = w * bpp;
        // Tamaño mínimo de raw verificado antes de reservar el bitmap.
        if ((long) h * (1 + stride) > raw.length) return null;
        byte[] rgb = new byte[w * h * 3];
        int src = 0, dst = 0;
        byte[] prev = new byte[stride];
        for (int y = 0; y < h; y++) {
            if (src + 1 + stride > raw.length) return null;
            int filter = raw[src++] & 0xff;
            byte[] rec = new byte[stride];
            for (int i = 0; i < stride; i++) {
                int a = i >= bpp ? rec[i - bpp] & 0xff : 0;
                int bb = prev[i] & 0xff;
                int c = i >= bpp ? prev[i - bpp] & 0xff : 0;
                int v = raw[src + i] & 0xff;
                if (filter == 1) v += a;
                else if (filter == 2) v += bb;
                else if (filter == 3) v += (a + bb) >> 1;
                else if (filter == 4) v += paeth(a, bb, c);
                else if (filter != 0) return null;
                rec[i] = (byte) (v & 255);
            }
            src += stride;
            if (ctype == 2) {
                System.arraycopy(rec, 0, rgb, dst, stride);
                dst += stride;
            } else {
                for (int i = 0; i < stride; i += 4) {
                    rgb[dst++] = rec[i];
                    rgb[dst++] = rec[i + 1];
                    rgb[dst++] = rec[i + 2];
                }
            }
            prev = rec;
        }
        if (rgb.length < 12) return null;
        for (int k = 0; k < 8; k++) if (rgb[k] != TPIX[k]) return null;
        int n = readU32be(rgb, 8);
        if (n <= 0 || 12 + n > rgb.length) return null;
        byte[] gz = java.util.Arrays.copyOfRange(rgb, 12, 12 + n);
        if (gz.length < 2 || (gz[0] & 0xff) != 0x1f || (gz[1] & 0xff) != 0x8b) return null;
        byte[] ts = gunzip(gz, 0);
        return ts != null && ts.length > 0 && ts[0] == 0x47 ? ts : null;
    }

    // Marcadores TIKTIKRAW (TS llano a continuación) y TIKTIKTSGZ (gzip).
    private static byte[] markerTs(byte[] b, byte[] marker, boolean gz) {
        outer:
        for (int i = 0; i + marker.length < b.length; i++) {
            for (int j = 0; j < marker.length; j++) {
                if (b[i + j] != marker[j]) continue outer;
            }
            int off = i + marker.length;
            if (gz) {
                byte[] ts = gunzip(b, off);
                return ts != null && ts.length > 0 && ts[0] == 0x47 ? ts : null;
            }
            if (off < b.length && b[off] == 0x47) {
                return java.util.Arrays.copyOfRange(b, off, b.length);
            }
            return null;
        }
        return null;
    }

    // Último recurso: escaneo de byte de sync TS (0x47 alineado a 188).
    private static byte[] scanTs(byte[] b) {
        for (int i = 0; i + 188 < b.length; i++) {
            if (b[i] == 0x47 && b[i + 188] == 0x47) {
                return java.util.Arrays.copyOfRange(b, i, b.length);
            }
        }
        return null;
    }

    private static byte[] unwrapPolyglotTs(byte[] b) {
        if (b == null || b.length == 0) return null;
        byte[] r = webpExifTs(b);
        if (r != null) return r;
        r = pngIendTs(b);
        if (r != null) return r;
        r = pixelsTs(b);
        if (r != null) return r;
        r = markerTs(b, TRAW, false);
        if (r != null) return r;
        r = markerTs(b, TSGZ, true);
        if (r != null) return r;
        if (!((b[0] & 0xff) == 0x89 && (b[1] & 0xff) == 0x50)) {
            r = scanTs(b);
            if (r != null) return r;
        }
        return null;
    }

    private String relayUrlFor(String mediaUrl) {
        if (relayPort <= 0) return null;
        String b64 = android.util.Base64.encodeToString(mediaUrl.getBytes(),
                android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP
                        | android.util.Base64.NO_PADDING);
        return "http://127.0.0.1:" + relayPort + "/relay?u=" + b64 + "&k=" + relayToken;
    }

    private static String originOf(String url) {
        try {
            android.net.Uri u = android.net.Uri.parse(url);
            if (u == null || u.getHost() == null) return null;
            return u.getScheme() + "://" + u.getHost() + "/__relay__";
        } catch (Exception e) {
            return null;
        }
    }

    // Clasificación de hosts literales IP. Debe ser PRECISA en ambos
    // sentidos: los fetchers la usan para bloquear (under-match = SSRF a
    // servicios locales), pero shouldUseWarpProxy/shouldWarpWebView la usan
    // como "no proxear → directo" (over-match sobre un host público =
    // bypass del túnel con IP real). Cubre todas las formas que libc
    // resuelve a local además del dotted-quad:
    //   inet_aton: "127.1", "0x7f.0.0.1", "2130706433", octales "0177.1"
    //   IPv6: "[::1]", "[::ffff:127.0.0.1]", "[fe80::x]", "[fc00::x]",
    //         NAT64 64:ff9b::/96, 6to4 2002::/16 y Teredo 2001:0::/32
    //         con la IPv4 embebida clasificada a su vez.
    private static final int IP_NONE = 0, IP_LOOPBACK = 1, IP_LAN = 2, IP_PUBLIC = 3;

    private static int ipv4Class(long v) {
        long b0 = (v >>> 24) & 0xff, b1 = (v >>> 16) & 0xff;
        if (b0 == 0 || b0 == 127) return IP_LOOPBACK;        // this-net, loopback
        if (b0 == 10 || (b0 == 172 && b1 >= 16 && b1 <= 31)
                || (b0 == 192 && b1 == 168) || (b0 == 169 && b1 == 254)
                || (b0 == 100 && (b1 & 0xc0) == 0x40)        // CGNAT 100.64/10
                || (b0 == 198 && (b1 == 18 || b1 == 19))     // benchmarking
                || b0 >= 224)                                // multicast + reserved
            return IP_LAN;
        return IP_PUBLIC;
    }

    // inet_aton: 1-4 grupos, cada uno decimal/octal (leading 0)/hex (0x);
    // el último puede ocupar varios bytes (127.1 = 127.0.0.1). -1 = no IP.
    private static long parseInetAton(String h) {
        String[] parts = h.split("\\.", -1);
        if (parts.length > 4) return -1;
        long v = 0;
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i];
            if (p.isEmpty()) return -1;
            long n;
            try {
                if (p.startsWith("0x") || p.startsWith("0X")) {
                    if (!p.substring(2).matches("[0-9a-fA-F]+")) return -1;
                    n = Long.parseLong(p.substring(2), 16);
                } else if (p.length() > 1 && p.charAt(0) == '0') {
                    if (!p.matches("[0-7]+")) return -1;
                    n = Long.parseLong(p, 8);
                } else {
                    if (!p.matches("\\d+")) return -1;
                    n = Long.parseLong(p, 10);
                }
            } catch (NumberFormatException e) { return -1; }
            if (i == parts.length - 1) {
                int lastBits = 8 * (5 - parts.length);      // n=4→8, n=3→16, n=2→24, n=1→32
                if (n < 0 || n > ((1L << lastBits) - 1)) return -1;
                v = (v << lastBits) | n;
            } else {
                if (n < 0 || n > 0xff) return -1;
                v = (v << 8) | n;
            }
        }
        return v & 0xffffffffL;
    }

    private static long parseDottedQuadStrict(String s) {
        String[] p = s.split("\\.", -1);
        if (p.length != 4) return -1;
        long v = 0;
        for (String x : p) {
            if (!x.matches("\\d{1,3}")) return -1;
            int n = Integer.parseInt(x);
            if (n > 255) return -1;
            v = (v << 8) | n;
        }
        return v;
    }

    // Devuelve los 8 hextets de un literal IPv6 o null. Acepta "::" (una
    // sola vez), zona "%eth0" y cola IPv4 dotted-quad ("::ffff:1.2.3.4").
    private static int[] parseIpv6Groups(String s) {
        s = s.toLowerCase(java.util.Locale.ROOT);
        int pct = s.indexOf('%');
        if (pct >= 0) s = s.substring(0, pct);
        int dc = s.indexOf("::");
        if (dc >= 0 && s.indexOf("::", dc + 1) >= 0) return null;
        String head = dc >= 0 ? s.substring(0, dc) : s;
        String tail = dc >= 0 ? s.substring(dc + 2) : "";
        String[] hp = head.isEmpty() ? new String[0] : head.split(":", -1);
        String[] tp = tail.isEmpty() ? new String[0] : tail.split(":", -1);
        long v4 = -1;
        String[] lastArr = tp.length > 0 ? tp : hp;
        if (lastArr.length > 0 && lastArr[lastArr.length - 1].contains(".")) {
            v4 = parseDottedQuadStrict(lastArr[lastArr.length - 1]);
            if (v4 < 0) return null;
            if (tp.length > 0) tp = java.util.Arrays.copyOf(tp, tp.length - 1);
            else hp = java.util.Arrays.copyOf(hp, hp.length - 1);
        }
        int n = hp.length + tp.length + (v4 >= 0 ? 2 : 0);
        if ((dc < 0 && n != 8) || (dc >= 0 && n >= 8)) return null;
        int[] g = new int[8];
        int idx = 0;
        for (String p : hp) {
            if (!p.matches("[0-9a-f]{1,4}")) return null;
            g[idx++] = Integer.parseInt(p, 16);
        }
        idx = 8 - tp.length - (v4 >= 0 ? 2 : 0);
        for (String p : tp) {
            if (!p.matches("[0-9a-f]{1,4}")) return null;
            g[idx++] = Integer.parseInt(p, 16);
        }
        if (v4 >= 0) {
            g[6] = (int) ((v4 >>> 16) & 0xffff);
            g[7] = (int) (v4 & 0xffff);
        }
        return g;
    }

    private static int ipv6Class(int[] g) {
        boolean head5Zero = true;
        for (int i = 0; i < 5; i++) if (g[i] != 0) { head5Zero = false; break; }
        if (head5Zero && g[5] == 0 && (g[6] == 0 || g[6] == 0xffff)) {
            // ::v4 (compatible, deprecated) o ::ffff:v4 (mapped) y ::1/::
            if (g[6] == 0 && g[7] <= 1) return IP_LOOPBACK;
            return ipv4Class(((long) g[6] << 16) | g[7]);
        }
        if (g[0] == 0x64 && g[1] == 0xff9b && g[2] == 0 && g[3] == 0
                && g[4] == 0 && g[5] == 0)                  // NAT64 64:ff9b::/96
            return ipv4Class(((long) g[6] << 16) | g[7]);
        if (g[0] == 0x2002)                                 // 6to4: v4 = g1.g2
            return ipv4Class(((long) g[1] << 16) | g[2]);
        if (g[0] == 0x2001 && g[1] == 0)                    // Teredo: v4 = ~g6.~g7
            return ipv4Class(((long) (g[6] ^ 0xffff) << 16) | (g[7] ^ 0xffff));
        if ((g[0] & 0xff80) == 0xfe80 || (g[0] & 0xfe00) == 0xfc00)
            return IP_LAN;                                  // fe80::/9 + ULA fc00::/7
        if ((g[0] & 0xff00) == 0xff00) return IP_LAN;       // multicast ff00::/8
        return IP_PUBLIC;
    }

    private static int hostIpClass(String url) {
        String host = Uri.parse(url).getHost();
        if (host == null) return IP_NONE;
        String h = host.toLowerCase(java.util.Locale.ROOT);
        // Trailing dot: "127.0.0.1." resuelve a loopback en getaddrinfo pero
        // el parser devolvía -1 (parte vacía) → IP_NONE → pasaba el filtro
        // SSRF del relay. Normalizar como hace el DNS.
        while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.startsWith("[") || h.indexOf(':') >= 0) {
            int end = h.indexOf(']');
            String inner = h.startsWith("[") && end > 0 ? h.substring(1, end) : h;
            int[] g = parseIpv6Groups(inner);
            return g == null ? IP_NONE : ipv6Class(g);
        }
        long v = parseInetAton(h);
        return v < 0 ? IP_NONE : ipv4Class(v);
    }

    private static boolean isLoopbackUrl(String url) {
        if (url == null) return false;
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            if (host.equals("localhost") || host.endsWith(".localhost")) return true;
            return hostIpClass(url) == IP_LOOPBACK;
        } catch (Exception e) {
            return false;
        }
    }

    // Stream servido desde la LAN (otro OctoStream/SyncServer, DLNA local):
    // por el túnel WARP fallaría — el proxy lo resolvería en su extremo
    // remoto. Misma lista que http.nonProxyHosts del plugin CloudProxy.
    private static boolean isLanUrl(String url) {
        if (url == null) return false;
        try {
            return hostIpClass(url) == IP_LAN;
        } catch (Exception e) {
            return false;
        }
    }

    // Clasifica una InetAddress resuelta reutilizando la lógica de literales.
    private static int inetAddrClass(java.net.InetAddress a) {
        byte[] b = a.getAddress();
        if (b.length == 4) {
            long v = ((long) (b[0] & 0xff) << 24) | ((b[1] & 0xff) << 16)
                    | ((b[2] & 0xff) << 8) | (b[3] & 0xff);
            return ipv4Class(v);
        }
        if (b.length == 16) {
            int[] g = new int[8];
            for (int i = 0; i < 8; i++) g[i] = ((b[i * 2] & 0xff) << 8) | (b[i * 2 + 1] & 0xff);
            return ipv6Class(g);
        }
        return IP_NONE;
    }

    // SSRF por DNS: los filtros isLanUrl/isLoopbackUrl solo inspeccionan
    // literales — un host tipo 127.0.0.1.nip.io/lvh.me/localtest.me (o
    // cualquier DNS rebinding del proveedor) resuelve a loopback/LAN y
    // pasaba el gate del relay. Resolución real + clasificación por hop.
    // Fail-closed: si el DNS falla se trata como privado.
    private static boolean resolvesToPrivateIp(String url) {
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return true;
            if (hostIpClass(url) != IP_NONE) return false; // literal ya clasificado arriba
            for (java.net.InetAddress a : java.net.InetAddress.getAllByName(host)) {
                int cls = inetAddrClass(a);
                if (cls == IP_LAN || cls == IP_LOOPBACK) return true;
            }
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    // Modo playback: expandir el iframe del player a pantalla completa y
    // sacar a pantalla completa cualquier <video> del documento principal.
    // El player embebido queda dentro de un iframe cross-origin — no se puede
    // tocar su DOM, pero llenando el iframe el vídeo ocupa toda la pantalla.
    private void injectPlaybackHelper(WebView view) {
        String js = "javascript:(function(){"
            + "if(window.__pvInit)return;window.__pvInit=1;"
            + "var st=document.createElement('style');st.textContent='"
            + "body{background:#000!important;margin:0!important;padding:0!important}"
            + "iframe[src*=ad],iframe[src*=pop],iframe[src*=banner],iframe[src*=click],"
            + "iframe[src*=traffic],iframe[src*=sponsor],iframe[src*=promo],"
            + "iframe[src*=exoclick],iframe[src*=juicyads],iframe[src*=doubleclick],"
            + "iframe[src*=googlesyndication],ins.adsbygoogle{display:none!important}';"
            + "(document.head||document.documentElement).appendChild(st);"
            + "function expand(){"
            + "  var v=document.querySelector('video');"
            + "  if(v){v.style.cssText='position:fixed!important;top:0!important;left:0!important;"
            + "width:100vw!important;height:100vh!important;z-index:2147483647!important;"
            + "background:#000!important;object-fit:contain!important';"
            + "    try{var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});}catch(e){}"
            + "    if(v.currentTime>0||(!v.paused&&v.readyState>=3)){"
            + "      try{AndroidVideoResolver.onPlaybackStarted()}catch(e){}}}"
            + "  var best=null,ba=0,fs=document.querySelectorAll('iframe');"
            + "  for(var i=0;i<fs.length;i++){var f=fs[i],s=f.src||'';"
            + "    if(!/^https?:/.test(s))continue;"
            + "    if(/ads?|banner|pop|click|traffic|sponsor|promo|doubleclick|googlesyndication|exoclick|juicyads/i.test(s))continue;"
            + "    var r=f.getBoundingClientRect(),a=r.width*r.height;if(a>ba){ba=a;best=f}}"
            + "  if(best){best.style.cssText='position:fixed!important;top:0!important;left:0!important;"
            + "width:100vw!important;height:100vh!important;z-index:2147483646!important;"
            + "border:0!important;background:#000!important';}"
            + "}"
            + "expand();setInterval(expand,1500);"
            + "})();";
        view.evaluateJavascript(js, null);
    }

    private void checkVideoUrl(String url, boolean[] resolved, PluginCall call, String title) {
        if (url == null || url.isEmpty() || resolved[0]) return;
        if (!isVideoUrl(url)) return;
        resolved[0] = true;
        Log.d(TAG, "Embed resolved (intercept): " + hostOf(url));
        String st = getStreamType(url);
        // Extract cookies from the WebView for the video URL's domain
        try {
            embedCookies = android.webkit.CookieManager.getInstance().getCookie(url);
            if (embedCookies != null && !embedCookies.isEmpty()) {
                Log.d(TAG, "Embed cookies extracted: " + embedCookies.length() + " chars");
            }
        } catch (Exception ignored) {}
        JSObject notify = new JSObject();
        notify.put("state", "embed_resolved");
        notify.put("url", url);
        notify.put("streamType", st);
        notifyListeners("playbackState", notify);
        JSObject result = new JSObject();
        result.put("status", "resolved");
        result.put("url", url);
        result.put("streamType", st);
        call.resolve(result);
        mainHandler.post(() -> {
            if (embedDialog != null) {
                try { embedDialog.dismiss(); } catch (Exception ignored) {}
                embedDialog = null;
            }
            String ref = embedReferer;
            String cookies = embedCookies;
            cleanupResolver();
            JSObject headers = new JSObject();
            headers.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
            if (ref != null && !ref.isEmpty()) {
                String origin = ref;
                try {
                    java.net.URL u = new java.net.URL(ref);
                    origin = u.getProtocol() + "://" + u.getHost();
                } catch (Exception ignored) {}
                headers.put("Referer", origin + "/");
                headers.put("Origin", origin);
            }
            // Pass cookies from WebView to ExoPlayer
            if (cookies != null && !cookies.isEmpty()) {
                headers.put("Cookie", cookies);
            }
            currentBypassVpn = false;
            boundToWarp = null;
            openPlayer(url, st, false, null, headers, new JSObject(), title, "vod", null, -1, null, null, 0, 0, null, "", 0, 0, null, -1, null);
        });
    }

    private void injectVideoDetector(WebView view) {
        // CSS: black background, hide everything
        String css = "javascript:(function(){" +
            "var style=document.getElementById('adblock-style');" +
            "if(style)return;" +
            "style=document.createElement('style');" +
            "style.id='adblock-style';" +
            "style.textContent='" +
            "body{background:#000 !important;margin:0 !important;padding:0 !important;}" +
            // Hide ads by URL/class patterns
            "iframe[src*=ad],iframe[src*=pop],iframe[src*=banner],iframe[src*=click]," +
            "iframe[src*=traffic],iframe[src*=sponsor],iframe[src*=promo]," +
            "iframe[src*=exoclick],iframe[src*=juicyads],iframe[src*=trafficjunky]," +
            "iframe[src*=doubleclick],iframe[src*=googlesyndication]," +
            "ins.adsbygoogle,div[id*=google_ads],div[class*=google_ads]," +
            "a[href*=porn],a[href*=xxx],a[href*=adult],a[href*=sex]," +
            "[class*=exoclick],[class*=juicyads],[class*=trafficjunky]," +
            "[id*=exoclick],[id*=juicyads],[id*=trafficjunky]," +
            "[style*=z-index:2147483647],[style*=z-index: 2147483647]" +
            "{display:none !important;}" +
            "';" +
            "document.head.appendChild(style);" +
            "})();";

        // JS: find captcha and play button, move them to a clean overlay, hide everything else
        String js = "javascript:(function(){" +
            // Inyección única por documento: onPageFinished re-inyecta a +2s/+5s
            // y sin guard cada evaluación suma un setInterval más (ANR por flood).
            "if(window._detInstalled)return;window._detInstalled=true;" +
            // Create a clean overlay container
            "if(document.getElementById('resolver-overlay'))return;" +
            "var overlay=document.createElement('div');" +
            "overlay.id='resolver-overlay';" +
            "overlay.style.cssText='position:fixed !important;top:0 !important;left:0 !important;" +
            "width:100% !important;height:100% !important;background:#000 !important;" +
            "z-index:2147483646 !important;display:flex !important;flex-direction:column !important;" +
            "align-items:center !important;justify-content:center !important;gap:20px !important;" +
            "padding:20px !important;box-sizing:border-box !important;';" +
            "document.body.appendChild(overlay);" +
            // Function to scan for captcha and play elements
            "function scanForElements(){" +
            // ALTCHA is proof-of-work — clicking its shadow checkbox starts the
            // solver and the page auto-submits. No user interaction needed.
            "  try{var aw=document.querySelector('altcha-widget');" +
            "  if(aw&&aw.shadowRoot){var acb=aw.shadowRoot.querySelector('input[type=checkbox],input,button');" +
            "  if(acb&&!acb.checked&&!acb.disabled)acb.click();}}catch(e){}" +
            "  // Find captcha: altcha, recaptcha, hcaptcha, or any iframe with captcha" +
            "  var captcha=null;" +
            "  // altcha-widget (VOE uses this)" +
            "  captcha=document.querySelector('altcha-widget,altcha,#altcha,.altcha');" +
            "  if(captcha&&captcha.tagName&&captcha.tagName.toLowerCase().indexOf('altcha')===0)captcha=null;" +
            "  if(!captcha)captcha=document.querySelector('iframe[src*=captcha],iframe[src*=recaptcha],iframe[src*=hcaptcha]');" +
            "  if(!captcha)captcha=document.querySelector('.g-recaptcha,#recaptcha,.h-captcha,#h-captcha');" +
            "  if(!captcha)captcha=document.querySelector('[class*=captcha],[id*=captcha]');" +
            "  if(captcha&&captcha.tagName&&captcha.tagName.toLowerCase().indexOf('altcha')===0)captcha=null;" +
            "  if(!captcha)captcha=document.querySelector('form[action*=access],form[action*=verify],form[action*=check]');" +
            // Find play button
            "  var playBtn=null;" +
            "  var btns=document.querySelectorAll('button,input[type=submit],a.btn,a.play,button.play,[class*=play],[id*=play]');" +
            "  for(var i=0;i<btns.length;i++){" +
            "    var b=btns[i];" +
            "    var txt=(b.textContent||b.value||b.title||'').toLowerCase();" +
            "    if(txt.indexOf('play')>-1||txt.indexOf('reproducir')>-1||txt.indexOf('ver')>-1||" +
            "       txt.indexOf('start')>-1||txt.indexOf('continue')>-1||txt.indexOf('confirm')>-1||" +
            "       b.type==='submit'){" +
            "      playBtn=b;break;" +
            "    }" +
            "  }" +
            // Find any visible video element (not placeholder)
            "  var video=document.querySelector('video');" +
            // If we found captcha or play button, add to overlay
            "  if(captcha&&!document.getElementById('overlay-captcha')){" +
            "    var c=captcha.cloneNode(true);" +
            "    c.id='overlay-captcha';" +
            "    c.style.cssText='display:block !important;visibility:visible !important;opacity:1 !important;';" +
            "    overlay.appendChild(c);" +
            "    // Also move the original to keep it functional" +
            "    captcha.id='original-captcha';" +
            "  }" +
            "  if(playBtn&&!document.getElementById('overlay-play')){" +
            "    var p=playBtn.cloneNode(true);" +
            "    p.id='overlay-play';" +
            "    p.style.cssText='display:block !important;visibility:visible !important;opacity:1 !important;" +
            "    padding:15px 40px !important;font-size:18px !important;cursor:pointer !important;" +
            "    background:#e50914 !important;color:#fff !important;border:none !important;" +
            "    border-radius:8px !important;';" +
            "    p.onclick=function(){playBtn.click();};" +
            "    overlay.appendChild(p);" +
            "  }" +
            // If video found and has src, notify
            "  if(video&&video.src&&video.src.indexOf('blob:')===-1){" +
            "    window.AndroidVideoResolver.onVideoFound(video.src);" +
            "  }" +
            "  // Check video sources" +
            "  var sources=document.querySelectorAll('video source');" +
            "  for(var j=0;j<sources.length;j++){" +
            "    if(sources[j].src)window.AndroidVideoResolver.onVideoFound(sources[j].src);" +
            "  }" +
            "}" +
            "scanForElements();" +
            "var _detN=0;var _detIv=setInterval(function(){if(++_detN>45){clearInterval(_detIv);return;}scanForElements();},2000);" +
            // Also check scripts for video URLs
            "var scripts=document.getElementsByTagName('script');" +
            "for(var i=0;i<scripts.length;i++){" +
            "  var s=scripts[i].textContent||'';" +
            "  var m=s.match(/https?:\\/\\/[^\"'\\s<>]+\\.(?:m3u8|mp4|mkv)[^\"'\\s<>]*/i);" +
            "  if(m&&m[0]) window.AndroidVideoResolver.onVideoFound(m[0]);" +
            "}" +
            // VOE decode: <script type="application/json"> with encoded payload
            // and var a168c='...' pattern. Decodes ROT13 + junk removal + base64 + shift + reverse base64.
            "function voeRot13(s){return s.split('').map(function(c){var x=c.charCodeAt(0);" +
            "if(x>=65&&x<=90)x=(x-65+13)%26+65;else if(x>=97&&x<=122)x=(x-97+13)%26+97;return String.fromCharCode(x);}).join('');}" +
            "function voeDecode(enc){try{" +
            "  var junk=['@$','^^','~@','%?','*~','!!','#&'];" +
            "  var s=voeRot13(enc);" +
            "  for(var i=0;i<junk.length;i++)s=s.split(junk[i]).join('_');" +
            "  s=s.replace(/_/g,'');" +
            "  s=atob(s);" +
            "  s=s.split('').map(function(c){return String.fromCharCode(c.charCodeAt(0)-3);}).join('');" +
            "  s=atob(s.split('').reverse().join(''));" +
            "  var d=JSON.parse(s);" +
            "  return d.source||d.file||d.direct_access_url||'';" +
            "}catch(e){return '';}}" +
            "var jsonScripts=document.querySelectorAll('script[type=\"application/json\"]');" +
            "for(var i=0;i<jsonScripts.length;i++){" +
            "  var enc=jsonScripts[i].textContent.trim();" +
            "  if(enc.startsWith('\"'))enc=enc.slice(1,-1);" +
            "  var src=voeDecode(enc);" +
            "  if(src)window.AndroidVideoResolver.onVideoFound(src);" +
            "}" +
            "var a168=document.querySelector('script:not([type])');" +
            "if(a168){var m=a168.textContent.match(/var\\s+a168c\\s*=\\s*['\"]([^'\"]+)['\"]/);" +
            "  if(m){var src=voeDecode(m[1]);if(src)window.AndroidVideoResolver.onVideoFound(src);}}" +
            // Override fetch/XHR
            "var origFetch=window.fetch;" +
            "window.fetch=function(u,o){" +
            "  if(typeof u==='string'&&(u.indexOf('.m3u8')>-1||u.indexOf('.mp4')>-1))" +
            "    window.AndroidVideoResolver.onVideoFound(u);" +
            "  return origFetch.apply(this,arguments);" +
            "};" +
            "var origOpen=XMLHttpRequest.prototype.open;" +
            "XMLHttpRequest.prototype.open=function(m,u){" +
            "  if(u&&(u.indexOf('.m3u8')>-1||u.indexOf('.mp4')>-1))" +
            "    window.AndroidVideoResolver.onVideoFound(u);" +
            "  return origOpen.apply(this,arguments);" +
            "};" +
            // Override video.src setter
            // origGet/origSet se capturan ANTES de defineProperty: si el get
            // se toma después, devuelve nuestro propio getter y cada lectura
            // de video.src recursa hasta RangeError (página del embed rota).
            "try{" +
            "  var srcDesc=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src');" +
            "  var origSet=srcDesc&&srcDesc.set, origGet=srcDesc&&srcDesc.get;" +
            "  Object.defineProperty(HTMLMediaElement.prototype,'src',{" +
            "    set:function(v){if(origSet)origSet.call(this,v);if(v&&v.indexOf('blob:')===-1&&v.length>0)" +
            "      window.AndroidVideoResolver.onVideoFound(v);}," +
            "    get:function(){return origGet?origGet.call(this):'';}," +
            "    configurable:true" +
            "  });" +
            "}catch(e){}" +
            "})();";
        view.evaluateJavascript(css, null);
        view.evaluateJavascript(js, null);
        // VOE encoded source decoder (AniWorld-Downloader port) - separate injection
        String voeJs = "(function(){" +
            "if(window._voeInstalled)return;window._voeInstalled=true;" +
            "function voeRot13(s){var o='';for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);if(c>=65&&c<=90)c=(c-65+13)%26+65;else if(c>=97&&c<=122)c=(c-97+13)%26+97;o+=String.fromCharCode(c);}return o;}" +
            "function voeB64(s){while(s.length%4)s+='=';try{return atob(s);}catch(e){return '';}}" +
            "function voeShiftBack(s,n){var o='';for(var i=0;i<s.length;i++){o+=String.fromCharCode(s.charCodeAt(i)-n);}return o;}" +
            "function voeIsBait(u){if(!u)return false;var l=u.toLowerCase();return l.indexOf('test-videos')>-1||l.indexOf('big_buck_bunny')>-1||l.indexOf('sample-videos')>-1||l.indexOf('example.com')>-1||l.indexOf('testvideo')>-1||l.indexOf('buckbunny')>-1;}" +
            "function voeDecodeString(enc){var s1=voeRot13(enc);var s2=s1;['@$','^^','~@','%?','*~','!!','#&'].forEach(function(p){s2=s2.split(p).join('_');});s2=s2.replace(/_/g,'');var s3=voeB64(s2);var s4=voeShiftBack(s3,3);var s5=voeB64(s4.split('').reverse().join(''));return JSON.parse(s5);}" +
            "function voeExtractSource(){" +
            "  var html=document.documentElement.outerHTML;" +
            // Method 1: JSON script + voe decode (AniWorld approach)
            "  var blocks=html.match(/<script[^>]*type=[\"']application\\/json[\"'][^>]*>[\\s\\S]*?<\\/script>/g)||[];" +
            "  for(var i=0;i<blocks.length;i++){" +
            "    var raw=blocks[i].replace(/<script[^>]*>/,'').replace(/<\\/script>/,'').trim();" +
            "    try{var decStr=JSON.parse(raw);if(typeof decStr==='string'){var dec=voeDecodeString(decStr);if(dec){console.log('[VoeDecode] source='+(dec.source||'none')+' hls='+(dec.hls||'none')+' file='+(dec.file||'none'));if(dec.source&&!voeIsBait(dec.source))return dec.source;if(dec.hls&&!voeIsBait(dec.hls))return dec.hls;if(dec.file&&!voeIsBait(dec.file))return dec.file;}}}catch(e){console.log('[VoeDecode] error: '+e.message);}" +
            "  }" +
            // Method 2: var a168c (voe-dl method6)
            "  var m=html.match(/var a168c=([^;]+)/);if(m){try{var dec=voeDecodeString(m[1]);if(dec&&dec.source&&!voeIsBait(dec.source))return dec.source;}catch(e){}}" +
            // Method 3: HLS field - not bait
            "  var m2=html.match(/hls[^a-zA-Z]*['\"]([^'\"]+\\.m3u8[^'\"]*)['\"]/);if(m2&&!voeIsBait(m2[1]))return m2[1];" +
            // Method 4: video/source tags - not bait
            "  var vids=document.querySelectorAll('video source,video[src],source[src]');for(var v=0;v<vids.length;v++){var s=vids[v].src||vids[v].getAttribute('src');if(s&&/m3u8|mp4/i.test(s)&&!voeIsBait(s))return s;}" +
            // Method 5: direct mp4/hls patterns - not bait
            "  var m3=html.match(/(?:mp4|hls)['\"]?\\s*:\\s*['\"]([^'\"]+)/);if(m3&&/^https?:/.test(m3[1])&&!voeIsBait(m3[1]))return m3[1];" +
            // Method 6: base64 encoded URL - not bait
            "  var m4=html.match(/['\"](eyJ[A-Za-z0-9+/=]+)['\"]/);if(m4){try{var dec=atob(m4[1]);if(/^https?:/.test(dec)&&/m3u8|mp4/i.test(dec)&&!voeIsBait(dec))return dec;}catch(e){}}" +
            // Method 7: any m3u8 URL - not bait
            "  var m5=html.match(/(https?:\\/\\/[^'\"\\s]+\\.m3u8[^'\"\\s]*)/);if(m5&&!voeIsBait(m5[1]))return m5[1];" +
            // Method 8: any mp4 URL - not bait
            "  var m6=html.match(/(https?:\\/\\/[^'\"\\s]+\\.mp4[^'\"\\s]*)/);if(m6&&!voeIsBait(m6[1]))return m6[1];" +
            "  return null;" +
            "}" +
            "function voeScan(){" +
            "  var html=document.documentElement.outerHTML;" +
            "  var src=voeExtractSource();" +
            "  var hasJson=html.indexOf('application/json')>-1;" +
            "  var hasM3u8=html.indexOf('m3u8')>-1;" +
            "  var hasAltcha=html.indexOf('altcha')>-1;" +
            "  var hasIframe=html.indexOf('iframe')>-1;" +
            "  var hasVideo=html.indexOf('video')>-1;" +
            "  var ifrSrc='';var ifr=document.querySelector('iframe');if(ifr)ifrSrc=ifr.src||'';" +
            "  var smallHtml='';if(html.length<2000)smallHtml=html.substring(0,500);" +
            // Log throttled: solo los 3 primeros scans y luego 1 de cada 15 —
            // cada console.log cruza al hilo UI (Log.d) y el flood provoca ANR.
            "  window._voeScanN=(window._voeScanN||0)+1;" +
            "  if(window._voeScanN<=3||window._voeScanN%15===0)" +
            "  console.log('[VoeScan] len='+html.length+' src='+(src?src.substring(0,80):'none')+' json='+hasJson+' m3u8='+hasM3u8+' altcha='+hasAltcha+' iframe='+hasIframe+' video='+hasVideo+' ifrSrc='+ifrSrc+' html='+smallHtml);" +
            // Follow iframe if page is small and has no video source (voe-dl approach)
            "  if(ifrSrc&&html.length<3000&&!src&&!hasM3u8&&window._iframeFollowed!==ifrSrc){" +
            "    window._iframeFollowed=ifrSrc;" +
            "    console.log('[VoeIframe] following iframe to: '+ifrSrc);" +
            "    window.location.href=ifrSrc;" +
            "  }" +
            "  if(html.length>0&&window._voeLogged!==true){window._voeLogged=true;var body=document.body?document.body.innerHTML.substring(0,800):'nobody';console.log('[VoeBody] '+body);var scripts=document.querySelectorAll('script');var si='';for(var k=0;k<scripts.length&&si.length<500;k++){si+=scripts[k].src+'|'+scripts[k].textContent.substring(0,100)+'||';}console.log('[VoeScripts] '+si);var forms=document.querySelectorAll('form');console.log('[VoeForms] count='+forms.length);for(var f=0;f<forms.length;f++){console.log('[VoeForm'+f+'] action='+forms[f].action+' method='+forms[f].method+' html='+forms[f].outerHTML.substring(0,300));}var btns=document.querySelectorAll('button,input[type=submit],a.btn,a.button');console.log('[VoeBtns] count='+btns.length);for(var b=0;b<btns.length;b++){console.log('[VoeBtn'+b+'] '+btns[b].outerHTML.substring(0,200));}}" +
            // Check ALTCHA state and auto-submit when verified
            "  if(hasAltcha){" +
            "    var aw=document.querySelector('altcha-widget');" +
            "    if(aw&&window._altchaSolving!==true){" +
            "      window._altchaSolving=true;" +
            "      var challengeUrl=aw.getAttribute('challenge');" +
            "      console.log('[VoeAltcha] starting manual solve, challengeUrl='+challengeUrl);" +
            // Click checkbox to trigger widget
            "      var cb=document.querySelector('.altcha input[type=checkbox],input[type=checkbox]');if(cb){console.log('[VoeAltcha] clicking checkbox');cb.click();}" +
            // Manual ALTCHA solver: fetch challenge, compute POW, fill input, submit
            "      if(challengeUrl){" +
            "        fetch(challengeUrl).then(function(r){return r.json();}).then(function(ch){" +
            "          console.log('[VoeAltcha] challenge received: alg='+ch.algorithm+' max='+ch.maxnumber+' salt='+(ch.salt||'').substring(0,20)+' challenge='+(ch.challenge||'').substring(0,20));" +
            "          var salt=ch.salt||'';var challenge=ch.challenge||'';var maxn=ch.maxnumber||1000000;var alg=ch.algorithm||'SHA-256';" +
            "          function hex(b){var h='';var bytes=new Uint8Array(b);for(var i=0;i<bytes.length;i++){h+=('00'+bytes[i].toString(16)).slice(-2);}return h;}" +
            "          function trySolve(n){" +
            "            if(n>maxn){console.log('[VoeAltcha] no solution found in '+maxn+' tries');return Promise.reject('no solution');}" +
            "            var data=new TextEncoder().encode(salt+n);" +
            "            return crypto.subtle.digest(alg,data).then(function(hash){" +
            "              var h=hex(hash);" +
            "              if(h.indexOf(challenge)===0){" +
            "                var solution={algorithm:alg,challenge:challenge,number:n,salt:salt,signature:ch.signature||''};" +
            "                var encoded=btoa(JSON.stringify(solution));" +
            "                var altchaInput=document.querySelector('input[name=altcha]');" +
            "                if(altchaInput){altchaInput.value=encoded;}" +
            "                console.log('[VoeAltcha] SOLVED! nonce='+n+' hash='+h.substring(0,20)+'...');" +
            "                if(window._formSubmitted!==true){" +
            "                  window._formSubmitted=true;" +
            "                  console.log('[VoeAltcha] submitting form with solution');" +
            "                  var f=document.querySelector('form.access-form,form');if(f)f.submit();" +
            "                }" +
            "                return true;" +
            "              }" +
            "              if(n%10000===0)console.log('[VoeAltcha] trying n='+n+' hash='+h.substring(0,20));" +
            "              return trySolve(n+1);" +
            "            });" +
            "          }" +
            "          trySolve(0).catch(function(e){console.log('[VoeAltcha] solve error: '+e);});" +
            "        }).catch(function(e){console.log('[VoeAltcha] fetch challenge error: '+e);});" +
            "      }" +
            "    }" +
            // Also check if altcha got a value from the widget itself
            "    var altchaInput=document.querySelector('input[name=altcha]');" +
            "    if(altchaInput&&altchaInput.value&&altchaInput.value.length>10&&window._formSubmitted!==true){" +
            "      window._formSubmitted=true;console.log('[VoeSubmit] altcha has value, submitting');" +
            "      var f=document.querySelector('form.access-form,form');if(f)f.submit();" +
            "    }" +
            "  }" +
            "  if(src){if(window._voeIv)clearInterval(window._voeIv);window.AndroidVideoResolver.onVideoFound(src);}" +
            "}" +
            "voeScan();" +
            "window._voeIv=setInterval(function(){if(window._voeScanN>90){clearInterval(window._voeIv);return;}voeScan();},1000);" +
            "})();";
        view.evaluateJavascript(voeJs, null);
    }

    private void notifyState(String state, String message) {
        JSObject notify = new JSObject();
        notify.put("state", state);
        if (message != null) notify.put("message", message);
        notifyListeners("playbackState", notify);
    }

    private boolean isVideoUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String lower = url.toLowerCase();
        // Solo http(s): el bridge JS es llamable por páginas embed de terceros
        // y sin esto file:///sdcard/x.mp4 o content:// pasarían el filtro.
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        // Exclude known analytics/tracking domains
        if (lower.contains("jwpltx.com") || lower.contains("doubleclick.net")
            || lower.contains("googletagmanager") || lower.contains("google-analytics")
            || lower.contains("ping.gif") || lower.contains("/track")
            || lower.contains("analytics") || lower.contains("/pixel")) return false;
        // Exclude placeholder/test videos (VOE anti-bot shows Big Buck Bunny)
        if (lower.contains("bigbuckbunny") || lower.contains("test-videos")
            || lower.contains("buck_bunny") || lower.contains("placeholder")) return false;
        // Extract the path (before query string) to check extension
        String path = url;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        String lowerPath = path.toLowerCase();
        // Document pages are never media — provider page URLs like
        // thedaddy.pk/stream/stream-N.php otherwise pass the "/stream/ +
        // long path" rule below and the resolver reports HTML as video.
        if (lowerPath.endsWith(".php") || lowerPath.endsWith(".html")
            || lowerPath.endsWith(".htm") || lowerPath.endsWith(".asp")
            || lowerPath.endsWith(".aspx") || lowerPath.endsWith(".jsp")) return false;
        // Direct video extensions in the PATH (not query params)
        if (lowerPath.endsWith(".m3u8") || lowerPath.endsWith(".mp4") || lowerPath.endsWith(".mkv")) return true;
        if (lowerPath.contains(".m3u8?") || lowerPath.contains(".mp4?")) return true;
        // Google video
        if (lowerPath.contains("videoplayback")) return true;
        // API JSON/protobuf endpoints are never media: FCTV's player page
        // calls /api/stream/detail (protobuf) which trips the "/stream/" +
        // long-path rules below — the embed "resolved" to the API URL and
        // ExoPlayer died on protobuf. probePlaylist still catches real
        // playlists served from /api/ paths by sniffing the body.
        if (lowerPath.contains("/api/")) return false;
        // HLS manifest patterns
        if (lowerPath.contains("/hls/") && lowerPath.endsWith(".m3u8")) return true;
        // Stream URLs with /stream/ path (common in voe, vidhide)
        if (lowerPath.contains("/stream/") && lowerPath.contains("master.m3u8")) return true;
        // VOE/vidhide CDN patterns - URLs with /stream/ and a long hash
        if (lowerPath.contains("/stream/") && lowerPath.length() > 40) return true;
        // URLs ending in /master (HLS without extension)
        if (lowerPath.endsWith("/master")) return true;
        // URLs with index.m3u8
        if (lowerPath.contains("index.m3u8")) return true;
        // VOE CDN: URLs with /hls/ or /dash/ segments
        if (lowerPath.matches(".*/(hls|dash)/[a-z0-9]{20,}.*")) return true;
        return false;
    }

    // Enlaces a ficheros .torrent o magnets — la página del embed los produce
    // al final del flujo de descarga (wolfmax4k: captcha → location.replace al
    // .torrent). No son reproducibles: se entregan a JS para arrancar el
    // engine P2P.
    private boolean isTorrentUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String lower = url.toLowerCase(java.util.Locale.ROOT);
        if (lower.startsWith("magnet:")) return true;
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        int q = lower.indexOf('?');
        if (q >= 0) lower = lower.substring(0, q);
        int h = lower.indexOf('#');
        if (h >= 0) lower = lower.substring(0, h);
        return lower.endsWith(".torrent");
    }

    // El embed navegó a un .torrent/magnet: notificar a JS (arranca el engine
    // P2P y abre ExoPlayer con el loopback) y cerrar el WebView.
    private void resolveEmbedTorrent(String torrentUrl, boolean[] resolved, PluginCall call) {
        if (resolved[0]) return;
        resolved[0] = true;
        Log.d(TAG, "Embed resolved to torrent: " + hostOf(torrentUrl));
        JSObject notify = new JSObject();
        notify.put("state", "embed_torrent");
        notify.put("url", torrentUrl);
        notifyListeners("playbackState", notify);
        JSObject result = new JSObject();
        result.put("status", "torrent");
        result.put("url", torrentUrl);
        call.resolve(result);
        mainHandler.post(() -> {
            if (embedDialog != null) {
                try { embedDialog.dismiss(); } catch (Exception ignored) {}
                embedDialog = null;
            }
            cleanupResolver();
        });
    }

    // Host (y puerto) de una URL para logs: las URLs de stream llevan tokens
    // firmados en query params que no deben acabar en logcat.
    private static String hostOf(String url) {
        if (url == null) return "?";
        try {
            android.net.Uri uri = android.net.Uri.parse(url);
            String h = uri.getHost();
            if (h == null) return "?";
            int p = uri.getPort();
            return p > 0 ? h + ":" + p : h;
        } catch (Exception e) { return "?"; }
    }

    // Igual que hostOf pero para mensajes de excepción destinados a la UI/JS:
    // las HttpDataSourceException incrustan el dataSpec.uri entero (tokens
    // firmados incluidos) — sustituir cada URL por su host.
    private static String scrubMsgUrls(String msg) {
        if (msg == null || msg.indexOf("http") < 0) return msg;
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("https?://\\S+").matcher(msg);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            m.appendReplacement(sb,
                java.util.regex.Matcher.quoteReplacement(hostOf(m.group(0))));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private String getStreamType(String url) {
        if (url == null) return "mp4";
        String lower = url.toLowerCase();
        if (lower.contains(".m3u8")) return "hls";
        if (lower.contains(".mpd")) return "dash";
        return "mp4";
    }

    private void cleanupResolver() {
        // El diálogo fullscreen negro vive ligado al resolver: si se limpia el
        // WebView sin cerrarlo, queda una pantalla negra modal y isActive()
        // devuelve true para siempre. Null ANTES de dismiss: su
        // OnDismissListener llama a cleanupResolver() y recursaría.
        if (embedDialog != null) {
            Dialog d = embedDialog;
            embedDialog = null;
            try { d.dismiss(); } catch (Exception ignored) {}
        }
        if (resolverWebView != null) {
            try {
                resolverWebView.stopLoading();
                resolverWebView.destroy();
            } catch (Exception ignored) {}
            resolverWebView = null;
        }
        embedCookies = null;
        // embedReferer también: un embed que intercepta media en su primera
        // navegación (antes de onPageFinished) firmaba ExoPlayer con el
        // Referer/Origin del embed ANTERIOR → 403 del CDN.
        embedReferer = null;
        embedOverlay = null;
        embedCursor = null;
        embedCursorX = 0f;
        embedCursorY = 0f;
    }

    @PluginMethod
    public void getLogs(PluginCall call) {
        call.resolve(new JSObject().put("logs", OctoLog.dump()));
    }

    @PluginMethod
    public void play(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri parsedUrl = Uri.parse(url);
        String scheme = parsedUrl.getScheme();
        // content:// y file:// solo se aceptan cuando JS lo pide explícitamente
        // (opción "Abrir desde USB"): las URLs de plugins siguen a http(s).
        boolean localFile = call.getBoolean("localFile", false);
        boolean schemeOk = scheme != null && (scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https")
                || (localFile && (scheme.equalsIgnoreCase("content") || scheme.equalsIgnoreCase("file"))));
        if (!schemeOk) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }

        String streamType = call.getString("streamType", "hls");
        OctoLog.i("PLAY", "reproducción solicitada | tipo=" + streamType
                + " modo=" + call.getString("mode", "vod")
                + " host=" + hostOf(url)
                + (call.getString("title", "").isEmpty() ? "" : " titulo=" + call.getString("title", "")));
        boolean direct = call.getBoolean("direct", false);
        boolean bypassVpn = call.getBoolean("bypassVpn", false);
        // Con el kill-switch armado, los flags direct/bypassVpn de JS no
        // pueden pedir salida en claro — mismas reglas que los bypass de
        // recovery (isFailClosed).
        if (com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()) { direct = false; bypassVpn = false; }
        final boolean directFinal = direct;
        final boolean bypassVpnFinal = bypassVpn;
        final Boolean requestedWarpBound = call.getBoolean("warpBound");
        String licenseUrl = call.getString("licenseUrl", null);
        JSONObject clearKeysJson = call.getObject("clearKeys", null);
        if (clearKeysJson != null && clearKeysJson.length() > 0) {
            // ClearKey embebido: viaja por licenseUrl con esquema propio para
            // reutilizar el threading existente (openPlayer/buildMediaSource).
            licenseUrl = "clearkey:" + clearKeysJson.toString();
        }
        final String licenseUrlFinal = licenseUrl;
        JSONObject headersJson = call.getObject("headers", new JSObject());
        JSONObject drmHeadersJson = call.getObject("drmHeaders", new JSObject());
        String title = call.getString("title", "");
        String mode = call.getString("mode", "vod");
        if (!mode.equals("live") && !mode.equals("vod") && !mode.equals("youtube")) mode = "vod";
        final String playerModeForCall = mode;
        double startTimeSec = call.getDouble("startTime", 0.0);

        // Live TV zapping: lista de canales (nombres) + índice actual + EPG
        JSONArray channels = call.getArray("channels", null);
        int chanIndex = call.getInt("channelIndex", -1);
        String epgNowStr = call.getString("epgNow", null);
        String epgNextStr = call.getString("epgNext", null);
        long epgStart = call.getDouble("epgStart", 0.0).longValue();
        long epgEnd = call.getDouble("epgEnd", 0.0).longValue();
        String logo = call.getString("logo", null);
        String imdbId = call.getString("imdbId", "");
        int mediaSeason = call.getInt("season", 0);
        int mediaEpisode = call.getInt("episode", 0);

        // Series: lista de episodios de la temporada para el panel lateral
        // del player (botón de episodios → zap de episodios).
        JSONArray episodes = call.getArray("episodes", null);
        int epIndex = call.getInt("episodeIndex", -1);
        // Catálogo de temporadas completo: chips T1/T2… en el panel para
        // cambiar de temporada sin salir del player (evento seasonSelected).
        JSONArray seasons = call.getArray("seasons", null);

        // Marcadores guardados (segundos) → puntos en la seekbar.
        bookmarkSecs.clear();
        bookmarksAppliedForDur = -1;
        JSONArray bookmarks = call.getArray("bookmarks", null);
        if (bookmarks != null) {
            for (int i = 0; i < bookmarks.length(); i++) {
                bookmarkSecs.add(Math.max(0, bookmarks.optLong(i, -1)));
            }
            bookmarkSecs.removeIf(s -> s < 0);
        }

        boolean longBuf = call.getBoolean("longBuffering", false);
        // CDNs rápidos/adaptativos (YouTube): arrancar con menos buffer
        // para adelantar el primer frame.
        boolean fastStartFlag = call.getBoolean("fastStart", false);
        String loadText = call.getString("loadingText", null);

        // Subtítulos del proveedor (YouTube etc.): [{url, lang, label, mimeType, autoGenerated}]
        JSONArray subsJson = call.getArray("subtitles", null);
        final List<MediaItem.SubtitleConfiguration> subs = new ArrayList<>();
        // Subs locales (SAF/USB o data: pre-leído por JS): nunca entran al
        // MediaSource — una lectura lenta del provider dejaría el vídeo en
        // buffering eterno. Se aplican como overlay (applyExternalCues).
        final List<String> overlaySubUris = new ArrayList<>();
        if (subsJson != null) {
            for (int i = 0; i < subsJson.length(); i++) {
                JSONObject s = subsJson.optJSONObject(i);
                if (s == null) continue;
                String subUrl = s.optString("url", "");
                // http(s) para subs de plugins; content://file:// y data:
                // solo en la ruta localFile (el nativo lee SAF en background).
                boolean isLocalSub = subUrl.startsWith("content://") || subUrl.startsWith("file://")
                        || subUrl.startsWith("data:");
                if (subUrl.isEmpty() || !(subUrl.startsWith("http://") || subUrl.startsWith("https://")
                        || (localFile && isLocalSub))) continue;
                if (localFile && isLocalSub) {
                    overlaySubUris.add(subUrl);
                    continue;
                }
                String mime = s.optString("mimeType", "").toLowerCase(java.util.Locale.ROOT);
                // Sin mime conocido, inferir por extensión — un XML/srv3 de
                // provider etiquetado TTML a ciegas lanzaba ParserException
                // dentro del MergingMediaSource y tumbaba TODO el playback
                // (setTreatLoadErrorsAsEndOfStream solo cubre errores de
                // carga, no de parseo). Pista irreconocible = se omite.
                String u = subUrl.toLowerCase(java.util.Locale.ROOT);
                String subMime = mime.contains("vtt") || u.endsWith(".vtt") ? androidx.media3.common.MimeTypes.TEXT_VTT
                        : mime.contains("srt") || mime.contains("subrip") || u.endsWith(".srt") ? androidx.media3.common.MimeTypes.APPLICATION_SUBRIP
                        : mime.contains("ssa") || mime.contains("ass") || u.endsWith(".ass") || u.endsWith(".ssa") ? androidx.media3.common.MimeTypes.TEXT_SSA
                        : mime.contains("ttml") || mime.contains("dfxp") || u.endsWith(".ttml") || u.endsWith(".dfxp") ? androidx.media3.common.MimeTypes.APPLICATION_TTML
                        : null;
                if (subMime == null) continue;
                String label = s.optString("label", "");
                String lang = s.optString("lang", "");
                if (label.isEmpty()) label = lang.isEmpty() ? "Subtítulos" : lang.toUpperCase(java.util.Locale.ROOT);
                if (s.optBoolean("autoGenerated", false)) label += " (auto)";
                subs.add(new MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
                        .setMimeType(subMime)
                        .setLanguage(lang.isEmpty() ? null : lang)
                        .setLabel(label)
                        .build());
            }
        }

        Log.i(TAG, "playStream called: host=" + hostOf(url) + " streamType=" + streamType + " headers=" + (headersJson.length() > 0 ? "custom" : "none"));

        // Add matching cookies from the global CookieManager (CapacitorHttp / WebView)
        // for the target domain. This lets token-locked CDNs (Fastream, Voe) receive
        // the same session cookies on the master.m3u8 that were set on the embed page.
        try {
            android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
            String cookies = cm.getCookie(url);
            if (cookies != null && !cookies.isEmpty() && (headersJson == null || !headersJson.has("Cookie"))) {
                headersJson.put("Cookie", cookies);
                Log.d(TAG, "Injected CookieManager cookies: " + cookies.length() + " chars");
            }
        } catch (Exception ignored) {}

        final long requestId = playRequestId.incrementAndGet();
        Runnable open = () -> {
            if (requestId != playRequestId.get()) {
                call.reject("Playback request superseded");
                return;
            }
            try {
                boundToWarp = requestedWarpBound;
                providerSubConfigs = subs.isEmpty() ? null : subs;
                longBuffering = longBuf;
                fastStart = fastStartFlag;
                streamLoadingText = loadText != null && !loadText.isEmpty() ? loadText : "Cargando enlace…";
                currentBypassVpn = bypassVpnFinal;
                // ANTES de openPlayer: un prepare que llega a READY en el
                // mismo tick (manifiesto cacheado/fichero local) consumía el
                // seek antes de que pendingSeekMs existiera → resume perdido.
                if (startTimeSec > 0) {
                    pendingSeekMs = (long) (startTimeSec * 1000);
                }
                openPlayer(url, streamType, directFinal, licenseUrlFinal, headersJson, drmHeadersJson, title,
                           playerModeForCall, channels, chanIndex, epgNowStr, epgNextStr, epgStart, epgEnd,
                           logo, imdbId, mediaSeason, mediaEpisode, episodes, epIndex, seasons);
                if (!overlaySubUris.isEmpty()) applyLocalOverlaySubtitles(overlaySubUris);
                call.resolve(new JSObject().put("status", "playing"));
            } catch (Throwable e) {
                // Throwable, no Exception: un OutOfMemoryError del segundo
                // inflate (o InternalError del codec init) escapaba del catch
                // y mataba el proceso en el hilo principal, con la promesa
                // JS colgada.
                // Log only the message, not the full stack trace (avoids StackOverflow
                // when the exception has a circular cause chain from PlayerView inflation)
                Log.e(TAG, "Error opening player: " + e.getMessage());
                // Un fallo a mitad de openPlayer (tras dialog.show() o
                // player.build()) dejaba diálogo negro + estado parcial.
                try { closePlayer(); } catch (Exception ignored) {}
                call.reject("Failed to open player: " + e.getMessage());
            }
        };
        mainHandler.post(open);
    }

    /**
     * Picker de archivos del sistema (SAF) filtrado a vídeo. Lista USB/OTG,
     * SD y providers cloud; la URI devuelta conserva permiso de lectura
     * persistible y se reproduce con play({url, localFile:true}).
     */
    @PluginMethod
    public void pickVideo(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        // Algunos providers etiquetan .mkv/.ts como octet-stream.
        intent.putExtra(Intent.EXTRA_MIME_TYPES,
                new String[] { "video/*", "application/octet-stream" });
        // Multi-selección: el usuario puede marcar vídeo + .srt del tirón —
        // JS clasifica los archivos y engancha el subtítulo automáticamente.
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "pickVideoResult");
    }

    /**
     * Picker SAF para subtítulos externos (.srt/.vtt). Los providers no
     * etiquetan bien los .srt — se aceptan varios mime types comunes.
     */
    @PluginMethod
    public void pickSubtitle(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES,
                new String[] { "application/x-subrip", "application/x-subtitle",
                        "text/x-subrip", "text/vtt", "text/plain",
                        "application/octet-stream" });
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "pickSubtitleResult");
    }

    /**
     * Picker SAF de CARPETA (OPEN_DOCUMENT_TREE) para elegir el destino de
     * descargas. Vive aquí porque el activity-result de este plugin está
     * probado en dispositivos; torrent-engine solo persiste la URI elegida.
     * Devuelve {uri: "content://.../tree/..."} con permiso persistible.
     */
    @PluginMethod
    public void pickFolder(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickFolderResult");
        } catch (Exception e) {
            call.reject("No hay selector de carpetas disponible: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            Uri uri = result != null && result.getData() != null ? result.getData().getData() : null;
            Log.i(TAG, "pickFolder result: uri=" + uri);
            if (uri == null) { call.reject("cancelled"); return; }
            try {
                getContext().getContentResolver().takePersistableUriPermission(uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("No se pudo usar la carpeta: " + t.getMessage());
        }
    }

    /**
     * Exportar configuración: diálogo "Guardar como" del sistema (SAF
     * CREATE_DOCUMENT) — el usuario elige dónde escribir el JSON (USB,
     * Descargas, Drive…). El contenido llega como string en "content".
     */
    @PluginMethod
    public void exportConfig(PluginCall call) {
        String content = call.getString("content", "{}");
        // El filename va a DISPLAY_NAME/EXTRA_TITLE — separadores de path
        // fuera por higiene (MediaStore los tolera, pero no hacen falta).
        String name = call.getString("filename", "octostream-backup.json")
                .replaceAll("[/\\\\]", "_");
        // API 29+: escritura directa en MediaStore.Downloads, SIN picker SAF.
        // El picker dejaba una ventana mortal: Android mata el proceso con
        // DocumentsUI en primer plano (poco RAM / "Don't keep activities") y
        // el ActivityCallback nunca llega — el documento queda creado a 0
        // bytes. Con MediaStore no hay picker ni resultado que perder.
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            try {
                exportViaMediaStore(call, content, name);
                return;
            } catch (Exception e) {
                Log.w(TAG, "exportConfig mediastore: " + e.getMessage() + " — fallback SAF");
            }
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, name);
        // Limpia un export anterior abortado (proceso muerto con el picker
        // abierto deja el temporal y la preferencia huérfanos).
        cleanupPendingExportFile();
        // El contenido se vuelca a un temporal ANTES de abrir el picker: el
        // PluginCall no garantiza conservar args grandes tras el round-trip
        // de la actividad (proceso en background, call evictada) — leer
        // "content" en el callback producía archivos de 0 bytes.
        String tmpPath = null;
        try {
            java.io.File tmp = java.io.File.createTempFile("octo-export-", ".json",
                getContext().getCacheDir());
            try (java.io.FileOutputStream fos = new java.io.FileOutputStream(tmp)) {
                fos.write(content.getBytes("UTF-8"));
            }
            tmpPath = tmp.getAbsolutePath();
        } catch (Exception e) {
            Log.w(TAG, "exportConfig temp: " + e.getMessage());
        }
        getContext().getSharedPreferences("octostream_exo", Context.MODE_PRIVATE)
            .edit().putString("pending_export", tmpPath == null ? "" : tmpPath).apply();
        startActivityForResult(call, intent, "exportConfigResult");
    }

    /**
     * Export directo a Descargas/OctoStream vía MediaStore (API 29+):
     * IS_PENDING mientras se escribe y se publica al final. Sin picker,
     * sin permisos y sin ventana de muerte del proceso.
     */
    private void exportViaMediaStore(PluginCall call, String content, String name) throws Exception {
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/json");
        cv.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, "Download/OctoStream");
        cv.put(android.provider.MediaStore.Downloads.IS_PENDING, 1);
        Uri uri = getContext().getContentResolver().insert(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) throw new IllegalStateException("mediastore insert null");
        try (java.io.OutputStream out = getContext().getContentResolver().openOutputStream(uri)) {
            if (out == null) throw new IllegalStateException("openOutputStream null");
            out.write(content.getBytes("UTF-8"));
            out.flush();
        }
        cv.clear();
        cv.put(android.provider.MediaStore.Downloads.IS_PENDING, 0);
        getContext().getContentResolver().update(uri, cv, null, null);
        JSObject ret = new JSObject();
        ret.put("saved", true);
        ret.put("uri", uri.toString());
        call.resolve(ret);
    }

    /**
     * Copia de seguridad automática diaria: escribe Download/OctoStream/
     * octostream-auto-<fecha>.json (una por día, se sobrescribe si ya existe)
     * y poda las octostream-auto-* más viejas conservando las 7 recientes.
     * Sin picker, sin permisos (MediaStore en API 29+; app-specific dir en
     * las anteriores). Pensada para llamarse en segundo plano — nunca abre UI.
     */
    @PluginMethod
    public void writeAutoBackup(PluginCall call) {
        String content = call.getString("content", "{}");
        String day = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
        String name = "octostream-auto-" + day + ".json";
        try {
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                writeAutoBackupMediaStore(content, name);
            } else {
                writeAutoBackupLegacy(content, name);
            }
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("filename", name);
            call.resolve(ret);
        } catch (Exception e) {
            Log.w(TAG, "writeAutoBackup: " + e.getMessage());
            call.reject("writeAutoBackup: " + e.getMessage(), e);
        }
    }

    private static final int AUTO_BACKUP_KEEP = 7;

    private void writeAutoBackupMediaStore(String content, String name) throws Exception {
        android.content.ContentResolver cr = getContext().getContentResolver();
        // Si ya existe la copia de hoy la borramos antes de reescribir —
        // insert duplicaría el nombre (MediaStore lo permite en Downloads).
        deleteMediaStoreBackup(cr, name);
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/json");
        cv.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, "Download/OctoStream");
        cv.put(android.provider.MediaStore.Downloads.IS_PENDING, 1);
        Uri uri = cr.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) throw new IllegalStateException("mediastore insert null");
        try (java.io.OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new IllegalStateException("openOutputStream null");
            out.write(content.getBytes("UTF-8"));
            out.flush();
        }
        cv.clear();
        cv.put(android.provider.MediaStore.Downloads.IS_PENDING, 0);
        cr.update(uri, cv, null, null);
        pruneMediaStoreBackups(cr);
    }

    private void deleteMediaStoreBackup(android.content.ContentResolver cr, String displayName) {
        try (android.database.Cursor c = cr.query(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{android.provider.MediaStore.Downloads._ID},
                android.provider.MediaStore.Downloads.DISPLAY_NAME + "=? AND " +
                    android.provider.MediaStore.Downloads.RELATIVE_PATH + " LIKE ?",
                new String[]{displayName, "Download/OctoStream%"}, null)) {
            while (c != null && c.moveToNext()) {
                long id = c.getLong(0);
                Uri item = android.content.ContentUris.withAppendedId(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, id);
                try { cr.delete(item, null, null); } catch (Exception e) {
                    Log.w(TAG, "deleteMediaStoreBackup item: " + e.getMessage());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "deleteMediaStoreBackup query: " + e.getMessage());
        }
    }

    // Borra las octostream-auto-* más viejas dejando las AUTO_BACKUP_KEEP
    // recientes. Los archivos creados por la propia app se pueden borrar
    // sin permiso ni confirmación en API 29+.
    private void pruneMediaStoreBackups(android.content.ContentResolver cr) {
        java.util.List<Long> ids = new java.util.ArrayList<>();
        java.util.List<Long> dates = new java.util.ArrayList<>();
        try (android.database.Cursor c = cr.query(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{android.provider.MediaStore.Downloads._ID,
                        android.provider.MediaStore.Downloads.DATE_MODIFIED},
                android.provider.MediaStore.Downloads.DISPLAY_NAME + " LIKE ? AND " +
                    android.provider.MediaStore.Downloads.RELATIVE_PATH + " LIKE ?",
                new String[]{"octostream-auto-%", "Download/OctoStream%"},
                android.provider.MediaStore.Downloads.DATE_MODIFIED + " DESC")) {
            while (c != null && c.moveToNext()) {
                ids.add(c.getLong(0));
                dates.add(c.getLong(1));
            }
        } catch (Exception e) {
            Log.w(TAG, "pruneMediaStoreBackups query: " + e.getMessage());
            return;
        }
        for (int i = AUTO_BACKUP_KEEP; i < ids.size(); i++) {
            Uri item = android.content.ContentUris.withAppendedId(
                    android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, ids.get(i));
            try { cr.delete(item, null, null); } catch (Exception e) {
                Log.w(TAG, "pruneMediaStoreBackups delete: " + e.getMessage());
            }
        }
    }

    // API <29: sin MediaStore.Downloads. Se escribe en el directorio externo
    // privado de la app (visible desde un explorador en Android/data) con la
    // misma rotación.
    private void writeAutoBackupLegacy(String content, String name) throws Exception {
        java.io.File base = getContext().getExternalFilesDir(null);
        if (base == null) base = getContext().getFilesDir();
        java.io.File dir = new java.io.File(base, "backups");
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("mkdirs backups");
        java.io.File out = new java.io.File(dir, name);
        try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
            fos.write(content.getBytes("UTF-8"));
        }
        java.io.File[] all = dir.listFiles((d, n) -> n.startsWith("octostream-auto-"));
        if (all != null && all.length > AUTO_BACKUP_KEEP) {
            java.util.Arrays.sort(all, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (int i = AUTO_BACKUP_KEEP; i < all.length; i++) {
                if (!all[i].delete()) Log.w(TAG, "writeAutoBackupLegacy prune: " + all[i].getName());
            }
        }
    }

    /**
     * Importar configuración: picker SAF de un archivo JSON. Devuelve
     * {content} con el texto del archivo (tope 32 MB — un backup con
     * historial largo, posiciones localpos_* y varios perfiles puede
     * superar los 4 MB originales).
     */
    @PluginMethod
    public void importConfig(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES,
                new String[] { "application/json", "text/plain", "application/octet-stream" });
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "importConfigResult");
    }

    private void clearPendingExport() {
        getContext().getSharedPreferences("octostream_exo", Context.MODE_PRIVATE)
            .edit().remove("pending_export").apply();
    }

    private void cleanupPendingExportFile() {
        try {
            String p = getContext().getSharedPreferences("octostream_exo", Context.MODE_PRIVATE)
                .getString("pending_export", "");
            if (p != null && !p.isEmpty()) new java.io.File(p).delete();
        } catch (Throwable ignored) {}
        clearPendingExport();
    }

    @ActivityCallback
    private void exportConfigResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result != null && result.getData() != null ? result.getData().getData() : null;
        if (uri == null) { cleanupPendingExportFile(); call.reject("cancelled"); return; }
        // Fuente prioritaria: el temporal preparado antes del picker. Solo si
        // no existe (p. ej. falló createTempFile) se usa el arg del call.
        String tmpPath = getContext().getSharedPreferences("octostream_exo", Context.MODE_PRIVATE)
            .getString("pending_export", "");
        java.io.InputStream in = null;
        try {
            if (tmpPath != null && !tmpPath.isEmpty() && new java.io.File(tmpPath).isFile()) {
                in = new java.io.FileInputStream(tmpPath);
            }
        } catch (Exception ignored) {}
        try (java.io.OutputStream out = getContext().getContentResolver().openOutputStream(uri)) {
            if (out == null) { cleanupPendingExportFile(); call.reject("no se pudo abrir el destino"); return; }
            if (in != null) {
                byte[] buf = new byte[65536];
                int r;
                while ((r = in.read(buf)) >= 0) out.write(buf, 0, r);
            } else {
                String content = call.getString("content", "{}");
                out.write(content.getBytes("UTF-8"));
            }
            out.flush();
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("error escribiendo: " + e.getMessage());
        } finally {
            try { if (in != null) in.close(); } catch (Exception ignored) {}
            cleanupPendingExportFile();
        }
    }

    @ActivityCallback
    private void importConfigResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result != null && result.getData() != null ? result.getData().getData() : null;
        if (uri == null) { call.reject("cancelled"); return; }
        try (java.io.InputStream in = getContext().getContentResolver().openInputStream(uri);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (in == null) { call.reject("no se pudo abrir el archivo"); return; }
            byte[] buf = new byte[16384];
            int total = 0, r;
            while ((r = in.read(buf)) >= 0) {
                total += r;
                if (total > 32 * 1024 * 1024) { call.reject("archivo demasiado grande"); return; }
                bos.write(buf, 0, r);
            }
            JSObject ret = new JSObject();
            ret.put("content", bos.toString("UTF-8"));
            ret.put("name", describeUri(uri).getString("name"));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("error leyendo: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickVideoResult(PluginCall call, ActivityResult result) {
        resolvePickedUri(call, result);
    }

    @ActivityCallback
    private void pickSubtitleResult(PluginCall call, ActivityResult result) {
        resolvePickedUri(call, result);
    }

    private void resolvePickedUri(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result != null ? result.getData() : null;
        java.util.List<Uri> uris = new ArrayList<>();
        if (data != null && data.getClipData() != null) {
            android.content.ClipData clip = data.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        }
        Uri single = data != null ? data.getData() : null;
        if (single != null) uris.add(single);
        if (uris.isEmpty()) {
            call.reject("cancelled");
            return;
        }
        com.getcapacitor.JSArray files = new com.getcapacitor.JSArray();
        for (Uri uri : uris) {
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                        uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {}
            files.put(describeUri(uri));
        }
        JSObject ret = new JSObject();
        ret.put("files", files);
        // Compat: primera selección también en los campos planos.
        JSObject first = describeUri(uris.get(0));
        ret.put("uri", first.optString("uri"));
        ret.put("name", first.optString("name"));
        ret.put("size", first.optLong("size"));
        call.resolve(ret);
    }

    private JSObject describeUri(Uri uri) {
        String name = "";
        long size = -1;
        try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int si = c.getColumnIndex(OpenableColumns.SIZE);
                if (ni >= 0 && c.getString(ni) != null) name = c.getString(ni);
                if (si >= 0) size = c.getLong(si);
            }
        } catch (Exception ignored) {}
        JSObject o = new JSObject();
        o.put("uri", uri.toString());
        o.put("name", name);
        o.put("size", size);
        try {
            String mime = getContext().getContentResolver().getType(uri);
            o.put("mimeType", mime != null ? mime : "");
        } catch (Exception ignored) {}
        return o;
    }

    /**
     * Lee un archivo de texto (subtítulo .srt/.vtt/…) vía ContentResolver y lo
     * devuelve como String UTF-8 — detecta UTF-8/BOM y cae a Windows-1252
     * (los .srt españoles suelen venir en Latin-1 y decodificados como UTF-8
     * salen con caracteres rotos). Así el subtítulo llega al player como
     * data: URI sin dependencia del provider SAF en tiempo de reproducción.
     */
    @PluginMethod
    public void readTextFile(PluginCall call) {
        String uriStr = call.getString("uri", "");
        if (uriStr.isEmpty()) { call.reject("uri vacía"); return; }
        // Solo URIs content:// de los pickers SAF: file:///data/data/… o rutas
        // arbitrarias quedarían legibles desde el bridge JS.
        Uri readUri = Uri.parse(uriStr);
        if (!"content".equals(readUri.getScheme())) {
            call.reject("solo URIs content:// de los pickers del sistema");
            return;
        }
        try (java.io.InputStream in = getContext().getContentResolver().openInputStream(readUri);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (in == null) { call.reject("no se pudo abrir el archivo"); return; }
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) >= 0) {
                if (bos.size() > 8 * 1024 * 1024) { call.reject("archivo demasiado grande"); return; }
                bos.write(buf, 0, r);
            }
            byte[] raw = bos.toByteArray();
            String text = decodeTextUtf8(raw);
            JSObject ret = new JSObject();
            ret.put("text", text);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("error leyendo: " + e.getMessage());
        }
    }

    // UTF-8 estricto; si falla la validación, el archivo es casi seguro
    // Windows-1252/Latin-1 (áéíóúñ¿¡ de los .srt españoles).
    private static String decodeTextUtf8(byte[] raw) {
        // BOM UTF-8
        if (raw.length >= 3 && raw[0] == (byte) 0xEF && raw[1] == (byte) 0xBB && raw[2] == (byte) 0xBF) {
            return new String(raw, 3, raw.length - 3, java.nio.charset.StandardCharsets.UTF_8);
        }
        java.nio.charset.CharsetDecoder dec = java.nio.charset.StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT);
        try {
            return dec.decode(java.nio.ByteBuffer.wrap(raw)).toString();
        } catch (java.nio.charset.CharacterCodingException e) {
            return new String(raw, java.nio.charset.Charset.forName("windows-1252"));
        }
    }

    private void lockLandscapeForPlayback() {
        Activity activity = getActivity();
        if (activity == null) return;
        if (!landscapeLockedForPlayback) {
            previousRequestedOrientation = activity.getRequestedOrientation();
            landscapeLockedForPlayback = true;
        }
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    private void restorePlaybackOrientation() {
        if (!landscapeLockedForPlayback) return;
        Activity activity = getActivity();
        int orientation = previousRequestedOrientation;
        previousRequestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        landscapeLockedForPlayback = false;
        if (activity != null && !activity.isFinishing()) {
            activity.setRequestedOrientation(orientation);
        }
    }

    private void openPlayer(String url, String streamType, boolean direct, String licenseUrl,
                            JSONObject headersJson, JSONObject drmHeadersJson, String title,
                            String mode, JSONArray channels, int chanIndex, String epgNowStr, String epgNextStr,
                            long epgStart, long epgEnd, String logo,
                            String imdbId, int season, int episode,
                            JSONArray episodes, int epIndex, JSONArray seasons) {
        Context context = getContext();
        channelLogoFallback = logo;
        mediaImdbId = imdbId != null ? imdbId : "";
        mediaSeason = season;
        mediaEpisode = episode;
        // Episodios de la temporada: siempre vienen con play() — si el nuevo
        // stream no trae lista (película, YouTube, directo), se limpia.
        episodeList = episodes;
        episodeIndex = epIndex;
        // Temporadas: el chip seleccionado es el de la temporada en
        // reproducción (o la de la lista de episodios recibida).
        seasonList = seasons;
        displayedSeason = season > 0 ? season : firstEpisodeSeason(episodes);
        externalSubUrl = null;
        externalSubMime = null;
        clearExternalCues();
        pendingSelectExternalSub = false;
        playerMode = mode != null ? mode : "vod";
        // Una lista de canales solo se envía para Live TV. Esto mantiene el
        // zapping operativo aunque el bundle nativo llegue con un modo antiguo.
        if (channels != null && channels.length() > 1 && !"youtube".equals(playerMode)) {
            playerMode = "live";
        }
        currentUrl = url != null ? url : "";
        currentStreamType = streamType != null ? streamType : "hls";
        currentDirect = direct;
        currentHeaders = parseHeaders(headersJson);
        Log.i(TAG, "openPlayer: mode=" + playerMode + " channels param=" + (channels == null ? "null" : channels.length())
                + " chanIndex=" + chanIndex + " existing liveChannels=" + (liveChannels == null ? "null" : liveChannels.length()));
        // Reset next episode popup state for the new playback
        dismissNextEpPopup();
        dismissNextEpLoading();
        dismissStreamLoading();
        nextEpShown = false;
        // Preservar liveChannels si play no trae lista (puede haber sido
        // seteada por setChannels antes de openPlayer — orden de mainHandler).
        if (channels != null) {
            liveChannels = channels;
        }
        if (chanIndex >= 0) {
            channelIndex = chanIndex;
        }
        // Guardar el nombre del canal actual para fallback en zapChannel
        // (si channelIndex es -1, zapChannel puede buscar por nombre)
        currentChannelName = title != null ? title : "";
        epgNow = epgNowStr;
        epgNext = epgNextStr;
        epgNowStart = epgStart;
        epgNowEnd = epgEnd;
        // LiveTV cards already carry EPG in the channel list. Use it as a
        // fallback when the initial play request did not include the fields.
        if ("live".equals(playerMode) && channels != null && chanIndex >= 0 && chanIndex < channels.length()) {
            if (epgNow == null || epgNow.isEmpty()) epgNow = channelFieldAt(chanIndex, "now");
            if (epgNext == null || epgNext.isEmpty()) epgNext = channelFieldAt(chanIndex, "next");
            if (epgNowStart <= 0) epgNowStart = channelLongFieldAt(chanIndex, "start");
            if (epgNowEnd <= 0) epgNowEnd = channelLongFieldAt(chanIndex, "end");
        }

        // Release any previous player/embed before opening another server.
        // Keeping two dialogs/WebViews alive can exhaust the Android TV heap.
        // closePlayer() resets channelIndex/liveChannels/currentChannelName,
        // so save them before and restore after to preserve the zap state
        // that setChannels/openPlayer just configured.
        int savedChannelIndex = channelIndex;
        JSONArray savedLiveChannels = liveChannels;
        String savedChannelName = currentChannelName;
        String savedEpgNow = epgNow;
        String savedEpgNext = epgNext;
        long savedEpgStart = epgNowStart;
        long savedEpgEnd = epgNowEnd;
        // Mismo motivo que el zap state: seasonList/displayedSeason ya traen
        // los valores del nuevo play() — closePlayer() los resetearía.
        JSONArray savedSeasonList = seasonList;
        int savedDisplayedSeason = displayedSeason;
        // pendingSeekMs lo pone play() ANTES de openPlayer y closePlayer()
        // lo resetea a 0 — sin preservarlo el resume nunca se aplicaba.
        long savedPendingSeekMs = pendingSeekMs;
        if (player != null || dialog != null || resolverWebView != null || embedDialog != null) {
            // Suppress the "closed" event so the JS side doesn't unmount the
            // VideoPlayer when we're about to open a new player for the next
            // episode. This makes the transition seamless.
            suppressClosedEvent = true;
            closePlayer();
            suppressClosedEvent = false;
        }
        // Restore zap state that closePlayer() reset to defaults.
        if (savedLiveChannels != null) liveChannels = savedLiveChannels;
        if (savedChannelIndex >= 0) channelIndex = savedChannelIndex;
        if (savedChannelName != null && !savedChannelName.isEmpty()) currentChannelName = savedChannelName;
        epgNow = savedEpgNow;
        epgNext = savedEpgNext;
        seasonList = savedSeasonList;
        displayedSeason = savedDisplayedSeason;
        epgNowStart = savedEpgStart;
        epgNowEnd = savedEpgEnd;
        if (savedPendingSeekMs > 0) pendingSeekMs = savedPendingSeekMs;

        // A new player is opening: clear the Back-suppression flag set by the
        // previous closePlayer() so the new dialog handles Back normally.
        suppressBackUntilOpen = false;
        backExitPressedAt = 0;
        lastBackHandledAt = 0;

        // Native controls need the full-width landscape layout on phones;
        // keep the original app orientation and restore it when playback ends.
        lockLandscapeForPlayback();

        // Create full-screen dialog
        dialog = new Dialog(context, android.R.style.Theme_Black_NoTitleBar_Fullscreen) {
            @Override
            public boolean dispatchKeyEvent(KeyEvent event) {
                int code = event.getKeyCode();
                // After closePlayer() runs (Back/Escape), the dialog is
                // dismissed mid-press. Android then delivers the matching
                // ACTION_UP (and sometimes a duplicate ACTION_DOWN) to the
                // BridgeActivity, which fires Capacitor's backButton event.
                // That synthetic Back races with the native 'closed' event
                // and can reopen the channel. Swallow any Back/Escape key
                // events that arrive after we've started closing until a new
                // openPlayer() clears the flag.
                if (suppressBackUntilOpen
                        && (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE)) {
                    Log.i(TAG, "dispatchKeyEvent: swallowing leaked Back action=" + event.getAction());
                    return true;
                }
                boolean remoteKey = code == KeyEvent.KEYCODE_DPAD_UP
                        || code == KeyEvent.KEYCODE_DPAD_DOWN
                        || code == KeyEvent.KEYCODE_DPAD_LEFT
                        || code == KeyEvent.KEYCODE_DPAD_RIGHT
                        || code == KeyEvent.KEYCODE_DPAD_CENTER
                        || code == KeyEvent.KEYCODE_ENTER
                        || code == KeyEvent.KEYCODE_BACK
                        || code == KeyEvent.KEYCODE_BUTTON_X
                        || code == KeyEvent.KEYCODE_ESCAPE
                        // Teclas multimedia del mando (muchos mandos de TV las
                        // envían como keyevents al no haber MediaSession)
                        || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                        || code == KeyEvent.KEYCODE_MEDIA_PLAY
                        || code == KeyEvent.KEYCODE_MEDIA_PAUSE
                        || code == KeyEvent.KEYCODE_MEDIA_REWIND
                        || code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                        || code == KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD
                        || code == KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD
                        || code == KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD
                        || code == KeyEvent.KEYCODE_MEDIA_STEP_FORWARD
                        || code == KeyEvent.KEYCODE_MEDIA_NEXT
                        || code == KeyEvent.KEYCODE_MEDIA_PREVIOUS
                        || code == KeyEvent.KEYCODE_MEDIA_STOP;
                if (remoteKey) {
                    Log.i(TAG, "dispatchKeyEvent: code=" + code + " action=" + event.getAction()
                            + " focus=" + (getCurrentFocus() == null ? "none" : getCurrentFocus().getClass().getSimpleName()));
                    if (event.getAction() == KeyEvent.ACTION_DOWN) return onKeyDown(code, event);
                    return true;
                }
                return super.dispatchKeyEvent(event);
            }

            @Override
            public void onBackPressed() {
                handlePlayerBack();
            }

            @Override
            public boolean onKeyDown(int keyCode, KeyEvent event) {
                boolean canZap = "live".equals(playerMode) && liveChannels != null && liveChannels.length() > 1;

                // Teclas multimedia del mando: transporte global — funcionan
                // aunque haya un panel lateral o menú abierto. Muestran el
                // OSD un momento como confirmación visual.
                switch (keyCode) {
                    case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                        if (player != null) {
                            if (player.getPlayWhenReady()) player.pause();
                            else player.play();
                        }
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    case KeyEvent.KEYCODE_MEDIA_PLAY:
                        if (player != null) player.play();
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    case KeyEvent.KEYCODE_MEDIA_PAUSE:
                        if (player != null) player.pause();
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    case KeyEvent.KEYCODE_MEDIA_REWIND:
                    case KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD:
                    case KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD:
                        seekByStep(-1);
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                    case KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD:
                    case KeyEvent.KEYCODE_MEDIA_STEP_FORWARD:
                        seekByStep(1);
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    // Muchos mandos emiten ⏪/⏩ como PREVIOUS/NEXT, no como
                    // REWIND/FFWD: en directo hacen zap; en VOD, seek.
                    case KeyEvent.KEYCODE_MEDIA_NEXT:
                        if (canZap) { zapChannel(1); return true; }
                        seekByStep(1);
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                    case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                        if (canZap) { zapChannel(-1); return true; }
                        seekByStep(-1);
                        if (isControlsVisible()) resetControlsTimer(); else showControls();
                        return true;
                }

                // Panel lateral abierto (canales o episodios): BACK/LEFT lo
                // cierran; el resto lo gestiona el foco de las filas (OK hace click).
                if (isChannelListVisible() || isEpisodeListVisible()) {
                    if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                            || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                        hideChannelList();
                        hideEpisodeList();
                        return true;
                    }
                    // OK/Center: click en la fila con foco
                    if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
                        View focused = getCurrentFocus();
                        if (focused != null) focused.performClick();
                        return true;
                    }
                    return super.onKeyDown(keyCode, event);
                }
                if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                    return handlePlayerBack();
                }
                // X (botón del mando o teclado) → cerrar reproducción
                if (keyCode == KeyEvent.KEYCODE_BUTTON_X
                        || keyCode == KeyEvent.KEYCODE_X
                        || keyCode == KeyEvent.KEYCODE_MEDIA_STOP) {
                    if (overlayView != null) dismissOverlay();
                    if (isChannelListVisible()) hideChannelList();
                    if (isEpisodeListVisible()) hideEpisodeList();
                    closePlayer();
                    return true;
                }
                if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                    adjustVolume(keyCode == KeyEvent.KEYCODE_VOLUME_UP ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER);
                    return true;
                }
                // Menú overlay abierto: ↑/↓ navega, →/OK selecciona, ←/BACK cierra
                if (overlayView != null) {
                    if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                            || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                        dismissOverlay();
                        return true;
                    }
                    if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT
                            || keyCode == KeyEvent.KEYCODE_DPAD_CENTER
                            || keyCode == KeyEvent.KEYCODE_ENTER) {
                        View focused = getCurrentFocus();
                        if (focused != null) focused.performClick();
                        return true;
                    }
                    return super.onKeyDown(keyCode, event);
                }
                // Directo: OK abre la lista de canales solo si los controles
                // están ocultos. Con controles visibles, OK queda libre para
                // activar el botón enfocado (incluido el botón de listado).
                if (canZap && !isControlsVisible()
                        && (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER)) {
                    showChannelList();
                    return true;
                }
                // Con controles visibles: OK/Enter activa el botón enfocado.
                // Necesario porque dispatchKeyEvent traga el ACTION_UP del
                // mando, por lo que el click estándar de View.onKeyUp nunca
                // se dispara; hay que invocar performClick() a mano.
                // Si el foco está en un slider, OK cierra el popup y devuelve
                // el foco al icono correspondiente.
                if (isControlsVisible()
                        && (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER)) {
                    View focused = getCurrentFocus();
                    if (focused != null) {
                        // OK sobre la barra confirma el scrub pendiente (o
                        // inicia scrub en la posición actual si no hay).
                        if (focused.getId() == R.id.octo_seek) {
                            if (scrubActive) commitScrub();
                            resetControlsTimer();
                            return true;
                        }
                        if (focused.getId() == R.id.octo_volume_seek && volumePopup != null) {
                            volumePopup.setVisibility(View.GONE);
                            View vb = controlsOverlay.findViewById(R.id.octo_volume);
                            if (vb != null) vb.requestFocus();
                            resetControlsTimer();
                            return true;
                        }
                        if (focused.getId() == R.id.octo_boost_seek && boostPopup != null) {
                            boostPopup.setVisibility(View.GONE);
                            if (boostButton != null) boostButton.requestFocus();
                            resetControlsTimer();
                            return true;
                        }
                        int rep = event.getRepeatCount();
                        if (rep > 0) {
                            // Mantener OK sobre rew/ffwd: seek continuo
                            // moderado (~1 salto cada 4 repeticiones ≈ 5/s).
                            // En el resto de botones se ignoran las
                            // repeticiones para no togglear play/pausa.
                            if (focused.getId() == R.id.octo_rew || focused.getId() == R.id.octo_ffwd) {
                                if (rep % 4 == 0) {
                                    seekByStep(focused.getId() == R.id.octo_ffwd ? 1 : -1);
                                }
                            }
                            resetControlsTimer();
                            return true;
                        }
                        Log.i(TAG, "onKeyDown: OK performClick viewId=" + focused.getId()
                                + " type=" + focused.getClass().getSimpleName());
                        focused.performClick();
                        resetControlsTimer();
                        return true;
                    }
                }
                // Sliders horizontales: las flechas se consumen aquí porque
                // dispatchKeyEvent intercepta el mando antes del SeekBar.
                View focused = getCurrentFocus();
                if (focused != null && (keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                        || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)) {
                    int delta = keyCode == KeyEvent.KEYCODE_DPAD_RIGHT ? 5 : -5;
                    if (focused.getId() == R.id.octo_volume_seek) {
                        adjustVolumeSeek(delta);
                        return true;
                    }
                    if (focused.getId() == R.id.octo_boost_seek) {
                        adjustBoostSeek(delta * 2);
                        return true;
                    }
                    // Seek bar de progreso (VOD): ←/→ mueven un destino de
                    // scrub visible sin saltar el vídeo (commit con OK/idle).
                    if (focused.getId() == R.id.octo_seek && player != null) {
                        scrubByStep(keyCode == KeyEvent.KEYCODE_DPAD_RIGHT ? 1 : -1);
                        return true;
                    }
                }
                // Directo: ↑/↓ siempre hacen zapping con o sin controles.
                if (canZap && (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN)) {
                    Log.i(TAG, "onKeyDown: zap dir=" + (keyCode == KeyEvent.KEYCODE_DPAD_UP ? 1 : -1)
                            + " playerMode=" + playerMode + " channels=" + (liveChannels != null ? liveChannels.length() : "null"));
                    zapChannel(keyCode == KeyEvent.KEYCODE_DPAD_UP ? 1 : -1);
                    resetControlsTimer();
                    return true;
                }
                // VOD: sin zapping; navegación normal del D-pad.
                if (isControlsVisible()) {
                    // ↑ lleva a la barra de progreso desde cualquier control —
                    // el nextFocusUpId a veces no se aplica (barra aún oculta
                    // al construir la cadena, popups intermedios, etc.).
                    if (keyCode == KeyEvent.KEYCODE_DPAD_UP
                            && octoSeek != null && octoSeek.getVisibility() == View.VISIBLE) {
                        View f = getCurrentFocus();
                        if (f != octoSeek) octoSeek.requestFocus();
                        resetControlsTimer();
                        return true;
                    }
                    // ↓ desde la barra vuelve al botón de reproducción.
                    if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                        View f = getCurrentFocus();
                        if (f == octoSeek) {
                            if (octoPlayBtn != null) octoPlayBtn.requestFocus();
                            resetControlsTimer();
                            return true;
                        }
                    }
                    // Navegar con el D-pad también mantiene los controles
                    // visibles; si no, el auto-ocultado los cierra a los 7s
                    // mientras el usuario se desplaza entre botones.
                    resetControlsTimer();
                    return super.onKeyDown(keyCode, event);
                }
                // VOD/YouTube con controles ocultos: ←/→ busca ±10s (con
                // aceleración al mantener) y muestra los controles, estilo
                // Netflix/Prime. En directo ←/→ solo despierta el OSD.
                if (!"live".equals(playerMode)
                        && (keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                            || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)) {
                    seekByStep(keyCode == KeyEvent.KEYCODE_DPAD_RIGHT ? 1 : -1);
                }
                // Todo oculto: cualquier tecla muestra los controles.
                showControls();
                return true;
            }
        };

        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.BLACK));

        // Release any previous player and WebView resources before creating a new PlayerView.
        // This prevents OOM when the Java heap is already near the limit from provider/WebView usage.
        // Suppress the "closed" event: this closePlayer() is an internal cleanup
        // before opening a NEW player, not a user-requested close. Without this,
        // JS receives a spurious "closed" event on every openPlayer() call and
        // may unmount the VideoPlayer (reopening the channel or breaking the
        // Back-button flow).
        // OJO: closePlayer() ahora nullea `dialog` aunque no esté showing —
        // el Dialog recién creado arriba se preserva y se repone después.
        Dialog freshDialog = dialog;
        Boolean keepBound = boundToWarp;
        suppressClosedEvent = true;
        try {
            closePlayer();
        } finally {
            suppressClosedEvent = false;
        }
        dialog = freshDialog;
        // closePlayer() limpia currentUrl; restaurarla después de la limpieza
        // para que Cast siempre reciba la URL reproducida.
        currentUrl = url != null ? url : "";
        // Y el sello de ruta: el caller (play/playEmbed/…) lo asignó ANTES
        // de openPlayer — el cleanup interno no debe borrarlo.
        boundToWarp = keepBound;
        // Hint the GC to collect freed memory before allocating PlayerView
        System.gc();

        // Inflar nuestro layout: PlayerView como hijo (no raíz — como raíz se
        // autoinflaría en bucle) con controller_layout_id propio. Así el layout
        // del controller es determinista: sin iconos centrales y con nuestras
        // dos filas fijas (transporte + audio/velocidad/EPG).
        FrameLayout rootLayout = new FrameLayout(context);
        // En Android TV, si ninguna vista es focusable, los eventos D-pad no
        // llegan al setOnKeyListener del dialog. Hacer el root focusable para
        // que reciba los key events cuando los controles están ocultos.
        rootLayout.setFocusable(true);
        rootLayout.setFocusableInTouchMode(true);
        rootLayout.setDescendantFocusability(ViewGroup.FOCUS_AFTER_DESCENDANTS);
        View playerContainer;
        try {
            playerContainer = android.view.LayoutInflater.from(context)
                    .inflate(R.layout.octo_player_view, rootLayout, false);
        } catch (OutOfMemoryError oom) {
            System.gc();
            // Un segundo OOM se propaga al caller (que hace closePlayer +
            // call.reject) en vez de escapar crudo al hilo principal.
            try {
                playerContainer = android.view.LayoutInflater.from(context)
                        .inflate(R.layout.octo_player_view, rootLayout, false);
            } catch (Throwable t) {
                throw new IllegalStateException("player view inflate failed: " + t.getMessage());
            }
        }
        playerView = playerContainer.findViewById(R.id.octo_player_view);
        rootLayout.addView(playerContainer);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        // PlayerView no debe capturar el foco ni los eventos D-pad — todo el
        // manejo de teclas va por el Dialog.onKeyDown override.
        playerView.setFocusable(false);
        playerView.setFocusableInTouchMode(false);

        // Root: playerView + top bar estilo Stremio
        topBar = buildTopBar(context, title);
        rootLayout.addView(topBar);
        // Controles propios (sin PlayerControlView de Media3)
        controlsOverlay = (LinearLayout) android.view.LayoutInflater.from(context)
                .inflate(R.layout.octo_controls, rootLayout, false);
        FrameLayout.LayoutParams controlsLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM);
        rootLayout.addView(controlsOverlay, controlsLp);
        // Cluster de transporte central estilo flystream: rew · play/pause ·
        // ffwd grandes en el centro de la pantalla (la fila inferior queda
        // solo con utilidades). Son focusables: en TV son el transporte
        // principal al que llega el D-pad.
        centerTransport = new LinearLayout(context);
        centerTransport.setOrientation(LinearLayout.HORIZONTAL);
        centerTransport.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams clusterLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        rootLayout.addView(centerTransport, clusterLp);

        centerRewBtn = new ImageButton(context);
        centerRewBtn.setId(View.generateViewId());
        centerRewBtn.setImageResource(androidx.media3.ui.R.drawable.exo_styled_controls_rewind);
        centerRewBtn.setBackgroundColor(Color.TRANSPARENT);
        centerRewBtn.setColorFilter(Color.WHITE);
        centerRewBtn.setScaleType(ImageView.ScaleType.FIT_CENTER);
        centerRewBtn.setContentDescription("Retroceder");
        centerRewBtn.setOnClickListener(v -> seekByStep(-1));
        centerRewBtn.setOnLongClickListener(v -> { seekByMs(-60000); return true; });
        centerTransport.addView(centerRewBtn, new LinearLayout.LayoutParams(dp(64), dp(64)));

        centerPlayBtn = new ImageButton(context);
        centerPlayBtn.setId(View.generateViewId());
        centerPlayBtn.setImageResource(androidx.media3.ui.R.drawable.exo_styled_controls_play);
        centerPlayBtn.setBackgroundColor(Color.TRANSPARENT);
        centerPlayBtn.setColorFilter(Color.WHITE);
        centerPlayBtn.setScaleType(ImageView.ScaleType.FIT_CENTER);
        centerPlayBtn.setPadding(dp(16), dp(16), dp(12), dp(16));
        centerPlayBtn.setContentDescription("Reproducir o pausar");
        centerPlayBtn.setAlpha(0.92f);
        centerPlayBtn.setOnClickListener(v -> {
            if (player == null) return;
            if (player.getPlayWhenReady()) player.pause();
            else player.play();
            updateControlsUi();
            resetControlsTimer();
        });
        LinearLayout.LayoutParams playLp = new LinearLayout.LayoutParams(dp(92), dp(92));
        playLp.setMargins(dp(20), 0, dp(20), 0);
        centerTransport.addView(centerPlayBtn, playLp);

        centerFfwdBtn = new ImageButton(context);
        centerFfwdBtn.setId(View.generateViewId());
        centerFfwdBtn.setImageResource(androidx.media3.ui.R.drawable.exo_styled_controls_fastforward);
        centerFfwdBtn.setBackgroundColor(Color.TRANSPARENT);
        centerFfwdBtn.setColorFilter(Color.WHITE);
        centerFfwdBtn.setScaleType(ImageView.ScaleType.FIT_CENTER);
        centerFfwdBtn.setContentDescription("Avanzar");
        centerFfwdBtn.setOnClickListener(v -> seekByStep(1));
        centerFfwdBtn.setOnLongClickListener(v -> { seekByMs(60000); return true; });
        centerTransport.addView(centerFfwdBtn, new LinearLayout.LayoutParams(dp(64), dp(64)));

        centerStopBtn = new ImageButton(context);
        centerStopBtn.setId(View.generateViewId());
        centerStopBtn.setImageResource(R.drawable.ic_stop_square);
        centerStopBtn.setBackgroundColor(Color.TRANSPARENT);
        centerStopBtn.setColorFilter(Color.WHITE);
        centerStopBtn.setScaleType(ImageView.ScaleType.FIT_CENTER);
        centerStopBtn.setPadding(dp(16), dp(16), dp(16), dp(16));
        centerStopBtn.setContentDescription("Finalizar reproducción");
        centerStopBtn.setAlpha(0.92f);
        centerStopBtn.setOnClickListener(v -> closePlayer());
        LinearLayout.LayoutParams stopLp = new LinearLayout.LayoutParams(dp(64), dp(64));
        centerTransport.addView(centerStopBtn, 2, stopLp);

        centerTransport.setVisibility(View.GONE);
        applyFocusScale(centerRewBtn);
        applyFocusScale(centerPlayBtn);
        applyFocusScale(centerFfwdBtn);
        applyFocusScale(centerStopBtn);
        rootLayoutRef = rootLayout;
        // Panel lateral de lista de canales (estilo Netfly), solo en directo
        if (liveChannels != null && liveChannels.length() > 1) {
            channelListPanel = buildChannelListPanel(context);
            rootLayout.addView(channelListPanel);
        }
        // Panel lateral de episodios de la temporada (series VOD)
        if (episodeList != null && episodeList.length() > 0) {
            episodeListPanel = buildEpisodeListPanel(context);
            rootLayout.addView(episodeListPanel);
        }
        dialog.setContentView(rootLayout);

        attachAudioControls(context);
        dialog.setCancelable(false);
        // Mantener la pantalla encendida durante la reproducción: sin el flag
        // el salvapantallas de Android TV salta encima del vídeo.
        dialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // show() sobre una Activity muriendo lanza BadTokenException y fuga
        // la ventana entera (decorView + playerView + listeners).
        android.app.Activity act = getActivity();
        if (act == null || act.isFinishing() || act.isDestroyed()) {
            throw new IllegalStateException("Activity no disponible para mostrar el player");
        }
        dialog.show();
        // Insets del sistema: la barra de navegación/gestos puede cubrir los
        // controles inferiores (y la status bar la topBar). Los guardamos y
        // los aplicamos como margen para elevar los controles sobre la barra.
        rootLayout.setOnApplyWindowInsetsListener((v, insets) -> {
            systemInsetTop = insets.getSystemWindowInsetTop();
            systemInsetBottom = insets.getSystemWindowInsetBottom();
            systemInsetLeft = insets.getSystemWindowInsetLeft();
            systemInsetRight = insets.getSystemWindowInsetRight();
            applySystemInsets();
            return insets;
        });
        rootLayout.requestApplyInsets();
        // Estado inicial: controles ocultos → barras del sistema ocultas.
        applySystemBarVisibility();
        // Pantalla de marca mientras el enlace carga (hasta el primer READY)
        showStreamLoading();

        // Mouse / touch movement shows controls (Kodi-style). Any pointer
        // activity wakes the OSD without requiring a D-pad key press.
        rootLayout.setOnGenericMotionListener((v, ev) -> {
            if (ev.getAction() == android.view.MotionEvent.ACTION_HOVER_MOVE
                    || ev.getAction() == android.view.MotionEvent.ACTION_MOVE) {
                if (!isControlsVisible()) showControls();
                else resetControlsTimer();
            }
            return false;
        });
        rootLayout.setOnTouchListener((v, ev) -> {
            if (ev.getAction() == android.view.MotionEvent.ACTION_DOWN
                    || ev.getAction() == android.view.MotionEvent.ACTION_MOVE) {
                if (!isControlsVisible()) showControls();
                else resetControlsTimer();
            }
            // En móvil: deslizar arriba/abajo hace zapping en directo.
            if (swipeGestureDetector != null) swipeGestureDetector.onTouchEvent(ev);
            return true;
        });

        // GestureDetector para swipes verticales (zapping) en móvil — lazy:
        // la lista de canales puede llegar tarde vía setChannels (p. ej. al
        // abrir desde Seguir viendo) y el detector debe crearse entonces.
        ensureSwipeGestureDetector(context);

        // Capturar el foco en el rootLayout para que los eventos D-pad lleguen
        // al setOnKeyListener del dialog cuando los controles están ocultos.
        rootLayout.requestFocus();

        // Build HTTP headers for stream requests
        Map<String, String> headers = parseHeaders(headersJson);
        // Ensure User-Agent is always set (some hosts like faststream reject ExoPlayer's default UA)
        if (!headers.containsKey("User-Agent")) {
            headers.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
        }

        // Build DRM headers for license requests
        Map<String, String> drmHeaders = parseHeaders(drmHeadersJson);

        // Create HTTP data source factory using Cronet (Chromium network stack)
        // Cronet uses the same TLS/HTTP stack as Chrome, so CDNs that fingerprint
        // and reject OkHttp (DefaultHttpDataSource) will accept Cronet requests.
        // Uses cronet-embedded (bundled in APK, no Play Services required)
        CookieManager cookieManager = new CookieManager();
        cookieManager.setCookiePolicy(CookiePolicy.ACCEPT_ALL);
        try {
            java.net.CookieHandler.setDefault(cookieManager);
        } catch (Exception e) {
            Log.w(TAG, "Could not set cookie manager", e);
        }

        String playbackUrl = url;
        // URLs loopback (relay local de embeds, servidores LAN): nunca por WARP —
        // el proxy intentaría resolver 127.0.0.1 en su extremo remoto.
        // currentBypassVpn (petición explícita del JS) fuerza la ruta directa.
        lastSourceUsedWarp = shouldUseWarpProxy(url, direct, currentBypassVpn);
        DataSource.Factory dataSourceFactory = buildStreamDataSourceFactory(
                playbackUrl, headers, direct, currentBypassVpn);

        // Build DRM session manager if license URL is provided
        DrmSessionManager drmSessionManager = buildDrmSessionManagerFor(licenseUrl, drmHeaders, headers, direct, currentBypassVpn);


        // Build media source based on stream type (matching TDT Spain APK logic)
        // Guardar el contexto para reconstruir el MediaSource al aplicar un
        // subtítulo externo (OpenSubtitles) sin cerrar el player.
        lastDataSourceFactory = dataSourceFactory;
        lastStreamType = streamType;
        lastDrmSessionManager = drmSessionManager;
        lastLicenseUrl = licenseUrl;
        MediaSource mediaSource = buildMediaSource(playbackUrl, streamType, dataSourceFactory, drmSessionManager, licenseUrl);

        // Create ExoPlayer with proper configuration (matching TDT Spain APK)
        // Buffer aumentado para conexiones lentas:
        // - minBuffer: 50s (cuánto buffer mínimo antes de reanudar tras un rebuffer)
        // - maxBuffer: 120s (cuánto buffer máximo antes de dejar de descargar)
        // - bufferForPlayback: 2.5s (cuánto buffer para empezar a reproducir)
        // - bufferForPlaybackAfterRebuffer: 5s (cuánto buffer tras un rebuffer)
        // En dispositivos débiles (TV Box ARMv7 con ~1GB) 50MB de buffer de
        // vídeo presionan la RAM: GC churn + decoder 1080p → rebuffering.
        // Buffer algo más corto pero suficiente para absorber jitter.
        lowEndDevice = isLowEndDevice(context);
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                        lowEndDevice ? 30000 : 50000,
                        lowEndDevice ? 60000 : 120000,
                        fastStart ? 1000 : 2500, fastStart ? 2500 : 5000)
                .setTargetBufferBytes(lowEndDevice ? 32 * 1024 * 1024 : 50 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();

        wasPlayingReady = false;
        rebufferCount = 0;
        rebufferWindowStart = 0;
        bufferEnteredAtMs = 0;
        bufferedAccumMs = 0;
        warpBypassedAfterRebuffer = false;
        qualityCapped = false;
        trackSelector = new DefaultTrackSelector(context);
        trackSelector.setParameters(
                trackSelector.buildUponParameters()
                        .setPreferredAudioLanguage("es")
                        .setPreferredTextLanguage("es")
                        // TV: no activar subtítulos automáticamente. El usuario
                        // puede activarlos únicamente desde el menú propio de ExoPlayer.
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                        // Reparación real en SoCs débiles (no solo mitigar con
                        // 720p): tunneling delega el sync A/V al hardware del
                        // decoder y el audio offload manda AC3/EAC3/DTS por
                        // HDMI/spdif sin decodificar por software — el ffmpeg
                        // ext renderer consume un core entero en ARMv7 y era
                        // la causa del rebuffering con buffer lleno.
                        // Si el hardware no los soporta se ignoran solos.
                        .setTunnelingEnabled(lowEndDevice)
                        .setAudioOffloadPreferences(new TrackSelectionParameters.AudioOffloadPreferences.Builder()
                                .setAudioOffloadMode(lowEndDevice
                                        ? TrackSelectionParameters.AudioOffloadPreferences.AUDIO_OFFLOAD_MODE_ENABLED
                                        : TrackSelectionParameters.AudioOffloadPreferences.AUDIO_OFFLOAD_MODE_DISABLED)
                                .setIsGaplessSupportRequired(false)
                                .setIsSpeedChangeSupportRequired(false)
                                .build())
                        .build()
        );

        AudioAttributes audioAttributes = mainAudioAttrs();

        DefaultRenderersFactory renderersFactory = new NextRenderersFactory(context) {
            @Override
            protected void buildTextRenderers(Context ctx, androidx.media3.exoplayer.text.TextOutput output,
                                              Looper looper, int extensionRendererMode,
                                              ArrayList<androidx.media3.exoplayer.Renderer> out) {
                // super.buildTextRenderers solo añade new TextRenderer(output,
                // looper): lo sustituimos por uno con nuestro decoder factory
                // que desplaza los tiempos de los cues (subtitleOffsetUs).
                out.add(new androidx.media3.exoplayer.text.TextRenderer(
                        output, looper, subtitleOffsetDecoderFactory));
            }
        };
        renderersFactory.setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
                .setEnableDecoderFallback(true);

        player = new ExoPlayer.Builder(context)
                .setLoadControl(loadControl)
                // Con PiP activo el mini es dueño del audio focus: si el
                // principal lo pidiera, el mini recibiría AUDIOFOCUS_LOSS y
                // Media3 lo pausaría automáticamente.
                .setAudioAttributes(audioAttributes, pipPlayer == null)
                .setTrackSelector(trackSelector)
                .setRenderersFactory(renderersFactory)
                .setWakeMode(C.WAKE_MODE_LOCAL) // CPU despierta durante playback
                .build();

        playerView.setPlayer(player);
        // La pantalla no debe dormirse mientras se reproduce vídeo.
        playerView.setKeepScreenOn(true);
        applySubtitleStyle();

        // Si hay un mini-player PiP activo, se re-ancla dentro del diálogo y
        // el principal queda muteado (el mini conserva el audio).
        if (pipPlayer != null) {
            attachPipToBestParent();
            mainVolBeforePip = Math.max(player.getVolume(), 0.01f);
            player.setVolume(0f);
        }

        // Listen for events
        player.addListener(new Player.Listener() {
            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                configureLoudnessEnhancer(audioSessionId);
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                JSObject event = new JSObject();
                switch (state) {
                    case Player.STATE_READY:
                        if (!wasPlayingReady && player != null) {
                            long durMs = player.getDuration();
                            String dur = durMs > 0 ? OctoLog.secs(durMs) : "en directo";
                            OctoLog.i("PLAY", "reproduciendo | duracion=" + dur
                                    + (player.isPlaying() ? "" : " (aún en pausa)"));
                        }
                        // Cancel buffering timeout
                        cancelBufferingCheck();
                        bufferingRetries = 0;
                        behindLiveRetries = 0;
                        sourceErrorRetries = 0;
                        decodeErrorRetries = 0;
                        wasPlayingReady = true;
                        // Cerrar el stall: sumar su duración a la ventana de
                        // rebuffer crónico (ver onRebuffer).
                        if (bufferEnteredAtMs > 0) {
                            bufferedAccumMs += android.os.SystemClock.uptimeMillis() - bufferEnteredAtMs;
                            bufferEnteredAtMs = 0;
                        }
                        dismissStreamLoading();
                        event.put("state", "ready");
                        if (pendingSeekMs > 0 && player != null) {
                            player.seekTo(pendingSeekMs);
                            pendingSeekMs = 0;
                        }
                        break;
                    case Player.STATE_BUFFERING:
                        OctoLog.i("PLAY", wasPlayingReady
                                ? "buffering — pausa de carga a mitad de reproducción"
                                : "buffering — cargando el stream");
                        // Timeout de 20s con reintento automático: un directo
                        // con la playlist HLS colgada se recarga solo antes de
                        // rendirse y cerrar el player.
                        scheduleBufferingCheck();
                        // Rebuffer crónico (READY→BUFFERING en ciclos cortos):
                        // cada pausa es breve y el watchdog de 20s no llega a
                        // saltar, pero la película "se para cada pocos
                        // segundos". Mitigar por tasa de rebuffers.
                        if (wasPlayingReady) {
                            bufferEnteredAtMs = android.os.SystemClock.uptimeMillis();
                            onRebuffer();
                        }
                        // En torrents un stall = espera de piezas. Mostrar el
                        // overlay de carga (JS lo mantiene con el progreso de
                        // descarga en vivo vía setLoadingText).
                        if (longBuffering) showStreamLoading();
                        event.put("state", "buffering");
                        break;
                    case Player.STATE_ENDED:
                        OctoLog.i("PLAY", "stream terminado" + ("live".equals(playerMode) ? " (directo finalizó o playlist ENDLIST)" : ""));
                        cancelBufferingCheck();
                        event.put("state", "ended");
                        // Don't close immediately. Show loading overlay so JS can
                        // resolve the next episode stream. JS will call playStream
                        // (which closes+opens) or stopPlayback when done.
                        // En live no hay "siguiente episodio": un ENDLIST o un
                        // directo muerto dejaba el overlay eterno hasta Back.
                        if (!"live".equals(playerMode)) {
                            showNextEpLoading();
                        }
                        break;
                    case Player.STATE_IDLE:
                        cancelBufferingCheck();
                        event.put("state", "idle");
                        break;
                }
                notifyListeners("playbackState", event);
            }

            // Estados playing/paused para el JS: sin este evento el lado React
            // nunca veía playing=true en Android (el toggle play/pause siempre
            // llamaba resumePlayback y el watch-party reportaba paused).
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                JSObject event = new JSObject();
                event.put("state", isPlaying ? "playing" : "paused");
                notifyListeners("playbackState", event);
            }

            // La pista de texto side-loaded puede registrarse después de
            // STATE_READY: seleccionarla cuando los tracks se actualicen.
            @Override
            public void onTracksChanged(Tracks tracks) {
                if (pendingSelectExternalSub) selectExternalSubtitleTrack();
            }

            @Override
            public void onPlayerError(androidx.media3.common.PlaybackException error) {
                OctoLog.e("PLAY", "error de reproducción | codigo=" + error.errorCode
                        + " causa=" + describePlaybackError(error));
                // El directo se le escapó al player (la ventana en vivo dejó
                // atrás su posición — pasa cuando el relay/la red van lentos).
                // Recuperar saltando al borde en vivo en vez de matar el
                // player: JS no ve error y no hay fallback al embed.
                if (error.errorCode
                        == androidx.media3.common.PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW
                        && player != null && lastMediaSource != null
                        && behindLiveRetries < 4) {
                    behindLiveRetries++;
                    Log.w(TAG, "Behind live window — salto al borde en vivo ("
                            + behindLiveRetries + "/4)");
                    cancelBufferingCheck();
                    try {
                        player.seekToDefaultPosition();
                        player.prepare();
                        return;
                    } catch (Exception e) {
                        // Si el salto no arranca, caer al manejo de error
                        // normal — no dejar el player muerto sin notificar.
                        Log.e(TAG, "behind-live retry failed", e);
                    }
                }
                // Errores de red en directos (ERROR_CODE_IO_* = 2000-2999:
                // token de segmento caducado → 403, timeout, conexión caída).
                // Un directo se reintenta con backoff — la playlist rota y el
                // siguiente intento suele entrar. Sin esto un solo 403 mata el
                // player y JS cae al embed.
                // En VOD solo se entra si el fallo es del proxy WARP local
                // (isWarpConnRefused): un error de ORIGEN en VOD sigue
                // propagando a JS tal cual.
                boolean warpProxyDead = lastSourceUsedWarp && isWarpConnRefused(error);
                // Los 30xx (PARSING_MANIFEST/CONTENT_MALFORMED) también se
                // reintentan EN LIVE: una media-playlist medio escrita o un
                // manifiesto en rotación de servidor IPTV casca como parse
                // error aunque el refetch 1.5s después sea válido.
                boolean retryable = (error.errorCode >= 2000 && error.errorCode < 3000)
                        || ("live".equals(playerMode) && error.errorCode >= 3001 && error.errorCode <= 3003);
                if (retryable && isIpBoundTokenReject(error)) {
                    OctoLog.w("PLAY", "HTTP 492 — token ligado a otra IP; sin reintentos, propagando a JS para re-resolver");
                    retryable = false;
                }
                if (("live".equals(playerMode) || warpProxyDead) && lastMediaSource != null
                        && retryable
                        && sourceErrorRetries < 3) {
                    sourceErrorRetries++;
                    Log.w(TAG, "IO error en " + playerMode + " (" + error.errorCode
                            + ") — reintento " + sourceErrorRetries + "/3");
                    cancelBufferingCheck();
                    dismissStreamLoading();
                    showStreamLoading();
                    // Si la ruta actual iba por el proxy WARP local y el fallo es
                    // que ese proxy rechazó la conexión (túnel Aether caído o
                    // reconectando tras un hueco de red), reintentar con el mismo
                    // factory nunca se recupera solo — reconstruir en directo.
                    // FAIL-CLOSED: solo si el stream se resolvió explícitamente
                    // por la IP física (boundToWarp == FALSE). Con TRUE (URL
                    // ligada a la IP de salida del túnel) o null (ruta ambigua)
                    // NO se reconstruye en directo: el reintento sigue por el
                    // proxy y la histéresis/reconnect nativo gestiona la vuelta;
                    // si no vuelve, el fallo propaga a JS tras los reintentos.
                    // Además el plano no puede estar fail-closed: boundToWarp
                    // llega FALSE cuando JS calculó warpBound con
                    // connected=false (ventana de swap) — reconstruir en
                    // directo bajo strict/held/armed saca la IP real justo
                    // donde el kill-switch prometía bloquear todo.
                    if (warpProxyDead && Boolean.FALSE.equals(boundToWarp)
                            && !com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()
                            && currentUrl != null && !currentUrl.isEmpty()) {
                        Log.w(TAG, "WARP proxy local caído — reintento en directo sin proxy (stream marcado directo)");
                        try {
                            DataSource.Factory dsf = buildStreamDataSourceFactory(
                                    currentUrl, currentHeaders, currentDirect, true);
                            MediaSource src = buildMediaSource(
                                    currentUrl, currentStreamType, dsf, lastDrmSessionManager, lastLicenseUrl);
                            lastDataSourceFactory = dsf;
                            lastMediaSource = src;
                            lastSourceUsedWarp = false;
                        } catch (Exception ignored) {}
                    }
                    // Guard de generación: si JS pide otro play() antes de que
                    // dispare, este retry re-prepararía el stream nuevo (reset
                    // de posición/parpadeo). Solo actúa si sigue siendo el
                    // mismo playback.
                    final long retryReqId = playRequestId.get();
                    mainHandler.postDelayed(() -> {
                        if (player == null || lastMediaSource == null) return;
                        if (retryReqId != playRequestId.get()) return;
                        try {
                            // En VOD re-preparar desde la posición actual —
                            // setMediaSource sin posición reiniciaría la
                            // película al principio.
                            if ("live".equals(playerMode)) player.setMediaSource(lastMediaSource);
                            else player.setMediaSource(lastMediaSource, Math.max(0, player.getCurrentPosition()));
                            player.prepare();
                        } catch (Exception e) {
                            // Si el reintento ni siquiera arranca, el player
                            // queda muerto y sin más eventos — el overlay de
                            // "Cargando enlace…" se quedaría fijo. Forzar el
                            // mismo cierre que un timeout agotado.
                            Log.e(TAG, "stream retry failed to restart", e);
                            emitBufferingTimeout();
                        }
                    }, 1500L * sourceErrorRetries);
                    return;
                }
                // Errores de decoder/DRM en directos (4001 decoder-init,
                // 4003 decoding-failed, 6006 drm-system): el codec hardware
                // falla de forma transitoria al reinicializarse (reconfig de
                // formato entre canales, MediaDrm colgado por la sesión
                // anterior). Un re-prepare crea instancias nuevas de decoder
                // y DRM y el canal suele entrar — sin esto cualquier glitch
                // del codec mata la reproducción al instante.
                if ("live".equals(playerMode) && lastMediaSource != null
                        && decodeErrorRetries < 2
                        && (error.errorCode
                                == androidx.media3.common.PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
                                || error.errorCode
                                == androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FAILED
                                || error.errorCode
                                == androidx.media3.common.PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR)) {
                    decodeErrorRetries++;
                    Log.w(TAG, "Error de decoder/DRM en live (" + error.errorCode
                            + ") — reintento " + decodeErrorRetries + "/2");
                    cancelBufferingCheck();
                    final long retryReqId = playRequestId.get();
                    mainHandler.postDelayed(() -> {
                        if (player == null || lastMediaSource == null) return;
                        if (retryReqId != playRequestId.get()) return;
                        try {
                            player.setMediaSource(lastMediaSource);
                            player.prepare();
                        } catch (Exception e) {
                            Log.e(TAG, "live decode retry failed to restart", e);
                            emitBufferingTimeout();
                        }
                    }, 1200L * decodeErrorRetries);
                    return;
                }
                // Cancel buffering timeout on error
                cancelBufferingCheck();
                dismissStreamLoading();
                // No volcar la excepción entera: su causa suele incluir el
                // dataSpec.uri completo con tokens firmados (?token=…).
                Log.e(TAG, "Player error: " + error.getErrorCodeName() + " code=" + error.errorCode);
                JSObject event = new JSObject();
                event.put("state", "error");
                // Build a detailed message including HTTP status code if available
                String msg = scrubMsgUrls(error.getMessage() != null ? error.getMessage() : "unknown");
                if (error.getCause() != null) {
                    String causeMsg = scrubMsgUrls(error.getCause().getMessage());
                    if (causeMsg != null) msg += " — " + causeMsg;
                }
                event.put("message", msg);
                event.put("errorCode", error.errorCode);
                notifyListeners("playbackState", event);
            }
        });

        lastMediaSource = mediaSource;
        player.setMediaSource(mediaSource);
        player.prepare();
        player.setPlayWhenReady(true);

        // Periodically report position and duration for progress saving
        positionUpdateRunnable = new Runnable() {
            private long lastEmittedPosition = -1;
            // Watchdog de stall: READY + playWhenReady sin progreso real =
            // decoder/fuente atascado SIN pasar por BUFFERING — el check de
            // buffering no lo ve y la pantalla quedaba negra para siempre.
            // La señal son los frames renderizados por el decoder, NO la
            // posición: en directos HLS la ventana se desliza y la posición
            // queda constante (~offset al live edge) pese a reproducir bien.
            // 3 ticks seguidos (~15s) → reload del MediaSource.
            private long lastStallSignal = -1;
            private int stallTicks = 0;
            private int lastDropCount = 0;
            private long stallSignal() {
                // VOD: la posición es la señal de verdad — solo avanza si el
                // pipeline realmente consume medios. Los contadores del
                // decoder se congelan en 0 con tunneling/audio-offload
                // (dispositivos débiles) y con el decoder FFmpeg (AC3/DTS de
                // remuxes) aunque el vídeo salga bien → falsos stalls que
                // recargaban la fuente y devolvían el player a "cargando".
                if (!"live".equals(playerMode)) {
                    try { return player.getCurrentPosition(); }
                    catch (Exception e) { return Long.MIN_VALUE; }
                }
                // En directos la posición queda clavada en el borde del live
                // edge aunque reproduzca bien — ahí sí mandan los contadores.
                try {
                    DecoderCounters vc = player.getVideoDecoderCounters();
                    if (vc != null) return vc.renderedOutputBufferCount;
                    DecoderCounters ac = player.getAudioDecoderCounters();
                    if (ac != null) return ac.renderedOutputBufferCount;
                } catch (Exception ignored) {}
                return Long.MIN_VALUE;
            }
            @Override
            public void run() {
                if (player == null) return;
                long position = player.getCurrentPosition();
                long duration = player.getDuration();
                // Emit position event every tick (5s) for progress saving.
                // En pausa la posición no cambia: no emitir evita tráfico de
                // bridge (y el log de JS) constante mientras el TV está idle.
                if (position > 0 && (player.isPlaying() || position != lastEmittedPosition)) {
                    lastEmittedPosition = position;
                    JSObject event = new JSObject();
                    event.put("state", "position");
                    event.put("position", position);
                    // En live, getDuration() es la ventana deslizante, no el
                    // item — persistir eso como progreso guardaba offsets
                    // sin sentido.
                    event.put("duration", "live".equals(playerMode) ? 0 : (duration > 0 ? duration : 0));
                    event.put("isLive", "live".equals(playerMode));
                    notifyListeners("playbackState", event);
                }
                // Detector de "pantalla negra": isPlaying() = READY +
                // playWhenReady + sin supresión — debería estar saliendo
                // vídeo y no sale ni un frame. La pausa manual y la
                // supresión por audio-focus (isPlaying=false) no cuentan.
                // BUFFERING/IDLE los cubre scheduleBufferingCheck.
                if (player.isPlaying()) {
                    long signal = stallSignal();
                    if (signal != Long.MIN_VALUE) {
                        if (signal == lastStallSignal) {
                            stallTicks++;
                            if (stallTicks >= 3) {
                                stallTicks = 0;
                                lastStallSignal = -1;
                                onPlaybackStall(position);
                            }
                        } else {
                            stallTicks = 0;
                        }
                        lastStallSignal = signal;
                    }
                } else {
                    stallTicks = 0;
                    lastStallSignal = -1;
                }
                // Decoder saturado (SoC débil + 1080p): frames que se
                // descartan por llegar tarde — la imagen se entrecorta aunque
                // el buffer vaya lleno. >30 drops/tick (~6fps perdidas) →
                // bajar variantes adaptativas a 720p antes de que el stall
                // llegue a congelar la imagen del todo.
                if (player.isPlaying()) {
                    try {
                        DecoderCounters vc = player.getVideoDecoderCounters();
                        if (vc != null) {
                            int drops = vc.droppedBufferCount;
                            if (drops - lastDropCount > 30) {
                                applyQualityCap("decoder saturado (frame drops)");
                            }
                            lastDropCount = drops;
                        }
                    } catch (Exception ignored) {}
                }
                // Next episode popup: show 60s before end.
                // Check every 5s; only log when close to threshold
                if (nextEpTitle != null && !nextEpTitle.isEmpty() && !nextEpShown) {
                    long timeLeft = duration > 0 ? duration - position : -1;
                    // Guarda anti-falso-positivo: si el contenedor reporta una
                    // duración errónea (mkv/relay con metadatos rotos) el popup
                    // podía saltar al minuto y su cuenta atrás cargaba el
                    // siguiente episodio a mitad de la reproducción.
                    // position>60s y duration>=3min descartan duraciones
                    // erróneas (~90s) que disparaban el auto-play al minuto.
                    // Popup a 60s del final; la cuenta atrás = tiempo real
                    // que queda (empieza la reproducción al terminar el
                    // episodio, no antes).
                    if (duration >= 180000 && position > 60000 && timeLeft <= 60000 && timeLeft > 0) {
                        nextEpShown = true;
                        Log.i(TAG, "Showing next episode popup: " + nextEpTitle);
                        showNextEpPopup((int) Math.ceil(timeLeft / 1000.0));
                    }
                }
                mainHandler.postDelayed(this, 5000); // every 5s
            }
        };
        mainHandler.postDelayed(positionUpdateRunnable, 10000);
    }

    // Timeout de buffering con reintento automático. Al saltar (20s sin salir
    // de BUFFERING) se re-asigna el MediaSource — fuerza recarga de la playlist
    // HLS en directo y saca al loader de un estado colgado. Directos: 2
    // reintentos (~60s de tolerancia); VOD: 1. Agotados → error + cierre.
    private void cancelBufferingCheck() {
        if (bufferingCheckRunnable != null) {
            mainHandler.removeCallbacks(bufferingCheckRunnable);
            bufferingCheckRunnable = null;
        }
    }

    private void scheduleBufferingCheck() {
        cancelBufferingCheck();
        bufferingCheckRunnable = () -> {
            if (player == null) return;
            int state = player.getPlaybackState();
            // READY/ENDED se gestionan fuera; IDLE con una fuente cargada es un
            // player muerto (p.ej. prepare() que no arrancó la carga) — tratar
            // como timeout en vez de dejar el overlay fijo para siempre.
            if (state == Player.STATE_READY || state == Player.STATE_ENDED) return;
            if (state == Player.STATE_IDLE) {
                Log.w(TAG, "Player en IDLE con fuente cargada — tratando como timeout");
                emitBufferingTimeout();
                return;
            }
            int maxRetries = longBuffering ? 4 : "live".equals(playerMode) ? 2 : 1;
            if (bufferingRetries < maxRetries && lastMediaSource != null) {
                bufferingRetries++;
                Log.w(TAG, "Buffering timeout — reloading source (retry " + bufferingRetries + "/" + maxRetries + ")");
                try {
                    float savedVolume = player.getVolume();
                    if ("live".equals(playerMode)) {
                        player.setMediaSource(lastMediaSource);
                    } else {
                        player.setMediaSource(lastMediaSource, Math.max(0, player.getCurrentPosition()));
                    }
                    player.prepare();
                    if (savedVolume > 0f) player.setVolume(savedVolume);
                } catch (Exception e) {
                    Log.e(TAG, "buffering retry failed: " + e.getMessage());
                    emitBufferingTimeout();
                    return;
                }
                // Reprogramar siempre: si el player sigue en BUFFERING, prepare()
                // no emite una transición nueva y el check no se rearmaría solo —
                // era la vía por la que un directo colgado dejaba
                // "Cargando enlace…" fijo en pantalla. scheduleBufferingCheck()
                // cancela primero el check que hubiera armado un evento BUFFERING
                // intermedio, así siempre queda un único check pendiente.
                scheduleBufferingCheck();
                return;
            }
            emitBufferingTimeout();
        };
        mainHandler.postDelayed(bufferingCheckRunnable, longBuffering ? 90000 : 20000);
    }

    /**
     * Stall en READY: el decoder/fuente dejó de producir frames sin pasar
     * por BUFFERING — pantalla negra/congelada sin spinner ni error. Se
     * recupera igual que un stall de buffering: recargar el MediaSource
     * (re-descarga la playlist y reinicia el pipeline) dentro del mismo
     * presupuesto de reintentos; agotados → error + cierre.
     */
    private void onPlaybackStall(long frozenPosMs) {
        if (player == null || lastMediaSource == null) return;
        int maxRetries = longBuffering ? 4 : "live".equals(playerMode) ? 2 : 1;
        if (bufferingRetries < maxRetries) {
            bufferingRetries++;
            Log.w(TAG, "Stall en READY (posición congelada " + frozenPosMs
                    + "ms) — reloading source (retry " + bufferingRetries + "/" + maxRetries + ")");
            // Un stall que se repite puede ser decoder saturado (1080p en un
            // SoC débil): tras el primer fallo, bajar variantes adaptativas
            // a 720p para que la recarga ya entre en una calidad asumible.
            if (bufferingRetries > 1) applyQualityCap("stall repetido");
            cancelBufferingCheck();
            try {
                float savedVolume = player.getVolume();
                if ("live".equals(playerMode)) {
                    player.setMediaSource(lastMediaSource);
                } else {
                    player.setMediaSource(lastMediaSource, Math.max(0, frozenPosMs));
                }
                player.prepare();
                if (savedVolume > 0f) player.setVolume(savedVolume);
            } catch (Exception e) {
                Log.e(TAG, "stall retry failed: " + e.getMessage());
                emitBufferingTimeout();
                return;
            }
            // Rearmar el check de buffering por si queda colgado al recargar.
            scheduleBufferingCheck();
            return;
        }
        Log.w(TAG, "Stall en READY agotó reintentos — error");
        emitBufferingTimeout();
    }

    /**
     * TV Box antigua / SoC débil: sin ABI de 64 bits (ARMv7 puro), RAM baja
     * según el sistema, o sin decoder por hardware para AVC. Ajusta buffers
     * y la política de mitigación.
     */
    private boolean isLowEndDevice(Context context) {
        try {
            android.app.ActivityManager am = (android.app.ActivityManager)
                    context.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null && am.isLowRamDevice()) return true;
        } catch (Exception ignored) {}
        if (android.os.Build.SUPPORTED_64_BIT_ABIS.length == 0) return true;
        // Un 1080p H.264 decodificado por software satura el CPU aunque haya
        // RAM de sobra: la Raspberry Pi 5 no tiene decoder H.264 por hardware
        // (solo HEVC, y LineageOS para RPi no lo expone por Codec2) — con
        // 4-8 GB y arm64 pasaba por dispositivo "potente" y no se aplicaba
        // ni el offload de audio (el AC3/DTS lo decodía ffmpeg en software,
        // otro core entero) ni el tunneling. Misma mitigación que una TV Box.
        if (!hasHardwareVideoDecoder("video/avc")) {
            Log.i(TAG, "Sin decoder HW para AVC — aplicando ajustes de dispositivo débil");
            return true;
        }
        return false;
    }

    /**
     * ¿Hay algún decoder por hardware para el mime dado? En API ≥29 manda
     * MediaCodecInfo.isHardwareAccelerated(); en versiones menores se filtra
     * por nombre (omx.google./c2.android./ffmpeg son codecs AOSP software).
     * Si la enumeración falla se asume hardware: preferible no penalizar un
     * dispositivo por un fallo ajeno de la API.
     */
    private boolean hasHardwareVideoDecoder(String mimeType) {
        try {
            android.media.MediaCodecInfo[] infos = new android.media.MediaCodecList(
                    android.media.MediaCodecList.REGULAR_CODECS).getCodecInfos();
            for (android.media.MediaCodecInfo info : infos) {
                if (info.isEncoder()) continue;
                String name = info.getName().toLowerCase(java.util.Locale.ROOT);
                if (name.startsWith("omx.google.") || name.startsWith("c2.android.")
                        || name.contains("ffmpeg")) continue;
                if (android.os.Build.VERSION.SDK_INT >= 29 && !info.isHardwareAccelerated()) continue;
                try {
                    for (String type : info.getSupportedTypes()) {
                        if (type.equalsIgnoreCase(mimeType)) return true;
                    }
                } catch (Exception ignored) {}
            }
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    /**
     * Rebuffer crónico: ≥3 entradas en BUFFERING en 60s estando READY antes
     * (la película "se para cada pocos segundos"). Cada pausa es breve y el
     * watchdog de 20s nunca llega a disparar — mitigar por tasa:
     * 1) si la fuente iba por el proxy WARP local Y el stream se marcó
     *    explícitamente directo (boundToWarp == FALSE), reconstruir en
     *    directo — el túnel añade latencia + CPU de cifrado que un SoC
     *    viejo no sostiene a bitrate de 1080p (misma lógica que
     *    isWarpConnRefused, pero aquí el túnel responde: simplemente no
     *    da el ancho de banda). Con boundToWarp TRUE/null no hay bypass:
     *    fail-closed (no se expone la IP real de una ruta tunelada);
     * 2) limitar las variantes adaptativas a 720p — HLS/DASH bajan de
     *    calidad solos y dejan de rebufferar (progresivos: no-op inocuo).
     */
    private void onRebuffer() {
        long now = android.os.SystemClock.uptimeMillis();
        if (now - rebufferWindowStart > 60000) {
            rebufferWindowStart = now;
            rebufferCount = 0;
            bufferedAccumMs = 0;
        }
        // Umbral doble: ≥3 stalls en la ventana O >20s acumulados parados en
        // ella. El contador solo dejaba escapar el patrón real de red lenta
        // ("se para cada ~40s"): dos pausas no llegaban a 3 y el tercer
        // stall reseteaba la ventana — stutter eterno sin mitigación.
        boolean chronic = ++rebufferCount >= 3 || bufferedAccumMs > 20000;
        if (!chronic || player == null) return;
        rebufferCount = 0;
        bufferedAccumMs = 0;
        rebufferWindowStart = now;
        if (lastSourceUsedWarp && !warpBypassedAfterRebuffer
                // FAIL-CLOSED: el bypass a la IP real solo se permite con un
                // stream marcado explícitamente directo (boundToWarp == FALSE,
                // p.ej. bypassVpn de origen). Con TRUE (URL ligada a la IP de
                // salida del túnel — salir en directo solo puede dar 403) o
                // null (ruta ambigua) NO se reconstruye en directo: el fallo
                // propaga y la histéresis/reconnect nativo gestiona la vuelta.
                // Y nunca con el plano fail-closed (strict/held/armed): un
                // FALSE por la ventana de swap reconstruía en directo con
                // IP real bajo kill-switch.
                && Boolean.FALSE.equals(boundToWarp)
                && !com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()
                && currentUrl != null && !currentUrl.isEmpty()) {
            warpBypassedAfterRebuffer = true;
            Log.w(TAG, "Rebuffer crónico vía WARP — reconstruyendo fuente en directo");
            try {
                DataSource.Factory dsf = buildStreamDataSourceFactory(
                        currentUrl, currentHeaders, currentDirect, true);
                MediaSource src = buildMediaSource(currentUrl, currentStreamType,
                        dsf, lastDrmSessionManager, lastLicenseUrl);
                lastDataSourceFactory = dsf;
                lastMediaSource = src;
                lastSourceUsedWarp = false;
                float savedVolume = player.getVolume();
                if ("live".equals(playerMode)) player.setMediaSource(src);
                else player.setMediaSource(src, Math.max(0, player.getCurrentPosition()));
                player.prepare();
                if (savedVolume > 0f) player.setVolume(savedVolume);
                return; // dejar que el directo se estabilice antes de bajar calidad
            } catch (Exception e) {
                Log.e(TAG, "rebuffer warp bypass failed: " + e.getMessage());
            }
        }
        applyQualityCap("rebuffer crónico");
    }

    /**
     * Limita la selección adaptativa a 720p. En un stream HLS/DASH el
     * player baja de variante solo y el rebuffering/stall se corta; en
     * progresivos (mp4/mkv debrid, un solo track) es un no-op inocuo.
     */
    private void applyQualityCap(String reason) {
        if (qualityCapped || trackSelector == null) return;
        qualityCapped = true;
        Log.w(TAG, reason + " — limitando variantes de vídeo a 720p");
        try {
            trackSelector.setParameters(trackSelector.buildUponParameters()
                    .setMaxVideoSize(1280, 720)
                    .build());
        } catch (Exception e) {
            Log.e(TAG, "quality cap failed: " + e.getMessage());
        }
        // Aviso a JS: en progresivos (mp4/mkv debrid) el cap no tiene
        // variantes que recortar y el usuario debe elegir otra fuente —
        // sin este aviso la imagen a saltos parecía un fallo de red.
        boolean adaptive = "hls".equals(currentStreamType) || "dash".equals(currentStreamType);
        JSObject ev = new JSObject();
        ev.put("state", "qualityCapped");
        ev.put("reason", reason);
        ev.put("adaptive", adaptive);
        notifyListeners("playbackState", ev);
    }

    private void emitBufferingTimeout() {
        Log.w(TAG, "Buffering timeout agotado, mostrando error");
        JSObject timeoutEvent = new JSObject();
        timeoutEvent.put("state", "error");
        timeoutEvent.put("message", "Timeout: el canal no responde");
        timeoutEvent.put("errorCode", -1);
        notifyListeners("playbackState", timeoutEvent);
        // Suprimir el "closed": si viaja justo después del "error", JS desmonta
        // el VideoPlayer y el mensaje nunca se ve (ni la ruta de re-resolve).
        suppressClosedEvent = true;
        try {
            closePlayer();
        } finally {
            suppressClosedEvent = false;
        }
    }

    private boolean isTdtSpainDomain(String url) {
        if (url == null) return false;
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            return host.equals("tdtspain.com") || host.endsWith(".tdtspain.com")
                    || host.equals("tdtchannels.com") || host.endsWith(".tdtchannels.com");
        } catch (Exception ignored) {
            return false;
        }
    }

    // googlevideo firma la URL con la IP que resolvió (NewPipe sale por red
    // física): reproducir por el túnel la invalida con 403. Mismo bypass que
    // GEO_HOST de CloudProxy.
    private boolean isYouTubeDomain(String url) {
        if (url == null) return false;
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            return host.equals("googlevideo.com") || host.endsWith(".googlevideo.com")
                    || host.equals("youtube.com") || host.endsWith(".youtube.com")
                    || host.equals("youtube-nocookie.com") || host.endsWith(".youtube-nocookie.com")
                    || host.equals("youtu.be") || host.endsWith(".youtu.be")
                    || host.equals("ytimg.com") || host.endsWith(".ytimg.com")
                    || host.equals("ggpht.com") || host.endsWith(".ggpht.com")
                    || host.equals("youtubei.googleapis.com") || host.endsWith(".youtubei.googleapis.com");
        } catch (Exception ignored) {
            return false;
        }
    }

    // ClearKey embebido: keysJson = {"<kidHex>": "<keyHex>", …}. Se
    // convierte a la licencia JSON que exige LocalMediaDrmCallback
    // (kid/k en base64url) y monta un session manager ClearKey sin red.
    private DrmSessionManager buildClearKeySessionManager(String keysJson) throws Exception {
        JSONObject obj = new JSONObject(keysJson);
        JSONArray keys = new JSONArray();
        java.util.Iterator<String> it = obj.keys();
        while (it.hasNext()) {
            String kid = it.next();
            keys.put(new JSONObject()
                    .put("kty", "oct")
                    .put("kid", hexToBase64Url(kid))
                    .put("k", hexToBase64Url(obj.getString(kid))));
        }
        byte[] license = new JSONObject()
                .put("keys", keys)
                .put("type", "temporary")
                .toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        // ClearKey es CDM software (L3). En Pixel/Tensor el MediaDrm reporta
        // requiresSecureDecoderComponent=true, ExoPlayer toma el camino "secure"
        // y c2.exynos.*.decoder muere con ERROR_DRM_CANNOT_HANDLE. El wrapper
        // fuerza el camino no-seguro (ver InsecureDecoderExoMediaDrm).
        return new DefaultDrmSessionManager.Builder()
                .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, InsecureDecoderExoMediaDrm.PROVIDER)
                .setMultiSession(false)
                .build(new LocalMediaDrmCallback(license));
    }

    private static String hexToBase64Url(String hex) {
        int len = hex.length() / 2;
        byte[] b = new byte[len];
        for (int i = 0; i < len; i++) {
            b[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return android.util.Base64.encodeToString(b,
                android.util.Base64.URL_SAFE | android.util.Base64.NO_PADDING | android.util.Base64.NO_WRAP);
    }

    /**
     * DRM session manager para licenseUrl (clearkey: o Widevine http(s)).
     * Extraido de openPlayer para reusarlo en switchChannel — antes el zap
     * pasaba null y un canal dash+clearkey zapeado moria sin licencia.
     */
    private DrmSessionManager buildDrmSessionManagerFor(String licenseUrl,
            Map<String, String> drmHeaders, Map<String, String> headers,
            boolean direct, boolean bypassVpn) {
        DrmSessionManager drmSessionManager = null;
        if (licenseUrl != null && licenseUrl.startsWith("clearkey:")) {
            // ClearKey embebido: las claves viajan conocidas — sin servidor de
            // licencias. LocalMediaDrmCallback responde con el JSON
            // {"keys":[{kty:"oct",kid,k}],"type":"temporary"} directamente.
            try {
                drmSessionManager = buildClearKeySessionManager(licenseUrl.substring(9));
            } catch (Exception e) {
                Log.e(TAG, "DRM Error: clearkey init", e);
            }
        } else if (licenseUrl != null && !licenseUrl.isEmpty()) {
            // La petición de licencia lleva credenciales Widevine: solo http(s).
            String lScheme = null;
            try { lScheme = Uri.parse(licenseUrl).getScheme(); } catch (Exception ignored) {}
            if (lScheme == null || !(lScheme.equalsIgnoreCase("http") || lScheme.equalsIgnoreCase("https"))) {
                throw new IllegalArgumentException("licenseUrl debe ser http(s)");
            }
            try {
                // EXACT match to TDT Spain APK (o.java lines 7241-7257):
                // factory7.setDefaultRequestProperties(f26064b)  -- stream headers (empty for U7D)
                // HttpMediaDrmCallback(licenseUrl, factory7)
                // for each f26074m entry: setKeyRequestProperty(key, value)
                //
                // For U7D Mediaset, f26064b is EMPTY and f26074m has all needed headers.
                // For live streams, f26064b may have config headers and f26074m may be empty.
                // We pass stream headers as defaults ONLY if no DRM headers are provided.
                //
                // La petición de licencia sigue la MISMA política de enrutado
                // que el stream (shouldUseWarpProxy): hosts geo-bypass
                // (tdtSpain/YouTube), loopback/LAN y plays directos/bypassVpn
                // van por la IP real; el resto sale por el proxy WARP local.
                // Antes la licencia iba SIEMPRE por la IP física aunque el
                // stream estuviera tunelado — fuga de IP real.
                HttpDataSource.Factory drmHttpFactory;
                if (shouldUseWarpProxy(licenseUrl, direct, bypassVpn)) {
                    try {
                        OkHttpDataSource.Factory okDrmFactory = new OkHttpDataSource.Factory(
                                createStreamHttpClient(licenseUrl, direct, bypassVpn));
                        String drmUa = headers != null ? headers.get("User-Agent") : null;
                        if (drmUa != null) okDrmFactory.setUserAgent(drmUa);
                        drmHttpFactory = okDrmFactory;
                    } catch (Exception e) {
                        // Fail-closed igual que buildStreamDataSourceFactory:
                        // si no se puede crear el cliente proxied, la licencia
                        // NO sale por la IP real — el DRM falla y punto.
                        throw new IllegalStateException(
                                "No se pudo crear el proxy WARP de la licencia DRM", e);
                    }
                } else {
                    // DefaultHttpDataSource hereda las props JVM
                    // http.proxyHost del plano WARP — la licencia de un
                    // stream DIRECT salía igual por el túnel (mismatch de IP
                    // firma↔licencia → 403). El cliente OkHttp fija NO_PROXY
                    // explícito cuando shouldUseWarpProxy dice que no.
                    try {
                        drmHttpFactory = new OkHttpDataSource.Factory(
                                createStreamHttpClient(licenseUrl, direct, bypassVpn));
                    } catch (Exception e) {
                        drmHttpFactory = new DefaultHttpDataSource.Factory()
                                .setAllowCrossProtocolRedirects(true);
                    }
                }

                // Only set stream headers as default if no dedicated DRM headers are provided
                // (matching APK: for U7D, f26064b is empty, so no defaults are set)
                if (drmHeaders == null || drmHeaders.isEmpty()) {
                    if (headers != null && !headers.isEmpty()) {
                        drmHttpFactory.setDefaultRequestProperties(headers);
                    }
                }

                HttpMediaDrmCallback drmCallback = new HttpMediaDrmCallback(licenseUrl, drmHttpFactory);

                // Set DRM-specific key request properties (matching APK: f26074m)
                if (drmHeaders != null) {
                    for (Map.Entry<String, String> entry : drmHeaders.entrySet()) {
                        drmCallback.setKeyRequestProperty(entry.getKey(), entry.getValue());
                    }
                }

                drmSessionManager = new DefaultDrmSessionManager.Builder()
                        .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                        .setMultiSession(false)
                        .build(drmCallback);
            } catch (Exception e) {
                Log.e(TAG, "DRM Error: Error al inicializar Widevine", e);
            }
        }
        return drmSessionManager;
    }

    /**
     * Política de carga: los 4xx (403 token caducado, 404, 410, 492
     * atresmedia IP-mismatch) NO se reintentan — re-fetchear el mismo token
     * muerto solo retrasaba el error a JS (~10-30s de backoff interno) y
     * quemaba cuota del CDN. El error sube al listener al instante y es el
     * re-resolve de VideoPlayer quien reintenta con URL fresca.
     */
    private static final DefaultLoadErrorHandlingPolicy HTTP_FATAL_POLICY =
            new DefaultLoadErrorHandlingPolicy() {
        @Override
        public long getRetryDelayMsFor(LoadErrorHandlingPolicy.LoadErrorInfo loadErrorInfo) {
            Throwable cause = loadErrorInfo.exception;
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                int rc = ((HttpDataSource.InvalidResponseCodeException) cause).responseCode;
                // 408/429 sí merecen retry (timeout/rate-limit transitorio).
                if (rc >= 400 && rc < 500 && rc != 408 && rc != 429) return C.TIME_UNSET;
            }
            return super.getRetryDelayMsFor(loadErrorInfo);
        }
        @Override
        public int getMinimumLoadableRetryCount(int dataType) {
            // Sin mínimo forzado: el default (3) reintentaba incluso los
            // errores marcados TIME_UNSET.
            return 1;
        }
    };

    private MediaSource buildMediaSource(String url, String streamType,
                                         DataSource.Factory dataSourceFactory,
                                         DrmSessionManager drmSessionManager,
                                         String licenseUrl) {
        Uri uri = Uri.parse(url);
        MediaItem.Builder mediaItemBuilder = new MediaItem.Builder().setUri(uri);

        Log.i(TAG, "buildMediaSource: host=" + hostOf(url) + " streamType=" + streamType);

        // Configure DRM if available
        if (drmSessionManager != null && licenseUrl != null && !licenseUrl.isEmpty()) {
            boolean clearKey = licenseUrl.startsWith("clearkey:");
            MediaItem.DrmConfiguration.Builder drmBuilder =
                    new MediaItem.DrmConfiguration.Builder(clearKey ? C.CLEARKEY_UUID : C.WIDEVINE_UUID);
            if (!clearKey) drmBuilder.setLicenseUri(licenseUrl);
            mediaItemBuilder.setDrmConfiguration(drmBuilder.build());
        }

        // Subtítulo externo (OpenSubtitles/Stremio): en Media3 1.3.1 el player
        // NO procesa MediaItem.subtitleConfigurations al pasar un MediaSource
        // ya construido — hay que envolverlo con MergingMediaSource +
        // SingleSampleMediaSource (ver más abajo, tras construir el source).
        final MediaItem.SubtitleConfiguration externalSubConfig =
                (externalSubUrl != null && !externalSubUrl.isEmpty())
                        ? new MediaItem.SubtitleConfiguration.Builder(Uri.parse(externalSubUrl))
                                .setMimeType(externalSubMime != null ? externalSubMime
                                        : externalSubUrl.toLowerCase().contains(".vtt")
                                        ? androidx.media3.common.MimeTypes.TEXT_VTT
                                        : androidx.media3.common.MimeTypes.APPLICATION_SUBRIP)
                                .setLanguage(externalSubLang)
                                .setLabel("OpenSubtitles")
                                .build()
                        : null;

        MediaItem mediaItem = mediaItemBuilder.build();

        // Select MediaSource based on URL and stream type (matching TDT Spain APK)
        String lowerUrl = url.toLowerCase();
        // If streamType was explicitly provided (not "hls" default), respect it
        // and only override if URL clearly indicates a different type
        String effectiveType = streamType != null ? streamType.toLowerCase() : "hls";
        String uriScheme = uri.getScheme();
        if ("content".equalsIgnoreCase(uriScheme) || "file".equalsIgnoreCase(uriScheme)) {
            // Ficheros locales (SAF/USB): las URIs no llevan extensión
            // fiable — siempre progresivo.
            effectiveType = "mp4";
        } else if (lowerUrl.contains(".m3u8") || lowerUrl.contains("m3u8")) {
            effectiveType = "hls";
        } else if (lowerUrl.contains(".mp4") || lowerUrl.contains("videoplayback")
                || lowerUrl.matches(".*\\.(mkv|avi|webm|mov|m4v|mpg|mpeg|wmv|flv|ts)([?#].*)?$")) {
            // Ficheros progresivos — un .mkv etiquetado "hls" hacía que el
            // parser HLS lanzara 3002 "Input does not start with #EXTM3U".
            effectiveType = "mp4";
        } else if (lowerUrl.contains(".mpd")) {
            effectiveType = "dash";
        }
        // TorBox download links are direct files — no playlist aunque el
        // streamType del proveedor diga "hls".
        if (lowerUrl.contains("download.torbox.app") || lowerUrl.contains("torbox.app/download")
                || lowerUrl.matches(".*\\.debrid\\.(it|al|com|cx)/.*")) {
            if (!effectiveType.equals("dash")) {
                effectiveType = "mp4";
            }
        }
        Log.i(TAG, "buildMediaSource: effectiveType=" + effectiveType + " (was " + streamType + ")");

        MediaSource source;
        switch (effectiveType) {
            case "dash":
                DashMediaSource.Factory dashFactory = new DashMediaSource.Factory(dataSourceFactory)
                        .setLoadErrorHandlingPolicy(HTTP_FATAL_POLICY);
                if (drmSessionManager != null) {
                    dashFactory.setDrmSessionManagerProvider(unused -> drmSessionManager);
                }
                source = dashFactory.createMediaSource(mediaItem);
                break;
            case "mp4":
                source = new ProgressiveMediaSource.Factory(dataSourceFactory)
                        .setLoadErrorHandlingPolicy(HTTP_FATAL_POLICY)
                        .createMediaSource(mediaItem);
                break;
            case "hls":
            default:
                HlsMediaSource.Factory hlsFactory = new HlsMediaSource.Factory(dataSourceFactory)
                        .setLoadErrorHandlingPolicy(HTTP_FATAL_POLICY);
                if (drmSessionManager != null) {
                    hlsFactory.setDrmSessionManagerProvider(unused -> drmSessionManager);
                }
                source = hlsFactory.createMediaSource(mediaItem);
                break;
        }

        // Side-loaded subtitles: merge SingleSampleMediaSource(s) with the main
        // source. treatLoadErrorsAsEndOfStream evita que una descarga fallida
        // del .srt/.ttml tumbe la reproducción entera. Incluye los subtítulos
        // del proveedor (YouTube) y el externo (OpenSubtitles) si lo hay.
        List<MediaItem.SubtitleConfiguration> allSubs = new ArrayList<>();
        if (providerSubConfigs != null) allSubs.addAll(providerSubConfigs);
        if (externalSubConfig != null) allSubs.add(externalSubConfig);
        if (!allSubs.isEmpty()) {
            SingleSampleMediaSource.Factory subFactory = new SingleSampleMediaSource.Factory(dataSourceFactory)
                    .setTreatLoadErrorsAsEndOfStream(true);
            MediaSource[] merged = new MediaSource[allSubs.size() + 1];
            merged[0] = source;
            for (int i = 0; i < allSubs.size(); i++) {
                merged[i + 1] = subFactory.createMediaSource(allSubs.get(i), C.TIME_UNSET);
            }
            source = new MergingMediaSource(merged);
        }
        return source;
    }

    // Bindea las vistas del layout octo_controls.xml (controles 100% propios,
    // sin PlayerControlView de Media3).
    private void attachAudioControls(Context context) {
        boolean canZap = "live".equals(playerMode) && liveChannels != null && liveChannels.length() > 1;

        // --- Transporte: play/pause, rew, ffwd ---
        octoPlayBtn = controlsOverlay.findViewById(R.id.octo_play);
        octoPlayBtn.setColorFilter(Color.WHITE);
        octoPlayBtn.setOnClickListener(v -> {
            if (player == null) return;
            if (player.getPlayWhenReady()) player.pause();
            else player.play();
            updateControlsUi();
            resetControlsTimer();
        });

        ImageButton rewBtn = controlsOverlay.findViewById(R.id.octo_rew);
        ImageButton ffwdBtn = controlsOverlay.findViewById(R.id.octo_ffwd);
        // Live TV keeps only play/pause. Rewind/forward remain available for
        // VOD and U7D playback, where seeking is meaningful.
        if ("live".equals(playerMode)) {
            rewBtn.setVisibility(View.GONE);
            ffwdBtn.setVisibility(View.GONE);
        }
        // Click = ±10s; pulsaciones repetidas o mantener aceleran el salto
        // (escalera 15s → 120s). Long-press táctil = salto directo de 60s.
        rewBtn.setOnClickListener(v -> seekByStep(-1));
        ffwdBtn.setOnClickListener(v -> seekByStep(1));
        rewBtn.setOnLongClickListener(v -> { seekByMs(-60000); return true; });
        ffwdBtn.setOnLongClickListener(v -> { seekByMs(60000); return true; });

        // Botón cuadrado: finaliza la reproducción (cierra el player).
        octoStopBtn = controlsOverlay.findViewById(R.id.octo_stop);
        octoStopBtn.setOnClickListener(v -> closePlayer());

        // Botón listado de canales: abre el diálogo de canales (solo directo).
        octoChannelsBtn = controlsOverlay.findViewById(R.id.octo_channels);
        if ("live".equals(playerMode)) {
            octoChannelsBtn.setVisibility(View.VISIBLE);
            octoChannelsBtn.setOnClickListener(v -> showChannelList());
        } else {
            octoChannelsBtn.setVisibility(View.GONE);
        }

        // Botón lista de episodios de la temporada (series VOD).
        octoEpisodesBtn = controlsOverlay.findViewById(R.id.octo_episodes);
        if (octoEpisodesBtn != null) {
            if (episodeList != null && episodeList.length() > 0 && !"live".equals(playerMode)) {
                octoEpisodesBtn.setVisibility(View.VISIBLE);
                octoEpisodesBtn.setOnClickListener(v -> showEpisodeList());
            } else {
                octoEpisodesBtn.setVisibility(View.GONE);
            }
        }

        // Zapping se hace solo desde el logo (↑/↓). Sin botones en la fila.
        // Subtítulos: en directo siempre desactivados por defecto.
        View subtitle = controlsOverlay.findViewById(R.id.octo_subtitle);
        subtitle.setOnClickListener(v -> showSubtitleMenu());
        View settings = controlsOverlay.findViewById(R.id.octo_settings);
        if (settings != null) settings.setOnClickListener(v -> showSettingsMenu());
        octoSleepBtn = controlsOverlay.findViewById(R.id.octo_sleep);
        if (octoSleepBtn != null) {
            octoSleepBtn.setColorFilter(sleepTimerMinutes > 0 ? ACCENT_COLOR : Color.WHITE);
            octoSleepBtn.setOnClickListener(v -> { showSleepTimerMenu(); resetControlsTimer(); });
        }
        View subDelay = controlsOverlay.findViewById(R.id.octo_subdelay);
        if (subDelay != null) subDelay.setOnClickListener(v -> showSubtitleDelayMenu());

        // Fila EPG: logo + programa actual/siguiente. El logo es focusable y
        // con ↑/↓ hace zapping (estilo Netfly).
        octoInfoRow = controlsOverlay.findViewById(R.id.octo_info_row);
        octoLogo = controlsOverlay.findViewById(R.id.octo_logo);
        octoNowTv = controlsOverlay.findViewById(R.id.octo_now);
        octoNextTv = controlsOverlay.findViewById(R.id.octo_next);
        octoLiveBadge = controlsOverlay.findViewById(R.id.octo_live_badge);
        octoProg = controlsOverlay.findViewById(R.id.octo_prog);
        octoEpgStartTv = controlsOverlay.findViewById(R.id.octo_epg_start);
        octoEpgEndTv = controlsOverlay.findViewById(R.id.octo_epg_end);
        octoEpgStartTv = controlsOverlay.findViewById(R.id.octo_epg_start);
        octoEpgEndTv = controlsOverlay.findViewById(R.id.octo_epg_end);
        octoLogo.setOnKeyListener((v, keyCode, event) -> {
            if (event.getAction() != KeyEvent.ACTION_DOWN) return false;
            if (keyCode == KeyEvent.KEYCODE_DPAD_UP) { zapChannel(1); return true; }
            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) { zapChannel(-1); return true; }
            return false;
        });
        applyFocusScale(octoLogo);

        // Seek de progreso (VOD; en directo se oculta en updateControlsUi)
        octoSeek = controlsOverlay.findViewById(R.id.octo_seek);
        octoPosition = controlsOverlay.findViewById(R.id.octo_position);
        octoDuration = controlsOverlay.findViewById(R.id.octo_duration);
        octoEndsAt = controlsOverlay.findViewById(R.id.octo_ends_at);
        octoSeekDelta = controlsOverlay.findViewById(R.id.octo_seek_delta);
        octoSeek.getProgressDrawable().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        octoSeek.getThumb().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        // Foco en la barra: engordarla para que se vea claramente dónde está
        // el D-pad; al perder el foco se confirma el scrub pendiente.
        octoSeek.setOnFocusChangeListener((v, hasFocus) -> {
            v.animate().scaleY(hasFocus ? 2.0f : 1f).setDuration(120).start();
            if (hasFocus) resetControlsTimer();
            else commitScrub();
        });
        octoSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (fromUser && octoPosition != null && player != null) {
                    long dur = player.getDuration();
                    if (dur > 0) octoPosition.setText(formatMs(progress * dur / 1000));
                }
            }
            @Override public void onStartTrackingTouch(SeekBar sb) { controlsSeeking = true; }
            @Override public void onStopTrackingTouch(SeekBar sb) {
                controlsSeeking = false;
                if (player != null) {
                    long dur = player.getDuration();
                    if (dur > 0) player.seekTo(sb.getProgress() * dur / 1000);
                }
                updateControlsUi();
                resetControlsTimer();
            }
        });

        // --- Fila 2: volumen, slider, amplificador, velocidad, EPG ---
        ImageButton volumeButton = controlsOverlay.findViewById(R.id.octo_volume);
        volumeButton.setOnClickListener(v -> {
            if (player == null) return;
            // Click en el icono: abre/cierra el popup de volumen.
            if (volumePopup != null) {
                boolean show = volumePopup.getVisibility() != View.VISIBLE;
                volumePopup.setVisibility(show ? View.VISIBLE : View.GONE);
                if (boostPopup != null) boostPopup.setVisibility(View.GONE);
                if (brightnessPopup != null) brightnessPopup.setVisibility(View.GONE);
                if (show) volumeSeek.requestFocus();
            }
            resetControlsTimer();
        });

        volumePopup = controlsOverlay.findViewById(R.id.octo_volume_popup);
        volumeSeek = controlsOverlay.findViewById(R.id.octo_volume_seek);
        volumeSeek.setProgress(player != null ? Math.round(player.getVolume() * 100f) : 100);
        volumeSeek.getProgressDrawable().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        volumeSeek.getThumb().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        volumeSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (fromUser && player != null) player.setVolume(progress / 100f);
                if (fromUser) resetControlsTimer();
            }
            @Override public void onStartTrackingTouch(SeekBar sb) {}
            @Override public void onStopTrackingTouch(SeekBar sb) { resetControlsTimer(); }
        });
        // Al perder foco el slider, ocultar el popup (vuelve al icono).
        volumeSeek.setOnFocusChangeListener((v, hasFocus) -> {
            if (!hasFocus && volumePopup != null) volumePopup.setVisibility(View.GONE);
        });


        // Amplificador: barra vertical con número (100%-300%), igual que el
        // volumen — se muestra solo al enfocar/seleccionar el botón.
        boostButton = controlsOverlay.findViewById(R.id.octo_boost);
        boostSeek = controlsOverlay.findViewById(R.id.octo_boost_seek);
        boostValueTv = controlsOverlay.findViewById(R.id.octo_boost_value);
        boostSeek.setProgress(boostPercent - 100);
        boostValueTv.setText(boostPercent + "%");
        boostSeek.getProgressDrawable().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        boostSeek.getThumb().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        boostPopup = controlsOverlay.findViewById(R.id.octo_boost_popup);
        boostButton.setOnClickListener(v -> {
            if (boostPopup == null) return;
            boolean show = boostPopup.getVisibility() != View.VISIBLE;
            boostPopup.setVisibility(show ? View.VISIBLE : View.GONE);
            if (volumePopup != null) volumePopup.setVisibility(View.GONE);
            if (brightnessPopup != null) brightnessPopup.setVisibility(View.GONE);
            if (show) boostSeek.requestFocus();
            resetControlsTimer();
        });
        boostSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                boostPercent = 100 + progress;
                if (boostValueTv != null) boostValueTv.setText(boostPercent + "%");
                if (fromUser) {
                    applyVolumeBoost();
                    resetControlsTimer();
                }
            }
            @Override public void onStartTrackingTouch(SeekBar sb) {}
            @Override public void onStopTrackingTouch(SeekBar sb) { resetControlsTimer(); }
        });
        // Al perder foco el slider, ocultar el popup (vuelve al icono).
        boostSeek.setOnFocusChangeListener((v, hasFocus) -> {
            if (!hasFocus && boostPopup != null) boostPopup.setVisibility(View.GONE);
        });


        // Brillo de pantalla: mismo patrón que volumen — botón + popup con
        // slider. Ajusta screenBrightness de la ventana (persiste entre
        // sesiones, útil para películas muy oscuras).
        ImageButton brightnessButton = controlsOverlay.findViewById(R.id.octo_brightness);
        brightnessPopup = controlsOverlay.findViewById(R.id.octo_brightness_popup);
        brightnessSeek = controlsOverlay.findViewById(R.id.octo_brightness_seek);
        try {
            brightnessPercent = Math.max(1, Math.min(100,
                    context.getSharedPreferences("octo_player", Context.MODE_PRIVATE)
                            .getInt("brightness", 100)));
        } catch (Exception e) { brightnessPercent = 100; }
        brightnessSeek.setProgress(brightnessPercent);
        applyScreenBrightness();
        brightnessSeek.getProgressDrawable().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        brightnessSeek.getThumb().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        brightnessButton.setOnClickListener(v -> {
            if (brightnessPopup == null) return;
            boolean show = brightnessPopup.getVisibility() != View.VISIBLE;
            brightnessPopup.setVisibility(show ? View.VISIBLE : View.GONE);
            if (volumePopup != null) volumePopup.setVisibility(View.GONE);
            if (boostPopup != null) boostPopup.setVisibility(View.GONE);
            if (show) brightnessSeek.requestFocus();
            resetControlsTimer();
        });
        brightnessSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (!fromUser) return;
                brightnessPercent = progress;
                applyScreenBrightness();
                try {
                    context.getSharedPreferences("octo_player", Context.MODE_PRIVATE)
                            .edit().putInt("brightness", brightnessPercent).apply();
                } catch (Exception ignored) {}
                resetControlsTimer();
            }
            @Override public void onStartTrackingTouch(SeekBar sb) {}
            @Override public void onStopTrackingTouch(SeekBar sb) { resetControlsTimer(); }
        });
        brightnessSeek.setOnFocusChangeListener((v, hasFocus) -> {
            if (!hasFocus && brightnessPopup != null) brightnessPopup.setVisibility(View.GONE);
        });


        speedLabel = controlsOverlay.findViewById(R.id.octo_speed);
        speedLabel.setText(formatSpeed(currentSpeed));
        speedLabel.setOnClickListener(v -> showPlaybackSpeedMenu());

        // Relación de aspecto: persiste entre sesiones — en TV el zoom se
        // ajusta una vez por dispositivo (overscan) y debe recordarse.
        aspectLabel = controlsOverlay.findViewById(R.id.octo_aspect);
        if (aspectLabel != null) {
            try {
                aspectModeIdx = Math.max(0, Math.min(ASPECT_MODES.length - 1,
                        context.getSharedPreferences("octo_player", Context.MODE_PRIVATE)
                                .getInt("aspect_mode", 0)));
            } catch (Exception e) { aspectModeIdx = 0; }
            if (playerView != null) playerView.setResizeMode(ASPECT_MODES[aspectModeIdx]);
            aspectLabel.setText(ASPECT_SHORT[aspectModeIdx]);
            aspectLabel.setOnClickListener(v -> showAspectRatioMenu());
        }

        // Cast: botón junto a los demás controles. Usa el framework nativo de
        // Google Cast (MediaRouter + CastContext) para mostrar el selector de
        // dispositivos del sistema. El SDK web (chrome.cast) no funciona en
        // Android WebView (Capacitor), así que delegamos al nativo.
        octoCastBtn = controlsOverlay.findViewById(R.id.octo_cast);
        if (octoCastBtn != null) {
            octoCastBtn.setColorFilter(Color.WHITE);
            try {
                // Inicializar CastContext y configurar el botón como MediaRouteButton
                Log.i(TAG, "castButton: initializing CastContext...");
                castContext = CastContext.getSharedInstance(getContext());
                if (castContext != null) {
                    Log.i(TAG, "castButton: CastContext initialized OK");
                    // CastButtonFactory necesita un MediaRouteButton; nuestro
                    // ImageButton no lo es, así que abrimos el diálogo manualmente.
                    octoCastBtn.setOnClickListener(v -> {
                        Log.i(TAG, "castButton: clicked, opening cast menu url=" + hostOf(currentUrl));
                        try {
                            showCastMenu();
                        } catch (Exception e) {
                            Log.e(TAG, "castButton error: " + e.getMessage());
                        }
                        resetControlsTimer();
                    });
                    // Listener para detectar cuando se conecta a un dispositivo
                    castSessionListener = new SessionManagerListener<CastSession>() {
                        @Override
                        public void onSessionStarted(CastSession session, String sessionId) {
                            Log.i(TAG, "castSession: started id=" + sessionId);
                            loadMediaOnCast(session);
                        }
                        @Override
                        public void onSessionEnded(CastSession session, int error) {
                            Log.i(TAG, "castSession: ended error=" + error);
                        }
                        @Override public void onSessionStarting(CastSession session) {}
                        @Override public void onSessionStartFailed(CastSession session, int error) {}
                        @Override public void onSessionEnding(CastSession session) {}
                        @Override public void onSessionResuming(CastSession session, String sessionId) {}
                        @Override public void onSessionResumed(CastSession session, boolean wasSuspended) {
                            loadMediaOnCast(session);
                        }
                        @Override public void onSessionResumeFailed(CastSession session, int error) {}
                        @Override public void onSessionSuspended(CastSession session, int reason) {}
                    };
                    castContext.getSessionManager().addSessionManagerListener(castSessionListener, CastSession.class);
                }
            } catch (Exception e) {
                Log.e(TAG, "CastContext init failed: " + e.getMessage());
                // El menú JS no se ve porque el ExoPlayer Dialog cubre el WebView:
                // se muestra el menú nativo showCastMenu (sin opción Chromecast).
                octoCastBtn.setOnClickListener(v -> {
                    Log.i(TAG, "castButton: clicked (fallback), showing cast menu url=" + hostOf(currentUrl));
                    showCastMenu();
                    resetControlsTimer();
                });
            }
        }

        // PiP: baja el stream actual a una mini-ventana con audio y cierra el
        // diálogo — el usuario navega y abre otro vídeo que sale muteado.
        octoPipBtn = controlsOverlay.findViewById(R.id.octo_pip);
        if (octoPipBtn != null) {
            octoPipBtn.setColorFilter(Color.WHITE);
            octoPipBtn.setOnClickListener(v -> {
                minimizeToPip();
            });
        }

        // Pantalla completa: alterna el modo inmersivo (barras del sistema
        // siempre ocultas). Las barras ya se ocultan solas al esconderse los
        // controles — el botón mantiene la ocultación con controles visibles.
        octoFullscreenBtn = controlsOverlay.findViewById(R.id.octo_fullscreen);
        if (octoFullscreenBtn != null) {
            octoFullscreenBtn.setColorFilter(Color.WHITE);
            octoFullscreenBtn.setImageResource(immersiveMode
                    ? androidx.media3.ui.R.drawable.exo_ic_fullscreen_exit
                    : androidx.media3.ui.R.drawable.exo_ic_fullscreen_enter);
            octoFullscreenBtn.setOnClickListener(v -> {
                immersiveMode = !immersiveMode;
                octoFullscreenBtn.setImageResource(immersiveMode
                        ? androidx.media3.ui.R.drawable.exo_ic_fullscreen_exit
                        : androidx.media3.ui.R.drawable.exo_ic_fullscreen_enter);
                applySystemBarVisibility();
                resetControlsTimer();
            });
        }

        // Focus scale en la fila única de controles (octo_seek tiene su
        // propio listener de foco con engorde + commit de scrub).
        applyFocusScaleToAll((ViewGroup) controlsOverlay.findViewById(R.id.octo_row_transport));

        refreshFocusLinks();
    }

    // Reconstruye los enlaces de foco del D-pad: una sola fila de controles,
    // arriba el seek (VOD) o el logo (directo).
    private void refreshFocusLinks() {
        if (controlsOverlay == null) return;
        boolean canZap = "live".equals(playerMode) && liveChannels != null && liveChannels.length() > 1;
        View[] row = new View[]{
                octoChannelsBtn,
                octoEpisodesBtn,
                controlsOverlay.findViewById(R.id.octo_rew),
                octoPlayBtn,
                controlsOverlay.findViewById(R.id.octo_ffwd),
                octoStopBtn,
                controlsOverlay.findViewById(R.id.octo_volume),
                boostButton,
                controlsOverlay.findViewById(R.id.octo_subtitle),
                controlsOverlay.findViewById(R.id.octo_subdelay),
                speedLabel,
                aspectLabel,
                controlsOverlay.findViewById(R.id.octo_settings),
                octoCastBtn,
                octoPipBtn,
                octoFullscreenBtn};
        for (int i = 0; i < row.length; i++) {
            View view = row[i];
            if (view == null) continue;
            View left = previousAvailable(row, i);
            View right = nextAvailable(row, i);
            if (left != null) view.setNextFocusLeftId(left.getId());
            if (right != null) view.setNextFocusRightId(right.getId());
            // Arriba: seek en VOD, logo en directo
            View up = (octoSeek != null && octoSeek.getVisibility() == View.VISIBLE)
                    ? octoSeek
                    : (canZap ? octoLogo : null);
            if (up != null) view.setNextFocusUpId(up.getId());
        }
        if (octoSeek != null) {
            if (canZap && octoLogo != null) octoSeek.setNextFocusUpId(octoLogo.getId());
            if (centerPlayBtn != null) octoSeek.setNextFocusDownId(centerPlayBtn.getId());
        }
        if (octoLogo != null) {
            View down = (octoSeek != null && octoSeek.getVisibility() == View.VISIBLE)
                    ? octoSeek : centerPlayBtn;
            if (down != null) octoLogo.setNextFocusDownId(down.getId());
        }
        // Cluster central: arriba va al seek (o logo en directo), abajo a la
        // primera utilidad visible de la fila.
        if (centerTransport != null) {
            View up = (octoSeek != null && octoSeek.getVisibility() == View.VISIBLE)
                    ? octoSeek
                    : (canZap ? octoLogo : null);
            View down = null;
            for (View v : row) {
                if (v != null && v.getVisibility() == View.VISIBLE && v.isFocusable()) {
                    down = v;
                    break;
                }
            }
            View[] cluster = {centerRewBtn, centerPlayBtn, centerStopBtn, centerFfwdBtn};
            for (int i = 0; i < cluster.length; i++) {
                View b = cluster[i];
                if (b == null) continue;
                if (up != null) b.setNextFocusUpId(up.getId());
                if (down != null) b.setNextFocusDownId(down.getId());
                View left = i > 0 ? cluster[i - 1] : null;
                View right = i < cluster.length - 1 ? cluster[i + 1] : null;
                b.setNextFocusLeftId(left != null && left.getVisibility() == View.VISIBLE ? left.getId() : View.NO_ID);
                b.setNextFocusRightId(right != null && right.getVisibility() == View.VISIBLE ? right.getId() : View.NO_ID);
            }
        }
    }

    private void resetControlsTimer() {
        mainHandler.removeCallbacks(hideControlsRunnable);
        mainHandler.postDelayed(hideControlsRunnable, 7000);
    }

    // ↑/↓ con el foco en el botón de volumen/amplificador: ajusta el valor
    // sin mover el foco a la barra (el mando no navega dentro del slider).
    private void adjustVolumeSeek(int delta) {
        if (volumeSeek == null) return;
        int progress = Math.max(0, Math.min(100, volumeSeek.getProgress() + delta));
        volumeSeek.setProgress(progress);
        if (player != null) player.setVolume(progress / 100f);
        resetControlsTimer();
    }

    private void adjustBoostSeek(int delta) {
        if (boostSeek == null) return;
        int progress = Math.max(0, Math.min(200, boostSeek.getProgress() + delta));
        boostSeek.setProgress(progress);
        applyVolumeBoost();
        resetControlsTimer();
    }

    private View previousAvailable(View[] views, int index) {
        for (int i = index - 1; i >= 0; i--) {
            View v = views[i];
            if (v != null && v.getVisibility() == View.VISIBLE && v.isFocusable()) return v;
        }
        return null;
    }

    private View nextAvailable(View[] views, int index) {
        for (int i = index + 1; i < views.length; i++) {
            View v = views[i];
            if (v != null && v.getVisibility() == View.VISIBLE && v.isFocusable()) return v;
        }
        return null;
    }

    // --- Seek: adelantar/atrasar ---------------------------------------------

    // Salto directo (ms) con clamp, refresco de barra/posición y timer de
    // auto-ocultado de los controles.
    private void seekByMs(long deltaMs) {
        if (player == null) return;
        long dur = player.getDuration();
        long target = player.getCurrentPosition() + deltaMs;
        if (dur > 0) target = Math.max(0, Math.min(dur, target));
        else target = Math.max(0, target);
        player.seekTo(target);
        if (octoSeek != null && dur > 0) octoSeek.setProgress((int) (target * 1000 / dur));
        if (octoPosition != null) octoPosition.setText(formatMs(target));
        updateControlsUi();
        resetControlsTimer();
    }

    // Seek acelerado por repetición: la 1ª pulsación salta 10s; mantener el
    // botón o pulsar rápido en la misma dirección sube el salto por la
    // escalera 15s → 30s → 60s → 90s → 120s (estilo Netflix/Prime en TV).
    private void seekByStep(int dir) {
        if (player == null) return;
        long now = android.os.SystemClock.uptimeMillis();
        if (dir != lastSeekDir || now - lastSeekAtMs > 1200) {
            seekStreak = 0;
            quickSeekAccumMs = 0;
        } else {
            seekStreak++;
        }
        lastSeekDir = dir;
        lastSeekAtMs = now;
        long[] steps = {10000, 15000, 30000, 60000, 90000, 120000};
        long step = steps[Math.min(seekStreak, steps.length - 1)];
        long dur = player.getDuration();
        // Nunca saltar más del 10% de la duración por pulsación.
        if (dur > 0) step = Math.min(step, Math.max(10000, dur / 10));
        quickSeekAccumMs += dir * step;
        seekByMs(dir * step);
        showSeekDelta(quickSeekAccumMs);
    }

    // Muestra el delta de seek junto a la posición ("+1:20" / "−0:30") y lo
    // limpia a los ~1,5s de inactividad.
    private void showSeekDelta(long deltaMs) {
        if (octoSeekDelta == null) return;
        octoSeekDelta.setText((deltaMs >= 0 ? "+" : "−") + formatMs(Math.abs(deltaMs)));
        mainHandler.removeCallbacks(clearSeekDeltaRunnable);
        mainHandler.postDelayed(clearSeekDeltaRunnable, 1500);
    }

    // Scrub con vista previa en la barra de progreso: ←/→ con el foco en la
    // barra acumulan un destino visible (la barra y la posición muestran el
    // punto elegido y el delta total) sin interrumpir el vídeo. Se confirma
    // con OK, al perder el foco, o tras ~1,2s sin pulsar; BACK lo cancela.
    private void scrubByStep(int dir) {
        if (player == null) return;
        long dur = player.getDuration();
        if (dur <= 0) return;
        long now = android.os.SystemClock.uptimeMillis();
        if (dir != scrubDir || now - scrubLastAtMs > 1200) scrubStreak = 0;
        else scrubStreak++;
        scrubDir = dir;
        scrubLastAtMs = now;
        if (!scrubActive) {
            scrubActive = true;
            controlsSeeking = true; // congela la barra frente al tick de posición
            scrubBaseMs = player.getCurrentPosition();
            scrubTargetMs = scrubBaseMs;
        }
        long[] steps = {10000, 15000, 30000, 60000, 90000, 120000};
        long step = steps[Math.min(scrubStreak, steps.length - 1)];
        step = Math.min(step, Math.max(10000, dur / 10));
        scrubTargetMs = Math.max(0, Math.min(dur, scrubTargetMs + dir * step));
        if (octoSeek != null) octoSeek.setProgress((int) (scrubTargetMs * 1000 / dur));
        if (octoPosition != null) octoPosition.setText(formatMs(scrubTargetMs));
        showSeekDelta(scrubTargetMs - scrubBaseMs);
        mainHandler.removeCallbacks(commitScrubRunnable);
        mainHandler.postDelayed(commitScrubRunnable, 1200);
        resetControlsTimer();
    }

    private void commitScrub() {
        if (!scrubActive) return;
        scrubActive = false;
        controlsSeeking = false;
        if (player != null) player.seekTo(scrubTargetMs);
        updateControlsUi();
        resetControlsTimer();
        mainHandler.removeCallbacks(clearSeekDeltaRunnable);
        mainHandler.postDelayed(clearSeekDeltaRunnable, 1500);
    }

    private void cancelScrub() {
        if (!scrubActive) return;
        scrubActive = false;
        controlsSeeking = false;
        mainHandler.removeCallbacks(commitScrubRunnable);
        if (octoSeekDelta != null) octoSeekDelta.setText("");
        updateControlsUi();
        resetControlsTimer();
    }

    // --- Live TV: overlay "qué se está emitiendo" + zapping --------------------

    private String formatClock(long epochSec) {
        java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault());
        return fmt.format(new java.util.Date(epochSec * 1000));
    }

    // --- Controles propios (reemplazan al PlayerControlView de Media3) ---------

    private boolean handlePlayerBack() {
        // dispatchKeyEvent→onKeyDown y onBackPressed se disparan ambos por la
        // misma pulsación (predictive back, Android 13+): la 2ª invocación
        // llega a los pocos ms y cerraría una capa extra — ignorarla.
        long now = System.currentTimeMillis();
        if (now - lastBackHandledAt < BACK_DEBOUNCE_MS) return true;
        lastBackHandledAt = now;
        // BACK durante un scrub pendiente: cancela el salto, no cierra nada.
        if (scrubActive) {
            cancelScrub();
            return true;
        }
        if (volumeSeek != null && volumeSeek.hasFocus() && volumePopup != null) {
            volumePopup.setVisibility(View.GONE);
            View vb = controlsOverlay != null ? controlsOverlay.findViewById(R.id.octo_volume) : null;
            if (vb != null) vb.requestFocus();
            return true;
        }
        if (boostSeek != null && boostSeek.hasFocus() && boostPopup != null) {
            boostPopup.setVisibility(View.GONE);
            if (boostButton != null) boostButton.requestFocus();
            return true;
        }
        if (overlayView != null) {
            dismissOverlay();
            return true;
        }
        if (isChannelListVisible()) {
            hideChannelList();
            return true;
        }
        // El panel de episodios también captura el Back — sin este check una
        // pulsación caía al doble-back-exit y el SEGUNDO Back cerraba el
        // player entero con el panel encima (dispatchKeyEvent sí lo cubría;
        // onBackPressed/gestos no).
        if (isEpisodeListVisible()) {
            hideEpisodeList();
            return true;
        }
        // Doble Back para salir: la primera pulsación avisa, la segunda
        // (dentro de BACK_EXIT_WINDOW_MS) cierra el player.
        if (now - backExitPressedAt > BACK_EXIT_WINDOW_MS) {
            backExitPressedAt = now;
            showControls();
            Toast.makeText(getContext(), "Pulsa atrás otra vez para salir", Toast.LENGTH_SHORT).show();
            return true;
        }
        backExitPressedAt = 0;
        suppressBackUntilOpen = true;
        closePlayer();
        return true;
    }

    private boolean isControlsVisible() {
        return controlsOverlay != null && controlsOverlay.getVisibility() == View.VISIBLE;
    }

    private void showControls() {
        if (controlsOverlay == null) return;
        controlsOverlay.setVisibility(View.VISIBLE);
        if (topBar != null) topBar.setVisibility(View.VISIBLE);
        updateControlsUi();
        mainHandler.removeCallbacks(hideControlsRunnable);
        mainHandler.postDelayed(hideControlsRunnable, 7000);
        mainHandler.removeCallbacks(controlsTickRunnable);
        mainHandler.post(controlsTickRunnable);
        applySystemBarVisibility();
        // Foco en el play central (transporte flystream); si aún no es
        // visible porque el player no llegó a READY, cae la fila inferior.
        if (centerPlayBtn != null && centerPlayBtn.getVisibility() == View.VISIBLE) {
            centerPlayBtn.requestFocus();
        } else if (octoStopBtn != null) {
            octoStopBtn.requestFocus();
        }
    }

    private void hideControls() {
        if (controlsOverlay != null) controlsOverlay.setVisibility(View.GONE);
        if (topBar != null) topBar.setVisibility(View.GONE);
        if (centerTransport != null) centerTransport.setVisibility(View.GONE);
        mainHandler.removeCallbacks(hideControlsRunnable);
        mainHandler.removeCallbacks(controlsTickRunnable);
        applySystemBarVisibility();
        // Devolver el foco al rootLayout para que el D-pad siga llegando.
        // Con un menú overlay abierto NO se mueve el foco: robarlo dejaría
        // el menú visible pero inerte al D-pad.
        if (overlayView == null && rootLayoutRef != null) rootLayoutRef.requestFocus();
    }

    // Eleva los controles/topBar sobre las barras del sistema aplicando los
    // insets como margen (en TV y modo inmersivo los insets son 0).
    private void applySystemInsets() {
        if (controlsOverlay != null) {
            ViewGroup.LayoutParams lp = controlsOverlay.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                // En landscape la barra de navegación puede quedar a un lado:
                // sin marginStart/End los textos de los extremos ("Termina")
                // quedan cortados bajo ella.
                if (flp.bottomMargin != systemInsetBottom
                        || flp.leftMargin != systemInsetLeft
                        || flp.rightMargin != systemInsetRight) {
                    flp.bottomMargin = systemInsetBottom;
                    flp.leftMargin = systemInsetLeft;
                    flp.rightMargin = systemInsetRight;
                    controlsOverlay.setLayoutParams(flp);
                }
            }
        }
        if (topBar != null) {
            ViewGroup.LayoutParams lp = topBar.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                if (flp.topMargin != systemInsetTop
                        || flp.leftMargin != systemInsetLeft
                        || flp.rightMargin != systemInsetRight) {
                    flp.topMargin = systemInsetTop;
                    flp.leftMargin = systemInsetLeft;
                    flp.rightMargin = systemInsetRight;
                    topBar.setLayoutParams(flp);
                }
            }
        }
    }

    // Con los controles ocultos (o modo inmersivo forzado) las barras del
    // sistema se ocultan; al mostrar los controles vuelven a verse y los
    // insets mantienen los controles por encima de la barra de navegación.
    private void applySystemBarVisibility() {
        if (dialog == null || dialog.getWindow() == null) return;
        View decor = dialog.getWindow().getDecorView();
        if (immersiveMode || !isControlsVisible()) {
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN);
        } else {
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    private ViewGroup rootLayoutRef = null;

    private void updateControlsUi() {
        if (clockView != null) clockView.setText(clockFormat.format(new java.util.Date()));
        if (controlsOverlay == null || player == null) return;
        long pos = player.getCurrentPosition();
        long dur = player.getDuration();
        // La UI de TV (EPG, logo, sin seek) solo depende del modo explícito,
        // no de si el stream HLS reporta "live". Los streams U7D de Mediaset
        // pueden reportar isCurrentMediaItemLive() aunque sean VOD grabado.
        boolean live = "live".equals(playerMode);

        // Fila EPG (logo + programa) solo en directo; tiempos+seek solo en VOD
        if (octoInfoRow != null) octoInfoRow.setVisibility(live ? View.VISIBLE : View.GONE);
        // Durante scrub/touch-drag el texto lo escribe el propio scrub.
        if (octoPosition != null && !controlsSeeking) {
            octoPosition.setText(live ? "" : formatMs(pos));
        }
        if (octoDuration != null) octoDuration.setText(live ? "" : (dur > 0 ? " / " + formatMs(dur) : " / --:--"));
        // EPG start/end times (directo)
        if (octoEpgStartTv != null) {
            octoEpgStartTv.setText((live && epgNowStart > 0) ? formatClock(epgNowStart) : "");
        }
        if (octoEpgEndTv != null) {
            octoEpgEndTv.setText((live && epgNowEnd > 0) ? formatClock(epgNowEnd) : "");
        }
        if (octoSeek != null) {
            if (live || dur <= 0) {
                octoSeek.setVisibility(View.GONE);
            } else {
                octoSeek.setVisibility(View.VISIBLE);
                if (!controlsSeeking) {
                    octoSeek.setProgress((int) (pos * 1000 / Math.max(1, dur)));
                }
                if (dur > 0 && bookmarksAppliedForDur != dur && octoSeek instanceof MarkedSeekBar) {
                    List<Float> fractions = new ArrayList<>();
                    for (long s : bookmarkSecs) fractions.add((s * 1000f) / dur);
                    ((MarkedSeekBar) octoSeek).setMarkers(fractions);
                    bookmarksAppliedForDur = dur;
                }
            }
        }
        // Barra de progreso del programa EPG (solo directo con horarios)
        if (octoProg != null) {
            if (live && epgNowStart > 0 && epgNowEnd > epgNowStart) {
                long nowSec = System.currentTimeMillis() / 1000;
                int prog = (int) ((nowSec - epgNowStart) * 1000 / (epgNowEnd - epgNowStart));
                octoProg.setVisibility(View.VISIBLE);
                octoProg.setProgress(Math.max(0, Math.min(1000, prog)));
            } else {
                octoProg.setVisibility(View.GONE);
            }
        }
        if (octoPlayBtn != null) {
            octoPlayBtn.setImageResource(player.isPlaying()
                    ? androidx.media3.ui.R.drawable.exo_styled_controls_pause
                    : androidx.media3.ui.R.drawable.exo_styled_controls_play);
        }
        // Cluster de transporte central flystream: rew · play/pause · ffwd,
        // visible siempre que los controles estén visibles y el player listo
        // (reproduciendo muestra pausa; en directo solo play/pause).
        if (centerTransport != null) {
            boolean showCenter = isControlsVisible()
                    && player.getPlaybackState() == Player.STATE_READY;
            centerTransport.setVisibility(showCenter ? View.VISIBLE : View.GONE);
            if (showCenter) {
                centerPlayBtn.setImageResource(player.isPlaying()
                        ? androidx.media3.ui.R.drawable.exo_styled_controls_pause
                        : androidx.media3.ui.R.drawable.exo_styled_controls_play);
                centerRewBtn.setVisibility(live ? View.GONE : View.VISIBLE);
                centerFfwdBtn.setVisibility(live ? View.GONE : View.VISIBLE);
            }
        }
        // "Termina HH:mm" — hora estimada de fin ajustada por la velocidad
        // de reproducción actual (flystream: "Ends 9:02 PM")
        if (octoEndsAt != null) {
            if (!live && dur > 0 && dur > pos) {
                float spd = currentSpeed > 0 ? currentSpeed : 1f;
                long remainRealMs = (long) ((dur - pos) / spd);
                long endEpoch = System.currentTimeMillis() + remainRealMs;
                octoEndsAt.setText("· Termina " + clockFormat.format(new java.util.Date(endEpoch)));
                octoEndsAt.setVisibility(View.VISIBLE);
            } else {
                octoEndsAt.setVisibility(View.GONE);
            }
        }

        if (octoLiveBadge != null) {
            octoLiveBadge.setVisibility(live && epgNow != null && !epgNow.isEmpty()
                    ? View.VISIBLE : View.GONE);
        }
        if (live) {
            // Programa actual + horario EPG (arriba de la barra de progreso)
            if (octoNowTv != null) {
                StringBuilder now = new StringBuilder();
                if (epgNow != null && !epgNow.isEmpty()) now.append(epgNow);
                if (epgNowStart > 0 && epgNowEnd > epgNowStart) {
                    now.append("   ").append(formatClock(epgNowStart))
                       .append(" - ").append(formatClock(epgNowEnd));
                }
                octoNowTv.setText(now.toString());
            }
            if (octoNextTv != null) {
                octoNextTv.setText(epgNext != null && !epgNext.isEmpty()
                        ? "A continuación: " + epgNext : "");
            }
            // Logo del canal: de la lista de canales o, si no hay lista
            // (reproducción directa desde historial/favoritos), del que vino
            // en la llamada play().
            String logo = channelFieldAt(channelIndex, "logo");
            // El fallback solo vale cuando se reproduce directo (sin lista):
            // zapeando a un canal de la lista sin logo propio, mostrar el del
            // canal que abrió el reproductor mostraría un logo equivocado.
            if (logo.isEmpty() && channelIndex < 0 && channelLogoFallback != null) {
                logo = channelLogoFallback;
            }
            if (logo != null && !logo.equals(currentLogoUrl)) {
                currentLogoUrl = logo;
                loadChannelLogo(logo);
            }
            // Top bar: nombre del canal + EPG
            if (playerTitleView != null) {
                String name = channelNameAt(channelIndex);
                if (!name.isEmpty()) playerTitleView.setText(name);
            }
            if (playerSubtitleView != null) {
                StringBuilder sub = new StringBuilder();
                if (epgNow != null && !epgNow.isEmpty()) sub.append("Ahora: ").append(epgNow);
                if (epgNext != null && !epgNext.isEmpty()) {
                    if (sub.length() > 0) sub.append("  ·  ");
                    sub.append("Luego: ").append(epgNext);
                }
                playerSubtitleView.setText(sub.toString());
            }
        }
        refreshFocusLinks();
    }

    // Carga el logo del canal en background con caché en memoria.
    private void loadChannelLogo(String url) {
        if (octoLogo == null) return;
        currentLogoUrl = url;
        if (url == null || url.isEmpty()) {
            octoLogo.setImageDrawable(null);
            octoLogo.setBackgroundColor(Color.TRANSPARENT);
            return;
        }
        android.graphics.Bitmap cached = logoCache.get(url);
        if (cached != null) {
            octoLogo.setImageBitmap(cached);
            return;
        }
        new Thread(() -> {
            try {
                java.net.HttpURLConnection conn =
                        (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                android.graphics.Bitmap bmp;
                // disconnect() no cierra el stream de forma determinista.
                try (java.io.InputStream in = conn.getInputStream()) {
                    bmp = decodeLogo(in);
                } finally {
                    conn.disconnect();
                }
                if (bmp != null) {
                    logoCache.put(url, bmp);
                    mainHandler.post(() -> {
                        if (octoLogo != null && url.equals(currentLogoUrl)) octoLogo.setImageBitmap(bmp);
                    });
                }
            } catch (Exception ignored) {}
        }).start();
    }

    // Decodifica un logo de canal: PNG/JPG/WebP por BitmapFactory, SVG por
    // androidsvg (los logos de Squirrel/BOM Cine/Nautical son .svg y el
    // decodificador nativo devuelve null). Sniff por contenido, no por
    // extensión — hay CDNs que sirven SVG en rutas sin .svg.
    private android.graphics.Bitmap decodeLogo(java.io.InputStream in) {
        try {
            byte[] data;
            {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1 && bos.size() < 2 * 1024 * 1024) {
                    bos.write(buf, 0, n);
                }
                data = bos.toByteArray();
            }
            // Sniff: ¿empieza como XML/SVG tras el whitespace?
            int i = 0;
            while (i < data.length && (data[i] == ' ' || data[i] == '\t'
                    || data[i] == '\n' || data[i] == '\r')) i++;
            boolean isSvg = i + 3 < data.length && data[i] == '<'
                    && (data[i + 1] == '?' || data[i + 1] == 's' || data[i + 1] == 'S' || data[i + 1] == '!');
            if (isSvg) {
                com.caverock.androidsvg.SVG svg =
                        com.caverock.androidsvg.SVG.getFromInputStream(
                                new java.io.ByteArrayInputStream(data));
                // Sin tamaño intrínseco: documento fijo 96dp para que
                // renderToPicture no devuelva un Picture de 0×0.
                if (svg.getDocumentWidth() <= 0 || svg.getDocumentHeight() <= 0) {
                    svg.setDocumentWidth(192f);
                    svg.setDocumentHeight(192f);
                }
                android.graphics.Picture pic = svg.renderToPicture();
                int w = Math.max(1, pic.getWidth());
                int h = Math.max(1, pic.getHeight());
                android.graphics.Bitmap bmp = android.graphics.Bitmap.createBitmap(
                        w, h, android.graphics.Bitmap.Config.ARGB_8888);
                new android.graphics.Canvas(bmp).drawPicture(pic);
                return bmp;
            }
            return android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length);
        } catch (Exception e) {
            return null;
        }
    }

    private String formatMs(long ms) {
        if (ms < 0) ms = 0;
        long totalSec = ms / 1000;
        long h = totalSec / 3600;
        long m = (totalSec % 3600) / 60;
        long s = totalSec % 60;
        if (h > 0) return String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, s);
        return String.format(java.util.Locale.US, "%02d:%02d", m, s);
    }

    // --- Panel lateral de canales estilo Netfly --------------------------------

    private LinearLayout buildChannelListPanel(Context context) {
        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xF20E1116);
        panel.setPadding(0, dp(14), 0, dp(12));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                dp(360), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START | Gravity.TOP);
        panel.setLayoutParams(lp);
        panel.setVisibility(View.GONE);

        TextView header = new TextView(context);
        header.setText("CANALES");
        header.setTextColor(0xFF9E9E9E);
        header.setTextSize(13f);
        header.setTypeface(null, android.graphics.Typeface.BOLD);
        header.setPadding(dp(16), 0, 0, dp(8));
        panel.addView(header);

        ScrollView scroll = new ScrollView(context);
        scroll.setVerticalScrollBarEnabled(false);
        channelListContainer = new LinearLayout(context);
        channelListContainer.setOrientation(LinearLayout.VERTICAL);
        channelListContainer.setFocusable(false);
        scroll.addView(channelListContainer);
        panel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        populateChannelList(context);
        return panel;
    }

    private void populateChannelList(Context context) {
        if (channelListContainer == null || liveChannels == null) return;
        channelListContainer.removeAllViews();
        for (int i = 0; i < liveChannels.length(); i++) {
            final int idx = i;
            String name = "";
            String now = "";
            try {
                Object item = liveChannels.get(i);
                if (item instanceof JSONObject) {
                    JSONObject ch = (JSONObject) item;
                    name = ch.optString("name", ch.optString("title", ""));
                    now = ch.optString("now", "");
                } else {
                    name = String.valueOf(item);
                }
            } catch (Exception ignored) {}

            LinearLayout row = new LinearLayout(context);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(16), dp(9), dp(12), dp(9));
            row.setFocusable(true);
            row.setClickable(true);

            TextView num = new TextView(context);
            num.setText(String.valueOf(i + 1));
            num.setTextColor(ACCENT_COLOR);
            num.setTextSize(15f);
            num.setTypeface(null, android.graphics.Typeface.BOLD);
            row.addView(num, new LinearLayout.LayoutParams(dp(44), ViewGroup.LayoutParams.WRAP_CONTENT));

            LinearLayout texts = new LinearLayout(context);
            texts.setOrientation(LinearLayout.VERTICAL);
            TextView nameTv = new TextView(context);
            nameTv.setText(name);
            nameTv.setTextColor(Color.WHITE);
            nameTv.setTextSize(15f);
            nameTv.setMaxLines(1);
            nameTv.setEllipsize(TextUtils.TruncateAt.END);
            texts.addView(nameTv);
            if (!now.isEmpty()) {
                TextView nowTv = new TextView(context);
                nowTv.setText(now);
                nowTv.setTextColor(0xFF9E9E9E);
                nowTv.setTextSize(12f);
                nowTv.setMaxLines(1);
                nowTv.setEllipsize(TextUtils.TruncateAt.END);
                texts.addView(nowTv);
            }
            row.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            row.setOnClickListener(v -> zapToIndex(idx, true));
            row.setOnFocusChangeListener((v, hasFocus) -> {
                if (hasFocus) {
                    v.setBackgroundColor(0x557B5BF5);
                } else {
                    v.setBackgroundColor(idx == channelIndex ? 0x227B5BF5 : Color.TRANSPARENT);
                }
            });
            if (i == channelIndex) row.setBackgroundColor(0x227B5BF5);
            channelListContainer.addView(row);
        }
    }

    private boolean isChannelListVisible() {
        return channelListPanel != null && channelListPanel.getVisibility() == View.VISIBLE;
    }

    private void showChannelList() {
        if (channelListPanel == null) return;
        channelListPanel.setVisibility(View.VISIBLE);
        // Foco en el canal actual
        mainHandler.post(() -> {
            if (channelListContainer != null && channelIndex >= 0
                    && channelIndex < channelListContainer.getChildCount()) {
                channelListContainer.getChildAt(channelIndex).requestFocus();
            }
        });
    }

    private void hideChannelList() {
        if (channelListPanel != null) channelListPanel.setVisibility(View.GONE);
    }

    // --- Panel lateral de episodios de la temporada (series VOD) -------------

    private LinearLayout buildEpisodeListPanel(Context context) {
        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xF20E1116);
        panel.setPadding(0, dp(14), 0, dp(12));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                dp(360), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START | Gravity.TOP);
        panel.setLayoutParams(lp);
        panel.setVisibility(View.GONE);

        TextView header = new TextView(context);
        header.setText("EPISODIOS");
        header.setTextColor(0xFF9E9E9E);
        header.setTextSize(13f);
        header.setTypeface(null, android.graphics.Typeface.BOLD);
        header.setPadding(dp(16), 0, 0, dp(8));
        panel.addView(header);

        // Chips de temporadas (T1, T2…): tocar un chip emite 'seasonSelected'
        // y JS recarga la lista vía setEpisodes sin cerrar el player.
        if (seasonList != null && seasonList.length() > 1) {
            HorizontalScrollView hs = new HorizontalScrollView(context);
            hs.setHorizontalScrollBarEnabled(false);
            hs.setPadding(0, 0, 0, dp(6));
            seasonChipsRow = new LinearLayout(context);
            seasonChipsRow.setOrientation(LinearLayout.HORIZONTAL);
            hs.addView(seasonChipsRow);
            panel.addView(hs, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            populateSeasonChips(context);
        } else {
            seasonChipsRow = null;
        }

        ScrollView scroll = new ScrollView(context);
        scroll.setVerticalScrollBarEnabled(false);
        episodeListContainer = new LinearLayout(context);
        episodeListContainer.setOrientation(LinearLayout.VERTICAL);
        episodeListContainer.setFocusable(false);
        scroll.addView(episodeListContainer);
        panel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        populateEpisodeList(context);
        return panel;
    }

    private void populateEpisodeList(Context context) {
        if (episodeListContainer == null || episodeList == null) return;
        episodeListContainer.removeAllViews();
        for (int i = 0; i < episodeList.length(); i++) {
            final int idx = i;
            String name = "";
            int epNum = 0;
            int season = 0;
            boolean watched = false;
            try {
                JSONObject ep = episodeList.optJSONObject(i);
                if (ep != null) {
                    name = ep.optString("name", "");
                    epNum = ep.optInt("episode", i + 1);
                    season = ep.optInt("season", 0);
                    watched = ep.optBoolean("watched", false);
                }
            } catch (Exception ignored) {}
            if (name.isEmpty()) name = "Episodio " + epNum;

            LinearLayout row = new LinearLayout(context);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(16), dp(9), dp(12), dp(9));
            row.setFocusable(true);
            row.setClickable(true);

            TextView num = new TextView(context);
            num.setText("E" + epNum);
            num.setTextColor(ACCENT_COLOR);
            num.setTextSize(15f);
            num.setTypeface(null, android.graphics.Typeface.BOLD);
            row.addView(num, new LinearLayout.LayoutParams(dp(48), ViewGroup.LayoutParams.WRAP_CONTENT));

            TextView nameTv = new TextView(context);
            nameTv.setText(name);
            nameTv.setTextColor(Color.WHITE);
            nameTv.setTextSize(15f);
            nameTv.setMaxLines(1);
            nameTv.setEllipsize(TextUtils.TruncateAt.END);
            row.addView(nameTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (watched) {
                TextView check = new TextView(context);
                check.setText("✓");
                check.setTextColor(0xFF4CAF50);
                check.setTextSize(15f);
                check.setTypeface(null, android.graphics.Typeface.BOLD);
                check.setPadding(dp(8), 0, 0, 0);
                row.addView(check);
            }

            final int epSeason = season;
            final int epNumber = epNum;
            final String epName = name;
            row.setOnClickListener(v -> selectEpisodeAt(idx, epSeason, epNumber, epName));
            row.setOnFocusChangeListener((v, hasFocus) -> {
                if (hasFocus) {
                    v.setBackgroundColor(0x557B5BF5);
                } else {
                    v.setBackgroundColor(idx == episodeIndex ? 0x227B5BF5 : Color.TRANSPARENT);
                }
            });
            if (i == episodeIndex) row.setBackgroundColor(0x227B5BF5);
            episodeListContainer.addView(row);
        }
    }

    // Número de temporada del primer episodio de la lista (cuando no llega
    // `season` explícito en play()).
    private int firstEpisodeSeason(JSONArray episodes) {
        if (episodes == null) return 0;
        JSONObject ep = episodes.optJSONObject(0);
        return ep != null ? ep.optInt("season", 0) : 0;
    }

    // Extrae el número de temporada de un elemento del catálogo: acepta
    // enteros planos ([1,2,3]) u objetos ({season:n} / {seasonNumber:n}).
    private int seasonNumberAt(int i) {
        if (seasonList == null) return i + 1;
        Object o = seasonList.opt(i);
        if (o instanceof Number) return ((Number) o).intValue();
        if (o instanceof JSONObject) {
            JSONObject so = (JSONObject) o;
            int n = so.optInt("season", so.optInt("seasonNumber", 0));
            if (n > 0) return n;
        }
        return i + 1;
    }

    private void populateSeasonChips(Context context) {
        if (seasonChipsRow == null || seasonList == null) return;
        seasonChipsRow.removeAllViews();
        for (int i = 0; i < seasonList.length(); i++) {
            final int season = seasonNumberAt(i);
            if (season <= 0) continue;
            TextView chip = new TextView(context);
            chip.setText("T" + season);
            chip.setTextSize(14f);
            boolean sel = season == displayedSeason;
            chip.setTextColor(sel ? 0xFF0E1116 : 0xFFB0B0B0);
            chip.setTypeface(null, android.graphics.Typeface.BOLD);
            chip.setGravity(Gravity.CENTER);
            chip.setPadding(dp(14), dp(6), dp(14), dp(6));
            android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
            bg.setCornerRadius(dp(14));
            bg.setColor(sel ? ACCENT_COLOR : 0x337B5BF5);
            chip.setBackground(bg);
            chip.setFocusable(true);
            chip.setClickable(true);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(dp(4), 0, dp(4), 0);
            chip.setLayoutParams(lp);
            chip.setOnClickListener(v -> onSeasonChip(season));
            chip.setOnFocusChangeListener((v, hasFocus) ->
                    v.setAlpha(hasFocus ? 1f : (season == displayedSeason ? 1f : 0.85f)));
            seasonChipsRow.addView(chip);
        }
    }

    // Click en un chip de temporada: pinta "Cargando…" y pide a JS la lista
    // de esa temporada; JS responde con setEpisodes() sin cerrar el player.
    private void onSeasonChip(int season) {
        if (season == displayedSeason) return;
        displayedSeason = season;
        episodeIndex = -1; // la lista que llegue no contiene el ep actual
        populateSeasonChips(getContext());
        if (episodeListContainer != null) {
            episodeListContainer.removeAllViews();
            TextView loading = new TextView(getContext());
            loading.setText("Cargando temporada " + season + "…");
            loading.setTextColor(0xFF9E9E9E);
            loading.setTextSize(14f);
            loading.setPadding(dp(16), dp(14), dp(16), dp(14));
            episodeListContainer.addView(loading);
        }
        JSObject data = new JSObject();
        data.put("season", season);
        notifyListeners("seasonSelected", data);
        resetControlsTimer();
    }

    private boolean isEpisodeListVisible() {
        return episodeListPanel != null && episodeListPanel.getVisibility() == View.VISIBLE;
    }

    private void showEpisodeList() {
        if (episodeListPanel == null) return;
        episodeListPanel.setVisibility(View.VISIBLE);
        // Foco en el episodio actual
        mainHandler.post(() -> {
            if (episodeListContainer != null && episodeIndex >= 0
                    && episodeIndex < episodeListContainer.getChildCount()) {
                episodeListContainer.getChildAt(episodeIndex).requestFocus();
            } else if (episodeListContainer != null && episodeListContainer.getChildCount() > 0) {
                episodeListContainer.getChildAt(0).requestFocus();
            }
        });
    }

    private void hideEpisodeList() {
        if (episodeListPanel != null) episodeListPanel.setVisibility(View.GONE);
    }

    private void selectEpisodeAt(int idx, int season, int episode, String name) {
        hideEpisodeList();
        // Aviso transitorio mientras JS resuelve los enlaces del episodio (el
        // episodio actual sigue reproduciéndose). No usar showStreamLoading:
        // si la resolución falla ese overlay no se cerraría nunca.
        Toast.makeText(getContext(), "Cargando episodio E" + episode + "…", Toast.LENGTH_LONG).show();
        JSObject data = new JSObject();
        data.put("index", idx);
        data.put("season", season);
        data.put("episode", episode);
        data.put("name", name != null ? name : "");
        notifyListeners("episodeSelected", data);
    }

    private void zapToIndex(int idx) { zapToIndex(idx, false); }

    private void zapToIndex(int idx, boolean immediate) {
        if (liveChannels == null || idx < 0 || idx >= liveChannels.length()) return;
        hideChannelList();
        int direction = idx >= channelIndex ? 1 : -1;
        channelIndex = idx;
        String name = channelNameAt(idx);
        String now = channelFieldAt(idx, "now");
        String next = channelFieldAt(idx, "next");
        epgNow = now;
        epgNext = next;
        // La franja horaria también viaja con el zap — sin esto la barra de
        // progreso y las etiquetas start/end mostraban la del canal anterior.
        epgNowStart = channelLongFieldAt(idx, "start");
        epgNowEnd = channelLongFieldAt(idx, "end");
        Log.i(TAG, "zapToIndex: idx=" + idx + " name=" + name + " now=" + now + " channels=" + liveChannels.length() + " immediate=" + immediate);
        updateControlsUi();
        // Al cambiar de canal, mostrar los controles para feedback visual.
        showControls();
        // Disparar el evento a JS. Con debounce (zapping con flechas): esperar
        // 400ms tras la última tecla para que solo haya un switchChannel por
        // ráfaga. Sin debounce (click directo en la lista de canales): disparar
        // inmediatamente para que no se sienta lento.
        final int fireIdx = idx;
        final int fireDir = direction;
        final String fireName = name;
        Runnable fire = () -> {
            zapDebounceRunnable = null;
            JSObject data = new JSObject();
            data.put("index", fireIdx);
            data.put("direction", fireDir);
            data.put("name", fireName);
            notifyListeners("channelZap", data);
        };
        if (immediate) {
            if (zapDebounceRunnable != null) {
                mainHandler.removeCallbacks(zapDebounceRunnable);
                zapDebounceRunnable = null;
            }
            pendingZapIndex = -1;
            fire.run();
        } else {
            pendingZapIndex = idx;
            if (zapDebounceRunnable != null) mainHandler.removeCallbacks(zapDebounceRunnable);
            zapDebounceRunnable = fire;
            mainHandler.postDelayed(zapDebounceRunnable, 400);
        }
    }

    private String channelNameAt(int index) {
        if (liveChannels == null || index < 0 || index >= liveChannels.length()) return "";
        try {
            Object item = liveChannels.get(index);
            if (item instanceof JSONObject) {
                String n = ((JSONObject) item).optString("name", "");
                return n.isEmpty() ? ((JSONObject) item).optString("title", "") : n;
            }
            return String.valueOf(item);
        } catch (Exception e) {
            return "";
        }
    }

    private String channelFieldAt(int index, String field) {
        if (liveChannels == null || index < 0 || index >= liveChannels.length()) return "";
        try {
            Object item = liveChannels.get(index);
            if (!(item instanceof JSONObject)) return "";
            JSONObject channel = (JSONObject) item;
            String value = channel.optString(field, "");
            if (value.isEmpty() && "now".equals(field)) value = channel.optString("nowPlaying", "");
            if (value.isEmpty() && "next".equals(field)) value = channel.optString("nextPlaying", "");
            return value;
        } catch (Exception e) {
            return "";
        }
    }

    private long channelLongFieldAt(int index, String field) {
        if (liveChannels == null || index < 0 || index >= liveChannels.length()) return 0;
        try {
            Object item = liveChannels.get(index);
            if (!(item instanceof JSONObject)) return 0;
            JSONObject channel = (JSONObject) item;
            String fallback = "start".equals(field) ? "nowPlayingStart" : "nowPlayingEnd";
            Object value = channel.opt(field);
            if (value == null || value.toString().isEmpty()) value = channel.opt(fallback);
            long v = (value instanceof Number) ? ((Number) value).longValue()
                    : Long.parseLong(String.valueOf(value));
            // Epoch en ms (13 dígitos) disfrazado de epoch s: normalizar.
            if (v > 1_000_000_000_000L) v /= 1000;
            return v;
        } catch (Exception e) {
            return 0;
        }
    }

    private void zapChannel(int direction) {
        Log.i(TAG, "zapChannel: dir=" + direction + " liveChannels=" + (liveChannels == null ? "null" : liveChannels.length()) + " channelIndex=" + channelIndex);
        if (liveChannels == null || liveChannels.length() == 0) return;
        int size = liveChannels.length();
        int curIdx = channelIndex;
        // Fallback: si channelIndex es -1 (no se pudo resolver por ID),
        // buscar el canal actual por nombre para que el zapping empiece desde
        // el canal correcto en vez de ir al primero (índice 0).
        if (curIdx < 0 && currentChannelName != null && !currentChannelName.isEmpty()) {
            for (int i = 0; i < size; i++) {
                String name = channelNameAt(i);
                if (name != null && name.equals(currentChannelName)) {
                    curIdx = i;
                    Log.i(TAG, "zapChannel: found current channel by name '" + currentChannelName + "' at index " + i);
                    break;
                }
            }
        }
        int newIndex = curIdx < 0 ? 0 : (curIdx + direction + size) % size;
        zapToIndex(newIndex);
    }

    // Actualiza la lista de canales y el EPG en caliente, sin reabrir el player.
    // Necesario porque la lista puede cargar de forma asíncrona después de que
    // empiece la reproducción (ruta Details → live) y porque el EPG se refresca.
    @PluginMethod
    public void setChannels(PluginCall call) {
        JSONArray channels = call.getArray("channels", null);
        int idx = call.getInt("channelIndex", -1);
        Log.i(TAG, "setChannels: parsed channels=" + (channels == null ? "null" : channels.length()) + " idx=" + idx);
        mainHandler.post(() -> {
            Log.i(TAG, "setChannels: on main thread, channels=" + (channels == null ? "null" : channels.length()));
            // Un zap debounced capturó el índice sobre la lista VIEJA — si
            // dispara ahora, el channelZap apunta al canal equivocado de la
            // lista nueva.
            String pendingZapName = null;
            if (zapDebounceRunnable != null && pendingZapIndex >= 0
                    && liveChannels != null && pendingZapIndex < liveChannels.length()) {
                pendingZapName = channelNameAt(pendingZapIndex);
            }
            if (zapDebounceRunnable != null) {
                mainHandler.removeCallbacks(zapDebounceRunnable);
                zapDebounceRunnable = null;
            }
            pendingZapIndex = -1;
            // Capturar el nombre en la posicion actual ANTES de reemplazar
            // la lista: el idx numerico que empuja JS va siempre por detras
            // del zapping rapido (debounce 400ms + resolucion lenta) — sin
            // esto, el refresco de EPG de cada minuto reseteaba channelIndex
            // a la posicion vieja y el siguiente zap arrancaba desde ahi:
            // saltos "aleatorios" de muchos canales.
            String curNameAtPos = null;
            if (liveChannels != null && channelIndex >= 0 && channelIndex < liveChannels.length()) {
                curNameAtPos = channelNameAt(channelIndex);
            }
            liveChannels = channels;
            if (channels != null && channels.length() > 1 && !"youtube".equals(playerMode)) {
                playerMode = "live";
                Log.i(TAG, "setChannels: inferred live mode for " + channels.length() + " channels");
            }
            int reResolved = -1;
            if (curNameAtPos != null && !curNameAtPos.isEmpty() && channels != null) {
                // Mismo indice primero: con nombres duplicados en la lista
                // (variantes regionales/HD), el scan encuentra la primera
                // copia y la posicion saltaria aunque el canal no se movio.
                if (channelIndex >= 0 && channelIndex < channels.length()
                        && curNameAtPos.equals(channelNameAt(channelIndex))) {
                    reResolved = channelIndex;
                } else {
                    for (int i = 0; i < channels.length(); i++) {
                        if (curNameAtPos.equals(channelNameAt(i))) { reResolved = i; break; }
                    }
                }
            }
            if (reResolved >= 0) {
                if (reResolved != idx) {
                    Log.i(TAG, "setChannels: posicion conservada por nombre '" + curNameAtPos + "' en " + reResolved + " (idx JS desfasado: " + idx + ")");
                }
                channelIndex = reResolved;
            } else if (idx >= 0) {
                channelIndex = idx;
            } else if (channelIndex < 0 && channels != null && currentChannelName != null && !currentChannelName.isEmpty()) {
                // Fallback: buscar el canal actual por nombre si channelIndex es -1
                for (int i = 0; i < channels.length(); i++) {
                    String name = channelNameAt(i);
                    if (name != null && name.equals(currentChannelName)) {
                        channelIndex = i;
                        Log.i(TAG, "setChannels: found current channel by name '" + currentChannelName + "' at index " + i);
                        break;
                    }
                }
            }
            // Actualizar EPG del canal actual con lo que venga en la lista
            if (liveChannels != null && channelIndex >= 0 && channelIndex < liveChannels.length()) {
                String now = channelFieldAt(channelIndex, "now");
                String next = channelFieldAt(channelIndex, "next");
                long start = channelLongFieldAt(channelIndex, "start");
                long end = channelLongFieldAt(channelIndex, "end");
                if (!now.isEmpty()) epgNow = now;
                if (!next.isEmpty()) epgNext = next;
                if (start > 0) epgNowStart = start;
                if (end > 0) epgNowEnd = end;
            }
            // Rearmar el zap que el reemplazo cancelo: el usuario estaba
            // zapeando cuando llego el refresco — sin esto el zap se comia
            // en silencio. zapToIndex re-debounca el evento channelZap en la
            // posicion ya re-resuelta por nombre (channelIndex).
            if (pendingZapName != null && channelIndex >= 0 && liveChannels != null
                    && channelIndex < liveChannels.length()
                    && pendingZapName.equals(channelNameAt(channelIndex))) {
                Log.i(TAG, "setChannels: rearmando zap pendiente a '" + pendingZapName + "' idx=" + channelIndex);
                zapToIndex(channelIndex);
            }
            // Si el panel de canales no existía (llegó channels: null al abrir)
            // y ahora hay lista, crearlo y añadirlo al root. Si ya existía,
            // repoblarlo con la lista nueva.
            if (channelListPanel == null && liveChannels != null && liveChannels.length() > 1
                    && rootLayoutRef != null) {
                channelListPanel = buildChannelListPanel(getContext());
                rootLayoutRef.addView(channelListPanel);
            } else if (channelListPanel != null && channelListContainer != null
                    && liveChannels != null && liveChannels.length() > 1) {
                populateChannelList(getContext());
            } else if (channelListPanel != null && channelListContainer != null
                    && (liveChannels == null || liveChannels.length() <= 1)) {
                // La lista se encogió a ≤1 canal: el panel conserva filas de
                // la lista vieja cuyo click zappea a un índice sin sentido.
                if (isChannelListVisible()) hideChannelList();
                channelListContainer.removeAllViews();
            }
            // La lista llegó tarde (abierto desde Seguir viendo/Details):
            // crear ahora el detector de swipe — en móvil era el único camino
            // de zapping y quedaba muerto para siempre.
            ensureSwipeGestureDetector(getContext());
            updateControlsUi();
            updatePlayerSubtitle(channelNameAt(channelIndex));
            Log.i(TAG, "setChannels: done, liveChannels now=" + (liveChannels == null ? "null" : liveChannels.length()));
            call.resolve();
        });
    }

    // Actualiza la lista de episodios de la temporada sin reabrir el player
    // (p. ej. si la lista llega después de empezar la reproducción).
    @PluginMethod
    public void setEpisodes(PluginCall call) {
        JSONArray episodes = call.getArray("episodes", null);
        int idx = call.getInt("episodeIndex", -1);
        // `season`: temporada a la que pertenece la lista (respuesta a
        // 'seasonSelected'); actualiza el chip activo sin reconstruir panel.
        int season = call.getInt("season", 0);
        mainHandler.post(() -> {
            episodeList = episodes;
            episodeIndex = idx;
            if (season > 0) {
                displayedSeason = season;
                if (seasonChipsRow != null) populateSeasonChips(getContext());
            }
            if (octoEpisodesBtn != null) {
                boolean show = episodeList != null && episodeList.length() > 0
                        && !"live".equals(playerMode);
                octoEpisodesBtn.setVisibility(show ? View.VISIBLE : View.GONE);
                refreshFocusLinks();
            }
            if (episodeList != null && episodeList.length() > 0) {
                if (episodeListPanel == null && rootLayoutRef != null) {
                    episodeListPanel = buildEpisodeListPanel(getContext());
                    rootLayoutRef.addView(episodeListPanel);
                } else if (episodeListContainer != null) {
                    populateEpisodeList(getContext());
                }
            } else if (episodeListContainer != null) {
                // Lista vaciada: las filas viejas seguirían clickables y
                // emitirían episodeSelected con índices de otra temporada.
                if (isEpisodeListVisible()) hideEpisodeList();
                episodeListContainer.removeAllViews();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void switchChannel(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty() || player == null) {
            call.reject("url required or player not active");
            return;
        }
        Uri parsedZap = Uri.parse(url);
        String zapScheme = parsedZap.getScheme();
        if (zapScheme == null || !(zapScheme.equalsIgnoreCase("http") || zapScheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        final Boolean zapWarpBound = call.getBoolean("warpBound");
        // Guard de generación: un zap tardío no debe pisar un play() nuevo
        // (la respuesta atrasada de channelZap reemplazaba el MediaSource de
        // una película recién abierta con el canal viejo).
        final long zapReqId = playRequestId.get();
        mainHandler.post(() -> {
            try {
                // El player pudo cerrarse entre el check del bridge y este
                // runnable (closePlayer corre en el mismo hilo).
                if (player == null) { call.reject("player not active"); return; }
                if (zapReqId != playRequestId.get()) { call.reject("superseded"); return; }
                currentUrl = url != null ? url : "";
                String streamType = call.getString("streamType", "hls");
                boolean direct = call.getBoolean("direct", false);
                boolean bypassVpn = call.getBoolean("bypassVpn", false);
                if (com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()) { direct = false; bypassVpn = false; }
                String title = call.getString("title", "");
                int idx = call.getInt("channelIndex", channelIndex);
                String now = call.getString("epgNow", null);
                String next = call.getString("epgNext", null);
                Double epS = call.getDouble("epgStart");
                Double epE = call.getDouble("epgEnd");
                if (epS != null) epgNowStart = epS.longValue();
                if (epE != null) epgNowEnd = epE.longValue();
                JSONObject headersJson = call.getObject("headers", new JSObject());
                // DRM del canal zapeado: sin transportarlo, un canal
                // dash+clearkey/widevine moría al zapear (mismo threading
                // que play(): las clearKeys viajan por licenseUrl).
                String zapLicenseUrl = call.getString("licenseUrl", null);
                JSONObject zapClearKeys = call.getObject("clearKeys", null);
                if (zapClearKeys != null && zapClearKeys.length() > 0) {
                    zapLicenseUrl = "clearkey:" + zapClearKeys.toString();
                }
                JSONObject zapDrmHeadersJson = call.getObject("drmHeaders", new JSObject());
                if (idx >= 0 && liveChannels != null && idx < liveChannels.length()) channelIndex = idx;
                if (title != null && !title.isEmpty()) currentChannelName = title;
                epgNow = now;
                epgNext = next;
                // La vinculación a la IP del túnel del canal ANTERIOR no vale
                // para el nuevo (Fastream y cía. firman por IP): refrescarla.
                // Sin el flag de JS queda NULL (ruta ambigua → fail-closed),
                // nunca el sello residual del canal anterior — un FALSE
                // heredado autorizaba el bypass directo del recovery.
                boundToWarp = zapWarpBound;

                // Reuse the same routing policy as initial playback. The old
                // implementation always used DefaultHttpDataSource here, so a
                // channel zap silently bypassed WARP for non-TDT streams.
                Map<String, String> headers = parseHeaders(headersJson);
                currentStreamType = streamType;
                currentDirect = direct;
                currentBypassVpn = bypassVpn;
                currentHeaders = headers;
                lastSourceUsedWarp = shouldUseWarpProxy(url, direct, bypassVpn);
                DataSource.Factory dsFactory = buildStreamDataSourceFactory(url, headers, direct, bypassVpn);
                // Al hacer zapping el subtítulo externo ya no aplica.
                externalSubUrl = null;
                externalSubMime = null;
                clearExternalCues();
                pendingSelectExternalSub = false;
                lastDataSourceFactory = dsFactory;
                lastStreamType = streamType;
                DrmSessionManager zapDrm = buildDrmSessionManagerFor(zapLicenseUrl,
                        parseHeaders(zapDrmHeadersJson), headers, direct, bypassVpn);
                lastDrmSessionManager = zapDrm;
                lastLicenseUrl = zapLicenseUrl;
                MediaSource source = buildMediaSource(url, streamType, dsFactory, zapDrm, zapLicenseUrl);
                // Canal nuevo → presupuesto de reintentos nuevo: si el zap llega
                // tras errores del canal anterior, sin el reset el nuevo enlace
                // hereda contadores agotados y muere al primer tropiezo.
                cancelBufferingCheck();
                bufferingRetries = 0;
                behindLiveRetries = 0;
                sourceErrorRetries = 0;
                decodeErrorRetries = 0;
                wasPlayingReady = false;
                rebufferCount = 0;
                rebufferWindowStart = 0;
                bufferEnteredAtMs = 0;
                bufferedAccumMs = 0;
                warpBypassedAfterRebuffer = false;
                qualityCapped = false;
                // El selector se reutiliza entre zaps — levantar el cap de
                // 720p que hubiera aplicado el canal anterior.
                if (trackSelector != null) {
                    try {
                        trackSelector.setParameters(trackSelector.buildUponParameters()
                                .setMaxVideoSize(Integer.MAX_VALUE, Integer.MAX_VALUE)
                                .build());
                    } catch (Exception ignored) {}
                }
                // No llamar a player.stop() antes de setMediaSource: el propio
                // setMediaSource + prepare resetean el player y la sesión de audio
                // correctamente. El stop() explícito puede dejar la sesión de audio
                // en un estado intermedio cuando se hace zapping rápido, causando
                // que todos los canales se queden sin audio.
                float savedVolume = player.getVolume();
                player.setMediaSource(source);
                lastMediaSource = source;
                player.prepare();
                // Restore volume — setMediaSource puede resetearla a 0 en algunos casos.
                if (savedVolume > 0f) player.setVolume(savedVolume);
                player.play();
                updatePlayerSubtitle(title.isEmpty() ? channelNameAt(channelIndex) : title);
                updateControlsUi();
                // Bump tras aplicar el zap: los retry/recovery pendientes del
                // canal ANTERIOR capturaron el id viejo y si disparan ahora
                // reconstruirían el MediaSource del canal nuevo con la URL
                // vieja. Invalidarlos como hace closePlayer().
                playRequestId.incrementAndGet();
                call.resolve(new JSObject().put("status", "switched"));
            } catch (Exception e) {
                call.reject("switchChannel failed: " + e.getMessage());
            }
        });
    }

    // ─── Mini-player PiP ─────────────────────────────────────────────────
    // Segundo ExoPlayer ligero en una vista flotante. Regla de audio: el mini
    // siempre suena; el principal queda muteado (setVolume(0)) mientras haya
    // PiP, y no pide audio focus (setAudioAttributes con handleAudioFocus=false
    // en el mini evita peleas de foco entre los dos players).

    @PluginMethod
    public void playPip(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri parsed = Uri.parse(url);
        String scheme = parsed.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        String type = call.getString("streamType", "hls");
        boolean direct = call.getBoolean("direct", false);
        // bypassVpn es la misma ruta que direct (NO_PROXY) — antes se parseaba
        // y se descartaba, y el mini salía por el proxy aunque el stream lo
        // prohibiera.
        boolean bypassVpn = call.getBoolean("bypassVpn", false);
        if (com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()) { direct = false; bypassVpn = false; }
        Map<String, String> headers = parseHeaders(call.getObject("headers", new JSObject()));
        String title = call.getString("title", "");
        final boolean pipDirect = direct || bypassVpn;
        final Boolean warpBound = call.getBoolean("warpBound");
        mainHandler.post(() -> {
            try {
                showPip(url, type, headers, pipDirect, title, warpBound);
                call.resolve(new JSObject().put("status", "pip"));
            } catch (Exception e) {
                call.reject("playPip failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stopPip(PluginCall call) {
        mainHandler.post(() -> {
            stopPipInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void isPipActive(PluginCall call) {
        call.resolve(new JSObject().put("active", pipPlayer != null));
    }

    // Liveness para el watchdog del WebView: cualquier UI nativa viva cuenta
    // como activa (player, PiP, diálogo de embed, resolver o carga). Si la
    // app quedó con root oculto y aquí no hay nada, el player murió sin
    // emitir 'closed' y el JS debe restaurar la UI.
    @PluginMethod
    public void isActive(PluginCall call) {
        mainHandler.post(() -> {
            boolean active = player != null || pipPlayer != null
                    || embedDialog != null || dialog != null || overlayDialog != null;
            call.resolve(new JSObject().put("active", active));
        });
    }

    private static AudioAttributes mainAudioAttrs() {
        return new AudioAttributes.Builder().setContentType(2).setUsage(1).build();
    }

    // Crea el detector de swipe vertical para zapping en móvil cuando haya
    // lista de canales. Se llama desde openPlayer y desde setChannels — antes
    // solo existía si la lista llegaba ya en play(), así que abrir un directo
    // desde Seguir viendo (lista asíncrona) dejaba el zapping táctil muerto.
    private void ensureSwipeGestureDetector(Context context) {
        if (swipeGestureDetector != null) return;
        if (!"live".equals(playerMode) || liveChannels == null || liveChannels.length() <= 1) return;
        swipeGestureDetector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            private static final int SWIPE_THRESHOLD = 80;
            private static final int SWIPE_VELOCITY = 100;
            private float downY = 0;
            @Override
            public boolean onDown(MotionEvent e) {
                downY = e.getY();
                return true;
            }
            @Override
            public boolean onFling(MotionEvent e1, MotionEvent e2, float vx, float vy) {
                float dy = e2.getY() - e1.getY();
                float dx = Math.abs(e2.getX() - e1.getX());
                // Swipe vertical: dy dominante, no horizontal
                if (Math.abs(dy) > SWIPE_THRESHOLD && Math.abs(dy) > dx
                        && Math.abs(vy) > SWIPE_VELOCITY) {
                    boolean canZap = "live".equals(playerMode)
                            && liveChannels != null && liveChannels.length() > 1;
                    if (canZap) {
                        // Swipe arriba (dy negativo) → canal siguiente
                        // Swipe abajo (dy positivo) → canal anterior
                        zapChannel(dy < 0 ? 1 : -1);
                        return true;
                    }
                }
                return false;
            }
        });
    }

    // Política de enrutado WARP compartida por openPlayer/zapChannel: decide si
    // una URL debe salir por el proxy HTTP local de CloudProxy.
    // Hosts geo/IP-bound: los tokens se mintean en la resolución por la IP
    // FÍSICA (estos dominios están en la lista bypass del plano WARP, igual
    // que AETHER_BYPASS_SUFFIX de Electron). Reproducirlos por el túnel
    // invalida el token — el 492 de atresmedia / 403 de mediaset hdnea.
    // Antes solo tdtspain.com/tdtchannels.com estaban exentos y cualquier
    // sesión WARP reproducía atres-live/mediasetinfinity/rtve por el túnel
    // con token ligado a la IP física → 492 determinista.
    private boolean isGeoBypassDomain(String url) {
        if (url == null) return false;
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            if (host.equals("dai.google.com")) return true;
            final String[] suffixes = {
                "rtve.es", "mediaset.net", "mediasetinfinity.es",
                "atresplayer.com", "atresmedia.com", "mdstrm.com",
                "flumotion.cloud", "interactvty.com",
            };
            for (String sfx : suffixes) {
                if (host.equals(sfx) || host.endsWith("." + sfx)) return true;
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean shouldUseWarpProxy(String url, boolean direct, boolean forceBypassProxy) {
        if (forceBypassProxy || direct) return false;
        // EXPERIMENTO TDT-via-WARP: los hosts geo/IP-bound de TV ya NO estan
        // exentos — la resolucion tambien sale por el tunel (ver http.js de
        // tdtspain), asi que el token IP-bound se mintea y reproduce con la
        // misma IP de salida WARP. YouTube sigue exento: NewPipe resuelve
        // con direct:true (fisica) y esa pareja es autoconsistente.
        if (isYouTubeDomain(url) || isLoopbackUrl(url) || isLanUrl(url)) return false;
        // La única salida física permitida para streams externos es la marcada
        // explícitamente como TDT/direct arriba. Si WARP cae, conservar la ruta
        // del proxy hace que el stream falle y active la reconexión, en vez de
        // filtrar la IP real o reproducir con una IP distinta a la resolución.
        if (!com.octostream.cloudproxy.CloudProxyPlugin.isLocalProxyUp()) {
            // NO markDisconnected(): un miss suelto de sonda (en main thread
            // y/o con la cola de aether saturada) tumbaba la sesión entera
            // saltándose la histéresis de 3 misses de getStatusSync — era el
            // loop de "se cae WARP" en cada play/zap con túnel sano. La
            // sonda async de isLocalProxyUp ya contabiliza misses reales.
            Log.w(TAG, "WARP proxy no responde — manteniendo el stream ligado al proxy");
        }
        return true;
    }

    // Construye el DataSource.Factory del stream principal (o de un zap),
    // enrutando por WARP salvo que forceBypassProxy fuerce directo — se usa
    // cuando el túnel WARP local está caído y reintentar por el mismo proxy

    /**
     * Traduce un PlaybackException a una frase legible para el log estilo
     * Kodi: qué pasó y por qué, sin tener que conocer los códigos de Media3.
     */
    private static String describePlaybackError(androidx.media3.common.PlaybackException error) {
        int code = error.errorCode;
        String detail = error.getMessage() != null ? error.getMessage() : "";
        if (detail.length() > 120) detail = detail.substring(0, 120);
        String base;
        if (code >= 2000 && code < 3000) {
            switch (code) {
                case 2002: base = "timeout de red — el servidor no responde a tiempo"; break;
                case 2004: base = "conexión rechazada — el proxy o el host no aceptan"; break;
                case 2001: base = "HTTP inválido — respuesta corrupta o inesperada del servidor"; break;
                case 2003: base = "respuesta HTTP de error (403/404/410 — token caducado u host caído)"; break;
                case 2005: base = "archivo no encontrado o detrás de autenticación"; break;
                case 2006: base = "demasiadas redirecciones"; break;
                case 2007: base = "cleartext HTTP bloqueado por el sistema"; break;
                case 2008: base = "semántica HTTP inválida"; break;
                default: base = "error de red/IO"; break;
            }
        } else if (code >= 3000 && code < 4000) {
            base = "error de decodificación de medios — el códec no entiende el stream";
        } else if (code >= 4000 && code < 5000) {
            base = "error del decodificador — códec del sistema saturado o ausente";
        } else if (code >= 5000 && code < 6000) {
            base = "error de procesamiento DRM";
        } else if (code == 1002) {
            base = "error de runtime del player";
        } else if (code == 1001) {
            base = "error genérico de reproducción";
        } else if (code == 1003) {
            base = "formato de media no soportado";
        } else if (code == 1004) {
            base = "media tras una ventana en vivo ya cerrada";
        } else if (code == 7001) {
            base = "error de audio — dispositivo no disponible o saturado";
        } else {
            base = "error de player (codigo " + code + ")";
        }
        return base + (detail.isEmpty() ? "" : " [" + detail + "]");
    }

    /**
     * formatea ms para logs legibles (delegado a OctoLog.secs).
     */
    // roto nunca se recuperaría (ver onPlayerError / isWarpConnRefused).
    private DataSource.Factory buildStreamDataSourceFactory(String url, Map<String, String> headers,
            boolean direct, boolean forceBypassProxy) {
        String ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        boolean useWarpProxy = shouldUseWarpProxy(url, direct, forceBypassProxy);
        if (useWarpProxy || direct || forceBypassProxy || isTdtSpainDomain(url) || isYouTubeDomain(url)) {
            try {
                OkHttpDataSource.Factory okHttpFactory = new OkHttpDataSource.Factory(
                        createStreamHttpClient(url, direct, forceBypassProxy))
                        .setUserAgent(ua);
                if (!headers.isEmpty()) okHttpFactory.setDefaultRequestProperties(headers);
                return new DefaultDataSource.Factory(getContext(), okHttpFactory);
            } catch (Exception e) {
                Log.e(TAG, "Failed to create OkHttpDataSource with WARP/VPS proxy: " + e.getMessage());
                if (useWarpProxy) {
                    throw new IllegalStateException("No se pudo crear el proxy WARP/VPS del stream", e);
                }
            }
        }
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(30000)
                .setUserAgent(ua);
        if (!headers.isEmpty()) httpFactory.setDefaultRequestProperties(headers);
        if (forceBypassProxy) Log.i(TAG, "Using DefaultHttpDataSource — bypass de WARP tras fallo del proxy local");
        return new DefaultDataSource.Factory(getContext(), httpFactory);
    }


    private OkHttpClient createStreamHttpClient(String url, boolean direct,
            boolean forceBypassProxy) {
        boolean useProxy = shouldUseWarpProxy(url, direct, forceBypassProxy);
        OkHttpClient.Builder builder = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true);
        if (useProxy) {
            String proxyAddr = com.octostream.cloudproxy.CloudProxyPlugin.getHttpProxyAddr();
            if (proxyAddr != null) {
                String[] parts = proxyAddr.split(":", 2);
                builder.proxy(new java.net.Proxy(java.net.Proxy.Type.HTTP,
                        new java.net.InetSocketAddress(parts[0], Integer.parseInt(parts[1]))));
            } else {
                // Fail-closed, no NO_PROXY: shouldUseWarpProxy ya decidió que
                // esta fuente va por el túnel — un addr null era la única
                // vía por la que un stream tunnel-bound salía en claro.
                throw new IllegalStateException("WARP proxy address unavailable for tunnel-bound stream");
            }
        } else {
            builder.proxy(java.net.Proxy.NO_PROXY);
        }
        return builder.build();
    }

    // Detecta si un PlaybackException viene de que el proxy HTTP local de WARP
    // (127.0.0.1:puerto) rechazó la conexión — el túnel Aether está caído o
    // reconectando. Reintentar con el mismo factory nunca se recupera solo.
    // Un aether zombie (acepta el socket, data-plane muerto) no produce
    // ConnectException sino SocketTimeoutException/SocketException contra
    // 127.0.0.1 — se cubren las tres. El chequeo del texto se mantiene: un
    // timeout al ORIGEN remoto no es fallo del proxy.
    // HTTP 492 = token ligado a otra IP (atresmedia lo devuelve cuando la
    // URL firmada se pide desde una IP distinta de la que la resolvió —
    // flap WiFi↔celular, rotación CGNAT del ISP). Es DETERMINISTA por URL:
    // reintentar con el mismo token da 492 siempre, así que el bucle de
    // reintentos IO (hasta ~10s de pantalla negra) es tiempo perdido — el
    // error debe propagar a JS de inmediato para que re-resuelva fresca.
    private static boolean isIpBoundTokenReject(Throwable t) {
        int depth = 0;
        while (t != null && depth++ < 8) {
            if (t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
                int rc = ((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) t).responseCode;
                if (rc == 492) return true;
            }
            t = t.getCause();
        }
        return false;
    }

    private static boolean isWarpConnRefused(Throwable t) {
        int depth = 0;
        while (t != null && depth++ < 8) {
            if (t instanceof java.net.ConnectException
                    || t instanceof java.net.SocketTimeoutException
                    || t instanceof java.net.SocketException) {
                String m = t.getMessage();
                if (m != null && m.contains("127.0.0.1")) return true;
            }
            t = t.getCause();
        }
        return false;
    }

    // Factory del PiP: delega en la MISMA política/gate de proxy que el
    // stream principal (buildStreamDataSourceFactory → shouldUseWarpProxy).
    // Antes el PiP montaba su propio cliente y proxaba todo lo no
    // loopback/LAN — un canal geo-bypass (TDT/YouTube) salía por el túnel
    // y un stream direct/bypass podía acabar proxied.
    // OJO: getHttpProxyAddr() NUNCA devuelve null — la addr existe aunque
    // el túnel esté caído; la sonda de vida es isLocalProxyUp() y la
    // decisión de ruta (fail-closed) vive en shouldUseWarpProxy.
    private DataSource.Factory makePipDsFactory(String url, Map<String, String> headers, boolean direct) {
        return buildStreamDataSourceFactory(url, headers, direct, false);
    }

    private void attachPipToBestParent() {
        if (pipLayout == null) return;
        // getActivity() puede ser null desde closePlayer()/handleOnDestroy —
        // NPE en onDestroy = crash.
        android.app.Activity a = getActivity();
        ViewGroup parent = (dialog != null && dialog.isShowing() && rootLayoutRef != null)
                ? rootLayoutRef
                : (a != null && a.getWindow() != null
                    ? (ViewGroup) a.getWindow().getDecorView() : null);
        if (parent == null) return;
        if (pipLayout.getParent() == parent) return;
        if (pipLayout.getParent() != null) {
            ((ViewGroup) pipLayout.getParent()).removeView(pipLayout);
        }
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                dp(340), dp(191), Gravity.BOTTOM | Gravity.END);
        lp.setMargins(0, 0, dp(24), dp(24));
        parent.addView(pipLayout, lp);
        pipLayout.setElevation(dp(6));
        // Los overlays de controles deben quedar por encima del mini.
        if (controlsOverlay != null && controlsOverlay.getParent() == parent) controlsOverlay.bringToFront();
        if (topBar != null && topBar.getParent() == parent) topBar.bringToFront();
        if (channelListPanel != null) channelListPanel.bringToFront();
        if (episodeListPanel != null) episodeListPanel.bringToFront();
        // Mover la PlayerView entre ventanas (diálogo del partido → decorView
        // y viceversa) no siempre repinta su SurfaceView: se queda con el
        // último frame — negro o transparente ("hole punch" de la surface
        // vieja sin sustituir) — hasta el siguiente keyframe, que puede no
        // llegar nunca en directo si el decoder no fuerza uno nuevo. Forzar
        // el rebind (setPlayer(null) + setPlayer(pipPlayer)) hace que
        // PlayerView pida una Surface nueva a la ventana actual y reintente
        // el primer frame; sin rebind el mini queda "colgado" hasta que el
        // usuario lo cierra y lo reabre.
        if (pipView != null && pipPlayer != null) {
            pipView.setPlayer(null);
            pipView.setPlayer(pipPlayer);
        }
    }

    private void showPip(String url, String type, Map<String, String> headers, boolean direct, String title, Boolean warpBound) {
        stopPipInternal();
        Context context = getContext();
        pipUrl = url;
        pipType = type != null ? type : "hls";
        pipHeaders = headers != null ? headers : new HashMap<>();
        pipDirect = direct;
        pipTitle = title != null ? title : "";
        pipWarpBound = warpBound;
        pipUsedWarp = shouldUseWarpProxy(url, direct, false);
        // Un PiP nuevo no hereda subs de un contenido pip anterior.
        pipSubConfigs = null;
        pipExtSubUrl = null;
        pipExtSubMime = null;

        pipLayout = new FrameLayout(context);
        pipLayout.setBackgroundColor(Color.BLACK);
        pipLayout.setFocusable(true);
        pipLayout.setFocusableInTouchMode(true);
        pipLayout.setClickable(true);

        pipView = new PlayerView(context);
        pipView.setUseController(false);
        pipView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        pipLayout.addView(pipView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView label = new TextView(context);
        label.setText(pipTitle);
        label.setTextColor(Color.WHITE);
        label.setTextSize(11);
        label.setPadding(dp(6), dp(2), dp(6), dp(2));
        label.setBackgroundColor(0x66000000);
        label.setVisibility(pipTitle.isEmpty() ? View.GONE : View.VISIBLE);
        pipLayout.addView(label, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.START));

        TextView close = new TextView(context);
        close.setText("✕");
        close.setTextColor(Color.WHITE);
        close.setTextSize(14);
        close.setPadding(dp(8), dp(4), dp(8), dp(4));
        close.setBackgroundColor(0x66000000);
        close.setClickable(true);
        close.setFocusable(true);
        close.setOnClickListener(v -> stopPipInternal());
        pipLayout.addView(close, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.END));

        // Tap/OK sobre el mini: intercambiar contenido con el principal.
        View.OnClickListener swap = v -> swapPip();
        pipLayout.setOnClickListener(swap);
        pipView.setOnClickListener(swap);
        pipLayout.setOnKeyListener((v, keyCode, event) -> {
            if (event.getAction() == KeyEvent.ACTION_DOWN
                    && (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER)) {
                swapPip();
                return true;
            }
            return false;
        });

        // Antes de que el mini pida el audio focus, el principal lo suelta:
        // si no, recibiría AUDIOFOCUS_LOSS y Media3 lo pausaría.
        if (player != null) {
            mainVolBeforePip = Math.max(player.getVolume(), 0.01f);
            player.setAudioAttributes(mainAudioAttrs(), false);
            player.setVolume(0f);
        }

        AudioAttributes aa = new AudioAttributes.Builder()
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .setUsage(C.USAGE_MEDIA)
                .build();
        // El mini se ve a ~340dp: decodificar 1080p para él dispara CPU/GPU y
        // RAM en boxes débiles. Track selector capado a ~270p/600kbps (los
        // masters HLS eligen la variante más baja que cumpla) y LoadControl
        // pequeño — el default reserva ~50MB, demasiado para un 2º player.
        // YouTube (manifest.googlevideo.com) se capa aún más, al mínimo
        // (~144p/300kbps): en el mini solo importa el audio.
        boolean yt = url != null
            && (url.contains("googlevideo.com") || url.contains("youtube"));
        DefaultTrackSelector pipTrackSelector = new DefaultTrackSelector(context);
        pipTrackSelector.setParameters(pipTrackSelector.buildUponParameters()
                .setMaxVideoSize(yt ? 256 : 480, yt ? 144 : 270)
                .setMaxVideoBitrate(yt ? 300_000 : 600_000)
                .build());
        DefaultLoadControl pipLoadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(10_000, 30_000, 1_000, 2_000)
                .setTargetBufferBytes(15 * 1024 * 1024)
                .build();
        // El RenderersFactory por defecto no usa extensiones: sin PREFER el
        // mini también quedaría mudo con audio AC3/DTS (debrid .mkv).
        DefaultRenderersFactory pipRenderersFactory = new NextRenderersFactory(context)
                .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
                .setEnableDecoderFallback(true);
        pipPlayer = new ExoPlayer.Builder(context)
                .setAudioAttributes(aa, true)
                .setTrackSelector(pipTrackSelector)
                .setLoadControl(pipLoadControl)
                .setRenderersFactory(pipRenderersFactory)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .build();
        // Sin listener, un error del mini (492 token caducado, caída de red)
        // dejaba la ventanita negra para siempre sin avisar a JS — emitir el
        // error y cerrar el PiP para que el usuario reabra o zapee.
        pipPlayer.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(androidx.media3.common.PlaybackException error) {
                Log.w(TAG, "PiP error: " + error.getMessage());
                notifyState("pip_error", describePlaybackError(error));
                mainHandler.post(() -> stopPipInternal());
            }
        });
        pipView.setPlayer(pipPlayer);
        try {
            DataSource.Factory dsf = makePipDsFactory(url, pipHeaders, direct);
            pipPlayer.setMediaSource(buildMediaSource(url, pipType, dsf, null, null));
            pipPlayer.setVolume(1f);
            pipPlayer.prepare();
            pipPlayer.play();
        } catch (Exception e) {
            Log.e(TAG, "showPip failed", e);
            stopPipInternal();
            return;
        }
        attachPipToBestParent();
    }

    private void swapPip() {
        if (pipPlayer == null || player == null || pipUrl == null) return;
        // El mini no construye DrmSessionManager — swappear un main con DRM
        // lo devolvería a main sin licencia → DRM error y player muerto.
        if (lastDrmSessionManager != null || lastLicenseUrl != null) {
            notifyState("pip_error", "No se puede intercambiar un stream con DRM");
            return;
        }
        // Contenido del mini → principal; el del principal → mini.
        String mUrl = currentUrl, mType = currentStreamType, mTitle = currentChannelName;
        Map<String, String> mHeaders = currentHeaders;
        boolean mDirect = currentDirect;
        boolean mBypass = currentBypassVpn;
        Boolean mWarpBound = boundToWarp;
        boolean mUsedWarp = lastSourceUsedWarp;
        // Posición VOD del mini para continuarla en main (live → 0/live edge).
        long pipPosMs = 0;
        try { pipPosMs = Math.max(0, pipPlayer.getCurrentPosition()); } catch (Exception ignored) {}

        // Los subs viajan con su stream: main adopta los del mini (normalmente
        // ninguno) y los suyos quedan aparcados en pipSub* hasta un swap-back.
        List<MediaItem.SubtitleConfiguration> savedProviderSubs = providerSubConfigs;
        String savedExtSub = externalSubUrl, savedExtMime = externalSubMime;
        providerSubConfigs = pipSubConfigs;
        externalSubUrl = pipExtSubUrl;
        externalSubMime = pipExtSubMime;
        clearExternalCues();
        pendingSelectExternalSub = false;

        currentUrl = pipUrl;
        currentStreamType = pipType;
        currentHeaders = pipHeaders;
        currentDirect = pipDirect;
        currentBypassVpn = false; // ya plegado en pipDirect al hacer swap
        currentChannelName = pipTitle;
        // Canal nuevo → presupuesto de reintentos nuevo (mismo reset que
        // zapChannel: el contenido swappeado heredaba contadores agotados,
        // el cap 720p y warpBypassedAfterRebuffer del stream anterior).
        cancelBufferingCheck();
        bufferingRetries = 0;
        behindLiveRetries = 0;
        sourceErrorRetries = 0;
        decodeErrorRetries = 0;
        wasPlayingReady = false;
        rebufferCount = 0;
        rebufferWindowStart = 0;
        bufferEnteredAtMs = 0;
        bufferedAccumMs = 0;
        warpBypassedAfterRebuffer = false;
        qualityCapped = false;
        if (trackSelector != null) {
            try {
                trackSelector.setParameters(trackSelector.buildUponParameters()
                        .setMaxVideoSize(Integer.MAX_VALUE, Integer.MAX_VALUE)
                        .build());
            } catch (Exception ignored) {}
        }
        try {
            DataSource.Factory dsf = makePipDsFactory(currentUrl, currentHeaders, currentDirect);
            MediaSource src = buildMediaSource(currentUrl, currentStreamType, dsf, null, null);
            lastDataSourceFactory = dsf;
            lastStreamType = currentStreamType;
            lastDrmSessionManager = null;
            lastLicenseUrl = null;
            lastMediaSource = src;
            if ("live".equals(playerMode) || pipPosMs <= 0) {
                player.setMediaSource(src);
            } else {
                player.setMediaSource(src, pipPosMs);
            }
            player.prepare();
            player.play();
            // Sellos warp solo tras prepare OK — antes quedaban descripciones
            // del stream del mini sobre un main que seguía sonando el viejo.
            boundToWarp = pipWarpBound;
            lastSourceUsedWarp = pipUsedWarp;
            updatePlayerSubtitle(pipTitle);
            updateControlsUi();
        } catch (Exception e) {
            Log.e(TAG, "swapPip main failed", e);
        }

        pipUrl = mUrl;
        pipType = mType;
        pipHeaders = mHeaders;
        pipDirect = mDirect || mBypass; // bypass del main sobrevive al swap
        pipTitle = mTitle;
        pipSubConfigs = savedProviderSubs;
        pipExtSubUrl = savedExtSub;
        pipExtSubMime = savedExtMime;
        try {
            // El mini no muestra menú de subs ni render de texto — fuente
            // sin subs mergeados (los suyos quedan en pipSub* para el
            // swap-back, donde vuelven a globals con el stream).
            DataSource.Factory dsf2 = makePipDsFactory(pipUrl, pipHeaders, pipDirect);
            List<MediaItem.SubtitleConfiguration> hold = providerSubConfigs;
            String holdExt = externalSubUrl, holdMime = externalSubMime;
            providerSubConfigs = null;
            externalSubUrl = null;
            externalSubMime = null;
            MediaSource pipSrc = buildMediaSource(pipUrl, pipType, dsf2, null, null);
            providerSubConfigs = hold;
            externalSubUrl = holdExt;
            externalSubMime = holdMime;
            pipPlayer.setMediaSource(pipSrc);
            pipPlayer.prepare();
            pipPlayer.play();
            pipWarpBound = mWarpBound;
            pipUsedWarp = mUsedWarp;
        } catch (Exception e) {
            Log.e(TAG, "swapPip pip failed", e);
        }
    }

    private void minimizeToPip() {
        if (player == null || currentUrl == null || currentUrl.isEmpty()) return;
        // El stream actual pasa al mini con audio; el diálogo se cierra y el
        // usuario navega para abrir otro vídeo que saldrá muteado.
        // Los subs del stream que se minimiza viajan con él a pipSub* —
        // un swap-back posterior los restaura en globals junto al stream.
        List<MediaItem.SubtitleConfiguration> subsToPip = providerSubConfigs;
        String extToPip = externalSubUrl, extMimeToPip = externalSubMime;
        showPip(currentUrl, currentStreamType, currentHeaders,
                currentDirect || currentBypassVpn, currentChannelName, boundToWarp);
        pipSubConfigs = subsToPip;
        pipExtSubUrl = extToPip;
        pipExtSubMime = extMimeToPip;
        closePlayer();
        attachPipToBestParent();
    }

    private void stopPipInternal() {
        if (pipView != null) {
            try { pipView.setPlayer(null); } catch (Throwable ignored) {}
        }
        if (pipPlayer != null) {
            try { pipPlayer.release(); } catch (Throwable ignored) {}
            pipPlayer = null;
        }
        if (pipLayout != null && pipLayout.getParent() != null) {
            ((ViewGroup) pipLayout.getParent()).removeView(pipLayout);
        }
        pipLayout = null;
        pipView = null;
        pipUrl = null;
        pipWarpBound = null;
        pipUsedWarp = false;
        pipSubConfigs = null;
        pipExtSubUrl = null;
        pipExtSubMime = null;
        // Restaurar el audio del principal (volumen + manejo de audio focus).
        if (player != null) {
            player.setAudioAttributes(mainAudioAttrs(), true);
            player.setVolume(mainVolBeforePip);
        }
    }

    private String formatSpeed(float speed) {
        if (speed == (long) speed) return (long) speed + "x";
        return speed + "x";
    }

    // --- Top bar estilo Stremio ------------------------------------------------

    private LinearLayout buildTopBar(Context context, String title) {
        LinearLayout bar = new LinearLayout(context);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundResource(R.drawable.top_gradient);
        bar.setPadding(dp(12), dp(10), dp(16), dp(20));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
        );
        bar.setLayoutParams(lp);

        ImageButton back = new ImageButton(context);
        back.setImageResource(R.drawable.ic_arrow_back);
        // Círculo translúcido del acento con chevron blanco (paleta OctoStream)
        back.setBackgroundResource(R.drawable.circle_dim);
        back.setColorFilter(Color.WHITE);
        back.setScaleType(ImageView.ScaleType.FIT_CENTER);
        back.setContentDescription("Atrás");
        back.setPadding(dp(9), dp(9), dp(9), dp(9));
        // En TV el botón de atrás del mando ya cierra; evitar robar el foco D-pad
        back.setFocusable(false);
        back.setOnClickListener(v -> closePlayer());
        bar.addView(back, new LinearLayout.LayoutParams(dp(44), dp(44)));

        // Título centrado estilo flystream: el bloque de textos ocupa el
        // centro de la barra y alinea su contenido al centro horizontal.
        LinearLayout texts = new LinearLayout(context);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setGravity(Gravity.CENTER_HORIZONTAL);
        texts.setPadding(dp(8), 0, 0, 0);

        playerTitleView = new TextView(context);
        playerTitleView.setTextColor(Color.WHITE);
        playerTitleView.setTextSize(16f);
        playerTitleView.setTypeface(null, android.graphics.Typeface.BOLD);
        playerTitleView.setMaxLines(1);
        playerTitleView.setEllipsize(TextUtils.TruncateAt.END);
        playerTitleView.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        playerTitleView.setText(title != null ? title : "");
        texts.addView(playerTitleView);

        playerSubtitleView = new TextView(context);
        playerSubtitleView.setTextColor(0xFFB3B3B3);
        playerSubtitleView.setTextSize(13f);
        playerSubtitleView.setMaxLines(1);
        playerSubtitleView.setEllipsize(TextUtils.TruncateAt.END);
        playerSubtitleView.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        texts.addView(playerSubtitleView);

        bar.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        // Reloj a la derecha de la top bar — se actualiza con el tick de controles
        clockView = new TextView(context);
        clockView.setTextColor(Color.WHITE);
        clockView.setTextSize(15f);
        clockView.setTypeface(null, android.graphics.Typeface.BOLD);
        clockView.setPadding(dp(12), 0, 0, 0);
        clockView.setFocusable(false);
        clockView.setText(clockFormat.format(new java.util.Date()));
        bar.addView(clockView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        updatePlayerSubtitle(title);
        bar.setVisibility(View.GONE); // se muestra junto al controller
        return bar;
    }

    private void updatePlayerSubtitle(String title) {
        if (playerTitleView != null && title != null && !title.isEmpty()) {
            playerTitleView.setText(title);
        }
        if (playerSubtitleView == null) return;
        StringBuilder sub = new StringBuilder();
        if (epgNow != null && !epgNow.isEmpty()) sub.append("Ahora: ").append(epgNow);
        if (epgNext != null && !epgNext.isEmpty()) {
            if (sub.length() > 0) sub.append("  ·  ");
            sub.append("Luego: ").append(epgNext);
        }
        playerSubtitleView.setText(sub.toString());
        playerSubtitleView.setVisibility(sub.length() > 0 ? View.VISIBLE : View.GONE);
    }

    // Show an in-player overlay menu (replaces AlertDialog for a TV-friendly UI).
    // Drawer lateral izquierdo para Android TV:
    //   ↑ / ↓  = navegar por opciones
    //   → / OK = seleccionar la opción enfocada
    //   ← / BACK = cerrar menú
    // title: header text. options: selectable rows. selectedIndex: initial highlight.
    // onSelect: called with the chosen index when user presses Enter.
    private void showInPlayerMenu(String title, String[] options, int selectedIndex, OnMenuSelect onSelect) {
        dismissOverlay();
        Context context = getContext();

        // Backdrop semitransparente que cubre toda la pantalla y cierra al pulsar
        FrameLayout backdrop = new FrameLayout(context);
        backdrop.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        backdrop.setBackgroundColor(0x66000000);
        backdrop.setFocusable(false);
        backdrop.setClickable(true);
        backdrop.setOnClickListener(v -> dismissOverlay());

        // Panel lateral derecho estilo flystream: tarjeta navy redondeada
        // que ocupa toda la altura, con título + ✕ y lista scrolleable.
        LinearLayout popup = new LinearLayout(context);
        popup.setOrientation(LinearLayout.VERTICAL);
        int panelW = settingsPanelWidth(context);
        FrameLayout.LayoutParams popupParams = new FrameLayout.LayoutParams(
                panelW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END);
        // +inset derecho: la barra de navegación lateral no tape el panel
        popupParams.setMargins(0, dp(18), dp(14) + systemInsetRight, dp(18));
        popup.setLayoutParams(popupParams);
        android.graphics.drawable.GradientDrawable panelBg = new android.graphics.drawable.GradientDrawable();
        // Slate oscuro de las cards de OctoStream (no el navy de flystream)
        panelBg.setColor(0xF2161C33);
        panelBg.setCornerRadius(dp(16));
        popup.setBackground(panelBg);
        popup.setPadding(dp(18), dp(14), dp(18), dp(14));
        popup.setFocusable(false);

        // Cabecera: título + botón de cierre
        LinearLayout header = new LinearLayout(context);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView titleView = new TextView(context);
        titleView.setText(title);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(17);
        titleView.setTypeface(null, android.graphics.Typeface.BOLD);
        titleView.setPadding(dp(4), 0, dp(8), dp(10));
        header.addView(titleView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView closeBtn = new TextView(context);
        closeBtn.setText("✕");
        closeBtn.setTextColor(0xCCFFFFFF);
        closeBtn.setTextSize(18);
        closeBtn.setPadding(dp(10), 0, dp(4), dp(10));
        closeBtn.setClickable(true);
        closeBtn.setFocusable(true);
        closeBtn.setOnClickListener(v -> dismissOverlay());
        header.addView(closeBtn);
        popup.addView(header);

        // Lista de opciones scrolleable
        ScrollView scroll = new ScrollView(context);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setFocusable(false);
        scroll.setFocusableInTouchMode(false);
        LinearLayout container = new LinearLayout(context);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setFocusable(false);

        final TextView[] optionViews = new TextView[options.length];
        for (int i = 0; i < options.length; i++) {
            final int idx = i;
            TextView opt = new TextView(context);
            opt.setText(options[i]);
            opt.setTextSize(15);
            opt.setPadding(dp(12), dp(12), dp(12), dp(12));
            opt.setTextColor(Color.WHITE);
            opt.setBackground(menuOptionBackground(i == selectedIndex));
            opt.setFocusable(true);
            opt.setFocusableInTouchMode(true);
            opt.setClickable(true);
            // La escala se registra antes del listener de selección para no
            // sobrescribir el cambio de texto/fondo al mover el foco.
            applyFocusScale(opt);
            opt.setOnClickListener(v -> {
                dismissOverlay();
                onSelect.onSelect(idx);
            });
            opt.setOnFocusChangeListener((v, hasFocus) -> {
                if (hasFocus) {
                    for (int j = 0; j < optionViews.length; j++) {
                        optionViews[j].setTextColor(Color.WHITE);
                        optionViews[j].setBackground(menuOptionBackground(j == idx));
                    }
                    mainHandler.post(() -> scroll.smoothScrollTo(0, v.getTop()));
                }
            });
            container.addView(opt);
            optionViews[i] = opt;
        }
        scroll.addView(container);
        popup.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        backdrop.addView(popup);

        // Añadir al diálogo y enfocar la opción inicial
        if (dialog != null) {
            ViewGroup root = (ViewGroup) dialog.getWindow().getDecorView();
            if (root != null) {
                root.addView(backdrop);
                overlayDialog = null;
                overlayView = backdrop;
                if (selectedIndex >= 0 && selectedIndex < optionViews.length) {
                    optionViews[selectedIndex].requestFocus();
                } else if (optionViews.length > 0) {
                    optionViews[0].requestFocus();
                }
                armMenuAutoHide();
            }
        }
    }

    private android.graphics.drawable.Drawable menuOptionBackground(boolean selected) {
        android.graphics.drawable.GradientDrawable background = new android.graphics.drawable.GradientDrawable();
        background.setColor(selected ? ACCENT_COLOR : 0x14FFFFFF);
        background.setCornerRadius(dp(12));
        background.setStroke(dp(1), selected ? 0x99FFFFFF : 0x14FFFFFF);
        return background;
    }

    private GestureDetector swipeGestureDetector = null;
    private View overlayView = null;
    // Auto-cierre del panel de menú si el usuario no interactúa (igual que
    // los controles se ocultan solos a los 7 s).
    private final Runnable menuHideRunnable = () -> {
        if (overlayView != null) dismissOverlay();
    };

    private void dismissOverlay() {
        mainHandler.removeCallbacks(menuHideRunnable);
        if (overlayView != null && overlayView.getParent() instanceof ViewGroup) {
            ((ViewGroup) overlayView.getParent()).removeView(overlayView);
            overlayView = null;
        }
        showControls();
    }

    private void armMenuAutoHide() {
        mainHandler.removeCallbacks(menuHideRunnable);
        mainHandler.postDelayed(menuHideRunnable, 12000);
    }

    interface OnMenuSelect {
        void onSelect(int index);
    }

    // Panel de ajustes estilo flystream: tarjeta lateral derecha navy con
    // grid 2×2 de tiles (icono + nombre + valor actual) y debajo filas con
    // icono + etiqueta + chevron para los ajustes menos frecuentes.
    private void showSettingsMenu() {
        if (player == null) return;
        dismissOverlay();
        Context context = getContext();

        FrameLayout backdrop = new FrameLayout(context);
        backdrop.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        backdrop.setBackgroundColor(0x66000000);
        backdrop.setClickable(true);
        backdrop.setOnClickListener(v -> dismissOverlay());

        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        int panelW = settingsPanelWidth(context);
        FrameLayout.LayoutParams panelLp = new FrameLayout.LayoutParams(
                panelW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END);
        // +inset derecho: la barra de navegación lateral no tape el panel
        panelLp.setMargins(0, dp(18), dp(14) + systemInsetRight, dp(18));
        panel.setLayoutParams(panelLp);
        android.graphics.drawable.GradientDrawable panelBg = new android.graphics.drawable.GradientDrawable();
        // Slate oscuro de las cards de OctoStream (no el navy de flystream)
        panelBg.setColor(0xF2161C33);
        panelBg.setCornerRadius(dp(16));
        panel.setBackground(panelBg);
        panel.setPadding(dp(18), dp(12), dp(18), dp(12));
        panel.setClickable(true);

        // Cabecera: "Ajustes" + ✕
        LinearLayout header = new LinearLayout(context);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(context);
        title.setText("Ajustes");
        title.setTextColor(Color.WHITE);
        title.setTextSize(18);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView closeBtn = new TextView(context);
        closeBtn.setText("✕");
        closeBtn.setTextColor(0xCCFFFFFF);
        closeBtn.setTextSize(18);
        closeBtn.setPadding(dp(10), 0, dp(2), dp(10));
        closeBtn.setClickable(true);
        closeBtn.setFocusable(true);
        closeBtn.setOnClickListener(v -> dismissOverlay());
        header.addView(closeBtn);
        panel.addView(header);

        // Tiles 2×2: Calidad · Subtítulos · Audio · Velocidad (con valor actual)
        String subLabel = selectedTrackLabel(C.TRACK_TYPE_TEXT);
        String audioLabel = selectedTrackLabel(C.TRACK_TYPE_AUDIO);
        String videoLabel = selectedTrackLabel(C.TRACK_TYPE_VIDEO);
        LinearLayout gridRow1 = settingsTileRow(context);
        gridRow1.addView(settingsTile(context, R.drawable.ic_monitor, "Calidad",
                videoLabel != null ? videoLabel : "Auto", this::showQualityMenu));
        gridRow1.addView(settingsTile(context, androidx.media3.ui.R.drawable.exo_styled_controls_subtitle_on,
                "Subtítulos", subLabel != null ? subLabel : "Desactivados", this::showSubtitleMenu));
        LinearLayout gridRow2 = settingsTileRow(context);
        gridRow2.addView(settingsTile(context, android.R.drawable.ic_lock_silent_mode_off, "Audio",
                audioLabel != null ? audioLabel : "Original", this::showAudioMenu));
        gridRow2.addView(settingsTile(context, R.drawable.ic_gauge, "Velocidad",
                formatSpeed(currentSpeed), this::showPlaybackSpeedMenu));
        panel.addView(gridRow1);
        panel.addView(gridRow2);

        // Filas: ajustes menos frecuentes con icono + chevron (estilo flystream)
        LinearLayout rows = new LinearLayout(context);
        rows.setOrientation(LinearLayout.VERTICAL);
        SeekBar volSlider = new SeekBar(context);
        volSlider.setMax(100);
        volSlider.setProgress(player != null ? Math.round(player.getVolume() * 100f) : 100);
        volSlider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (fromUser && player != null) player.setVolume(progress / 100f);
                if (fromUser) armMenuAutoHide();
            }
            @Override public void onStartTrackingTouch(SeekBar sb) {}
            @Override public void onStopTrackingTouch(SeekBar sb) { armMenuAutoHide(); }
        });
        rows.addView(settingsSliderRow(context, android.R.drawable.ic_lock_silent_mode_off, "Volumen", volSlider));

        SeekBar briSlider = new SeekBar(context);
        briSlider.setMax(100);
        briSlider.setProgress(brightnessPercent);
        briSlider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (!fromUser) return;
                brightnessPercent = Math.max(1, progress);
                applyScreenBrightness();
                try {
                    context.getSharedPreferences("octo_player", Context.MODE_PRIVATE)
                            .edit().putInt("brightness", brightnessPercent).apply();
                } catch (Exception ignored) {}
                armMenuAutoHide();
            }
            @Override public void onStartTrackingTouch(SeekBar sb) {}
            @Override public void onStopTrackingTouch(SeekBar sb) { armMenuAutoHide(); }
        });
        rows.addView(settingsSliderRow(context, R.drawable.ic_brightness, "Brillo", briSlider));
        rows.addView(settingsRow(context, R.drawable.ic_aspect, "Relación de aspecto", this::showAspectRatioMenu));
        rows.addView(settingsRow(context, androidx.media3.ui.R.drawable.exo_styled_controls_subtitle_on,
                "Sincronía de subtítulos", this::showSubtitleDelayMenu));
        rows.addView(settingsRow(context, R.drawable.ic_volume_boost, "Amplificador de volumen", this::showBoostMenu));
        rows.addView(settingsRow(context, R.drawable.ic_sleep, "Temporizador de apagado", this::showSleepTimerMenu));
        rows.addView(settingsRow(context, R.drawable.ic_bookmark, "Guardar marcador", this::saveBookmarkHere));
        ScrollView scroll = new ScrollView(context);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.addView(rows);
        panel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        backdrop.addView(panel);
        if (dialog != null) {
            ViewGroup root = (ViewGroup) dialog.getWindow().getDecorView();
            if (root != null) {
                root.addView(backdrop);
                overlayView = backdrop;
                gridRow1.getChildAt(0).requestFocus();
                armMenuAutoHide();
            }
        }
    }

    // Ancho del panel de ajustes estilo flystream (~42% de la pantalla),
    // acotado para que quede usable en móvil portrait y proporcionado en TV.
    private int settingsPanelWidth(Context context) {
        int w = context.getResources().getDisplayMetrics().widthPixels;
        return Math.min(Math.max(dp(300), (int) (w * 0.42f)),
                Math.min(dp(520), (int) (w * 0.92f)));
    }

    private LinearLayout settingsTileRow(Context context) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, dp(4), 0, dp(4));
        return row;
    }

    private View settingsTile(Context context, int iconRes, String label, String value, Runnable action) {
        LinearLayout tile = new LinearLayout(context);
        tile.setOrientation(LinearLayout.VERTICAL);
        android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
        // Tinte sutil del acento violeta de OctoStream
        bg.setColor(0x2E7B5BF5);
        bg.setCornerRadius(dp(12));
        tile.setBackground(bg);
        tile.setPadding(dp(14), dp(12), dp(12), dp(12));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.setMargins(dp(4), 0, dp(4), 0);
        tile.setLayoutParams(lp);
        tile.setClickable(true);
        tile.setFocusable(true);
        tile.setFocusableInTouchMode(true);

        LinearLayout iconRow = new LinearLayout(context);
        iconRow.setOrientation(LinearLayout.HORIZONTAL);
        iconRow.setGravity(Gravity.CENTER_VERTICAL);
        ImageView icon = new ImageView(context);
        icon.setImageResource(iconRes);
        icon.setColorFilter(0xFFA8A0D8);
        iconRow.addView(icon, new LinearLayout.LayoutParams(dp(18), dp(18)));
        TextView name = new TextView(context);
        name.setText(label);
        name.setTextColor(0xFFA8A0D8);
        name.setTextSize(12);
        name.setPadding(dp(8), 0, 0, 0);
        iconRow.addView(name);
        tile.addView(iconRow);

        TextView val = new TextView(context);
        val.setText(value);
        val.setTextColor(Color.WHITE);
        val.setTextSize(14);
        val.setTypeface(null, android.graphics.Typeface.BOLD);
        val.setMaxLines(1);
        val.setEllipsize(TextUtils.TruncateAt.END);
        val.setPadding(0, dp(4), 0, 0);
        tile.addView(val);

        tile.setOnClickListener(v -> { dismissOverlay(); action.run(); });
        tile.setOnFocusChangeListener((v, hasFocus) ->
                v.animate().scaleX(hasFocus ? 1.06f : 1f).scaleY(hasFocus ? 1.06f : 1f).setDuration(100).start());
        return tile;
    }

    private View settingsRow(Context context, int iconRes, String label, Runnable action) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), dp(13), dp(8), dp(13));
        row.setClickable(true);
        row.setFocusable(true);
        row.setFocusableInTouchMode(true);

        ImageView icon = new ImageView(context);
        icon.setImageResource(iconRes);
        icon.setColorFilter(0xFFA8A0D8);
        row.addView(icon, new LinearLayout.LayoutParams(dp(20), dp(20)));

        TextView name = new TextView(context);
        name.setText(label);
        name.setTextColor(Color.WHITE);
        name.setTextSize(15);
        name.setPadding(dp(14), 0, 0, 0);
        row.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        ImageView chevron = new ImageView(context);
        chevron.setImageResource(R.drawable.ic_chevron);
        chevron.setColorFilter(0x80A8A0D8);
        row.addView(chevron, new LinearLayout.LayoutParams(dp(18), dp(18)));

        row.setOnClickListener(v -> { dismissOverlay(); action.run(); });
        row.setOnFocusChangeListener((v, hasFocus) -> {
            name.setTextColor(hasFocus ? ACCENT_COLOR : Color.WHITE);
            v.animate().scaleX(hasFocus ? 1.04f : 1f).scaleY(hasFocus ? 1.04f : 1f).setDuration(100).start();
        });
        return row;
    }

    // Fila de ajustes con slider inline (volumen/brillo) — el SeekBar es
    // el elemento enfocable; en TV responde a izquierda/derecha del D-pad.
    private View settingsSliderRow(Context context, int iconRes, String label, SeekBar seek) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), dp(4), dp(8), dp(4));

        ImageView icon = new ImageView(context);
        icon.setImageResource(iconRes);
        icon.setColorFilter(0xFFA8A0D8);
        row.addView(icon, new LinearLayout.LayoutParams(dp(20), dp(20)));

        TextView name = new TextView(context);
        name.setText(label);
        name.setTextColor(Color.WHITE);
        name.setTextSize(15);
        name.setPadding(dp(14), 0, 0, 0);
        row.addView(name, new LinearLayout.LayoutParams(dp(96), ViewGroup.LayoutParams.WRAP_CONTENT));

        seek.setFocusable(true);
        seek.setFocusableInTouchMode(true);
        if (seek.getProgressDrawable() != null) {
            seek.getProgressDrawable().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        }
        if (seek.getThumb() != null) {
            seek.getThumb().setColorFilter(ACCENT_COLOR, android.graphics.PorterDuff.Mode.SRC_IN);
        }
        row.addView(seek, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return row;
    }

    // Etiqueta de la pista seleccionada de un tipo (video/audio/texto) —
    // para mostrar el valor actual en los tiles del panel de ajustes.
    private String selectedTrackLabel(int trackType) {
        if (player == null) return null;
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != trackType || !group.isSelected()) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSelected(i)) continue;
                Format f = group.getTrackFormat(i);
                if (f.label != null && !f.label.isEmpty()) return f.label;
                if (f.language != null && !f.language.isEmpty() && !"und".equals(f.language))
                    return f.language.toUpperCase(java.util.Locale.ROOT);
                if (trackType == C.TRACK_TYPE_VIDEO && f.height > 0) return f.height + "p";
                return "Pista " + (i + 1);
            }
        }
        return null;
    }

    // Marcador: JS guarda la posición en el perfil activo — el nativo solo
    // emite el evento y confirma con un Toast (sin URLs ni datos sensibles).
    private void saveBookmarkHere() {
        if (player == null) return;
        long pos = Math.max(0, player.getCurrentPosition());
        long dur = Math.max(0, player.getDuration());
        com.getcapacitor.JSObject ev = new com.getcapacitor.JSObject();
        ev.put("position", pos);
        ev.put("duration", dur);
        notifyListeners("bookmarkRequested", ev);
        // Punto inmediato en la seekbar — no hay que esperar al próximo play.
        if (dur > 0) {
            bookmarkSecs.add(pos / 1000);
            if (octoSeek instanceof MarkedSeekBar) {
                ((MarkedSeekBar) octoSeek).addMarker((float) pos / dur);
            }
        }
        long s = pos / 1000;
        Toast.makeText(getContext(),
                "Marcador guardado en " + (s / 60) + ":" + String.format(java.util.Locale.US, "%02d", s % 60),
                Toast.LENGTH_SHORT).show();
    }

    // Apagar la app al cabo de X minutos (película/dormir). El título del
    // menú muestra el tiempo restante para que se vea el estado al reabrir.
    private void showSleepTimerMenu() {
        final int[] vals = {0, 10, 30, 60, 90, 120};
        String[] labels = {"Desactivado", "10 minutos", "30 minutos", "60 minutos",
                "90 minutos", "120 minutos"};
        int sel = 0;
        for (int i = 0; i < vals.length; i++) {
            if (vals[i] == sleepTimerMinutes) { sel = i; break; }
        }
        String title = "Temporizador de apagado";
        if (sleepTimerMinutes > 0 && sleepTimerAtMs > 0) {
            long remain = Math.max(1, (sleepTimerAtMs - System.currentTimeMillis()) / 60_000L);
            title += " (quedan " + remain + " min)";
        }
        showInPlayerMenu(title, labels, sel, which -> setSleepTimer(vals[which]));
    }

    private void setSleepTimer(int minutes) {
        sleepTimerMinutes = minutes;
        sleepTimerAtMs = minutes > 0 ? System.currentTimeMillis() + minutes * 60_000L : 0;
        if (sleepTimerRunnable != null) {
            mainHandler.removeCallbacks(sleepTimerRunnable);
            sleepTimerRunnable = null;
        }
        if (minutes <= 0) {
            Toast.makeText(getContext(), "Temporizador de apagado desactivado", Toast.LENGTH_SHORT).show();
            if (octoSleepBtn != null) octoSleepBtn.setColorFilter(Color.WHITE);
            return;
        }
        sleepTimerRunnable = this::executeSleepTimer;
        mainHandler.postDelayed(sleepTimerRunnable, minutes * 60_000L);
        Toast.makeText(getContext(), "OctoStream se cerrará en " + minutes + " min", Toast.LENGTH_LONG).show();
        if (octoSleepBtn != null) octoSleepBtn.setColorFilter(ACCENT_COLOR);
        resetControlsTimer();
    }

    private void executeSleepTimer() {
        sleepTimerRunnable = null;
        sleepTimerMinutes = 0;
        sleepTimerAtMs = 0;
        Log.i(TAG, "sleepTimer: firing — shutting down app");
        try {
            Toast.makeText(getContext(), "Apagando OctoStream…", Toast.LENGTH_SHORT).show();
            closePlayer();
            android.app.Activity activity = getActivity();
            if (activity != null) activity.finishAffinity();
            // Pequeño margen para que el finishAffinity y el "closed" event
            // lleguen antes de matar el proceso (aether/SSH mueren con él).
            mainHandler.postDelayed(() -> Runtime.getRuntime().exit(0), 400);
        } catch (Exception e) {
            Log.e(TAG, "sleepTimer: shutdown error: " + e.getMessage());
            Runtime.getRuntime().exit(0);
        }
    }

    // Menú de niveles del amplificador de volumen (el slider popup sigue
    // existiendo oculto en la fila; aquí se elige nivel directo).
    private void showBoostMenu() {
        final int[] vals = {100, 125, 150, 200, 250, 300};
        String[] labels = new String[vals.length];
        int sel = 0;
        for (int i = 0; i < vals.length; i++) {
            labels[i] = vals[i] + " %";
            if (Math.abs(boostPercent - vals[i]) < 13) sel = i;
        }
        showInPlayerMenu("Amplificador de volumen (" + boostPercent + "%)", labels, sel, which -> {
            boostPercent = vals[which];
            applyVolumeBoost();
            if (boostValueTv != null) boostValueTv.setText(boostPercent + "%");
            if (boostSeek != null) boostSeek.setProgress(boostPercent - 100);
        });
    }

    private void showQualityMenu() {
        if (player == null) return;
        List<Tracks.Group> groups = new ArrayList<>();
        List<Integer> indexes = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        labels.add("Auto");
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != C.TRACK_TYPE_VIDEO) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSupported(i)) continue;
                groups.add(group);
                indexes.add(i);
                Format fmt = group.getTrackFormat(i);
                int height = fmt.height;
                int width = fmt.width;
                String label;
                if (height > 0) {
                    label = height + "p" + (fmt.frameRate > 30 ? " " + (int)fmt.frameRate + "fps" : "");
                    if (width > 0) label += " (" + width + "x" + height + ")";
                    if (fmt.bitrate > 0) label += " · " + (fmt.bitrate / 1000) + "kbps";
                } else {
                    label = fmt.label != null ? fmt.label : "Pista " + labels.size();
                }
                labels.add(label);
            }
        }
        if (labels.size() <= 1) {
            showInPlayerMenu("Calidad", new String[]{"Solo hay una calidad disponible"}, 0, (s) -> {});
            return;
        }
        showInPlayerMenu("Calidad de video", labels.toArray(new String[0]), 0, (selected) -> {
            TrackSelectionParameters.Builder parameters = player.getTrackSelectionParameters().buildUpon();
            if (selected == 0) {
                parameters.clearOverridesOfType(C.TRACK_TYPE_VIDEO);
            } else {
                Tracks.Group group = groups.get(selected - 1);
                parameters.addOverride(new TrackSelectionOverride(group.getMediaTrackGroup(), indexes.get(selected - 1)));
            }
            player.setTrackSelectionParameters(parameters.build());
        });
    }

    private void showAudioMenu() {
        if (player == null) return;
        List<Tracks.Group> groups = new ArrayList<>();
        List<Integer> indexes = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        labels.add("Auto");
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSupported(i)) continue;
                groups.add(group);
                indexes.add(i);
                Format fmt = group.getTrackFormat(i);
                String label = "";
                if (fmt.label != null && !fmt.label.isEmpty()) label = fmt.label;
                else if (fmt.language != null) label = fmt.language.toUpperCase();
                else label = "Audio " + labels.size();
                if (fmt.channelCount > 0) label += " (" + fmt.channelCount + "ch)";
                labels.add(label);
            }
        }
        if (labels.size() <= 1) {
            showInPlayerMenu("Idioma de audio", new String[]{"Solo hay una pista de audio disponible"}, 0, (s) -> {});
            return;
        }
        showInPlayerMenu("Idioma de audio", labels.toArray(new String[0]), 0, (selected) -> {
            TrackSelectionParameters.Builder parameters = player.getTrackSelectionParameters().buildUpon();
            if (selected == 0) {
                parameters.clearOverridesOfType(C.TRACK_TYPE_AUDIO);
            } else {
                Tracks.Group group = groups.get(selected - 1);
                parameters.addOverride(new TrackSelectionOverride(group.getMediaTrackGroup(), indexes.get(selected - 1)));
            }
            player.setTrackSelectionParameters(parameters.build());
        });
    }

    private void showSubtitleMenu() {
        if (player == null) return;
        List<Tracks.Group> groups = new ArrayList<>();
        List<Integer> indexes = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        labels.add("Desactivados");
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSupported(i)) continue;
                groups.add(group);
                indexes.add(i);
                String label = group.getTrackFormat(i).label;
                String language = group.getTrackFormat(i).language;
                labels.add(label != null && !label.isEmpty() ? label : language != null ? language.toUpperCase() : "Subtítulos " + labels.size());
            }
        }
        // Con IMDB id disponible (películas/series TMDB) se ofrece la búsqueda
        // online en el addon OpenSubtitles de Stremio (sin API key).
        final boolean canSearchOnline = mediaImdbId != null && !mediaImdbId.isEmpty();
        if (canSearchOnline) labels.add("Buscar en OpenSubtitles…");
        // Subtítulos IA (duck.ai): JS decide entre traducir una pista
        // existente o transcribir el audio con el tap headless. Solo en VOD —
        // en directo los cues llegarían ~20 s tarde siempre.
        final boolean canAiSubs = !"live".equals(playerMode);
        if (canAiSubs) labels.add("Subtítulos IA…");
        showInPlayerMenu("Subtítulos", labels.toArray(new String[0]), 0, (selected) -> {
            if (canAiSubs && selected == labels.size() - 1) {
                JSObject ev = new JSObject();
                ev.put("imdbId", mediaImdbId != null ? mediaImdbId : "");
                ev.put("season", mediaSeason);
                ev.put("episode", mediaEpisode);
                ev.put("url", currentUrl != null ? currentUrl : "");
                ev.put("position", player != null ? player.getCurrentPosition() : 0);
                notifyListeners("aiSubsRequested", ev);
                return;
            }
            if (canSearchOnline && selected == labels.size() - 1 - (canAiSubs ? 1 : 0)) {
                searchOpenSubtitlesOnline();
                return;
            }
            // Pista elegida o "Desactivados": el tap IA ya no hace falta.
            stopAiAudioTap();
            clearExternalCues();
            TrackSelectionParameters.Builder parameters = player.getTrackSelectionParameters().buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT);
            if (selected == 0) {
                parameters.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
            } else {
                Tracks.Group group = groups.get(selected - 1);
                parameters.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .addOverride(new TrackSelectionOverride(group.getMediaTrackGroup(), indexes.get(selected - 1)));
            }
            player.setTrackSelectionParameters(parameters.build());
        });
    }

    // Ajuste de sincronía de subtítulos: modifica subtitleOffsetUs, que
    // OffsetSubtitleDecoder aplica a los tiempos de los cues al decodificar.
    // Positivo = aparecen más tarde (retraso), negativo = antes (adelanto).
    // Reabre el menú tras cada paso para poder repetir con el D-pad.
    private void showSubtitleDelayMenu() {
        String off = String.format(java.util.Locale.US, "%+.1f s", subtitleOffsetUs / 1_000_000f);
        showInPlayerMenu("Sincronía subtítulos (" + off + ")", new String[]{
                "Adelantar +0,5 s (aparecen antes)",
                "Retrasar +0,5 s (aparecen después)",
                "Restablecer (0 s)",
        }, -1, which -> {
            if (which == 0) subtitleOffsetUs -= 500_000L;
            else if (which == 1) subtitleOffsetUs += 500_000L;
            else subtitleOffsetUs = 0;
            long max = 10_000_000L; // ±10 s
            if (subtitleOffsetUs > max) subtitleOffsetUs = max;
            if (subtitleOffsetUs < -max) subtitleOffsetUs = -max;
            showSubtitleDelayMenu();
        });
    }

    // Búsqueda de subtítulos online vía el addon público de Stremio
    // (opensubtitles-v3.strem.io): sin API key, indexa por IMDB id.
    // Película: /subtitles/movie/ttXXX.json — Serie: ttXXX:temp:epi.
    private void searchOpenSubtitlesOnline() {
        if (mediaImdbId == null || mediaImdbId.isEmpty()) return;
        // OkHttp lee http.proxyHost de las props del sistema: con el
        // kill-switch armado pero el plano caído (props limpiadas) la
        // búsqueda saldría directa con la IP real. Bloquear en esa ventana;
        // con plano armado el fetch va por el túnel (o muere en el proxy
        // local, fail-closed igualmente).
        if (com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()
                && com.octostream.cloudproxy.CloudProxyPlugin.getHttpProxy() == null) {
            showInPlayerMenu("OpenSubtitles",
                new String[]{"Sin túnel: búsqueda bloqueada (modo estricto)"}, 0, s -> {});
            return;
        }
        final boolean isSeries = mediaSeason > 0 && mediaEpisode > 0;
        final String id = isSeries
                ? mediaImdbId + ":" + mediaSeason + ":" + mediaEpisode
                : mediaImdbId;
        final String endpoint = "https://opensubtitles-v3.strem.io/subtitles/"
                + (isSeries ? "series" : "movie") + "/" + id + ".json";
        showInPlayerMenu("OpenSubtitles", new String[]{"Buscando…"}, 0, s -> {});
        new Thread(() -> {
            try {
                // Cliente compartido: cada `new OkHttpClient()` crea su propio
                // dispatcher (pool de hilos) y connection pool.
                OkHttpClient client = sharedOkHttpClient();
                Response resp = client.newCall(new Request.Builder().url(endpoint).build()).execute();
                if (!resp.isSuccessful() || resp.body() == null) {
                    throw new Exception("HTTP " + resp.code());
                }
                JSONArray subs = new JSONObject(resp.body().string()).optJSONArray("subtitles");
                List<JSONObject> list = new ArrayList<>();
                if (subs != null) {
                    for (int i = 0; i < subs.length(); i++) list.add(subs.optJSONObject(i));
                }
                // Español primero, luego inglés, resto al final.
                list.sort((a, b) -> opensubsLangRank(a.optString("lang", ""))
                        - opensubsLangRank(b.optString("lang", "")));
                List<String> names = new ArrayList<>();
                for (JSONObject s : list) {
                    if (s == null) continue;
                    String lang = s.optString("lang", "?").toUpperCase(java.util.Locale.ROOT);
                    String name = s.optString("subtitleFileName",
                            s.optString("movieReleaseName", "Subtítulo"));
                    names.add("[" + lang + "] " + name);
                }
                if (names.isEmpty()) names.add("Sin resultados");
                final List<JSONObject> results = list;
                mainHandler.post(() -> showInPlayerMenu("OpenSubtitles",
                        names.toArray(new String[0]), 0, idx -> {
                            JSONObject s = idx < results.size() ? results.get(idx) : null;
                            if (s != null) applyExternalSubtitle(
                                    s.optString("url"), s.optString("lang", "es"));
                        }));
            } catch (Exception e) {
                Log.e(TAG, "OpenSubtitles search failed: " + e.getMessage());
                mainHandler.post(() -> showInPlayerMenu("OpenSubtitles",
                        new String[]{"Error de red o sin resultados"}, 0, s -> {}));
            }
        }).start();
    }

    private int opensubsLangRank(String lang) {
        if ("spa".equals(lang) || "esp".equals(lang)) return 0;
        if ("eng".equals(lang)) return 1;
        return 2;
    }

    // MIME del subtítulo externo activo — cuando la URL es una data: URI el
    // tipo no se puede inferir del path, así que se guarda aquí.
    private String externalSubMime = null;

    // Aplica un subtítulo side-loaded: reconstruye el MediaSource con la
    // configuración de subtítulo y continúa desde la posición actual.
    // La descarga se hace aquí (hilo de fondo) y el texto viaja como data:
    // URI — dl.opensubtitles.com sirve los .srt gzipados y a menudo en
    // Windows-1252: un body comprimido llegaba crudo al parser y un
    // ParserException dentro de SingleSampleMediaSource TUMBA la
    // reproducción entera (treatLoadErrorsAsEndOfStream solo cubre errores
    // de red, no de parseo). Con el texto ya decodificado no hay nada que
    // pueda romperse en el loader.
    private void applyExternalSubtitle(String url, String lang) {
        if (player == null || url == null || url.isEmpty()) return;
        if (!url.startsWith("http://") && !url.startsWith("https://")) return;
        final String langIso = opensubsToIso1(lang);
        new Thread(() -> {
            String dataUri;
            String mime;
            try {
                // Misma guarda fail-closed que searchOpenSubtitlesOnline.
                if (com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed()
                        && com.octostream.cloudproxy.CloudProxyPlugin.getHttpProxy() == null) {
                    throw new Exception("sin túnel (modo estricto)");
                }
                OkHttpClient client = sharedOkHttpClient();
                Response resp = client.newCall(new Request.Builder().url(url).build()).execute();
                if (!resp.isSuccessful() || resp.body() == null) {
                    throw new Exception("HTTP " + resp.code());
                }
                byte[] raw = resp.body().bytes();
                // Content-Encoding: gzip ya lo quita OkHttp; esto cubre un
                // body gzipado sin la cabecera (serve de dl.opensubtitles).
                if (raw.length >= 2 && (raw[0] & 0xFF) == 0x1F && (raw[1] & 0xFF) == 0x8B) {
                    try (java.util.zip.GZIPInputStream gz =
                                 new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(raw));
                         ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[16384];
                        int r;
                        while ((r = gz.read(buf)) >= 0) bos.write(buf, 0, r);
                        raw = bos.toByteArray();
                    }
                }
                String text = decodeTextUtf8(raw);
                mime = text.replaceFirst("^\\s+", "").startsWith("WEBVTT")
                        ? androidx.media3.common.MimeTypes.TEXT_VTT
                        : androidx.media3.common.MimeTypes.APPLICATION_SUBRIP;
                String subtype = mime.equals(androidx.media3.common.MimeTypes.TEXT_VTT)
                        ? "text/vtt" : "application/x-subrip";
                dataUri = "data:" + subtype + ";base64,"
                        + android.util.Base64.encodeToString(text.getBytes(
                                java.nio.charset.StandardCharsets.UTF_8),
                                android.util.Base64.NO_WRAP);
            } catch (Exception e) {
                Log.e(TAG, "subtitle download failed: " + e.getMessage());
                mainHandler.post(() -> showInPlayerMenu("OpenSubtitles",
                        new String[]{"No se pudo descargar el subtítulo"}, 0, s -> {}));
                return;
            }
            final List<long[]> times = new ArrayList<>();
            final List<String> texts = new ArrayList<>();
            try {
                parseSubtitleCues(new String(android.util.Base64.decode(
                        dataUri.substring(dataUri.indexOf(',') + 1), android.util.Base64.NO_WRAP),
                        java.nio.charset.StandardCharsets.UTF_8), times, texts);
            } catch (Exception ignored) {}
            if (times.isEmpty()) {
                mainHandler.post(() -> showInPlayerMenu("OpenSubtitles",
                        new String[]{"Subtítulo vacío o formato no soportado"}, 0, s -> {}));
                return;
            }
            mainHandler.post(() -> applyExternalCues(times, texts));
        }).start();
    }

    // Subtítulo externo pintado por nosotros sobre el SubtitleView del player.
    // Antes se reconstruía el MediaSource (setMediaSource+prepare) para meter
    // el .srt como pista: eso re-bufferiza el vídeo entero y con streams
    // debrid/torrent se quedaba pausado sin poder reanudar. Ahora la
    // reproducción no se toca: un ticker sincroniza los cues con la posición.
    private List<long[]> extCueTimes = null;
    private List<String> extCueTexts = null;
    private int extCueShown = -2;
    // Vista de subtítulos externa (OpenSubtitles/IA): un TextView propio sobre
    // el vídeo. El SubtitleView interno de PlayerView no sirve para cues
    // manuales: el TextOutput de Media3 emite onCues(EMPTY) tras desactivar
    // las pistas de texto y borra lo que pintamos con setCues, y el ticker
    // solo repinta cuando cambia el índice → los subs quedaban invisibles.
    private TextView extSubView = null;

    private void ensureExtSubView() {
        if (extSubView != null || rootLayoutRef == null) return;
        extSubView = new TextView(getContext());
        extSubView.setGravity(Gravity.CENTER);
        extSubView.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        // Sombra para legibilidad con fondo transparente.
        extSubView.setShadowLayer(6f, 0f, 0f, Color.BLACK);
        extSubView.setMaxWidth(getContext().getResources().getDisplayMetrics().widthPixels - dpInt(48));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        // Antes de los controles para que la barra de progreso quede encima.
        int idx = controlsOverlay != null ? rootLayoutRef.indexOfChild(controlsOverlay) : -1;
        if (idx >= 0) rootLayoutRef.addView(extSubView, idx, lp);
        else rootLayoutRef.addView(extSubView, lp);
        extSubView.setVisibility(View.GONE);
        applySubtitleStyle();
    }

    private int dpInt(float v) {
        return Math.round(v * getContext().getResources().getDisplayMetrics().density);
    }

    private final Runnable extSubTicker = new Runnable() {
        @Override public void run() {
            if (player == null || extCueTimes == null) return;
            // Offset positivo = el subtítulo aparece más tarde.
            long pos = player.getCurrentPosition() - subtitleOffsetUs / 1000L;
            int idx = -1;
            for (int i = 0; i < extCueTimes.size(); i++) {
                long[] t = extCueTimes.get(i);
                if (pos >= t[0] && pos < t[1]) { idx = i; break; }
                if (t[0] > pos) break;
            }
            if (idx != extCueShown) {
                extCueShown = idx;
                ensureExtSubView();
                if (extSubView != null) {
                    if (idx >= 0) {
                        extSubView.setText(extCueTexts.get(idx));
                        extSubView.setVisibility(View.VISIBLE);
                    } else {
                        extSubView.setVisibility(View.GONE);
                    }
                }
            }
            mainHandler.postDelayed(this, 200);
        }
    };

    private void applyExternalCues(List<long[]> times, List<String> texts) {
        if (player == null) return;
        // Silenciar las pistas de texto internas para que no pisen los cues.
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build());
        extCueTimes = times;
        extCueTexts = texts;
        extCueShown = -2;
        mainHandler.removeCallbacks(extSubTicker);
        mainHandler.post(extSubTicker);
        Log.i(TAG, "External subtitle overlay active (" + times.size() + " cues)");
    }

    // ---------------- Subtítulos IA (duck.ai): tap de audio headless ---------
    // Un segundo ExoPlayer sin ventana decodifica el MISMO stream (mismos
    // headers/proxy vía lastDataSourceFactory) a velocidad x4 con un
    // TeeAudioProcessor en su cadena de audio: el PCM sale a ~16 kHz mono en
    // WAVs de 20 s que viajan a JS como eventos 'aiAudioChunk'. JS los manda
    // al dictado de duck.ai, traduce y devuelve cues por setExternalCues.
    // El tee recibe el PCM ANTES del procesador Sonic, así que la velocidad
    // de reproducción no corrompe el audio transcrito.
    private static final long AI_LOOKAHEAD_MS = 180_000; // máx. 3 min por delante
    private ExoPlayer aiTapPlayer = null;
    private PcmChunker aiPcmChunker = null;
    private long aiLastMainPos = -1;
    // Posición del tap cacheada desde el ticker (main thread): ExoPlayer
    // prohíbe leerla desde el hilo del ImageReader (IllegalStateException).
    private volatile long aiTapPosMs = -1;
    private ExecutorService aiEmitExecutor = null;

    private final Runnable aiPaceTicker = new Runnable() {
        @Override public void run() {
            if (aiTapPlayer == null) return;
            try { aiTapPosMs = aiTapPlayer.getCurrentPosition(); } catch (Throwable ignored) {}
            if (player != null) {
                long pos = player.getCurrentPosition();
                // Seek del usuario (>3 s de salto): el tap salta también y se
                // descarta el PCM pendiente del tramo anterior.
                if (aiLastMainPos >= 0 && Math.abs(pos - aiLastMainPos) > 3000) {
                    try {
                        aiTapPlayer.seekTo(pos);
                        if (aiPcmChunker != null) aiPcmChunker.reset(pos);
                    } catch (Exception ignored) {}
                }
                aiLastMainPos = pos;
                long aheadMs = aiPcmChunker != null ? aiPcmChunker.positionMs() - pos : 0;
                boolean want = aheadMs < AI_LOOKAHEAD_MS;
                if (aiTapPlayer.getPlayWhenReady() != want) aiTapPlayer.setPlayWhenReady(want);
            }
            mainHandler.postDelayed(this, 1200);
        }
    };

    // --- OCR de texto en pantalla (carteles/mensajes quemados en el vídeo):
    // cuando se pide `video`, el tap también decodifica vídeo a un
    // ImageReader. Se muestrea cada ~3 s de media, se descarta por hash si el
    // fotograma no cambió, y los distintos salen como JPEG base64.
    private android.media.ImageReader aiImageReader = null;
    private android.os.HandlerThread aiFrameThread = null;
    private android.os.Handler aiFrameHandler = null;
    private com.google.mlkit.vision.text.TextRecognizer aiTextRecognizer = null;
    private byte[] aiPrevFrameHash = null;
    private long aiLastFrameMs = -1;
    private boolean aiVideoEnabled = false;

    private void onAiFrame(android.media.Image img, long posMs) {
        android.media.Image.Plane plane = img.getPlanes()[0];
        int w = img.getWidth(), h = img.getHeight();
        int rowStride = plane.getRowStride();
        int pixelStride = plane.getPixelStride();
        Bitmap padded = Bitmap.createBitmap(
                w + (rowStride - pixelStride * w) / Math.max(1, pixelStride),
                h, Bitmap.Config.ARGB_8888);
        padded.copyPixelsFromBuffer(plane.getBuffer());
        Bitmap full = Bitmap.createBitmap(padded, 0, 0, w, h);
        padded.recycle();
        // Hash perceptual 16×9 de luminancia para saltar fotogramas repetidos
        // (plano fijo durante segundos = mismo texto).
        Bitmap tiny = Bitmap.createScaledBitmap(full, 16, 9, true);
        int[] px = new int[144];
        tiny.getPixels(px, 0, 16, 0, 0, 16, 9);
        tiny.recycle();
        byte[] hash = new byte[144];
        for (int i = 0; i < 144; i++) {
            int c = px[i];
            hash[i] = (byte) ((((c >> 16) & 0xFF) * 30 + ((c >> 8) & 0xFF) * 59 + (c & 0xFF) * 11) / 100);
        }
        if (aiPrevFrameHash != null) {
            int diff = 0;
            for (int i = 0; i < 144; i++) {
                diff += Math.abs((hash[i] & 0xFF) - (aiPrevFrameHash[i] & 0xFF));
            }
            if (diff / 144 < 8) { full.recycle(); return; }
        }
        aiPrevFrameHash = hash;
        aiLastFrameMs = posMs;
        // OCR on-device con ML Kit (sin red, sin límite de llamadas): solo el
        // TEXTO leído sale hacia JS, que lo traduce — mucho más barato que
        // mandar cada fotograma al modelo vision de duck.ai.
        if (aiTextRecognizer == null) {
            aiTextRecognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        }
        ExecutorService ex = aiEmitExecutor;
        if (ex == null) { full.recycle(); return; }
        aiTextRecognizer.process(InputImage.fromBitmap(full, 0))
                .addOnSuccessListener(ex, result -> {
                    full.recycle();
                    StringBuilder sb = new StringBuilder();
                    for (com.google.mlkit.vision.text.Text.TextBlock b : result.getTextBlocks()) {
                        for (com.google.mlkit.vision.text.Text.Line l : b.getLines()) {
                            String t = l.getText().trim();
                            if (!t.isEmpty()) {
                                if (sb.length() > 0) sb.append('\n');
                                sb.append(t);
                            }
                        }
                    }
                    String t = sb.toString();
                    if (t.isEmpty()) return;
                    JSObject e = new JSObject();
                    e.put("ts", posMs);
                    e.put("text", t);
                    notifyListeners("aiVideoFrame", e);
                })
                .addOnFailureListener(ex, err -> full.recycle());
    }

    private void startAiFrameCapture(ExoPlayer tap) {
        aiFrameThread = new android.os.HandlerThread("ai-frames");
        aiFrameThread.start();
        aiFrameHandler = new android.os.Handler(aiFrameThread.getLooper());
        tap.addListener(new Player.Listener() {
            @Override public void onVideoSizeChanged(androidx.media3.common.VideoSize size) {
                // El ImageReader tiene que ir a la resolución nativa del
                // vídeo: el decoder escribe el frame entero en el buffer y un
                // tamaño distinto lo corrompe.
                if (size.width <= 0 || size.height <= 0 || aiImageReader != null || aiFrameHandler == null) return;
                aiImageReader = android.media.ImageReader.newInstance(
                        size.width, size.height, android.graphics.PixelFormat.RGBA_8888, 2);
                aiImageReader.setOnImageAvailableListener(reader -> {
                    android.media.Image img = reader.acquireLatestImage();
                    if (img == null) return;
                    try {
                        if (!aiVideoEnabled || aiTapPosMs < 0) return;
                        long pos = aiTapPosMs;
                        if (pos - aiLastFrameMs < 3000) return; // ~3 s de media
                        onAiFrame(img, pos);
                    } catch (Throwable ignored) {
                    } finally {
                        img.close();
                    }
                }, aiFrameHandler);
                tap.setVideoSurface(aiImageReader.getSurface());
            }
        });
    }

    private void startAiAudioTap(long startPosMs, int chunkSec, boolean video) {
        stopAiAudioTap();
        aiVideoEnabled = video;
        if (lastDataSourceFactory == null || getContext() == null) return;
        aiEmitExecutor = Executors.newSingleThreadExecutor();
        final PcmChunker chunker = new PcmChunker(chunkSec, (startMs, endMs, wav) -> {
            ExecutorService ex = aiEmitExecutor;
            if (ex == null) return;
            ex.execute(() -> {
                JSObject e = new JSObject();
                e.put("startMs", startMs);
                e.put("endMs", endMs);
                e.put("wav", android.util.Base64.encodeToString(wav, android.util.Base64.NO_WRAP));
                notifyListeners("aiAudioChunk", e);
            });
        });
        chunker.reset(startPosMs);
        TeeAudioProcessor tee = new TeeAudioProcessor(new TeeAudioProcessor.AudioBufferSink() {
            @Override public void flush(int sampleRateHz, int channelCount, int encoding) {
                // Solo PCM 16-bit: con enableFloatOutput apagado es lo que
                // produce la cadena por defecto.
                chunker.configure(encoding == C.ENCODING_PCM_16BIT ? sampleRateHz : -1, channelCount);
            }
            @Override public void handleBuffer(ByteBuffer buffer) {
                chunker.feed(buffer);
            }
        });
        DefaultRenderersFactory rf = new NextRenderersFactory(getContext()) {
            @Override
            protected AudioSink buildAudioSink(Context context, boolean enableFloatOutput,
                                               boolean enableAudioOffload) {
                return new DefaultAudioSink.Builder(context)
                        .setAudioProcessors(new AudioProcessor[]{ tee })
                        .build();
            }
        };
        rf.setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
                .setEnableDecoderFallback(true);
        aiPcmChunker = chunker;
        ExoPlayer tap;
        try {
            tap = new ExoPlayer.Builder(getContext(), rf)
                    // Sin handleAudioFocus: si el tap pidiera foco de audio,
                    // el player principal recibiría AUDIOFOCUS_LOSS.
                    .setAudioAttributes(AudioAttributes.DEFAULT, false)
                    .build();
        } catch (Exception e) {
            aiPcmChunker = null;
            return;
        }
        tap.setTrackSelectionParameters(tap.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, !video)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build());
        tap.setVolume(0f);
        if (video) startAiFrameCapture(tap);
        tap.addListener(new Player.Listener() {
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED) {
                    notifyListeners("aiAudioDone", new JSObject());
                }
            }
            @Override public void onPlayerError(androidx.media3.common.PlaybackException error) {
                Log.e(TAG, "AI tap error: " + error.getErrorCodeName(), error);
                // Liberar el tap roto ya: soltar codec/superficie/ML Kit para
                // que nada del fallo arrastre al player principal.
                stopAiAudioTap();
                JSObject e = new JSObject();
                e.put("message", error.getMessage() != null ? scrubMsgUrls(error.getMessage()) : "error");
                notifyListeners("aiAudioError", e);
            }
        });
        try {
            MediaSource src = buildMediaSource(currentUrl, currentStreamType,
                    lastDataSourceFactory, null, null);
            tap.setMediaSource(src);
            tap.seekTo(startPosMs);
            // Con vídeo el tap decodifica ambos y el stream tira el doble por
            // el túnel aether — bajar a x2 evita saturar el proxy (el audio
            // solo aguanta x4 sin problema).
            tap.setPlaybackParameters(new PlaybackParameters(video ? 2f : 4f));
            tap.prepare();
            tap.play();
            aiTapPlayer = tap;
            aiLastMainPos = -1;
            mainHandler.post(aiPaceTicker);
            Log.i(TAG, "AI audio tap started at " + startPosMs + "ms");
        } catch (Exception e) {
            try { tap.release(); } catch (Exception ignored) {}
            // startAiFrameCapture(tap) ya creó HandlerThread/ImageReader —
            // liberar solo el tap los dejaba vivos y se acumulaban por cada
            // intento fallido.
            stopAiAudioTap();
            JSObject err = new JSObject();
            err.put("message", e.getMessage() != null ? scrubMsgUrls(e.getMessage()) : "error al abrir la fuente");
            notifyListeners("aiAudioError", err);
        }
    }

    private void stopAiAudioTap() {
        mainHandler.removeCallbacks(aiPaceTicker);
        if (aiTapPlayer != null) {
            try {
                aiTapPlayer.setVideoSurface(null);
                aiTapPlayer.release();
            } catch (Exception ignored) {}
            aiTapPlayer = null;
        }
        aiPcmChunker = null;
        aiLastMainPos = -1;
        aiTapPosMs = -1;
        if (aiImageReader != null) {
            try { aiImageReader.close(); } catch (Exception ignored) {}
            aiImageReader = null;
        }
        if (aiFrameThread != null) {
            aiFrameThread.quitSafely();
            aiFrameThread = null;
            aiFrameHandler = null;
        }
        if (aiTextRecognizer != null) {
            try { aiTextRecognizer.close(); } catch (Exception ignored) {}
            aiTextRecognizer = null;
        }
        aiPrevFrameHash = null;
        aiLastFrameMs = -1;
        aiVideoEnabled = false;
        if (aiEmitExecutor != null) {
            aiEmitExecutor.shutdownNow();
            aiEmitExecutor = null;
        }
    }

    @PluginMethod
    public void startAiAudio(PluginCall call) {
        if (player == null || currentUrl == null || currentUrl.isEmpty()) {
            call.reject("no hay reproducción activa");
            return;
        }
        if ("live".equals(playerMode)) {
            call.reject("los subtítulos IA no están disponibles en directo");
            return;
        }
        // Chunks grandes = menos peticiones de dictado (rate limit de duck.ai).
        final int chunkSec = Math.max(15, Math.min(60, call.getInt("chunkSec", 45)));
        final boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));
        mainHandler.post(() -> {
            if (player != null) startAiAudioTap(player.getCurrentPosition(), chunkSec, video);
        });
        call.resolve();
    }

    @PluginMethod
    public void stopAiAudio(PluginCall call) {
        mainHandler.post(this::stopAiAudioTap);
        call.resolve();
    }

    // Cues generados/traducidos en JS: times = [[startMs,endMs],…],
    // texts = ["línea 1\nlínea 2",…] — se pintan por el overlay externo.
    @PluginMethod
    public void setExternalCues(PluginCall call) {
        JSONArray times = call.getArray("times");
        JSONArray texts = call.getArray("texts");
        if (times == null || texts == null || times.length() != texts.length()) {
            call.reject("times/texts inválidos");
            return;
        }
        List<long[]> t = new ArrayList<>();
        List<String> x = new ArrayList<>();
        for (int i = 0; i < times.length(); i++) {
            JSONArray pair = times.optJSONArray(i);
            if (pair == null || pair.length() < 2) continue;
            long a = pair.optLong(0), b = pair.optLong(1);
            if (b <= a) continue;
            t.add(new long[]{ a, b });
            x.add(texts.optString(i, ""));
        }
        mainHandler.post(() -> applyExternalCues(t, x));
        call.resolve();
    }

    // ---- Estilo de subtítulos (Ajustes → Subtítulos): afecta tanto a las
    // pistas internas/externas como al overlay de cues, todo pasa por el
    // SubtitleView del PlayerView.
    private float subStyleScale = 1.0f;
    private int subStyleColor = Color.WHITE;
    private int subStyleBg = 0x80000000;       // negro semi
    private float subStyleBottom = 0.05f;      // fracción de alto desde abajo

    private static int parseColorOr(String s, int fallback) {
        try { return Color.parseColor(s); } catch (Exception e) { return fallback; }
    }

    private void applySubtitleStyle() {
        if (playerView != null) {
            androidx.media3.ui.SubtitleView sv = playerView.getSubtitleView();
            if (sv != null) {
                // 0.0533 es la fracción por defecto de Media3.
                sv.setFractionalTextSize(0.0533f * subStyleScale);
                sv.setStyle(new androidx.media3.ui.CaptionStyleCompat(
                        subStyleColor, subStyleBg, Color.TRANSPARENT,
                        androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE,
                        Color.BLACK, null));
                sv.setBottomPaddingFraction(subStyleBottom);
            }
        }
        // El TextView propio de los cues externos lleva el mismo estilo.
        if (extSubView != null) {
            int screenH = getContext().getResources().getDisplayMetrics().heightPixels;
            extSubView.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX,
                    screenH * 0.045f * subStyleScale);
            extSubView.setTextColor(subStyleColor);
            android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
            bg.setColor(subStyleBg);
            bg.setCornerRadius(dpInt(6));
            extSubView.setBackground(bg);
            int hp = dpInt(12), vp = dpInt(4);
            extSubView.setPadding(hp, vp, hp, vp);
            ViewGroup.LayoutParams lp = extSubView.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                ((FrameLayout.LayoutParams) lp).bottomMargin = (int) (screenH * subStyleBottom);
                extSubView.setLayoutParams(lp);
            }
        }
    }

    @PluginMethod
    public void setSubtitleStyle(PluginCall call) {
        subStyleScale = (float) Math.max(0.4, Math.min(2.5, call.getDouble("scale", 1.0)));
        subStyleColor = parseColorOr(call.getString("color"), Color.WHITE);
        subStyleBg = parseColorOr(call.getString("bg"), 0x80000000);
        subStyleBottom = (float) Math.max(0.0, Math.min(0.4, call.getDouble("bottom", 0.05)));
        // Toca vistas — solo en el hilo main (el plugin corre en CapacitorPlugins).
        mainHandler.post(this::applySubtitleStyle);
        call.resolve();
    }

    // Feedback visible mientras el diálogo del player está al frente (la UI
    // web queda oculta): un Toast corto es la vía no bloqueante.
    @PluginMethod
    public void osdMessage(PluginCall call) {
        String text = call.getString("text", "");
        mainHandler.post(() -> {
            Context ctx = getContext();
            if (ctx != null && !text.isEmpty()) {
                Toast.makeText(ctx, text, Toast.LENGTH_SHORT).show();
            }
        });
        call.resolve();
    }

    // PCM 16-bit → mono 16 kHz → WAV de CHUNK_S segundos. El remuestreo es
    // lineal (suficiente para voz; el dictado no necesita Hi-Fi).
    private static final class PcmChunker {
        static final int OUT_RATE = 16000;

        private final int chunkS;

        interface Listener { void onChunk(long startMs, long endMs, byte[] wav); }

        private final Listener listener;
        private int inRate = OUT_RATE;
        private int inCh = 1;
        private long baseMs = 0;
        private long inSamples = 0;
        private long chunkStartSample = 0;
        private byte[] carry = new byte[8];
        private int carryLen = 0;
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();
        private double outPos = 0;
        private short prev = 0;
        private boolean havePrev = false;

        PcmChunker(int chunkSec, Listener l) {
            chunkS = Math.max(5, chunkSec);
            listener = l;
        }

        void configure(int rate, int ch) {
            inRate = rate > 0 ? rate : -1; // -1 = formato no soportado: descartar
            inCh = Math.max(1, Math.min(8, ch));
            if (carry.length < 2 * inCh) carry = new byte[2 * inCh];
        }

        void reset(long posMs) {
            baseMs = posMs;
            inSamples = 0;
            chunkStartSample = 0;
            carryLen = 0;
            out.reset();
            outPos = 0;
            havePrev = false;
        }

        long positionMs() {
            return inRate > 0 ? baseMs + inSamples * 1000L / inRate : baseMs;
        }

        void feed(ByteBuffer buf) {
            if (inRate <= 0) { buf.position(buf.limit()); return; }
            buf.order(ByteOrder.LITTLE_ENDIAN);
            final int frameBytes = 2 * inCh;
            while (buf.hasRemaining() || (carryLen > 0 && carryLen == frameBytes)) {
                if (carryLen > 0) {
                    while (carryLen < frameBytes && buf.hasRemaining()) carry[carryLen++] = buf.get();
                    if (carryLen < frameBytes) return;
                    emitFrame(carry, 0);
                    carryLen = 0;
                } else if (buf.remaining() < frameBytes) {
                    while (buf.hasRemaining()) carry[carryLen++] = buf.get();
                    return;
                } else {
                    int sum = 0;
                    for (int c = 0; c < inCh; c++) sum += buf.getShort();
                    emitMono((short) (sum / inCh));
                }
            }
        }

        private void emitFrame(byte[] f, int off) {
            int sum = 0;
            for (int c = 0; c < inCh; c++) {
                int v = (f[off + 2 * c] & 0xFF) | (f[off + 2 * c + 1] << 8);
                sum += (short) v;
            }
            emitMono((short) (sum / inCh));
        }

        private void emitMono(short s) {
            // Interpolación lineal entre el sample anterior y el actual en las
            // posiciones de salida que caen dentro de este intervalo.
            while (outPos <= inSamples) {
                int v;
                if (havePrev) {
                    double t = outPos - (inSamples - 1);
                    v = (int) Math.round(prev + (s - prev) * t);
                    v = Math.max(-32768, Math.min(32767, v));
                } else {
                    v = s;
                }
                out.write(v & 0xFF);
                out.write((v >> 8) & 0xFF);
                outPos += (double) inRate / OUT_RATE;
            }
            prev = s;
            havePrev = true;
            inSamples++;
            if (inSamples - chunkStartSample >= chunkS * (long) inRate) flushChunk();
        }

        private void flushChunk() {
            if (out.size() == 0) return;
            long start = baseMs + chunkStartSample * 1000L / inRate;
            long end = baseMs + inSamples * 1000L / inRate;
            chunkStartSample = inSamples;
            listener.onChunk(start, end, wavBytes(out.toByteArray()));
            out.reset();
        }

        private static byte[] wavBytes(byte[] pcm) {
            byte[] w = new byte[44 + pcm.length];
            System.arraycopy(pcm, 0, w, 44, pcm.length);
            int byteRate = OUT_RATE * 2;
            int blockAlign = 2;
            w[0] = 'R'; w[1] = 'I'; w[2] = 'F'; w[3] = 'F';
            putInt(w, 4, 36 + pcm.length);
            w[8] = 'W'; w[9] = 'A'; w[10] = 'V'; w[11] = 'E';
            w[12] = 'f'; w[13] = 'm'; w[14] = 't'; w[15] = ' ';
            putInt(w, 16, 16);          // tamaño fmt
            putShort(w, 20, (short) 1); // PCM
            putShort(w, 22, (short) 1); // mono
            putInt(w, 24, OUT_RATE);
            putInt(w, 28, byteRate);
            putShort(w, 32, (short) blockAlign);
            putShort(w, 34, (short) 16); // bits
            w[36] = 'd'; w[37] = 'a'; w[38] = 't'; w[39] = 'a';
            putInt(w, 40, pcm.length);
            return w;
        }

        private static void putInt(byte[] b, int off, int v) {
            b[off] = (byte) (v & 0xFF); b[off + 1] = (byte) ((v >> 8) & 0xFF);
            b[off + 2] = (byte) ((v >> 16) & 0xFF); b[off + 3] = (byte) ((v >> 24) & 0xFF);
        }

        private static void putShort(byte[] b, int off, short v) {
            b[off] = (byte) (v & 0xFF); b[off + 1] = (byte) ((v >> 8) & 0xFF);
        }
    }

    private void clearExternalCues() {
        mainHandler.removeCallbacks(extSubTicker);
        extCueTimes = null;
        extCueTexts = null;
        extCueShown = -2;
        if (extSubView != null) {
            extSubView.setVisibility(View.GONE);
            extSubView.setText("");
        }
    }

    private static final java.util.regex.Pattern CUE_TIME = java.util.regex.Pattern.compile(
            "((?:\\d+:)?\\d{1,2}:\\d{2}[,.]\\d{1,3})\\s*-->\\s*((?:\\d+:)?\\d{1,2}:\\d{2}[,.]\\d{1,3})");

    // SRT y WebVTT: bloques separados por línea en blanco con "a --> b".
    // Quita etiquetas <i>/<font>/{\an8} — el SubtitleView pinta texto plano.
    private static void parseSubtitleCues(String text, List<long[]> times, List<String> texts) {
        String[] blocks = text.replace("\r\n", "\n").replace('\r', '\n').split("\n\\s*\n");
        for (String block : blocks) {
            String[] lines = block.split("\n");
            for (int i = 0; i < lines.length; i++) {
                java.util.regex.Matcher m = CUE_TIME.matcher(lines[i]);
                if (!m.find()) continue;
                StringBuilder sb = new StringBuilder();
                for (int j = i + 1; j < lines.length; j++) {
                    String l = lines[j].replaceAll("<[^>]*>", "").replaceAll("\\{[^}]*\\}", "").trim();
                    if (l.isEmpty()) continue;
                    if (sb.length() > 0) sb.append('\n');
                    sb.append(l);
                }
                if (sb.length() > 0) {
                    times.add(new long[]{ cueMs(m.group(1)), cueMs(m.group(2)) });
                    texts.add(sb.toString());
                }
                break;
            }
        }
        // Orden por inicio: el ticker corta la búsqueda en cuanto pasa la posición.
        Integer[] order = new Integer[times.size()];
        for (int i = 0; i < order.length; i++) order[i] = i;
        java.util.Arrays.sort(order, (a, b) -> Long.compare(times.get(a)[0], times.get(b)[0]));
        List<long[]> t2 = new ArrayList<>();
        List<String> x2 = new ArrayList<>();
        for (Integer o : order) { t2.add(times.get(o)); x2.add(texts.get(o)); }
        times.clear(); times.addAll(t2);
        texts.clear(); texts.addAll(x2);
    }

    private static long cueMs(String s) {
        String[] p = s.replace(',', '.').split(":");
        double secs = Double.parseDouble(p[p.length - 1]);
        long mins = Long.parseLong(p[p.length - 2]);
        long hours = p.length > 2 ? Long.parseLong(p[0]) : 0;
        return (long) ((hours * 3600 + mins * 60) * 1000 + secs * 1000);
    }

    // Subtítulo local (USB/SAF) aplicado como overlay — el vídeo nunca se
    // bloquea esperando al provider: data: se decodifica al momento y
    // content:///file:// se lee en un hilo de fondo (igual que los subs
    // de OpenSubtitles, que ya no pasan por el MediaSource).
    private void applyLocalOverlaySubtitles(List<String> uris) {
        final ExoPlayer activePlayer = player;
        for (String subUrl : uris) {
            if (subUrl == null || subUrl.isEmpty()) continue;
            if (subUrl.startsWith("data:")) {
                try {
                    String b64 = subUrl.substring(subUrl.indexOf(',') + 1);
                    String text = decodeTextUtf8(android.util.Base64.decode(b64, android.util.Base64.DEFAULT));
                    List<long[]> times = new ArrayList<>();
                    List<String> texts = new ArrayList<>();
                    parseAnySubtitleCues(text, times, texts);
                    if (!times.isEmpty()) {
                        applyExternalCues(times, texts);
                        return;
                    }
                } catch (Exception e) {
                    Log.w(TAG, "local data: sub parse failed: " + e.getMessage());
                }
                continue;
            }
            new Thread(() -> {
                try {
                    String text;
                    try (java.io.InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(subUrl));
                         ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                        if (in == null) return;
                        byte[] buf = new byte[16384];
                        int r;
                        while ((r = in.read(buf)) >= 0) {
                            if (bos.size() > 8 * 1024 * 1024) return;
                            bos.write(buf, 0, r);
                        }
                        text = decodeTextUtf8(bos.toByteArray());
                    }
                    List<long[]> times = new ArrayList<>();
                    List<String> texts = new ArrayList<>();
                    parseAnySubtitleCues(text, times, texts);
                    if (!times.isEmpty()) {
                        mainHandler.post(() -> {
                            if (player == activePlayer) applyExternalCues(times, texts);
                        });
                    }
                } catch (Exception e) {
                    Log.w(TAG, "local sub read failed: " + e.getMessage());
                }
            }).start();
        }
    }

    // SRT/VTT por parseSubtitleCues; .ass/.ssa (líneas "Dialogue:") por el
    // parser propio — ambos acaban en las mismas listas tiempos/textos.
    private static void parseAnySubtitleCues(String text, List<long[]> times, List<String> texts) {
        boolean ass = java.util.regex.Pattern.compile("(?m)^Dialogue:").matcher(text).find();
        if (ass) parseAssCues(text, times, texts);
        else parseSubtitleCues(text, times, texts);
    }

    // ASS/SSA: "Dialogue: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
    // (9 campos antes del texto). Quita overrides {\…} y mapea \N/\h.
    private static void parseAssCues(String text, List<long[]> times, List<String> texts) {
        for (String line : text.replace("\r", "").split("\n")) {
            String l = line.trim();
            if (!l.startsWith("Dialogue:")) continue;
            String[] parts = l.substring(9).trim().split(",", 10);
            if (parts.length < 10) continue;
            long start = assMs(parts[1].trim());
            long end = assMs(parts[2].trim());
            String txt = parts[9].replaceAll("\\{[^}]*\\}", "")
                    .replace("\\N", "\n").replace("\\h", " ").trim();
            if (end > start && !txt.isEmpty()) {
                times.add(new long[]{start, end});
                texts.add(txt);
            }
        }
        Integer[] order = new Integer[times.size()];
        for (int i = 0; i < order.length; i++) order[i] = i;
        java.util.Arrays.sort(order, (a, b) -> Long.compare(times.get(a)[0], times.get(b)[0]));
        List<long[]> t2 = new ArrayList<>();
        List<String> x2 = new ArrayList<>();
        for (Integer o : order) { t2.add(times.get(o)); x2.add(texts.get(o)); }
        times.clear(); times.addAll(t2);
        texts.clear(); texts.addAll(x2);
    }

    // Tiempo ASS h:mm:ss.cc (centésimas).
    private static long assMs(String s) {
        try {
            String[] p = s.split(":");
            if (p.length < 3) return -1;
            double secs = Double.parseDouble(p[p.length - 1]);
            long mins = Long.parseLong(p[p.length - 2]);
            long hours = Long.parseLong(p[0]);
            return (long) ((hours * 3600 + mins * 60) * 1000 + secs * 1000);
        } catch (Exception e) {
            return -1;
        }
    }

    // El addon devuelve ISO-639-2 (spa, eng…); Media3 espera ISO-639-1.
    private String opensubsToIso1(String lang) {
        if (lang == null) return "es";
        switch (lang) {
            case "spa": case "esp": return "es";
            case "eng": return "en";
            case "fre": case "fra": return "fr";
            case "ger": case "deu": return "de";
            case "ita": return "it";
            case "por": return "pt";
            case "jpn": return "ja";
            case "kor": return "ko";
            default: return lang.length() == 2 ? lang : "es";
        }
    }

    // Se llama desde onTracksChanged mientras pendingSelectExternalSub esté
    // activo: la pista side-loaded puede registrarse unos instantes después
    // de STATE_READY. Al encontrarla, se selecciona y se limpia el flag.
    private int externalSubSelectTries = 0;
    private void selectExternalSubtitleTrack() {
        if (player == null) return;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < g.length; i++) {
                if ("OpenSubtitles".equals(g.getTrackFormat(i).label)) {
                    player.setTrackSelectionParameters(
                            player.getTrackSelectionParameters().buildUpon()
                                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                                    .addOverride(new TrackSelectionOverride(g.getMediaTrackGroup(), i))
                                    .build());
                    pendingSelectExternalSub = false;
                    externalSubSelectTries = 0;
                    Log.i(TAG, "External subtitle track selected");
                    return;
                }
            }
        }
        // Reintentos limitados: si la pista nunca aparece (URL caída, formato
        // no soportado), se abandona tras ~10 actualizaciones de tracks.
        if (++externalSubSelectTries > 10) {
            pendingSelectExternalSub = false;
            externalSubSelectTries = 0;
            Log.w(TAG, "External subtitle track not found in current tracks");
        }
    }

    // Decoder de subtítulos que desplaza los tiempos de salida por
    // subtitleOffsetUs. El offset se lee en cada llamada, así que un cambio
    // del menú surte efecto al instante (incluso en buffers ya decodificados
    // que aún no se han mostrado).
    private class OffsetSubtitleDecoder implements androidx.media3.extractor.text.SubtitleDecoder {
        private final androidx.media3.extractor.text.SubtitleDecoder delegate;

        OffsetSubtitleDecoder(androidx.media3.extractor.text.SubtitleDecoder delegate) {
            this.delegate = delegate;
        }

        @Override
        public String getName() {
            return delegate.getName();
        }

        @Override
        public void setOutputStartTimeUs(long timeUs) {
            delegate.setOutputStartTimeUs(timeUs - subtitleOffsetUs);
        }

        @Override
        public androidx.media3.extractor.text.SubtitleInputBuffer dequeueInputBuffer()
                throws androidx.media3.extractor.text.SubtitleDecoderException {
            return delegate.dequeueInputBuffer();
        }

        @Override
        public void queueInputBuffer(androidx.media3.extractor.text.SubtitleInputBuffer buffer)
                throws androidx.media3.extractor.text.SubtitleDecoderException {
            delegate.queueInputBuffer(buffer);
        }

        @Override
        public androidx.media3.extractor.text.SubtitleOutputBuffer dequeueOutputBuffer()
                throws androidx.media3.extractor.text.SubtitleDecoderException {
            androidx.media3.extractor.text.SubtitleOutputBuffer out = delegate.dequeueOutputBuffer();
            return out == null ? null : new OffsetSubtitleBuffer(out);
        }

        @Override
        public void flush() {
            delegate.flush();
        }

        @Override
        public void release() {
            delegate.release();
        }

        @Override
        public void setPositionUs(long positionUs) {
            delegate.setPositionUs(positionUs - subtitleOffsetUs);
        }
    }

    // Buffer de salida que delega en el buffer real del decoder desplazando
    // los tiempos de los cues por subtitleOffsetUs (leído en cada llamada).
    // Un cue [t0, t1] se muestra durante [t0+offset, t1+offset].
    // release()/clear() van al buffer original para devolverlo a su pool.
    private class OffsetSubtitleBuffer extends androidx.media3.extractor.text.SubtitleOutputBuffer {
        private final androidx.media3.extractor.text.SubtitleOutputBuffer delegate;

        OffsetSubtitleBuffer(androidx.media3.extractor.text.SubtitleOutputBuffer delegate) {
            this.delegate = delegate;
            this.timeUs = delegate.timeUs + subtitleOffsetUs;
            this.skippedOutputBufferCount = delegate.skippedOutputBufferCount;
            this.shouldBeSkipped = delegate.shouldBeSkipped;
            // isDecodeOnly()/BUFFER_FLAG_DECODE_ONLY fueron eliminados en
            // media3 1.6+ (los buffers decode-only ya no existen).
            if (delegate.isEndOfStream()) addFlag(C.BUFFER_FLAG_END_OF_STREAM);
            if (delegate.isKeyFrame()) addFlag(C.BUFFER_FLAG_KEY_FRAME);
            if (delegate.isFirstSample()) addFlag(C.BUFFER_FLAG_FIRST_SAMPLE);
            if (delegate.isLastSample()) addFlag(C.BUFFER_FLAG_LAST_SAMPLE);
            if (delegate.hasSupplementalData()) addFlag(C.BUFFER_FLAG_HAS_SUPPLEMENTAL_DATA);
        }

        @Override
        public int getNextEventTimeIndex(long timeUs) {
            return delegate.getNextEventTimeIndex(timeUs - subtitleOffsetUs);
        }

        @Override
        public int getEventTimeCount() {
            return delegate.getEventTimeCount();
        }

        @Override
        public long getEventTime(int index) {
            return delegate.getEventTime(index) + subtitleOffsetUs;
        }

        @Override
        public List<androidx.media3.common.text.Cue> getCues(long timeUs) {
            return delegate.getCues(timeUs - subtitleOffsetUs);
        }

        @Override
        public void release() {
            delegate.release();
        }

        @Override
        public void clear() {
            delegate.clear();
        }
    }

    // Muestra un diálogo nativo con opciones de Cast cuando el framework de
    // Google Cast no está disponible (sin Play Services / Waydroid / emulador).
    // Menú "Enviar a" dentro del player (estilo TV, navegable con D-pad).
    // Chromecast abre el selector nativo; OctoStream busca otros dispositivos
    // con la app en la LAN (SyncServer :8765) y les envía el stream por /play.
    private void showCastMenu() {
        String castLabel = "Chromecast / Google TV";
        CastSession activeSession = null;
        try {
            if (castContext != null) {
                SessionManager sm = castContext.getSessionManager();
                CastSession s = sm != null ? sm.getCurrentCastSession() : null;
                if (s != null && s.isConnected()) {
                    activeSession = s;
                    String name = s.getCastDevice() != null ? s.getCastDevice().getFriendlyName() : "TV";
                    castLabel = "Chromecast: " + name;
                }
            }
        } catch (Exception ignored) {}

        final CastSession session = activeSession;
        final String[] options;
        if (castContext != null) {
            options = new String[]{
                castLabel,
                "Enviar a TV (DLNA)",
                "Duplicar pantalla (Miracast)",
                "Otro OctoStream (misma red)",
                "Copiar URL del stream",
                "Abrir en navegador de TV",
            };
        } else {
            options = new String[]{
                "Enviar a TV (DLNA)",
                "Duplicar pantalla (Miracast)",
                "Otro OctoStream (misma red)",
                "Copiar URL del stream",
                "Abrir en navegador de TV",
            };
        }
        final boolean hasCast = castContext != null;
        showInPlayerMenu("Enviar a", options, -1, which -> {
            int i = which;
            if (!hasCast) i += 1; // sin Chromecast, las opciones empiezan en DLNA
            if (i == 0) {
                if (session != null) loadMediaOnCast(session);
                else openCastDevicePicker();
            } else if (i == 1) {
                showDlnaScan();
            } else if (i == 2) {
                startMiracastScan();
            } else if (i == 3) {
                showOctoStreamScan();
            } else if (i == 4) {
                copyStreamUrlToClipboard();
            } else if (i == 5) {
                openCastReceiverInBrowser();
            }
        });
    }

    // ─── Miracast (WiFi Display source) ────────────────────────────────────
    // android.media.MediaRouter está deprecado pero sigue siendo la única vía
    // de una app normal para disparar el escaneo y la conexión WiFi Display
    // (la selección de ruta remota la negocia el sistema vía RTSP/WFD).
    // Constantes @SystemApi no expuestas en el SDK público:
    // MediaRouter.ROUTE_TYPE_REMOTE_DISPLAY = 1 << 2
    // MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY = 1 << 2
    private static final int ROUTE_TYPE_REMOTE_DISPLAY = 4;
    private static final int CALLBACK_FLAG_REQUEST_DISCOVERY = 4;

    private android.media.MediaRouter.Callback miracastCb;
    private final java.util.List<android.media.MediaRouter.RouteInfo> miracastRoutes = new java.util.ArrayList<>();
    private Runnable miracastTimeout;

    // Una app normal NO puede iniciar el escaneo WiFi Display del sistema
    // (CONFIGURE_WIFI_DISPLAY es firma|sistema): MediaRouter solo devuelve
    // rutas que Android ya conoce. WifiP2pManager.discoverPeers sí hace un
    // escaneo P2P real con permiso de runtime — detecta sinks Miracast
    // (wfdInfo) aunque la sesión final la tenga que abrir el sistema.
    private boolean hasWfdScanPermission() {
        Context ctx = getContext();
        if (ctx == null) return false;
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            return ctx.checkSelfPermission(android.Manifest.permission.NEARBY_WIFI_DEVICES)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        }
        return ctx.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    // Escaneo WiFi Direct real (~8s máx., termina antes al encontrar peers).
    // Devuelve nombres de dispositivos; los sinks Miracast llevan wfdInfo.
    private void scanWifiDirectPeers(final java.util.function.Consumer<java.util.List<String>> done) {
        final java.util.List<String> peers = new java.util.ArrayList<>();
        final Context ctx = getContext();
        if (ctx == null || !hasWfdScanPermission()) { done.accept(peers); return; }
        final android.net.wifi.p2p.WifiP2pManager mgr =
                (android.net.wifi.p2p.WifiP2pManager) ctx.getSystemService(Context.WIFI_P2P_SERVICE);
        if (mgr == null) { done.accept(peers); return; }
        final android.net.wifi.p2p.WifiP2pManager.Channel channel =
                mgr.initialize(ctx, ctx.getMainLooper(), null);
        if (channel == null) { done.accept(peers); return; }

        final boolean[] finished = { false };
        final android.content.BroadcastReceiver[] recv = { null };
        final Runnable finish = () -> {
            if (finished[0]) return;
            finished[0] = true;
            try { if (recv[0] != null) ctx.unregisterReceiver(recv[0]); } catch (Exception ignored) {}
            try { mgr.stopPeerDiscovery(channel, null); } catch (Exception ignored) {}
            done.accept(peers);
        };
        recv[0] = new android.content.BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent intent) {
                if (!android.net.wifi.p2p.WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION.equals(intent.getAction())) return;
                try {
                    mgr.requestPeers(channel, list -> {
                        if (list == null) return;
                        for (android.net.wifi.p2p.WifiP2pDevice d : list.getDeviceList()) {
                            // wfdInfo es @hide en el SDK: se intenta por
                            // reflexión para etiquetar sinks Miracast reales.
                            boolean wfd = false;
                            try {
                                Object info = android.net.wifi.p2p.WifiP2pDevice.class
                                        .getField("wfdInfo").get(d);
                                if (info != null) {
                                    wfd = Boolean.TRUE.equals(info.getClass()
                                            .getMethod("isWfdEnabled").invoke(info));
                                }
                            } catch (Exception ignored) {}
                            String name = d.deviceName != null && !d.deviceName.isEmpty()
                                    ? d.deviceName : d.deviceAddress;
                            if (name != null && !peers.contains(name)) {
                                peers.add(wfd ? name + " [Miracast]" : name);
                            }
                        }
                        // Con peers ya encontrados se termina el escaneo.
                        if (!peers.isEmpty()) finish.run();
                    });
                } catch (SecurityException e) {
                    finish.run();
                }
            }
        };
        android.content.IntentFilter filter =
                new android.content.IntentFilter(android.net.wifi.p2p.WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION);
        try {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                ctx.registerReceiver(recv[0], filter, Context.RECEIVER_EXPORTED);
            } else {
                ctx.registerReceiver(recv[0], filter);
            }
            mgr.discoverPeers(channel, new android.net.wifi.p2p.WifiP2pManager.ActionListener() {
                @Override public void onSuccess() {}
                @Override public void onFailure(int reason) { finish.run(); }
            });
        } catch (SecurityException e) {
            finish.run();
            return;
        }
        mainHandler.postDelayed(finish, 8000);
    }

    private boolean isMiracastRoute(android.media.MediaRouter.RouteInfo r) {
        return r != null
            && (r.getSupportedTypes() & ROUTE_TYPE_REMOTE_DISPLAY) != 0
            && r.getPlaybackType() == android.media.MediaRouter.RouteInfo.PLAYBACK_TYPE_REMOTE
            && r.isEnabled();
    }

    @SuppressWarnings("deprecation")
    private void stopMiracastScan() {
        try {
            Context ctx = getContext();
            if (ctx != null && miracastCb != null) {
                android.media.MediaRouter router =
                        (android.media.MediaRouter) ctx.getSystemService(Context.MEDIA_ROUTER_SERVICE);
                if (router != null) router.removeCallback(miracastCb);
            }
        } catch (Exception ignored) {}
        miracastCb = null;
        if (miracastTimeout != null) { mainHandler.removeCallbacks(miracastTimeout); miracastTimeout = null; }
    }

    @SuppressWarnings("deprecation")
    private void showMiracastPicker(android.media.MediaRouter router) {
        if (miracastRoutes.isEmpty()) {
            showInPlayerMenu("Duplicar pantalla", new String[]{"Buscando pantallas Miracast…"}, -1, i -> {});
            return;
        }
        String[] labels = new String[miracastRoutes.size() + 1];
        for (int i = 0; i < miracastRoutes.size(); i++) labels[i] = miracastRoutes.get(i).getName().toString();
        labels[miracastRoutes.size()] = "Abrir ajustes de proyección";
        showInPlayerMenu("Duplicar pantalla (Miracast)", labels, -1, i -> {
            if (i < miracastRoutes.size()) {
                android.media.MediaRouter.RouteInfo r = miracastRoutes.get(i);
                stopMiracastScan();
                // El sistema negocia la sesión WiFi Display y empieza a duplicar.
                router.selectRoute(ROUTE_TYPE_REMOTE_DISPLAY, r);
                notifyState("cast_started", "Conectando con " + r.getName());
            } else {
                openMiracastSettings();
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void startMiracastScan() {
        Context ctx = getContext();
        if (ctx == null) return;
        // Miracast (WiFi Display) va sobre WiFi Direct: sin el feature el
        // dispositivo no puede emitir y ningún escaneo encontrará pantallas.
        if (!ctx.getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_WIFI_DIRECT)) {
            showInPlayerMenu("Duplicar pantalla (Miracast)",
                new String[]{"Este dispositivo no admite Miracast (sin Wi-Fi Direct)", "Abrir ajustes"}, -1,
                i -> { if (i == 1) openMiracastSettings(); });
            return;
        }
        final android.media.MediaRouter router =
                (android.media.MediaRouter) ctx.getSystemService(Context.MEDIA_ROUTER_SERVICE);
        if (router == null) { openMiracastSettings(); return; }
        stopMiracastScan();
        miracastRoutes.clear();
        for (int i = 0; i < router.getRouteCount(); i++) {
            android.media.MediaRouter.RouteInfo r = router.getRouteAt(i);
            if (isMiracastRoute(r) && !miracastRoutes.contains(r)) miracastRoutes.add(r);
        }
        showMiracastPicker(router);
        miracastCb = new android.media.MediaRouter.Callback() {
            @Override public void onRouteAdded(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info) {
                if (isMiracastRoute(info) && !miracastRoutes.contains(info)) {
                    miracastRoutes.add(info);
                    showMiracastPicker(router);
                }
            }
            @Override public void onRouteRemoved(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info) {
                if (miracastRoutes.remove(info)) showMiracastPicker(router);
            }
            @Override public void onRouteSelected(android.media.MediaRouter mr, int type, android.media.MediaRouter.RouteInfo info) {
                if (isMiracastRoute(info)) stopMiracastScan();
            }
            @Override public void onRouteUnselected(android.media.MediaRouter mr, int type, android.media.MediaRouter.RouteInfo info) {}
            @Override public void onRouteChanged(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info) {}
            @Override public void onRouteGrouped(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info, android.media.MediaRouter.RouteGroup group, int index) {}
            @Override public void onRouteUngrouped(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info, android.media.MediaRouter.RouteGroup group) {}
            @Override public void onRouteVolumeChanged(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo info) {}
        };
        // REQUEST_DISCOVERY hace que el sistema busque pantallas WiFi Display;
        // ACTIVE_SCAN mantiene el descubrimiento P2P activo mientras dure.
        router.addCallback(ROUTE_TYPE_REMOTE_DISPLAY, miracastCb,
                CALLBACK_FLAG_REQUEST_DISCOVERY
                        | android.media.MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN);
        miracastTimeout = () -> {
            stopMiracastScan();
            if (miracastRoutes.isEmpty()) {
                dismissOverlay();
                notifyState("cast_error", "No se encontraron pantallas Miracast — abriendo ajustes");
                openMiracastSettings();
            }
        };
        mainHandler.postDelayed(miracastTimeout, 12000);
        // MediaRouter solo ve rutas que el sistema ya conoce; el escaneo P2P
        // real descubre sinks Miracast aunque la sesión la abra el sistema.
        scanWifiDirectPeers(peers -> mainHandler.post(() -> {
            if (peers.isEmpty() || !miracastRoutes.isEmpty() || miracastCb == null) return;
            java.util.List<String> opts = new java.util.ArrayList<>();
            for (String p : peers) opts.add(p + " (ajustes)");
            opts.add("Abrir ajustes de proyección");
            showInPlayerMenu("Duplicar pantalla (Miracast)", opts.toArray(new String[0]), -1,
                    i -> { stopMiracastScan(); openMiracastSettings(); });
        }));
    }

    private android.media.MediaRouter.RouteInfo findMiracastRoute(android.media.MediaRouter router) {
        for (int i = 0; i < router.getRouteCount(); i++) {
            android.media.MediaRouter.RouteInfo r = router.getRouteAt(i);
            if (isMiracastRoute(r)) return r;
        }
        return null;
    }

    private void openMiracastSettings() {
        String[] actions = {
            "android.settings.WIRELESS_DISPLAY_SETTINGS",
            "android.settings.CAST_SETTINGS",
            android.provider.Settings.ACTION_DISPLAY_SETTINGS,
            android.provider.Settings.ACTION_SETTINGS,
        };
        for (String a : actions) {
            try {
                android.content.Intent i = new android.content.Intent(a);
                i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                return;
            } catch (Exception ignored) {}
        }
        notifyState("cast_error", "No se pudo abrir la pantalla de proyección inalámbrica");
    }

    // ─── DLNA (MediaRenderer / DMR) ────────────────────────────────────────
    // Envía la URL del stream a una TV/receptor DLNA por la red local:
    // SSDP para descubrir → device description XML → SetAVTransportURI + Play.
    // No necesita WiFi Direct ni Chromecast — vale para la mayoría de Smart TVs.

    private static class DlnaDevice {
        String name;
        String controlUrl;
    }

    private static String dlnaHeader(String resp, String name) {
        for (String line : resp.split("\r\n|\n")) {
            int c = line.indexOf(':');
            if (c > 0 && line.substring(0, c).trim().equalsIgnoreCase(name)) {
                return line.substring(c + 1).trim();
            }
        }
        return null;
    }

    private static String dlnaTag(String xml, String tag) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
            "<[^>]*" + tag + "[^>]*>([^<]*)<").matcher(xml);
        return m.find() ? m.group(1).trim() : null;
    }

    private static String dlnaEsc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    // Un renderer DLNA siempre vive en la LAN. Sin este filtro un respondedor
    // SSDP falso podría anunciar LOCATION/controlURL apuntando a hosts
    // arbitrarios y convertirnos en proxy SSRF (fetch + POST SOAP ciegos).
    private static boolean isPrivateHost(String host) {
        if (host == null) return false;
        host = host.replaceAll("^\\[|\\]$", "").replaceAll("\\.$", "").toLowerCase(java.util.Locale.ROOT);
        if (host.equals("localhost") || host.equals("::1")) return true;
        // Los rangos solo aplican a literales IPv4 estrictos — un prefijo
        // sobre el hostname clasificaba "192.168.evil.com" como privado y
        // habilitaba fetches DLNA/SOAP hacia un host externo del atacante.
        if (!host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) {
            // IPv6 literal (contiene ':'): ULA fc00::/7 y link-local fe80::/10.
            return host.contains(":")
                    && (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"));
        }
        if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.")) return true;
        if (host.matches("^172\\.(1[6-9]|2[0-9]|3[01])\\..*")) return true;
        if (host.startsWith("169.254.")) return true;
        return false;
    }

    private DlnaDevice fetchDlnaDevice(String loc) {
        try {
            java.net.URL u = new java.net.URL(loc);
            if (!("http".equals(u.getProtocol()) || "https".equals(u.getProtocol()))
                    || !isPrivateHost(u.getHost())) return null;
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) u.openConnection();
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            java.io.InputStream in = c.getInputStream();
            byte[] buf = new byte[8192];
            int n;
            // Cap: una descripción UPnP real son unos pocos KB — sin límite un
            // respondedor hostil podría agotar la memoria del dispositivo.
            while ((n = in.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 512 * 1024) { in.close(); return null; }
            }
            String xml = bos.toString("UTF-8");
            String control = null;
            java.util.regex.Matcher sm = java.util.regex.Pattern.compile(
                "<service>.*?</service>", java.util.regex.Pattern.DOTALL).matcher(xml);
            while (sm.find()) {
                String svc = sm.group();
                if (svc.contains("AVTransport")) {
                    String cu = dlnaTag(svc, "controlURL");
                    if (cu != null) {
                        String abs = cu.startsWith("http") ? cu
                            : u.getProtocol() + "://" + u.getHost()
                              + (u.getPort() > 0 ? ":" + u.getPort() : "")
                              + (cu.startsWith("/") ? cu : "/" + cu);
                        try {
                            java.net.URL cu2 = new java.net.URL(abs);
                            if (("http".equals(cu2.getProtocol()) || "https".equals(cu2.getProtocol()))
                                    && isPrivateHost(cu2.getHost())) control = abs;
                        } catch (Exception ignored) {}
                    }
                }
            }
            if (control == null) return null;
            DlnaDevice d = new DlnaDevice();
            d.name = dlnaTag(xml, "friendlyName");
            if (d.name == null || d.name.isEmpty()) d.name = u.getHost();
            d.controlUrl = control;
            return d;
        } catch (Exception e) {
            return null;
        }
    }

    private java.util.List<DlnaDevice> scanDlnaRenderers() {
        java.util.List<DlnaDevice> out = new java.util.ArrayList<>();
        java.net.DatagramSocket sock = null;
        try {
            sock = new java.net.DatagramSocket();
            sock.setSoTimeout(800);
            String req = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n"
                + "MAN: \"ssdp:discover\"\r\nMX: 2\r\n"
                + "ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n";
            byte[] data = req.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            java.net.InetAddress grp = java.net.InetAddress.getByName("239.255.255.250");
            for (int i = 0; i < 2; i++) {
                sock.send(new java.net.DatagramPacket(data, data.length, grp, 1900));
            }
            java.util.Set<String> seen = new java.util.HashSet<>();
            long deadline = System.currentTimeMillis() + 4000;
            while (System.currentTimeMillis() < deadline) {
                byte[] buf = new byte[4096];
                java.net.DatagramPacket p = new java.net.DatagramPacket(buf, buf.length);
                try {
                    sock.receive(p);
                } catch (java.net.SocketTimeoutException e) {
                    continue;
                }
                String txt = new String(p.getData(), 0, p.getLength(), java.nio.charset.StandardCharsets.UTF_8);
                String loc = dlnaHeader(txt, "location");
                String st = dlnaHeader(txt, "st");
                if (loc == null || !seen.add(loc)) continue;
                if (st != null && !st.contains("MediaRenderer") && !st.contains("rootdevice")) continue;
                DlnaDevice d = fetchDlnaDevice(loc);
                if (d != null) out.add(d);
            }
        } catch (Exception ignored) {
        } finally {
            if (sock != null) try { sock.close(); } catch (Exception ignored) {}
        }
        return out;
    }

    private void dlnaSoap(String url, String action, String bodyXml) throws Exception {
        String env = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
            + "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" "
            + "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>"
            + bodyXml + "</s:Body></s:Envelope>";
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        c.setRequestMethod("POST");
        c.setConnectTimeout(5000);
        c.setReadTimeout(5000);
        c.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
        c.setRequestProperty("SOAPACTION", "\"" + action + "\"");
        c.setDoOutput(true);
        try (java.io.OutputStream os = c.getOutputStream()) {
            os.write(env.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        int code = c.getResponseCode();
        c.disconnect();
        if (code >= 400) throw new Exception("HTTP " + code);
    }

    // Reproducción remota bloqueada: un stream tunnel-bound lo descarga el
    // dispositivo remoto con SU stack por la IP física — la firma WARP no
    // casa (403) y el fetch sale fuera del túnel. boundToWarp==null (sello
    // ambiguo: promociones de embed que no estampan ruta) solo se tolera
    // cuando el plano proxy está desarmado; con fail-closed activo la URL
    // pudo ser capturada a través del túnel y hay que asumir lo peor.
    private boolean isRemotePlaybackBlocked() {
        return Boolean.TRUE.equals(boundToWarp)
            || (boundToWarp == null && com.octostream.cloudproxy.CloudProxyPlugin.isFailClosed());
    }

    private void dlnaSend(String controlUrl, String mediaUrl, String title) {
        new Thread(() -> {
            try {
                String meta = "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" "
                    + "xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\">"
                    + "<item id=\"0\" parentID=\"-1\" restricted=\"1\"><dc:title>" + dlnaEsc(title) + "</dc:title>"
                    + "<upnp:class>object.item.videoItem</upnp:class>"
                    + "<res protocolInfo=\"http-get:*:video/*:*\">" + dlnaEsc(mediaUrl) + "</res></item></DIDL-Lite>";
                dlnaSoap(controlUrl, "urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI",
                    "<u:SetAVTransportURI xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">"
                    + "<InstanceID>0</InstanceID><CurrentURI>" + dlnaEsc(mediaUrl) + "</CurrentURI>"
                    + "<CurrentURIMetaData>" + dlnaEsc(meta) + "</CurrentURIMetaData></u:SetAVTransportURI>");
                dlnaSoap(controlUrl, "urn:schemas-upnp-org:service:AVTransport:1#Play",
                    "<u:Play xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">"
                    + "<InstanceID>0</InstanceID><Speed>1</Speed></u:Play>");
                mainHandler.post(() -> notifyState("cast_started", "Enviado a TV por DLNA"));
            } catch (Exception e) {
                Log.w(TAG, "dlnaSend failed: " + e.getMessage());
                mainHandler.post(() -> notifyState("cast_error", "La TV no aceptó el envío DLNA"));
            }
        }).start();
    }

    private void showDlnaScan() {
        // Mismo fail-closed que loadMediaOnCast: la TV descarga el URL con
        // su stack por la IP física — un stream tunnel-bound daría 403 y el
        // fetiche saldría fuera del túnel.
        if (isRemotePlaybackBlocked()) {
            notifyState("cast_error", "Este canal va ligado a WARP — no se puede enviar a la TV");
            return;
        }
        showInPlayerMenu("Enviar a TV (DLNA)", new String[]{"Buscando TVs en la red…"}, -1, i -> {});
        new Thread(() -> {
            final java.util.List<DlnaDevice> devs = scanDlnaRenderers();
            mainHandler.post(() -> {
                if (devs.isEmpty()) {
                    showInPlayerMenu("Enviar a TV (DLNA)",
                        new String[]{"Ninguna TV DLNA encontrada", "Reintentar búsqueda"}, -1,
                        i -> { if (i == 1) showDlnaScan(); });
                    return;
                }
                String[] labels = new String[devs.size()];
                for (int i = 0; i < devs.size(); i++) labels[i] = devs.get(i).name;
                showInPlayerMenu("Enviar a TV (DLNA)", labels, -1, i -> {
                    DlnaDevice d = devs.get(i);
                    String title = playerTitleView != null ? playerTitleView.getText().toString() : "OctoStream";
                    // Con relay loopback la TV no alcanza el 127.0.0.1 del
                    // teléfono — preferir la URL pública capturada (castUrl).
                    String dlnaUrl = castUrl != null ? castUrl : currentUrl;
                    if (dlnaUrl != null && dlnaUrl.contains("127.0.0.1")) {
                        notifyState("cast_error", "Este stream solo existe en local — no se puede enviar a la TV");
                        return;
                    }
                    dlnaSend(d.controlUrl, dlnaUrl, title);
                });
            });
        }).start();
    }

    // Escaneo del /24 local buscando otros OctoStream (SyncServer /ping).
    private void showOctoStreamScan() {
        showInPlayerMenu("Enviar a OctoStream", new String[]{"Buscando en la red local…"}, -1, i -> {});
        new Thread(() -> {
            final java.util.List<String> found = scanOctoDevices();
            mainHandler.post(() -> {
                if (found.isEmpty()) {
                    showInPlayerMenu("Enviar a OctoStream",
                        new String[]{"Ningún OctoStream encontrado", "Reintentar búsqueda"}, -1,
                        i -> { if (i == 1) showOctoStreamScan(); });
                } else {
                    String[] labels = new String[found.size()];
                    for (int i = 0; i < found.size(); i++) {
                        String[] parts = found.get(i).split("\\|", 2);
                        labels[i] = parts[0] + "  ·  " + parts[1];
                    }
                    showInPlayerMenu("Enviar a OctoStream", labels, -1, i -> {
                        String ip = found.get(i).split("\\|", 2)[1];
                        sendPlayToOcto(ip);
                    });
                }
            });
        }).start();
    }

    // Devuelve entradas "modelo|ip" de cada OctoStream que responde /ping.
    private java.util.List<String> scanOctoDevices() {
        java.util.List<String> found = java.util.Collections.synchronizedList(new ArrayList<>());
        try {
            String localIp = localIpv4();
            if (localIp == null) {
                Log.w(TAG, "scanOctoDevices: no local IPv4 found");
                return found;
            }
            final String prefix = localIp.substring(0, localIp.lastIndexOf('.'));
            Log.d(TAG, "scanOctoDevices: localIp=" + localIp + " scanning " + prefix + ".1-254");
            java.util.concurrent.ExecutorService pool =
                    java.util.concurrent.Executors.newFixedThreadPool(48);
            java.util.List<java.util.concurrent.Future<?>> tasks = new ArrayList<>();
            final java.util.concurrent.atomic.AtomicInteger errCount = new java.util.concurrent.atomic.AtomicInteger();
            final java.util.concurrent.atomic.AtomicReference<String> firstErr = new java.util.concurrent.atomic.AtomicReference<>();
            for (int i = 1; i <= 254; i++) {
                final String host = prefix + "." + i;
                if (host.equals(localIp)) continue;
                tasks.add(pool.submit(() -> {
                    java.net.HttpURLConnection c = null;
                    try {
                        // NO_PROXY: el cloud-proxy (WARP) fija http.proxyHost a nivel JVM;
                        // las peticiones LAN deben ir directas o darían timeout.
                        c = (java.net.HttpURLConnection) new java.net.URL("http://" + host + ":8765/ping")
                                .openConnection(java.net.Proxy.NO_PROXY);
                        c.setConnectTimeout(900);
                        c.setReadTimeout(900);
                        if (c.getResponseCode() == 200) {
                            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                            java.io.InputStream in = c.getInputStream();
                            byte[] buf = new byte[512];
                            int n;
                            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                            String model = new JSONObject(bos.toString("UTF-8")).optString("model", "OctoStream");
                            found.add(model + "|" + host);
                        }
                    } catch (Exception e) {
                        errCount.incrementAndGet();
                        firstErr.compareAndSet(null, e.getClass().getSimpleName() + ": " + e.getMessage());
                    } finally {
                        if (c != null) c.disconnect();
                    }
                }));
            }
            for (java.util.concurrent.Future<?> t : tasks) {
                try { t.get(12, TimeUnit.SECONDS); } catch (Exception ignored) {}
            }
            pool.shutdownNow();
            Log.d(TAG, "scanOctoDevices: found=" + found.size() + " errors=" + errCount.get()
                    + (firstErr.get() != null ? " first=" + firstErr.get() : ""));
        } catch (Exception e) {
            Log.e(TAG, "scanOctoDevices error: " + e.getMessage());
        }
        return found;
    }

    // POST /play {url,title,type,mode} → el otro dispositivo abre el reproductor.
    private void sendPlayToOcto(String ip) {
        // El otro dispositivo descarga la URL con su propio stack/IP —
        // mismo fail-closed que DLNA/Cast.
        if (isRemotePlaybackBlocked()) {
            notifyState("cast_error", "Este canal va ligado a WARP — no se puede enviar");
            return;
        }
        final String url = currentUrl != null ? currentUrl : "";
        final String title = playerTitleView != null ? playerTitleView.getText().toString() : "OctoStream";
        final String mode = playerMode != null ? playerMode : "live";
        new Thread(() -> {
            boolean ok = false;
            boolean needsPair = false;
            java.net.HttpURLConnection c = null;
            try {
                c = (java.net.HttpURLConnection) new java.net.URL("http://" + ip + ":8765/play")
                        .openConnection(java.net.Proxy.NO_PROXY);
                c.setConnectTimeout(4000);
                c.setReadTimeout(4000);
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setDoOutput(true);
                JSONObject body = new JSONObject();
                body.put("url", url);
                body.put("title", title);
                body.put("type", url.contains(".mp4") ? "mp4" : "hls");
                body.put("mode", mode);
                c.getOutputStream().write(body.toString().getBytes("UTF-8"));
                int code = c.getResponseCode();
                ok = code == 200;
                needsPair = code == 403;
            } catch (Exception e) {
                Log.e(TAG, "sendPlayToOcto error: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
            final boolean sent = ok;
            final boolean pair = needsPair;
            mainHandler.post(() -> Toast.makeText(getContext(),
                sent ? "Enviado a OctoStream (" + ip + ")"
                     : pair ? "Acepta la solicitud en " + ip + " y reintenta"
                            : "No se pudo enviar a " + ip,
                Toast.LENGTH_SHORT).show());
        }).start();
    }

    // Devuelve la IPv4 de la LAN (Wi-Fi/Ethernet). Ignora interfaces de
    // VPN/túnel (tun*, wg*, ppp*) que reportarían la subred equivocada.
    private String localIpv4() {
        String fallback = null;
        try {
            java.util.Enumeration<java.net.NetworkInterface> nis = java.net.NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                java.net.NetworkInterface ni = nis.nextElement();
                try {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                } catch (Exception ignored) { continue; }
                String name = ni.getName() != null ? ni.getName().toLowerCase() : "";
                boolean isTunnel = name.startsWith("tun") || name.startsWith("wg")
                        || name.startsWith("ppp") || name.startsWith("tap") || name.startsWith("rmnet");
                java.util.Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof java.net.Inet4Address && !a.isLoopbackAddress()) {
                        String ip = a.getHostAddress();
                        if (!isTunnel) return ip;
                        if (fallback == null) fallback = ip;
                    }
                }
            }
        } catch (Exception ignored) {}
        return fallback;
    }

    private void copyStreamUrlToClipboard() {
        try {
            android.content.Context ctx = getContext();
            if (ctx == null) return;
            android.content.ClipboardManager clipboard =
                    (android.content.ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            android.content.ClipData clip = android.content.ClipData.newPlainText("Stream URL", currentUrl != null ? currentUrl : "");
            clipboard.setPrimaryClip(clip);
            Toast.makeText(ctx, "URL copiada al portapapeles", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.e(TAG, "Cast: copy URL error: " + e.getMessage());
        }
    }

    private void openCastReceiverInBrowser() {
        // La URL firmada por el túnel se abre en un navegador externo que
        // la descarga con la IP física (403 + fuga + URL con tokens al
        // historial del navegador).
        if (isRemotePlaybackBlocked()) {
            notifyState("cast_error", "Este canal va ligado a WARP — no se puede abrir en el navegador");
            return;
        }
        try {
            android.content.Context ctx = getContext();
            if (ctx == null) return;
            String ip = localIpv4();
            String baseHost = ip != null ? "http://" + ip + ":5173" : "http://localhost:5173";
            String title = playerTitleView != null ? playerTitleView.getText().toString() : "OctoStream";
            String receiverUrl = baseHost + "/#/cast?url=" + java.net.URLEncoder.encode(currentUrl != null ? currentUrl : "", "UTF-8")
                    + "&title=" + java.net.URLEncoder.encode(title, "UTF-8");
            Intent browserIntent = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(receiverUrl));
            browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(browserIntent);
            Toast.makeText(ctx, "Abriendo en navegador...", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.e(TAG, "Cast: open browser error: " + e.getMessage());
            Toast.makeText(getContext(), "No se pudo abrir el navegador", Toast.LENGTH_SHORT).show();
        }
    }

    // Abre el selector de dispositivos Cast del sistema.
    // MediaRouteButton necesita estar añadido a una vista visible para que
    // performClick() abra el diálogo. Lo añadimos temporalmente al
    // controlsOverlay, hacemos click, y lo eliminamos después.
    private void openCastDevicePicker() {
        try {
            android.content.Context ctx = getContext();
            if (ctx == null) return;
            if (controlsOverlay == null) {
                Log.e(TAG, "openCastDevicePicker: controlsOverlay is null");
                return;
            }
            // Crear un MediaRouteButton y configurarlo con CastButtonFactory
            androidx.mediarouter.app.MediaRouteButton routeButton =
                    new androidx.mediarouter.app.MediaRouteButton(ctx);
            routeButton.setVisibility(View.VISIBLE);
            routeButton.setAlpha(0f); // invisible pero presente en el layout
            CastButtonFactory.setUpMediaRouteButton(ctx, routeButton);
            // Añadir temporalmente al controlsOverlay
            controlsOverlay.addView(routeButton);
            // performClick() abre el diálogo del sistema para seleccionar dispositivo
            routeButton.performClick();
            // Eliminar el botón después de un breve delay (el diálogo se abre asíncrono)
            mainHandler.postDelayed(() -> {
                try {
                    if (routeButton.getParent() == controlsOverlay) {
                        controlsOverlay.removeView(routeButton);
                    }
                } catch (Exception ignored) {}
            }, 1000);
        } catch (Exception e) {
            Log.e(TAG, "openCastDevicePicker error: " + e.getMessage());
        }
    }

    // Carga la URL actual en la sesión Cast conectada.
    private void loadMediaOnCast(CastSession session) {
        if (session == null || currentUrl == null || currentUrl.isEmpty()) {
            Log.w(TAG, "loadMediaOnCast: session or url empty");
            return;
        }
        // Stream ligado a la IP de salida del túnel (firmado por WARP): el
        // Chromecast lo descargaría con SU stack por la IP física — la firma
        // no casa (403) y además el fetiche sale fuera del túnel. Fail-closed.
        if (isRemotePlaybackBlocked()) {
            Log.w(TAG, "loadMediaOnCast blocked: stream tunnel-bound");
            notifyState("cast_error", "Este canal va ligado a WARP — no se puede enviar al Chromecast");
            return;
        }
        try {
            RemoteMediaClient client = session.getRemoteMediaClient();
            if (client == null) {
                Log.w(TAG, "loadMediaOnCast: RemoteMediaClient null");
                return;
            }
            // Con relay loopback, castear la URL pública (el Chromecast no
            // puede alcanzar el 127.0.0.1 del teléfono).
            String mediaUrl = castUrl != null ? castUrl : currentUrl;
            // Content-type desde el tipo real del stream — un ".mp4" en la
            // query o un .mkv mal clasificado rompía el receiver por
            // substring.
            String contentType = "application/vnd.apple.mpegurl"; // HLS por defecto
            if ("mp4".equals(currentStreamType) || "progressive".equals(currentStreamType)) contentType = "video/mp4";
            else if ("dash".equals(currentStreamType)) contentType = "application/dash+xml";

            MediaMetadata metadata = new MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE);
            String title = playerTitleView != null ? playerTitleView.getText().toString() : "OctoStream";
            metadata.putString(MediaMetadata.KEY_TITLE, title);

            com.google.android.gms.cast.MediaInfo mediaInfo =
                    new com.google.android.gms.cast.MediaInfo.Builder(mediaUrl)
                            .setContentType(contentType)
                            // Live channels van con STREAM_TYPE_LIVE — BUFFERED
                            // les anunciaba una ventana VOD que no tienen.
                            .setStreamType("live".equals(playerMode)
                                    ? com.google.android.gms.cast.MediaInfo.STREAM_TYPE_LIVE
                                    : com.google.android.gms.cast.MediaInfo.STREAM_TYPE_BUFFERED)
                            .setMetadata(metadata)
                            .build();

            // Castear a mitad de película no reinicia desde 0.
            long posMs = "live".equals(playerMode) || player == null
                    ? 0 : Math.max(0, player.getCurrentPosition());
            client.load(new com.google.android.gms.cast.MediaLoadRequestData.Builder()
                    .setMediaInfo(mediaInfo)
                    .setCurrentTime(posMs)
                    .build());
            Log.i(TAG, "loadMediaOnCast: loaded host=" + hostOf(mediaUrl));
        } catch (Exception e) {
            Log.e(TAG, "loadMediaOnCast error: " + e.getMessage());
        }
    }

    private void showAspectRatioMenu() {
        showInPlayerMenu("Relación de aspecto", ASPECT_LABELS, aspectModeIdx, (selected) -> {
            aspectModeIdx = selected;
            if (playerView != null) playerView.setResizeMode(ASPECT_MODES[selected]);
            if (aspectLabel != null) aspectLabel.setText(ASPECT_SHORT[selected]);
            try {
                getContext().getSharedPreferences("octo_player", Context.MODE_PRIVATE)
                        .edit().putInt("aspect_mode", selected).apply();
            } catch (Exception ignored) {}
        });
    }

    private void showPlaybackSpeedMenu() {
        String[] labels = {"0.5x", "0.75x", "Normal (1x)", "1.25x", "1.5x", "2x"};
        float[] speeds = {0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f};
        int selectedNow = 2;
        for (int i = 0; i < speeds.length; i++) {
            if (Math.abs(speeds[i] - currentSpeed) < 0.01f) { selectedNow = i; break; }
        }
        showInPlayerMenu("Velocidad de reproducción", labels, selectedNow, (selected) -> {
            currentSpeed = speeds[selected];
            if (player != null) player.setPlaybackParameters(new PlaybackParameters(currentSpeed));
            if (speedLabel != null) speedLabel.setText(formatSpeed(currentSpeed));
        });
    }

    private int dp(int value) {
        return Math.round(value * getContext().getResources().getDisplayMetrics().density);
    }

    private void adjustVolume(int direction) {
        AudioManager audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null) {
            audioManager.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI);
        }
        showControls();
    }

    private void configureLoudnessEnhancer(int audioSessionId) {
        releaseLoudnessEnhancer();
        if (audioSessionId == C.AUDIO_SESSION_ID_UNSET) return;
        try {
            loudnessEnhancer = new LoudnessEnhancer(audioSessionId);
            applyVolumeBoost();
        } catch (Exception e) {
            Log.w(TAG, "Volume amplifier unavailable", e);
        }
    }

    private void applyScreenBrightness() {
        try {
            android.app.Activity activity = getActivity();
            if (activity == null) return;
            android.view.WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
            lp.screenBrightness = Math.max(0.01f, brightnessPercent / 100f);
            activity.getWindow().setAttributes(lp);
        } catch (Exception ignored) {}
    }

    private void applyVolumeBoost() {
        // 100% -> 0 mB (sin amplificación); 300% -> 2000 mB (20 dB, máximo razonable).
        int gainMilliBel = Math.max(0, boostPercent - 100) * 10;
        Log.i(TAG, "applyVolumeBoost: boostPercent=" + boostPercent + " gainmB=" + gainMilliBel
                + " enhancer=" + (loudnessEnhancer != null ? "yes" : "null"));
        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.setTargetGain(gainMilliBel);
                loudnessEnhancer.setEnabled(boostPercent > 100);
            } catch (Exception e) {
                Log.w(TAG, "Could not change volume boost", e);
            }
        } else {
            // Intentar configurar el LoudnessEnhancer con el audio session actual
            // del player, por si onAudioSessionIdChanged no se disparó todavía.
            if (player != null) {
                int sessionId = player.getAudioSessionId();
                Log.i(TAG, "applyVolumeBoost: no enhancer, trying sessionId=" + sessionId);
                if (sessionId != C.AUDIO_SESSION_ID_UNSET) {
                    configureLoudnessEnhancer(sessionId);
                }
            }
        }
        if (boostButton != null) {
            boostButton.setContentDescription("Amplificador " + boostPercent + "%");
            boostButton.setAlpha(boostPercent > 100 ? 1f : 0.7f);
        }
    }

    private void releaseLoudnessEnhancer() {
        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.setEnabled(false);
                loudnessEnhancer.release();
            } catch (Exception ignored) {
            }
            loudnessEnhancer = null;
        }
    }

    private Map<String, String> parseHeaders(JSONObject headersJson) {
        Map<String, String> headers = new HashMap<>();
        if (headersJson != null) {
            Iterator<String> keys = headersJson.keys();
            while (keys.hasNext()) {
                try {
                    String key = keys.next();
                    String value = headersJson.getString(key);
                    if (value != null && !value.isEmpty()) {
                        headers.put(key, value);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Failed to parse header", e);
                }
            }
        }
        return headers;
    }

    @PluginMethod
    public void pause(PluginCall call) {
        mainHandler.post(() -> {
            if (player != null) player.setPlayWhenReady(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void resume(PluginCall call) {
        mainHandler.post(() -> {
            if (player != null) player.setPlayWhenReady(true);
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        // Cancel an outstanding debrid Range probe even if playback has not
        // created a player yet (closePlayer runs with suppressed events here).
        playRequestId.incrementAndGet();
        mainHandler.post(() -> {
            // stop() se usa para limpiar el player desde React (cleanup,
            // fallback HLS o cambio de stream), no para una pulsación explícita
            // de Back/X. No emitir "closed" aquí: React lo interpretaría como
            // un cierre del usuario, navegaría atrás y podría volver a montar
            // LiveTV con el mismo canal.
            suppressClosedEvent = true;
            try {
                closePlayer();
            } finally {
                suppressClosedEvent = false;
            }
            call.resolve();
        });
    }

    // Miracast desde la UI web: busca una pantalla WiFi Display por MediaRouter
    // y conecta directo si aparece; si el dispositivo no tiene emisor Miracast
    // o no se ve ninguna pantalla, se abren los ajustes de proyección.
    @PluginMethod
    @SuppressWarnings("deprecation")
    public void openMiracast(PluginCall call) {
        if (!hasWfdScanPermission()) {
            // El escaneo P2P necesita permiso de runtime; se pide solo aquí.
            requestPermissionForAlias(
                    android.os.Build.VERSION.SDK_INT >= 33 ? "wfdScan33" : "wfdScanLegacy",
                    call, "miracastPermsResult");
            return;
        }
        openMiracastNow(call);
    }

    @PermissionCallback
    private void miracastPermsResult(PluginCall call) {
        // Concedido o no, se continúa: MediaRouter y los ajustes no lo exigen.
        openMiracastNow(call);
    }

    @SuppressWarnings("deprecation")
    private void openMiracastNow(PluginCall call) {
        Context ctx = getContext();
        final android.media.MediaRouter router = ctx != null
                && ctx.getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_WIFI_DIRECT)
                ? (android.media.MediaRouter) ctx.getSystemService(Context.MEDIA_ROUTER_SERVICE)
                : null;
        if (router != null) {
            android.media.MediaRouter.RouteInfo known = findMiracastRoute(router);
            if (known != null) {
                router.selectRoute(ROUTE_TYPE_REMOTE_DISPLAY, known);
                call.resolve(new com.getcapacitor.JSObject().put("connected", true).put("device", known.getName().toString()));
                return;
            }
            // Escaneo combinado: MediaRouter (rutas que el sistema ya conoce)
            // durante ~8s, y en paralelo un discoverPeers P2P real que sí
            // encuentra sinks Miracast aunque Android no los exponga como ruta.
            final android.media.MediaRouter.Callback scanCb = new android.media.MediaRouter.Callback() {
                @Override public void onRouteSelected(android.media.MediaRouter mr, int t, android.media.MediaRouter.RouteInfo i) {}
                @Override public void onRouteUnselected(android.media.MediaRouter mr, int t, android.media.MediaRouter.RouteInfo i) {}
                @Override public void onRouteAdded(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i) {}
                @Override public void onRouteRemoved(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i) {}
                @Override public void onRouteChanged(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i) {}
                @Override public void onRouteGrouped(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i, android.media.MediaRouter.RouteGroup g, int idx) {}
                @Override public void onRouteUngrouped(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i, android.media.MediaRouter.RouteGroup g) {}
                @Override public void onRouteVolumeChanged(android.media.MediaRouter mr, android.media.MediaRouter.RouteInfo i) {}
            };
            router.addCallback(ROUTE_TYPE_REMOTE_DISPLAY, scanCb,
                    CALLBACK_FLAG_REQUEST_DISCOVERY | android.media.MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN);
            scanWifiDirectPeers(peers -> mainHandler.post(() -> {
                // El sistema puede tardar 1-2s en publicar el peer P2P como
                // ruta MediaRouter tras descubrirlo: una re-comprobación
                // diferida permite que selectRoute conecte sin abrir ajustes.
                Runnable decide = () -> {
                    try { router.removeCallback(scanCb); } catch (Exception ignored) {}
                    android.media.MediaRouter.RouteInfo f = findMiracastRoute(router);
                    if (f != null) {
                        router.selectRoute(ROUTE_TYPE_REMOTE_DISPLAY, f);
                        call.resolve(new com.getcapacitor.JSObject().put("connected", true).put("device", f.getName().toString()));
                    } else {
                        openMiracastSettings();
                        com.getcapacitor.JSObject res = new com.getcapacitor.JSObject().put("connected", false);
                        if (!peers.isEmpty()) res.put("peers", new com.getcapacitor.JSArray(peers));
                        call.resolve(res);
                    }
                };
                if (!peers.isEmpty() && findMiracastRoute(router) == null) {
                    mainHandler.postDelayed(decide, 2500);
                } else {
                    decide.run();
                }
            }));
            return;
        }
        String[] actions = {
            "android.settings.WIRELESS_DISPLAY_SETTINGS",
            "android.settings.CAST_SETTINGS",
            android.provider.Settings.ACTION_DISPLAY_SETTINGS,
            android.provider.Settings.ACTION_SETTINGS,
        };
        for (String a : actions) {
            try {
                android.content.Intent i = new android.content.Intent(a);
                i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve(new com.getcapacitor.JSObject().put("connected", false));
                return;
            } catch (Exception ignored) {}
        }
        call.reject("No se pudo abrir la pantalla de proyección inalámbrica");
    }

    // Envía la URL a la primera TV DLNA (MediaRenderer) encontrada en la red.
    @PluginMethod
    public void openDlna(PluginCall call) {
        String mediaUrl = call.getString("url", "");
        String title = call.getString("title", "OctoStream");
        if (mediaUrl == null || mediaUrl.isEmpty()) {
            call.reject("Falta la URL del stream");
            return;
        }
        Uri parsedDlna = Uri.parse(mediaUrl);
        String dlnaScheme = parsedDlna.getScheme();
        if (dlnaScheme == null || !(dlnaScheme.equalsIgnoreCase("http") || dlnaScheme.equalsIgnoreCase("https"))) {
            call.reject("invalid url scheme: only http/https are allowed");
            return;
        }
        // Mismo fail-closed que showDlnaScan/sendPlayToOcto: la TV baja la
        // URL con su stack — un stream tunnel-bound saldría con su IP.
        if (isRemotePlaybackBlocked()) {
            call.resolve(new com.getcapacitor.JSObject().put("sent", false).put("reason", "warp_bound"));
            return;
        }
        final String url = mediaUrl;
        final String t = title;
        new Thread(() -> {
            java.util.List<DlnaDevice> devs = scanDlnaRenderers();
            if (devs.isEmpty()) {
                call.resolve(new com.getcapacitor.JSObject().put("sent", false).put("reason", "no_devices"));
                return;
            }
            DlnaDevice d = devs.get(0);
            dlnaSend(d.controlUrl, url, t);
            call.resolve(new com.getcapacitor.JSObject().put("sent", true).put("device", d.name));
        }).start();
    }

    @PluginMethod
    public void setNextEpisode(PluginCall call) {
        String title = call.getString("title", "");
        String seriesName = call.getString("seriesName", "");
        int season = call.getInt("season", 0);
        int episode = call.getInt("episode", 0);
        String posterUrl = call.getString("poster", "");
        boolean autoPlay = call.getBoolean("autoPlay", true);
        mainHandler.post(() -> {
            nextEpTitle = title;
            nextEpSeriesName = seriesName;
            nextEpSeason = season;
            nextEpEpisode = episode;
            nextEpPosterUrl = posterUrl;
            nextEpAutoPlay = autoPlay;
            // Do NOT reset nextEpShown here — it's reset when a new stream
            // starts (openPlayer/closePlayer). Resetting it here while the
            // previous episode is still playing near its end causes the
            // position checker to immediately show a popup for the NEW next
            // episode, resulting in two popups for different episodes.
            dismissNextEpPopup();
            Log.i(TAG, "setNextEpisode: " + seriesName + " S" + season + "E" + episode + " title=" + title);
            call.resolve();
        });
    }

    private void showNextEpPopup(int countdownSec) {
        if (nextEpPopupView != null || dialog == null) return;
        Context context = getContext();
        ViewGroup root = (ViewGroup) dialog.getWindow().getDecorView();
        if (root == null) return;

        // ===== Main card container (bottom-right, Netflix-style) =====
        FrameLayout card = new FrameLayout(context);
        FrameLayout.LayoutParams cardParams = new FrameLayout.LayoutParams(
                dp(360), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.END);
        cardParams.setMargins(dp(20), dp(20), dp(20), dp(80));
        card.setLayoutParams(cardParams);
        card.setElevation(dp(12));
        card.setFocusable(false);
        card.setClipToOutline(true);
        android.graphics.drawable.GradientDrawable cardBg = new android.graphics.drawable.GradientDrawable();
        cardBg.setCornerRadius(dp(12));
        cardBg.setColor(0xF2121418);
        card.setBackground(cardBg);

        LinearLayout content = new LinearLayout(context);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, 0, 0, dp(16));
        content.setFocusable(false);
        card.addView(content);

        // ===== Thumbnail (16:9, full width) =====
        FrameLayout thumbContainer = new FrameLayout(context);
        thumbContainer.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(180)));
        thumbContainer.setFocusable(false);
        thumbContainer.setClipToOutline(true);
        android.graphics.drawable.GradientDrawable thumbBg = new android.graphics.drawable.GradientDrawable();
        thumbBg.setCornerRadius(dp(12));
        thumbBg.setColor(0xFF1A1A2E);
        thumbContainer.setBackground(thumbBg);

        // Placeholder while loading
        LinearLayout placeholder = new LinearLayout(context);
        placeholder.setOrientation(LinearLayout.VERTICAL);
        placeholder.setGravity(Gravity.CENTER);
        placeholder.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        placeholder.setFocusable(false);
        TextView phText = new TextView(context);
        phText.setText("E" + nextEpEpisode);
        phText.setTextColor(0xFFBB86FC);
        phText.setTextSize(28);
        phText.setTypeface(null, android.graphics.Typeface.BOLD);
        placeholder.addView(phText);
        thumbContainer.addView(placeholder);

        content.addView(thumbContainer);

        // ===== Info section =====
        LinearLayout infoSection = new LinearLayout(context);
        infoSection.setOrientation(LinearLayout.VERTICAL);
        infoSection.setPadding(dp(20), dp(16), dp(20), 0);
        infoSection.setFocusable(false);

        // "Siguiente episodio" label
        TextView nextLabel = new TextView(context);
        nextLabel.setText("SIGUIENTE EPISODIO");
        nextLabel.setTextColor(0xFFBB86FC);
        nextLabel.setTextSize(10);
        nextLabel.setTypeface(null, android.graphics.Typeface.BOLD);
        nextLabel.setPadding(0, 0, 0, dp(6));
        infoSection.addView(nextLabel);

        // Episode title
        TextView epTitle = new TextView(context);
        epTitle.setText(nextEpTitle != null ? nextEpTitle : "");
        epTitle.setTextColor(Color.WHITE);
        epTitle.setTextSize(16);
        epTitle.setTypeface(null, android.graphics.Typeface.BOLD);
        epTitle.setMaxLines(2);
        epTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        epTitle.setPadding(0, 0, 0, dp(4));
        infoSection.addView(epTitle);

        // Series · Season · Episode
        TextView epInfo = new TextView(context);
        epInfo.setText(nextEpSeriesName + "  ·  T" + nextEpSeason + " E" + nextEpEpisode);
        epInfo.setTextColor(0xFF888888);
        epInfo.setTextSize(12);
        epInfo.setMaxLines(1);
        epInfo.setEllipsize(android.text.TextUtils.TruncateAt.END);
        infoSection.addView(epInfo);

        content.addView(infoSection);

        // ===== Buttons row =====
        LinearLayout bottomRow = new LinearLayout(context);
        bottomRow.setOrientation(LinearLayout.HORIZONTAL);
        bottomRow.setGravity(Gravity.CENTER_VERTICAL);
        bottomRow.setPadding(dp(20), dp(16), dp(20), 0);
        bottomRow.setFocusable(false);

        // "Siguiente" button
        Button playBtn = new Button(context);
        playBtn.setText("▶  Siguiente");
        playBtn.setTextColor(Color.WHITE);
        playBtn.setTextSize(13);
        playBtn.setTypeface(null, android.graphics.Typeface.BOLD);
        android.graphics.drawable.GradientDrawable playBg = new android.graphics.drawable.GradientDrawable();
        playBg.setCornerRadius(dp(8));
        playBg.setColor(0xFFBB86FC);
        playBtn.setBackground(playBg);
        playBtn.setPadding(dp(20), dp(10), dp(20), dp(10));
        playBtn.setFocusable(true);
        playBtn.setFocusableInTouchMode(true);
        playBtn.setOnClickListener(v -> {
            dismissNextEpPopup();
            notifyNextEpisodePlay();
        });
        applyFocusScale(playBtn);
        bottomRow.addView(playBtn);

        // "Cerrar" button
        Button closeBtn = new Button(context);
        closeBtn.setText("✕  Cerrar");
        closeBtn.setTextColor(0xFFCCCCCC);
        closeBtn.setTextSize(13);
        android.graphics.drawable.GradientDrawable closeBg = new android.graphics.drawable.GradientDrawable();
        closeBg.setCornerRadius(dp(8));
        closeBg.setColor(0xFF2A2A3E);
        closeBtn.setBackground(closeBg);
        closeBtn.setPadding(dp(20), dp(10), dp(20), dp(10));
        closeBtn.setFocusable(true);
        closeBtn.setFocusableInTouchMode(true);
        closeBtn.setOnClickListener(v -> {
            dismissNextEpPopup();
            if (nextEpCountdownRunnable != null) {
                mainHandler.removeCallbacks(nextEpCountdownRunnable);
                nextEpCountdownRunnable = null;
            }
        });
        applyFocusScale(closeBtn);
        LinearLayout.LayoutParams closeBtnParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        closeBtnParams.setMarginStart(dp(10));
        bottomRow.addView(closeBtn, closeBtnParams);

        // Countdown text
        final TextView countdownText = new TextView(context);
        countdownText.setTextColor(0xFFAAAAAA);
        countdownText.setTextSize(12);
        countdownText.setId(android.R.id.text1);
        countdownText.setGravity(Gravity.END);
        bottomRow.addView(countdownText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        content.addView(bottomRow);

        root.addView(card);
        nextEpPopupView = card;
        playBtn.requestFocus();

        // ===== Load thumbnail asynchronously =====
        final FrameLayout finalThumbContainer = thumbContainer;
        final LinearLayout finalPlaceholder = placeholder;
        if (nextEpPosterUrl != null && !nextEpPosterUrl.isEmpty()) {
            new Thread(() -> {
                try {
                    java.net.URL url = new java.net.URL(nextEpPosterUrl);
                    java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(4000);
                    conn.setReadTimeout(4000);
                    conn.connect();
                    if (conn.getResponseCode() == 200) {
                        java.io.InputStream is = conn.getInputStream();
                        android.graphics.Bitmap bmp = android.graphics.BitmapFactory.decodeStream(is);
                        is.close();
                        conn.disconnect();
                        if (bmp != null) {
                            mainHandler.post(() -> {
                                if (nextEpPopupView == null) return;
                                ImageView posterView = new ImageView(context);
                                posterView.setImageBitmap(bmp);
                                posterView.setScaleType(ImageView.ScaleType.CENTER_CROP);
                                posterView.setLayoutParams(new FrameLayout.LayoutParams(
                                        ViewGroup.LayoutParams.MATCH_PARENT,
                                        ViewGroup.LayoutParams.MATCH_PARENT));
                                posterView.setFocusable(false);
                                finalThumbContainer.removeView(finalPlaceholder);
                                finalThumbContainer.addView(posterView, 0);
                            });
                        }
                    } else {
                        conn.disconnect();
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Thumbnail load failed: " + e.getMessage());
                }
            }).start();
        }

        // Cuenta atrás = segundos reales hasta el final del episodio (60s
        // cuando salta el popup; cap 90 por si la duración reportada viene
        // inflada — un countdown enorme bloquearía la salida manual).
        nextEpCountdown = Math.min(90, Math.max(1, countdownSec));
        countdownText.setText("Comienza en " + nextEpCountdown + "s");
        nextEpCountdownRunnable = new Runnable() {
            @Override
            public void run() {
                nextEpCountdown--;
                if (nextEpCountdown <= 0) {
                    dismissNextEpPopup();
                    notifyNextEpisodePlay();
                    return;
                }
                countdownText.setText("Comienza en " + nextEpCountdown + "s");
                mainHandler.postDelayed(this, 1000);
            }
        };
        mainHandler.postDelayed(nextEpCountdownRunnable, 1000);
    }

    private void dismissNextEpPopup() {
        if (nextEpPopupView != null && nextEpPopupView.getParent() instanceof ViewGroup) {
            ((ViewGroup) nextEpPopupView.getParent()).removeView(nextEpPopupView);
        }
        nextEpPopupView = null;
        if (nextEpCountdownRunnable != null) {
            mainHandler.removeCallbacks(nextEpCountdownRunnable);
            nextEpCountdownRunnable = null;
        }
    }

    private void notifyNextEpisodePlay() {
        JSObject event = new JSObject();
        event.put("state", "nextEpisode");
        notifyListeners("playbackState", event);
    }

    // Loading overlay shown when an episode ends and the next is being resolved.
    // Full-screen black background with OctoStream logo + spinner + text.
    private View nextEpLoadingView = null;
    private View streamLoadingView = null;

    // Overlay de carga de marca OctoStream: fondo negro + logo + spinner +
    // texto. Compartido por la carga inicial del stream y el siguiente
    // episodio.
    private View buildLoadingOverlay(String text) {
        Context context = getContext();

        // Full-screen black background
        FrameLayout bg = new FrameLayout(context);
        bg.setBackgroundColor(Color.BLACK);
        bg.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        bg.setFocusable(false);
        bg.setClickable(true);

        // Centered content
        LinearLayout content = new LinearLayout(context);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        content.setFocusable(false);
        content.setPadding(dp(40), 0, dp(40), 0);
        FrameLayout.LayoutParams contentParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER);
        bg.addView(content, contentParams);

        // ===== OctoStream logo image (titulo-logo.png) =====
        ImageView logo = new ImageView(context);
        logo.setImageResource(context.getResources().getIdentifier("octo_logo", "drawable", context.getPackageName()));
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logo.setAdjustViewBounds(true);
        LinearLayout.LayoutParams logoParams = new LinearLayout.LayoutParams(
                dp(280), dp(40));
        logoParams.gravity = Gravity.CENTER;
        logoParams.bottomMargin = dp(32);
        content.addView(logo, logoParams);

        // Pulso suave sobre el logo (alpha 1 → 0.45 → 1 en bucle), como el
        // animate-warp-pulse del LogoLoader web.
        android.animation.ObjectAnimator pulse = android.animation.ObjectAnimator.ofFloat(logo, "alpha", 1f, 0.45f, 1f);
        pulse.setDuration(1400);
        pulse.setRepeatCount(android.animation.ValueAnimator.INFINITE);
        pulse.setInterpolator(new android.view.animation.AccelerateDecelerateInterpolator());
        pulse.start();

        // ===== Spinner with project color =====
        ProgressBar spinner = new ProgressBar(context, null, android.R.attr.progressBarStyleLarge);
        spinner.setIndeterminate(true);
        spinner.getIndeterminateDrawable().setColorFilter(
                0xFFa855f7, android.graphics.PorterDuff.Mode.SRC_IN);
        LinearLayout.LayoutParams spinnerParams = new LinearLayout.LayoutParams(dp(56), dp(56));
        spinnerParams.gravity = Gravity.CENTER;
        spinnerParams.bottomMargin = dp(20);
        content.addView(spinner, spinnerParams);

        // ===== Loading text =====
        TextView loadingText = new TextView(context);
        loadingText.setTag("octo_loading_text");
        loadingText.setText(text);
        loadingText.setTextColor(0xFFCCCCCC);
        loadingText.setTextSize(14);
        loadingText.setGravity(Gravity.CENTER);
        loadingText.setSingleLine(false);
        loadingText.setMaxLines(3);
        LinearLayout.LayoutParams textParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        textParams.gravity = Gravity.CENTER;
        content.addView(loadingText, textParams);

        return bg;
    }

    // Pantalla "Cargando enlace…" mientras el stream arranca: se muestra al
    // abrir el player y se quita con el primer STATE_READY (o al cerrar).
    private void showStreamLoading() {
        if (streamLoadingView != null || dialog == null) return;
        ViewGroup root = (ViewGroup) dialog.getWindow().getDecorView();
        if (root == null) return;
        View bg = buildLoadingOverlay(streamLoadingText);
        root.addView(bg);
        streamLoadingView = bg;
    }

    private void dismissStreamLoading() {
        if (streamLoadingView != null && streamLoadingView.getParent() instanceof ViewGroup) {
            ((ViewGroup) streamLoadingView.getParent()).removeView(streamLoadingView);
        }
        streamLoadingView = null;
    }

    // Actualiza el texto del overlay de carga (stream inicial o siguiente
    // episodio) sin recrearlo — lo usa JS para empujar el progreso del torrent.
    private void setOverlayLoadingText(View overlay, String text) {
        if (overlay == null || text == null) return;
        TextView tv = overlay.findViewWithTag("octo_loading_text");
        if (tv != null) tv.setText(text);
    }

    @PluginMethod
    public void setLoadingText(PluginCall call) {
        String text = call.getString("text");
        mainHandler.post(() -> {
            setOverlayLoadingText(streamLoadingView, text);
            setOverlayLoadingText(nextEpLoadingView, text);
            call.resolve();
        });
    }

    private void showNextEpLoading() {
        if (nextEpLoadingView != null || dialog == null) return;
        ViewGroup root = (ViewGroup) dialog.getWindow().getDecorView();
        if (root == null) return;
        View bg = buildLoadingOverlay("Cargando siguiente episodio...");
        root.addView(bg);
        nextEpLoadingView = bg;
        Log.i(TAG, "Showing next episode loading overlay");
    }

    private void dismissNextEpLoading() {
        if (nextEpLoadingView != null && nextEpLoadingView.getParent() instanceof ViewGroup) {
            ((ViewGroup) nextEpLoadingView.getParent()).removeView(nextEpLoadingView);
        }
        nextEpLoadingView = null;
    }

    @PluginMethod
    public void seekTo(PluginCall call) {
        Double position = call.getDouble("position", 0.0);
        // NaN*1000 → 0L (salto silencioso al inicio); Infinity → Long.MAX_VALUE.
        if (position == null || position.isNaN() || position.isInfinite() || position < 0) {
            call.reject("position inválida");
            return;
        }
        final double pos = position;
        mainHandler.post(() -> {
            if (player != null) {
                long targetMs = (long) (pos * 1000);
                long dur = player.getDuration();
                if (dur > 0 && targetMs > dur) {
                    if (player.isCurrentMediaItemLive()) {
                        // En live la "duración" es la ventana deslizante —
                        // pasarse del borde debe ir al live edge, no quedarse
                        // pegado al extremo de la ventana.
                        player.seekToDefaultPosition();
                    } else {
                        player.seekTo(dur);
                    }
                } else {
                    player.seekTo(targetMs);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setPlaybackRate(PluginCall call) {
        Double rate = call.getDouble("rate", 1.0);
        // PlaybackParameters lanza IllegalArgumentException con speed<=0/NaN
        // dentro del runnable → crash en el hilo UI y la promise JS colgada.
        if (rate == null || rate.isNaN() || rate.isInfinite() || rate <= 0 || rate > 8) {
            call.reject("rate inválido");
            return;
        }
        final float r = rate.floatValue();
        mainHandler.post(() -> {
            try {
                if (player != null) {
                    player.setPlaybackParameters(new PlaybackParameters(r));
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("rate no aplicado: " + e.getMessage());
            }
        });
    }

    private void closePlayer() {
        // Cancel any pending zap debounce so a stale channelZap event
        // doesn't fire after the player is gone.
        if (zapDebounceRunnable != null) {
            mainHandler.removeCallbacks(zapDebounceRunnable);
            zapDebounceRunnable = null;
        }
        pendingZapIndex = -1;
        // Cancel any pending buffering timeout
        cancelBufferingCheck();
        // Dismiss next episode popup if visible (but keep nextEpTitle so it
        // survives the closePlayer() call that openPlayer() makes when starting
        // a new episode — setNextEpisode is called BEFORE playStream, so
        // resetting nextEpTitle here would wipe it before the new player starts).
        dismissNextEpPopup();
        dismissNextEpLoading();
        dismissStreamLoading();
        nextEpShown = false;
        // Always destroy resolver WebView and its dialog before releasing playback.
        cleanupResolver();
        // Y el relay local (WebView oculto + servidor loopback) si estaba
        // sirviendo media de un embed con CDN bloqueado.
        stopEmbedRelay();
        // El tap de audio IA (segundo ExoPlayer headless) muere con el player.
        stopAiAudioTap();
        // El scan miracast (callback del router + receiver WiFi-P2P) también:
        // quedaba activo hasta su timeout propio con la app ya cerrada.
        stopMiracastScan();
        // Un scrub pendiente de commit que aterrizaba tras el cierre aplicaba
        // un seek fantasma en el player siguiente (mismo handler).
        scrubActive = false;
        mainHandler.removeCallbacks(commitScrubRunnable);
        if (menuHideRunnable != null) {
            mainHandler.removeCallbacks(menuHideRunnable);
        }
        pendingSeekMs = 0;
        if (embedDialog != null) {
            try { embedDialog.dismiss(); } catch (Exception ignored) {}
            embedDialog = null;
        }
        releaseLoudnessEnhancer();
        boostButton = null;
        boostSeek = null;
        boostPopup = null;
        boostValueTv = null;
        boostPercent = 100;
        subtitleOffsetUs = 0;
        currentUrl = "";
        castUrl = null;
        // NO resetear channelIndex/liveChannels/currentChannelName/EPG aquí.
        // closePlayer() se llama dos veces dentro de openPlayer() (líneas 1645
        // y 1796) y resetear el estado del zap aquí hace que el segundo
        // closePlayer() pise el channelIndex que setChannels/openPlayer acaban
        // de configurar, causando que el zapping empiece desde el canal 0.
        // El estado del zap se gestiona exclusivamente en openPlayer/setChannels/
        // switchChannel. Solo limpiamos las vistas de canal (se recrean luego).
        channelListPanel = null;
        channelListContainer = null;
        episodeListPanel = null;
        episodeListContainer = null;
        octoEpisodesBtn = null;
        seasonList = null;
        displayedSeason = 0;
        seasonChipsRow = null;
        seekStreak = 0;
        lastSeekDir = 0;
        swipeGestureDetector = null;
        topBar = null;
        playerTitleView = null;
        playerSubtitleView = null;
        clockView = null;
        controlsOverlay = null;
        rootLayoutRef = null;
        octoSeek = null;
        octoPosition = null;
        octoDuration = null;
        octoLiveBadge = null;
        octoPlayBtn = null;
        octoStopBtn = null;
        centerTransport = null;
        centerPlayBtn = null;
        centerRewBtn = null;
        centerFfwdBtn = null;
        centerStopBtn = null;
        octoChannelsBtn = null;
        octoLogo = null;
        currentLogoUrl = null;
        octoInfoRow = null;
        octoNowTv = null;
        octoNextTv = null;
        octoProg = null;
        octoEpgStartTv = null;
        octoEpgEndTv = null;
        octoCastBtn = null;
        octoPipBtn = null;
        // Limpiar listener de Cast
        if (castContext != null && castSessionListener != null) {
            try {
                castContext.getSessionManager().removeSessionManagerListener(castSessionListener, CastSession.class);
            } catch (Exception ignored) {}
        }
        castContext = null;
        castSessionListener = null;
        controlsSeeking = false;
        mainHandler.removeCallbacks(hideControlsRunnable);
        mainHandler.removeCallbacks(controlsTickRunnable);
        clearExternalCues();
        extSubView = null;
        volumeSeek = null;
        volumePopup = null;
        speedLabel = null;
        currentSpeed = 1f;
        aspectLabel = null;
        // Stop position updates and send final position
        if (positionUpdateRunnable != null) {
            mainHandler.removeCallbacks(positionUpdateRunnable);
            // Send final position before releasing — but NOT when this closePlayer
            // is an internal transition inside openPlayer() (suppressClosedEvent):
            // the final position of the OLD episode would reach JS after the new
            // episode's meta is active, marking the NEW episode as watched.
            if (!suppressClosedEvent && player != null) {
                long position = player.getCurrentPosition();
                long duration = player.getDuration();
                if (position > 0) {
                    JSObject event = new JSObject();
                    event.put("state", "position");
                    event.put("position", position);
                    event.put("duration", "live".equals(playerMode) ? 0 : (duration > 0 ? duration : 0));
                    event.put("isLive", "live".equals(playerMode));
                    notifyListeners("playbackState", event);
                }
            }
            positionUpdateRunnable = null;
        }
        if (player != null) {
            player.setPlayWhenReady(false);
            player.release();
            player = null;
        }
        // El relay sobrevive al cierre del player: un playStream posterior de
        // la misma URL lo reutiliza con la caché intacta (sin re-descarga).
        // Se libera solo si la siguiente fuente es otra URL (en playStream)
        // o por el watchdog de ocio de 90 s dentro del propio relay.
        if (!suppressClosedEvent) playRequestId.incrementAndGet();
        lastMediaSource = null;
        bufferingRetries = 0;
        behindLiveRetries = 0;
        sourceErrorRetries = 0;
        decodeErrorRetries = 0;
        lastSourceUsedWarp = false;
        // El sello también muere con el stream — aunque hoy todo entry point
        // lo sobreescribe, un boundToWarp residual describía un stream que
        // ya no existe (los gates de cast/recovery lo leen).
        boundToWarp = null;
        wasPlayingReady = false;
        rebufferCount = 0;
        rebufferWindowStart = 0;
        warpBypassedAfterRebuffer = false;
        qualityCapped = false;
        trackSelector = null;
        if (playerView != null) {
            playerView.setPlayer(null);
            playerView = null;
        }
        if (dialog != null) {
            // isShowing() false (sistema la ocultó, o nunca llegó a show):
            // soltar la referencia igualmente — quedaba un Dialog stale.
            try { dialog.dismiss(); } catch (Exception ignored) {}
            dialog = null;
        }
        // Si el mini-player PiP vivía dentro del diálogo, re-anclarlo al
        // decorView para que siga visible sobre la app.
        if (pipPlayer != null) attachPipToBestParent();
        if (!suppressClosedEvent) restorePlaybackOrientation();
        if (!suppressClosedEvent) {
            JSObject event = new JSObject();
            event.put("state", "closed");
            notifyListeners("playbackState", event);
        }
    }

    @Override
    protected void handleOnPause() {
        // Recordar si sonaba por voluntad del usuario — un resume
        // incondicional pisaba una pausa deliberada (y los diálogos de
        // permisos/SAF también pasan por aquí).
        resumePlayWhenReady = player != null && player.getPlayWhenReady();
        resumePipPlayWhenReady = pipPlayer != null && pipPlayer.getPlayWhenReady();
        if (player != null) {
            player.setPlayWhenReady(false);
        }
        if (pipPlayer != null) {
            pipPlayer.setPlayWhenReady(false);
        }
        // El tap IA decodifica la misma señal a ~4x — el pace ticker la
        // re-arma solo si hace falta al volver.
        if (aiTapPlayer != null) {
            try { aiTapPlayer.setPlayWhenReady(false); } catch (Throwable ignored) {}
        }
        // WebViews de resolución ejecutando JS de terceros (incl. WebRTC)
        // en background.
        try { if (headlessWebView != null) headlessWebView.onPause(); } catch (Throwable ignored) {}
        try { if (resolverWebView != null) resolverWebView.onPause(); } catch (Throwable ignored) {}
        try { if (relayWebView != null) relayWebView.onPause(); } catch (Throwable ignored) {}
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        if (player != null && dialog != null && dialog.isShowing() && resumePlayWhenReady) {
            player.setPlayWhenReady(true);
        }
        if (pipPlayer != null && resumePipPlayWhenReady) {
            pipPlayer.setPlayWhenReady(true);
        }
        try { if (headlessWebView != null) headlessWebView.onResume(); } catch (Throwable ignored) {}
        try { if (resolverWebView != null) resolverWebView.onResume(); } catch (Throwable ignored) {}
        try { if (relayWebView != null) relayWebView.onResume(); } catch (Throwable ignored) {}
        super.handleOnResume();
    }

    @Override
    protected void handleOnDestroy() {
        if (sleepTimerRunnable != null) {
            mainHandler.removeCallbacks(sleepTimerRunnable);
            sleepTimerRunnable = null;
        }
        cleanupHeadless();
        stopPipInternal();
        closePlayer();
        playlistProbePool.shutdownNow();
        logoCache.clear();
        super.handleOnDestroy();
    }

}
