package com.octostream.appupdater;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;
import android.util.SparseArray;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * In-app updater: downloads an APK to the app cache and launches the system
 * package installer via FileProvider. The install itself always requires user
 * confirmation in the Android dialog — there is no silent install without
 * system privileges.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String TAG = "AppUpdater";
    private static final String ACTION_INSTALL_RESULT =
            "com.octostream.appupdater.INSTALL_RESULT";

    private final SparseArray<PluginCall> mPendingInstalls = new SparseArray<>();
    private BroadcastReceiver mInstallReceiver;

    @Override
    public void load() {
        mInstallReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                handleInstallStatus(ctx, intent);
            }
        };
        final IntentFilter filter = new IntentFilter(ACTION_INSTALL_RESULT);
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 33) {
            ctx.registerReceiver(mInstallReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            ctx.registerReceiver(mInstallReceiver, filter);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (mInstallReceiver != null) {
            try {
                getContext().unregisterReceiver(mInstallReceiver);
            } catch (Exception ignored) {
            }
            mInstallReceiver = null;
        }
    }

    private void handleInstallStatus(Context ctx, Intent intent) {
        final int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS,
                PackageInstaller.STATUS_FAILURE);
        final int sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        // En API<33 registerReceiver() no admite RECEIVER_NOT_EXPORTED — el
        // receiver queda exportado y cualquier app puede emitir la acción.
        // Sin este guard un broadcast falsificado con PENDING_USER_ACTION
        // lanzaba startActivity() con un Intent del atacante. El sessionId
        // lo genera el sistema y no es adivinable: solo procesar sesiones
        // realmente pendientes.
        if (sessionId < 0 || mPendingInstalls.get(sessionId) == null) return;
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // El sistema pide confirmación: lanzar el diálogo de instalación.
            final Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    ctx.startActivity(confirm);
                    return;
                } catch (Exception e) {
                    Log.e(TAG, "cannot launch install confirmation", e);
                }
            }
            // No se pudo mostrar la confirmación: liberar la llamada pendiente.
            final PluginCall pendingCall = mPendingInstalls.get(sessionId);
            if (pendingCall != null) {
                mPendingInstalls.remove(sessionId);
                pendingCall.reject("install failed: cannot show confirmation");
            }
            return;
        }
        final String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Log.d(TAG, "install session " + sessionId + " status=" + status + " msg=" + message);

        JSObject ev = new JSObject();
        ev.put("status", status);
        ev.put("message", message != null ? message : "");
        notifyListeners("installResult", ev);

        final PluginCall call = mPendingInstalls.get(sessionId);
        if (call != null) {
            mPendingInstalls.remove(sessionId);
            if (status == PackageInstaller.STATUS_SUCCESS) {
                JSObject ret = new JSObject();
                ret.put("installed", true);
                call.resolve(ret);
            } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                JSObject ret = new JSObject();
                ret.put("aborted", true);
                call.resolve(ret);
            } else {
                // Conflicto de firma (p.ej. APK firmado con otra keystore):
                // el mensaje suele contener INSTALL_FAILED_UPDATE_INCOMPATIBLE
                // o INSTALL_FAILED_VERSION_DOWNGRADE. Prefijo reconocible
                // para que el JS pueda ofrecer el flujo de reinstalación.
                String msg = message != null ? message : "";
                boolean incompatible = status == PackageInstaller.STATUS_FAILURE_CONFLICT
                        || status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE
                        || msg.contains("INCOMPATIBLE") || msg.contains("CONFLICT");
                call.reject((incompatible ? "incompatible: " : "install failed: ") + msg);
            }
        }
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionCode", code);
            ret.put("versionName", pi.versionName != null ? pi.versionName : "");
            // ABIs soportados por el dispositivo (orden de preferencia) para
            // elegir el APK correcto cuando el manifiesto publica apkUrls{}.
            ret.put("abis", TextUtils.join(",", Build.SUPPORTED_ABIS));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("getAppVersion failed", e);
        }
    }

    @PluginMethod
    public void getAppSignature(PluginCall call) {
        try {
            Context ctx = getContext();
            Signature sig;
            if (Build.VERSION.SDK_INT >= 28) {
                PackageInfo pi = ctx.getPackageManager().getPackageInfo(
                        ctx.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
                // getApkContentsSigners() = firmantes actuales del APK.
                // getSigningCertificateHistory()[0] devuelve el cert MÁS
                // ANTIGUO de la línea de firma — tras una rotación de clave
                // (Google Play App Signing / lineage) comparaba contra el
                // certificado viejo, no contra el actual.
                Signature[] signers = pi.signingInfo.getApkContentsSigners();
                if (signers == null || signers.length == 0) {
                    call.reject("no signing info");
                    return;
                }
                sig = signers[0];
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo pi = ctx.getPackageManager().getPackageInfo(
                        ctx.getPackageName(), PackageManager.GET_SIGNATURES);
                if (pi.signatures == null || pi.signatures.length == 0) {
                    call.reject("no signing info");
                    return;
                }
                sig = pi.signatures[0];
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            StringBuilder hex = new StringBuilder();
            for (byte b : md.digest(sig.toByteArray())) hex.append(String.format("%02x", b));
            JSObject ret = new JSObject();
            ret.put("sha256", hex.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("getAppSignature failed", e);
        }
    }

    /**
     * Copia el APK descargado a Descargas públicas (MediaStore) para que
     * sobreviva a la desinstalación en el flujo de cambio de firma.
     * Solo API 29+: en versiones anteriores no hay acceso sin permiso de
     * almacenamiento y se resuelve {saved:false} — el JS ofrece fallback.
     */
    @PluginMethod
    public void copyToDownloads(PluginCall call) {
        String path = call.getString("path");
        String name = call.getString("name");
        JSObject ret = new JSObject();
        if (path == null) {
            call.reject("path required");
            return;
        }
        try {
            File apk = new File(path);
            if (!apk.exists()) {
                call.reject("apk not found");
                return;
            }
            if (name == null || name.isEmpty()) name = apk.getName();
            if (Build.VERSION.SDK_INT < 29) {
                ret.put("saved", false);
                call.resolve(ret);
                return;
            }
            Context ctx = getContext();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive");
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                ret.put("saved", false);
                call.resolve(ret);
                return;
            }
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri);
                 InputStream in = new FileInputStream(apk)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            }
            ret.put("saved", true);
            ret.put("name", name);
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "copyToDownloads failed", e);
            ret.put("saved", false);
            call.resolve(ret);
        }
    }

    /** Lanza el diálogo del sistema para desinstalar este paquete. */
    @PluginMethod
    public void uninstallSelf(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Intent.ACTION_DELETE,
                    Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("uninstallSelf failed", e);
        }
    }

    /** Abre una URL http(s) en el navegador del sistema (fallback manual). */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("openUrl requires an https:// url");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("openUrl failed", e);
        }
    }

    @PluginMethod
    public void canInstallUnknownApps(PluginCall call) {
        boolean allowed = Build.VERSION.SDK_INT < 26
                || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject ret = new JSObject();
        ret.put("allowed", allowed);
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= 26) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("openInstallSettings failed", e);
        }
    }

    @PluginMethod
    public void downloadApk(PluginCall call) {
        final String urlStr = call.getString("url");
        final String expectedSha = call.getString("sha256");
        if (urlStr == null || !urlStr.startsWith("https://")) {
            call.reject("downloadApk requires an https:// url");
            return;
        }
        // Fail closed: sin huella no se puede detectar un APK corrupto o
        // sustituido antes de pasarlo al instalador del sistema.
        if (expectedSha == null || !expectedSha.matches("(?i)[0-9a-f]{64}")) {
            call.reject("downloadApk requires a valid sha256 (64 hex chars)");
            return;
        }
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                Context ctx = getContext();
                File dir = new File(ctx.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) {
                    call.reject("cannot create updates dir");
                    return;
                }
                File out = new File(dir, "update.apk");

                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "OctoStream-Updater");
                conn.connect();
                if (conn.getResponseCode() != 200) {
                    call.reject("download failed: HTTP " + conn.getResponseCode());
                    return;
                }
                long total = conn.getContentLengthLong();
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[64 * 1024];
                    long received = 0;
                    long lastEmit = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        if (expectedSha != null) md.update(buf, 0, n);
                        received += n;
                        // Si conocemos Content-Length, corta al llegar: una
                        // conexión keep-alive puede no cerrar nunca y read()
                        // se quedaría bloqueado en el 100% indefinidamente.
                        if (total > 0 && received >= total) break;
                        if (received - lastEmit >= 512 * 1024 || received == total) {
                            lastEmit = received;
                            JSObject ev = new JSObject();
                            ev.put("received", received);
                            ev.put("total", total);
                            ev.put("percent", total > 0 ? (received * 100 / total) : -1);
                            notifyListeners("downloadProgress", ev);
                        }
                    }
                    fos.flush();
                }
                if (expectedSha != null) {
                    StringBuilder hex = new StringBuilder();
                    for (byte b : md.digest()) hex.append(String.format("%02x", b));
                    if (!hex.toString().equalsIgnoreCase(expectedSha)) {
                        out.delete();
                        call.reject("sha256 mismatch");
                        return;
                    }
                }
                JSObject ret = new JSObject();
                ret.put("path", out.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "downloadApk failed", e);
                call.reject("download failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("path required");
            return;
        }
        try {
            Context ctx = getContext();
            File apk = new File(path);
            if (!apk.exists()) {
                call.reject("apk not found");
                return;
            }
            if (Build.VERSION.SDK_INT >= 26
                    && !ctx.getPackageManager().canRequestPackageInstalls()) {
                JSObject ret = new JSObject();
                ret.put("needsPermission", true);
                call.resolve(ret);
                return;
            }
            try {
                // Camino principal: sesión propia de PackageInstaller. Equivale
                // a lo que hace "pm install" (que funciona en ROMs donde el
                // instalador gráfico falla al stagear, p.ej. algunas builds de
                // Android TV) y además nos devuelve el resultado real.
                installViaSession(ctx, apk, call);
            } catch (Exception sessionErr) {
                Log.e(TAG, "session install failed, falling back to ACTION_VIEW", sessionErr);
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                ctx.startActivity(intent);
                call.resolve();
            }
        } catch (Exception e) {
            Log.e(TAG, "installApk failed", e);
            call.reject("install failed: " + e.getMessage(), e);
        }
    }

    private void installViaSession(Context ctx, File apk, PluginCall call) throws Exception {
        PackageInstaller installer = ctx.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(ctx.getPackageName());
        params.setSize(apk.length());
        int sessionId = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(sessionId);
        try {
            try (OutputStream out = session.openWrite("base.apk", 0, apk.length());
                 InputStream in = new FileInputStream(apk)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                session.fsync(out);
            }
            Intent statusIntent = new Intent(ACTION_INSTALL_RESULT)
                    .setPackage(ctx.getPackageName());
            PendingIntent pending = PendingIntent.getBroadcast(
                    ctx, sessionId, statusIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            mPendingInstalls.put(sessionId, call);
            try {
                session.commit(pending.getIntentSender());
            } catch (Throwable t) {
                // Si commit() lanza tras registrar el call, la entrada quedaba
                // huérfana y la llamada JS pendiente para siempre.
                mPendingInstalls.remove(sessionId);
                throw t;
            }
            // Watchdog: si el sistema nunca emite el broadcast (sesión
            // abandonada, instalador matado), el PluginCall no debe quedar
            // pendiente indefinidamente — rechazar y abandonar la sesión.
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                PluginCall stuck = mPendingInstalls.get(sessionId);
                if (stuck == null) return;
                mPendingInstalls.remove(sessionId);
                try {
                    PackageInstaller.Session s = installer.openSession(sessionId);
                    s.abandon();
                    s.close();
                } catch (Exception ignored) {}
                stuck.reject("install failed: session timed out");
            }, 10L * 60 * 1000);
        } finally {
            session.close();
        }
    }
}
