package com.octostream.cloudproxy;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

/**
 * Guardián de aether: foreground service vacío cuya única función es
 * mantener el proceso de la app en estado "foreground" mientras WARP está
 * activo. Sin él Android clasifica el proceso como cached/background y el
 * phantom process killer liquida al hijo libaether.so en cuanto quema CPU
 * escaneando gateways (observado en logcat: proceso muerto ~2s tras
 * arrancar, sin tombstone — kill externo, no crash).
 *
 * No toca la red ni el túnel: la lógica sigue en CloudProxyPlugin.
 * Notification obligatoria (API 26+) con IMPORTANCE_LOW para no molestar.
 */
public class AetherGuardService extends Service {
    private static final String TAG = "AetherGuard";
    private static final int NOTIF_ID = 42131;
    private static final String CHANNEL_ID = "octo-warp";

    private static volatile boolean running = false;
    public static boolean isRunning() { return running; }

    // Parada pendiente: el caller la marca cuando el servicio aún no
    // completó startForeground. stopService() sobre un FGS "en espera"
    // mata el proceso (ForegroundServiceDidNotStartInTimeException) —
    // el servicio se auto-para aquí, ya foregrounded, de forma segura.
    private static volatile boolean stopRequested = false;
    public static void requestStop() { stopRequested = true; }
    public static void clearStopRequest() { stopRequested = false; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // El stop es stopService() directo desde el plugin — no hay ACTION_STOP.
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            nm.createNotificationChannel(new NotificationChannel(
                    CHANNEL_ID, "OctoStream WARP", NotificationManager.IMPORTANCE_LOW));
        }
        Notification.Builder nb = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        Notification n = nb
                .setSmallIcon(android.R.drawable.ic_lock_lock)
                .setContentTitle("WARP activo")
                .setContentText("La conexión de OctoStream sale por Cloudflare")
                .setOngoing(true)
                .build();
        try {
            startForeground(NOTIF_ID, n);
        } catch (Exception e) {
            // SecurityException (foregroundServiceType/permiso faltante en
            // API 34+) o IllegalState: un crash aquí tumbaba la APP entera
            // justo al ir a background con WARP arriba. Mejor servicio vivo
            // sin foreground (aún sube la prioridad del proceso) que crash.
            Log.e(TAG, "startForeground failed: " + e.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        if (stopRequested) {
            // startForegroundService→stopService en <5s (carrera pause/
            // resume del activity): la parada ya está servida por el
            // flag — auto-parar ahora que startForeground se cumplió.
            stopRequested = false;
            stopSelf();
            return START_NOT_STICKY;
        }
        Log.i(TAG, "aether guard up — proceso de la app marcado foreground");
        // NOT_STICKY: con STICKY, si el sistema mataba el proceso el guard
        // resucitaba solo con la notificación "WARP activo" aunque el túnel
        // estuviera muerto. handleOnPause lo rearranca si hace falta.
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // El usuario quitó la app de recents: cerrar de verdad — matar
        // aether y el guardián. Sin esto el FGS mantendría el proceso vivo
        // (y el túnel) aunque el usuario cerrase la app.
        // killAetherProcess hace waitFor(3s) ×2 — ~6s en el hilo principal
        // justo al hacer swipe de recents: ANR. Va a un hilo propio.
        new Thread(() -> {
            try { CloudProxyPlugin.killAetherProcess(); } catch (Throwable ignored) {}
        }, "aether-task-removed").start();
        running = false;
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    @Override
    public android.os.IBinder onBind(Intent intent) { return null; }
}
