package com.octostream.webviewscraper;

import android.annotation.SuppressLint;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;

/**
 * Scraping de HTML con un WebView oculto real: la pila TLS es la de un
 * navegador de verdad (no la de HttpURLConnection, que Cloudflare detecta)
 * y los challenges anti-bot gestionados se resuelven solos al ejecutar JS.
 * Un solo WebView reutilizado; un scrape a la vez (rechaza con 'busy').
 */
@CapacitorPlugin(name = "WebViewScraper")
public class WebViewScraperPlugin extends Plugin {

    private static final String TAG = "WebViewScraper";
    private static final long POLL_MS = 700;

    private WebView scraperView;
    private boolean busy = false;

    @PluginMethod
    public void fetchHtml(PluginCall call) {
        String url = call.getString("url");
        int timeoutMs = call.getInt("timeoutMs", 12000);
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        // Solo http(s): la URL viene de páginas scrapeadas (no confiables) —
        // file:///data/data/… o javascript: cargaban en el WebView con
        // file access habilitado y outerHTML exfiltraba el contenido.
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            call.reject("url http(s) requerida");
            return;
        }
        synchronized (this) {
            if (busy) {
                call.reject("busy");
                return;
            }
            busy = true;
        }
        final int timeout = timeoutMs;
        try {
            android.app.Activity act = getActivity();
            if (act == null) throw new IllegalStateException("no activity");
            act.runOnUiThread(() -> startScrape(call, url, timeout));
        } catch (Exception e) {
            // Sin Activity no hay WebView — liberar busy o queda cuñado
            // para siempre (todo fetchHtml posterior devolvía "busy").
            busy = false;
            call.reject("scrape unavailable: " + e.getMessage());
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void ensureWebView() {
        if (scraperView != null) return;
        scraperView = new WebView(getActivity());
        WebSettings s = scraperView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        // El WebView solo carga http(s) (gate en fetchHtml) — cortar acceso
        // a file:// y content:// por si una página redirige o inyecta.
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // UA de Chrome Mobile normal: el UA de WebView ("Version/4.0 … ; wv")
        // es una señal de fingerprinting que Cloudflare/Turnstile usa para
        // NO auto-resolver el challenge gestionado. Conservar la versión de
        // Chromium real del motor para que la cadena sea consistente.
        s.setUserAgentString(chromeLikeUserAgent(s.getUserAgentString()));
        applyChromeFingerprint(s);
        // Adjuntarlo 1x1 VISIBLE en esquina y EN Z-ORDER BAJO (índice 0):
        // dibuja de verdad (rAF/paint corren — Turnstile mide cadencia) pero
        // queda detrás del contenido de la app → invisible para el usuario.
        // Si aparece un Turnstile interactivo se agranda a MATCH_PARENT para
        // poder despachar un MotionEvent real sobre el checkbox.
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(1, 1);
        lp.leftMargin = 0;
        lp.topMargin = 0;
        ViewGroup root = (ViewGroup) getActivity().findViewById(android.R.id.content);
        root.addView(scraperView, 0, lp);
        scraperView.setWebViewClient(new WebViewClient());
        // Anti-leak compartido: el proxy de WebView es global de la app pero
        // WebRTC (STUN/TURN UDP) lo ignora — una página scrapeada con
        // RTCPeerConnection filtraría la IP real al host objetivo.
        com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(scraperView, true);
    }

    // Señales de "Android WebView" que Turnstile detecta ANTES de montar el
    // widget (el iframe ni aparecía): Sec-CH-UA dice "Android WebView" y
    // window.chrome no existe. Se corrigen con AndroidX WebKit:
    //  - setUserAgentMetadata → brands "Google Chrome" en las cabeceras.
    //  - addDocumentStartJavaScript → shim JS antes de cualquier script de
    //    la página (como un userscript de document-start).
    private void applyChromeFingerprint(WebSettings s) {
        try {
            if (androidx.webkit.WebViewFeature.isFeatureSupported(
                    androidx.webkit.WebViewFeature.USER_AGENT_METADATA)) {
                String ver = chromiumVersion(s.getUserAgentString());
                androidx.webkit.UserAgentMetadata metadata =
                    new androidx.webkit.UserAgentMetadata.Builder()
                        .setBrandVersionList(java.util.Arrays.asList(
                            new androidx.webkit.UserAgentMetadata.BrandVersion.Builder()
                                .setBrand("Not/A)Brand").setMajorVersion("8")
                                .setFullVersion("8.0.0.0").build(),
                            new androidx.webkit.UserAgentMetadata.BrandVersion.Builder()
                                .setBrand("Chromium").setMajorVersion(ver)
                                .setFullVersion(ver + ".0.0.0").build(),
                            new androidx.webkit.UserAgentMetadata.BrandVersion.Builder()
                                .setBrand("Google Chrome").setMajorVersion(ver)
                                .setFullVersion(ver + ".0.0.0").build()))
                        .setPlatform("Android")
                        .setPlatformVersion("15.0.0")
                        .setFullVersion(ver + ".0.0.0")
                        .setMobile(true)
                        .build();
                androidx.webkit.WebSettingsCompat.setUserAgentMetadata(s, metadata);
            }
        } catch (Exception e) {
            Log.w(TAG, "userAgentMetadata failed: " + e.getMessage());
        }
        try {
            if (androidx.webkit.WebViewFeature.isFeatureSupported(
                    androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) {
                androidx.webkit.WebViewCompat.addDocumentStartJavaScript(
                    scraperView, STEALTH_JS,
                    new java.util.HashSet<>(java.util.Collections.singletonList("*")));
            }
        } catch (Exception e) {
            Log.w(TAG, "documentStartScript failed: " + e.getMessage());
        }
    }

    private static String chromiumVersion(String ua) {
        if (ua == null) return "120";
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("Chrome/(\\d+)").matcher(ua);
        return m.find() ? m.group(1) : "120";
    }

    // Shim de entorno Chrome inyectado en document-start: window.chrome,
    // navigator.userAgentData coherente con los client hints, y el parche
    // clásico de permissions.query (WebView devuelve 'prompt' donde Chrome
    // real devuelve 'denied' — detección conocida de headless/automation).
    private static final String STEALTH_JS =
        "try{"
        + "var ver=(navigator.userAgent.match(/Chrome\\/(\\d+)/)||[])[1]||'120';"
        + "if(!window.chrome){window.chrome={app:{isInstalled:false},"
        + "webstore:{},runtime:{OnInstalledReason:{CHROME_UPDATE:'chrome_update'},"
        + "OnRestartRequiredReason:{APP_UPDATE:'app_update'},"
        + "PlatformArch:{ARM:'arm'},PlatformOs:{ANDROID:'android'},"
        + "RequestUpdateCheckStatus:{NO_UPDATE:'no_update'},"
        + "connect:function(){},sendMessage:function(){}}};}"
        + "var uad={brands:[{brand:'Not/A)Brand',version:'8'},"
        + "{brand:'Chromium',version:ver},{brand:'Google Chrome',version:ver}],"
        + "mobile:true,platform:'Android',"
        + "getHighEntropyValues:function(h){return Promise.resolve({"
        + "architecture:'arm',bitness:'64',model:'',platform:'Android',"
        + "platformVersion:'15.0.0',uaFullVersion:ver+'.0.0.0',"
        + "fullVersionList:[{brand:'Not/A)Brand',version:'8.0.0.0'},"
        + "{brand:'Chromium',version:ver+'.0.0.0'},"
        + "{brand:'Google Chrome',version:ver+'.0.0.0'}]})},"
        + "toJSON:function(){return{brands:this.brands,mobile:true,"
        + "platform:'Android'}}};"
        + "Object.defineProperty(Navigator.prototype,'userAgentData',"
        + "{get:function(){return uad}});"
        + "Object.defineProperty(navigator,'webdriver',"
        + "{get:function(){return undefined}});"
        + "if(navigator.permissions&&navigator.permissions.query){"
        + "var pq=navigator.permissions.query.bind(navigator.permissions);"
        + "navigator.permissions.query=function(p){"
        + "return p&&p.name==='notifications'"
        + "?Promise.resolve({state:'denied',onchange:null}):pq(p)};}"
        + "}catch(e){}";

    private static String chromeLikeUserAgent(String wvUa) {
        if (wvUa == null) return null;
        String ua = wvUa;
        // "Mozilla/5.0 (…) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0
        //  Chrome/120.0.0.0 Mobile Safari/537.36 […; wv]" → quitar Version/4.0
        // y el marcador "; wv" del tail.
        ua = ua.replace(" Version/4.0", "").replace("; wv", "");
        return ua;
    }

    private void startScrape(PluginCall call, String url, int timeoutMs) {
        try {
            ensureWebView();
            scraperView.stopLoading();
            Handler h = new Handler(Looper.getMainLooper());
            long deadline = System.currentTimeMillis() + timeoutMs;
            tapCount = 0;
            lastTapAt = 0;
            Log.i(TAG, "scrape start: " + url);
            // Marcar el documento actual con un token: el WebView conserva la
            // página anterior visible hasta que la nueva navegación hace
            // commit, y un poll temprano leía el outerHTML VIEJO y lo devolvía
            // como éxito (seireshd devolvió el parked de zonaleros).
            String token = "__wvStale" + System.nanoTime();
            scraperView.evaluateJavascript("try{window." + token + "=1}catch(e){}", null);
            scraperView.loadUrl(url);
            poll(call, url, deadline, h, 0, token);
        } catch (Exception e) {
            finishError(call, "start failed: " + e.getMessage());
        }
    }

    private void poll(PluginCall call, String url, long deadline, Handler h, int attempts, String token) {
        // JSON base64: {stale, html} — 'stale' indica que seguimos leyendo el
        // documento ANTERIOR a la navegación (token presente en window).
        String js = "(function(){try{"
            + "var h=document.documentElement?document.documentElement.outerHTML:'';"
            + "return btoa(unescape(encodeURIComponent(JSON.stringify({"
            + "stale:!!window." + token + ",html:h}))))"
            + "}catch(e){return ''}})()";
        try {
            WebView v = scraperView;
            if (v == null) { finishError(call, "webview gone"); return; }
            v.evaluateJavascript(js, value -> {
                String html = "";
                boolean stale = false;
                try {
                    org.json.JSONObject o = new org.json.JSONObject(decodeResult(value));
                    stale = o.optBoolean("stale", false);
                    html = o.optString("html", "");
                } catch (Exception ignored) { }
                boolean challenge = looksLikeChallenge(html);
                boolean enough = html.length() > 1000 && !challenge && !stale;
                boolean timeUp = System.currentTimeMillis() >= deadline;
                if (challenge && !timeUp && !stale) {
                    // Challenge gestionado que no auto-resuelve: el widget
                    // Turnstile espera un click real. En Android un
                    // MotionEvent sintetizado via dispatchTouchEvent ES input
                    // genuino para el SO — la técnica que usan los solvers
                    // que funcionan (click real en el checkbox, no JS).
                    ensureChallengeSize();
                    tryTurnstileTap();
                }
                if (enough || timeUp) {
                    if (stale) { html = ""; challenge = false; }
                    if (!enough && timeUp && attempts < 2 && html.length() == 0) {
                        // La página puede no haber terminado de cargar aún:
                        // un par de gracias extra antes de rendirse.
                        h.postDelayed(() -> poll(call, url, deadline + 2000, h, attempts + 1, token), POLL_MS);
                        return;
                    }
                    finishOk(call, html, challenge, url);
                } else {
                    h.postDelayed(() -> poll(call, url, deadline, h, attempts + 1, token), POLL_MS);
                }
            });
        } catch (Exception e) {
            finishError(call, "poll failed: " + e.getMessage());
        }
    }

    private int tapCount = 0;
    private long lastTapAt = 0;

    // Agrandar el scraper a pantalla completa (sigue detrás del contenido:
    // renderiza y se puede tocar por MotionEvent, pero no se ve). Necesario
    // para que el iframe de Turnstile tenga un rect real donde apuntar.
    private void ensureChallengeSize() {
        ViewGroup.LayoutParams lp = scraperView.getLayoutParams();
        if (lp != null && lp.width == ViewGroup.LayoutParams.MATCH_PARENT) return;
        FrameLayout.LayoutParams nlp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        scraperView.setLayoutParams(nlp);
        scraperView.post(() -> Log.i(TAG, "challenge size: view="
            + scraperView.getWidth() + "x" + scraperView.getHeight()
            + " left=" + scraperView.getLeft() + " top=" + scraperView.getTop()));
    }

    // Localizar el iframe del widget Turnstile y despachar un tap real en el
    // checkbox (~28px del borde izquierdo, vertical centrado). Espaciado y
    // con cap: ráfagas de clicks son señal de bot.
    private void tryTurnstileTap() {
        if (tapCount >= 8) return;
        long now = SystemClock.uptimeMillis();
        if (now - lastTapAt < 1600) return;
        lastTapAt = now;
        String rectJs = "(function(){var f=document.querySelector("
            + "'iframe[src*=\"challenges.cloudflare.com\"],iframe[src*=\"turnstile\"],div.cf-turnstile iframe');"
            + "if(!f)return 'NOIFRAME:'+innerWidth+'x'+innerHeight;"
            + "var r=f.getBoundingClientRect();"
            + "return r.left+','+r.top+','+r.width+','+r.height})()";
        scraperView.evaluateJavascript(rectJs, value -> {
            // Resultado string JSON-quoted ("12,34,300,65") — solo quitar comillas.
            String csv = value == null || value.length() < 2 || "null".equals(value)
                ? "" : value.substring(1, value.length() - 1);
            if (csv.isEmpty() || csv.startsWith("NOIFRAME")) return;
            try {
                String[] p = csv.split(",");
                if (p.length < 4) return;
                float left = Float.parseFloat(p[0].trim());
                float top = Float.parseFloat(p[1].trim());
                float height = Float.parseFloat(p[3].trim());
                // CSS px → px de vista con la escala actual del WebView.
                float scale = scraperView.getScale();
                float x = (left + 28) * scale + scraperView.getLeft();
                float y = (top + height / 2) * scale + scraperView.getTop();
                tapCount++;
                Log.i(TAG, "turnstile tap #" + tapCount + " at " + x + "," + y);
                long t = SystemClock.uptimeMillis();
                MotionEvent down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0);
                MotionEvent up = MotionEvent.obtain(t, t + 70, MotionEvent.ACTION_UP, x, y, 0);
                scraperView.dispatchTouchEvent(down);
                scraperView.dispatchTouchEvent(up);
                down.recycle();
                up.recycle();
            } catch (Exception ignored) { }
        });
    }

    private String decodeResult(String value) {
        try {
            if (value == null || value.length() < 2 || "null".equals(value)) return "";
            // evaluateJavascript devuelve el string JSON-encoded: quitar comillas.
            String b64 = value.substring(1, value.length() - 1);
            if (b64.isEmpty()) return "";
            byte[] decoded = Base64.decode(b64, Base64.DEFAULT);
            return new String(decoded, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    private boolean looksLikeChallenge(String html) {
        if (html == null || html.isEmpty()) return false;
        String lower = html.length() > 60000 ? html.substring(0, 60000).toLowerCase() : html.toLowerCase();
        // Solo seÃ±ales de challenge ACTIVO: el bootstrap window._cf_chl_opt y
        // los tÃ­tulos exactos de la pÃ¡gina intersticial. Los substrings
        // genÃ©ricos (cf-turnstile, challenge-platform, cf-chl-) tambiÃ©n
        // aparecen en pÃ¡ginas reales ya pasadas (scripts inyectados por CF
        // o widgets turnstile embebidos) y descartaban HTML vÃ¡lido.
        return lower.contains("window._cf_chl_opt")
            || lower.contains("<title>just a moment")
            || lower.contains("<title>attention required")
            || lower.contains("cf-challenge-running");
    }

    private void finishOk(PluginCall call, String html, boolean challenged, String url) {
        busy = false;
        Log.i(TAG, "scrape done: len=" + (html == null ? 0 : html.length()) + " challenged=" + challenged);
        JSObject ret = new JSObject();
        ret.put("html", html == null ? "" : html);
        // URL final real tras redirects (scraperView.getUrl()), no la pedida.
        String finalUrl = scraperView.getUrl() != null ? scraperView.getUrl() : url;
        ret.put("finalUrl", finalUrl);
        ret.put("challenged", challenged);
        // Cookies de sesión (incl. cf_clearance) + UA del WebView: el llamante
        // las reutiliza en fetches directos posteriores — cf_clearance va
        // ligada a UA+IP, así que hay que reenviar las dos cosas (modelo
        // FlareSolverr). Sin esto cada página del host CF ocupaba el WebView
        // serializado ~10-25s.
        try {
            ret.put("userAgent", scraperView.getSettings().getUserAgentString());
            String cookies = CookieManager.getInstance().getCookie(finalUrl);
            ret.put("cookies", cookies == null ? "" : cookies);
        } catch (Exception ignored) { }
        call.resolve(ret);
    }

    private void finishError(PluginCall call, String message) {
        busy = false;
        Log.w(TAG, "scrape error: " + message);
        call.reject(message);
    }

    @Override
    protected void handleOnDestroy() {
        if (scraperView != null) {
            try {
                ((ViewGroup) scraperView.getParent()).removeView(scraperView);
                scraperView.destroy();
            } catch (Exception ignored) { }
            scraperView = null;
        }
    }
}
