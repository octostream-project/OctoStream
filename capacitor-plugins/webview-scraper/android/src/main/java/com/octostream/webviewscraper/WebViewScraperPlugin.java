package com.octostream.webviewscraper;

import android.annotation.SuppressLint;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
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
        // Adjuntarlo 1x1 VISIBLE en esquina: dibuja de verdad (rAF/paint
        // corren) — Turnstile mide cadencia de rendering y un WebView
        // INVISIBLE la estrangula (challenge que nunca auto-resuelve).
        // offscreen/alpha-0 tampoco vale: Android cule la vista y suspende
        // el rendering. 1px en la esquina es imperceptible.
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(1, 1);
        lp.leftMargin = 0;
        lp.topMargin = 0;
        ViewGroup root = (ViewGroup) getActivity().findViewById(android.R.id.content);
        root.addView(scraperView, lp);
        scraperView.setWebViewClient(new WebViewClient());
        // Anti-leak compartido: el proxy de WebView es global de la app pero
        // WebRTC (STUN/TURN UDP) lo ignora — una página scrapeada con
        // RTCPeerConnection filtraría la IP real al host objetivo.
        com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(scraperView, true);
    }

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
            scraperView.evaluateJavascript(js, value -> {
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
