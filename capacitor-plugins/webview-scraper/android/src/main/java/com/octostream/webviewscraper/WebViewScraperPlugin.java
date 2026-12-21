package com.octostream.webviewscraper;

import android.annotation.SuppressLint;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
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
        // Adjuntarlo 1x1 INVISIBLE en esquina: verificado en vivo que las
        // páginas cargan y el JS corre (incl. challenges) — en cambio la
        // variante offscreen/alpha-0 hace que Android cule la vista y el
        // WebView suspenda rendering (las extracciones nunca completan).
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(1, 1);
        lp.leftMargin = 0;
        lp.topMargin = 0;
        ViewGroup root = (ViewGroup) getActivity().findViewById(android.R.id.content);
        scraperView.setVisibility(View.INVISIBLE);
        root.addView(scraperView, lp);
        scraperView.setWebViewClient(new WebViewClient());
        // Anti-leak compartido: el proxy de WebView es global de la app pero
        // WebRTC (STUN/TURN UDP) lo ignora — una página scrapeada con
        // RTCPeerConnection filtraría la IP real al host objetivo.
        com.octostream.cloudproxy.CloudProxyPlugin.applyAntiLeak(scraperView, true);
    }

    private void startScrape(PluginCall call, String url, int timeoutMs) {
        try {
            ensureWebView();
            scraperView.stopLoading();
            Handler h = new Handler(Looper.getMainLooper());
            long deadline = System.currentTimeMillis() + timeoutMs;
            Log.i(TAG, "scrape start: " + url);
            scraperView.loadUrl(url);
            poll(call, url, deadline, h, 0);
        } catch (Exception e) {
            finishError(call, "start failed: " + e.getMessage());
        }
    }

    private void poll(PluginCall call, String url, long deadline, Handler h, int attempts) {
        // Extraer el HTML en base64 para esquivar el escaping de evaluateJavascript.
        String js = "(function(){try{return btoa(unescape(encodeURIComponent("
            + "document.documentElement.outerHTML)))}catch(e){return ''}})()";
        try {
            scraperView.evaluateJavascript(js, value -> {
                String html = decodeResult(value);
                boolean challenge = looksLikeChallenge(html);
                boolean enough = html.length() > 1000 && !challenge;
                boolean timeUp = System.currentTimeMillis() >= deadline;
                if (enough || timeUp) {
                    if (!enough && timeUp && attempts < 2 && html.length() == 0) {
                        // La página puede no haber terminado de cargar aún:
                        // un par de gracias extra antes de rendirse.
                        h.postDelayed(() -> poll(call, url, deadline + 2000, h, attempts + 1), POLL_MS);
                        return;
                    }
                    finishOk(call, html, challenge, url);
                } else {
                    h.postDelayed(() -> poll(call, url, deadline, h, attempts + 1), POLL_MS);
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
        ret.put("finalUrl", url);
        ret.put("challenged", challenged);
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
