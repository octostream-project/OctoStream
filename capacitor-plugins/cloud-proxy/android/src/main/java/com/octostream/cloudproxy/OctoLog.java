package com.octostream.cloudproxy;

import android.util.Log;

/**
 * Logger unificado estilo Kodi: un solo tag "OctoStream" para toda la app
 * (filtrado trivial: `adb logcat -s OctoStream:V`), mensajes en frases
 * legibles con contexto clave=valor al final.
 *
 * Formato:  COMPONENTE | frase legible | clave=valor clave=valor
 * Ejemplo:  WARP | túnel activo | proto=gool salida=es proxy=127.0.0.1:1819 en=6.1s
 *
 * Niveles: d/i/w/e mapean a los de android.util.Log. Los mensajes van en
 * español claro: el log lo lee el usuario final para diagnosticar.
 *
 * Además de logcat, cada línea cae en un ring buffer en memoria (las
 * últimas RING_CAP) — es lo que alimenta el visor de logs de Ajustes.
 * Android no deja leer logcat sin permiso de sistema ni siquiera para el
 * proceso propio, así que el buffer interno es la única vía limpia.
 * Memoria acotada: ~1000 líneas × ~120 chars ≈ 120KB, despreciable.
 */
final class OctoLog {
    static final String TAG = "OctoStream";
    private static final int RING_CAP = 1000;
    private static final String[] ring = new String[RING_CAP];
    private static int ringHead = 0;   // próxima posición de escritura
    private static int ringCount = 0;  // entradas válidas (<= RING_CAP)

    private OctoLog() {}

    private static void add(String level, String comp, String msg) {
        String line = new java.text.SimpleDateFormat("MM-dd HH:mm:ss.SSS", java.util.Locale.US)
                .format(new java.util.Date())
                + " " + level + " " + comp + " | " + msg;
        synchronized (ring) {
            ring[ringHead] = line;
            ringHead = (ringHead + 1) % RING_CAP;
            if (ringCount < RING_CAP) ringCount++;
        }
    }

    /** Volcado cronológico del buffer para el visor de Ajustes. */
    static String dump() {
        StringBuilder sb = new StringBuilder(ringCount * 100);
        synchronized (ring) {
            for (int i = 0; i < ringCount; i++) {
                int idx = ringCount < RING_CAP ? i : (ringHead + i) % RING_CAP;
                if (ring[idx] != null) sb.append(ring[idx]).append('\n');
            }
        }
        return sb.toString();
    }

    static void d(String comp, String msg) { Log.d(TAG, comp + " | " + msg); add("D", comp, msg); }
    static void i(String comp, String msg) { Log.i(TAG, comp + " | " + msg); add("I", comp, msg); }
    static void w(String comp, String msg) { Log.w(TAG, comp + " | " + msg); add("W", comp, msg); }
    static void e(String comp, String msg) { Log.e(TAG, comp + " | " + msg); add("E", comp, msg); }
    static void e(String comp, String msg, Throwable t) { Log.e(TAG, comp + " | " + msg, t); add("E", comp, msg); }

    /** Formatea milisegundos como "4.2s" o "1m12s" para contextos de timing. */
    static String secs(long ms) {
        if (ms < 60000) return String.format(java.util.Locale.US, "%.1fs", ms / 1000.0);
        return (ms / 60000) + "m" + ((ms % 60000) / 1000) + "s";
    }
}
