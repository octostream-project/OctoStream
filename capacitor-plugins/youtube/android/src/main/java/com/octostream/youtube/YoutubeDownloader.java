package com.octostream.youtube;

import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Collections;

import okhttp3.Interceptor;
import okhttp3.OkHttpClient;
import okhttp3.RequestBody;
import okhttp3.MediaType;

/**
 * OkHttp-based Downloader for NewPipeExtractor.
 * Adds the CONSENT cookie required by YouTube in EU countries to prevent
 * redirects to consent.youtube.com which break the parser.
 */
public class YoutubeDownloader extends Downloader {

    private final OkHttpClient client;

    // La resolución sale por la red física — igual que la reproducción de
    // googlevideo, que bypass-geo usa la IP física (la firma de la URL va
    // ligada a ella). Además, por WARP la IP de Cloudflare dispara el
    // bot-check LOGIN_REQUIRED de YouTube de forma sistemática.
    private static ProxySelector directProxySelector() {
        return new ProxySelector() {
            @Override
            public List<Proxy> select(URI uri) {
                return Collections.singletonList(Proxy.NO_PROXY);
            }

            @Override
            public void connectFailed(URI uri, SocketAddress address, IOException e) {}
        };
    }

    public YoutubeDownloader() {
        // Interceptor that adds CONSENT cookie header for youtube.com requests
        Interceptor consentInterceptor = new Interceptor() {
            @Override
            public okhttp3.Response intercept(Chain chain) throws IOException {
                okhttp3.Request original = chain.request();
                String host = original.url().host();

                okhttp3.Request.Builder reqBuilder = original.newBuilder();
                // Add CONSENT cookie for youtube.com and googlevideo.com domains.
                // Por dominio, no substring: "google.com.evil.com" no recibe
                // la cookie (ni un nextPage SSRF podría llevársela).
                if (hostIsOrSub(host, "youtube.com") || hostIsOrSub(host, "googlevideo.com")
                        || hostIsOrSub(host, "google.com") || hostIsOrSub(host, "youtube-nocookie.com")) {
                    String existingCookie = original.header("Cookie");
                    String consentCookie = "CONSENT=PENDING+987; SOCS=CAISNQgDEitibmFuaW5nIHJlZ2lvbjItMjAxOTEyMzEtMC13ZWJsaW5rZWQtY29udHJvbGxlcnMCAQ";
                    if (existingCookie != null && !existingCookie.isEmpty()) {
                        // Append to existing cookies
                        reqBuilder.header("Cookie", existingCookie + "; " + consentCookie);
                    } else {
                        reqBuilder.header("Cookie", consentCookie);
                    }
                }

                return chain.proceed(reqBuilder.build());
            }
        };

        this.client = new OkHttpClient.Builder()
                .proxySelector(directProxySelector())
                .followRedirects(true)
                .followSslRedirects(true)
                .addInterceptor(consentInterceptor)
                .build();
    }

    private static boolean hostIsOrSub(String host, String domain) {
        return host != null && (host.equals(domain) || host.endsWith("." + domain));
    }

    @Override
    public Response execute(Request request) throws IOException, ReCaptchaException {
        String httpMethod = request.httpMethod();
        String url = request.url();
        Map<String, List<String>> headers = request.headers();
        byte[] data = request.dataToSend();

        try {
            okhttp3.Request.Builder reqBuilder = new okhttp3.Request.Builder()
                    .url(url);

            // Add headers — TODOS los valores de cada cabecera (con
            // header(key, first) un Cookie multi-valor perdía todo menos el
            // primero: continuaciones con sesión incompletas).
            if (headers != null) {
                for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                    if (entry.getValue() != null) {
                        for (String v : entry.getValue()) {
                            if (v != null) reqBuilder.addHeader(entry.getKey(), v);
                        }
                    }
                }
            }

            // Set method and body
            if ("POST".equalsIgnoreCase(httpMethod)) {
                MediaType mediaType = MediaType.parse("application/json");
                RequestBody body = data != null
                        ? RequestBody.create(data, mediaType)
                        : RequestBody.create(new byte[0], mediaType);
                reqBuilder.post(body);
            } else if ("GET".equalsIgnoreCase(httpMethod)) {
                reqBuilder.get();
            } else {
                reqBuilder.method(httpMethod, null);
            }

            try (okhttp3.Response response = client.newCall(reqBuilder.build()).execute()) {
                int statusCode = response.code();
                // Cap 8MB: los HTML/JSON de YouTube son ~1-2MB; .string() leía
                // el body ENTERO sin tope — un endpoint hostil (o redirect a
                // algo gigante, que OkHttp sigue solo) → OOM del proceso.
                // OJO: ni readByteArray(N) (lectura exacta → EOFException con
                // mensaje null en respuestas < 8MB) ni una sola read(sink, N)
                // (lectura CORTA — devuelve con los bytes del primer segmento,
                // ~8KB, truncando el JSON). Hay que iterar hasta EOF.
                String responseBody = "";
                if (response.body() != null) {
                    okio.Buffer sink = new okio.Buffer();
                    okio.BufferedSource source = response.body().source();
                    while (source.read(sink, 8192) != -1) {
                        if (sink.size() > 8L * 1024 * 1024) {
                            throw new IOException("Response body too large");
                        }
                    }
                    responseBody = sink.readUtf8();
                }

                // Check for captcha
                if (statusCode == 429) {
                    throw new ReCaptchaException("reCaptcha challenge requested", url);
                }

                // Convert OkHttp headers to Map
                Map<String, List<String>> responseHeaders = new HashMap<>();
                for (String key : response.headers().names()) {
                    responseHeaders.put(key, response.headers().values(key));
                }

                return new Response(statusCode, response.message(), responseHeaders, responseBody, url);
            }

        } catch (ReCaptchaException e) {
            throw e;
        } catch (Exception e) {
            // getMessage() puede ser null (EOFException, NPE…) — sin el
            // nombre de la clase el error llegaba a la UI como "request: null".
            String detail = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
            throw new IOException("Failed to execute request: " + detail, e);
        }
    }
}
