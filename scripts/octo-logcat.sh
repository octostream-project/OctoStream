#!/usr/bin/env bash
# octo-logcat.sh — lee los logs de OctoStream en vivo, estilo Kodi.
#
# Uso:
#   scripts/octo-logcat.sh            # narrativa completa en vivo (Ctrl+C para salir)
#   scripts/octo-logcat.sh -e         # solo warnings y errores
#   scripts/octo-logcat.sh -f fichero # además guarda todo en fichero
#   scripts/octo-logcat.sh -d         # vuelca el buffer actual y sale (no sigue en vivo)
#
# Todos los eventos de la app salen por el tag unificado "OctoStream" con
# formato:   COMPONENTE | frase legible | clave=valor
# Componentes: WARP (túnel Cloudflare), GUARD (servicio guardián),
# PLAY (player nativo), APP/STREAMS/PLAYER… (narrativa JS de la app).

LEVEL="V"
OUTFILE=""
DUMP_ONLY=""
while getopts "edf:" opt; do
  case $opt in
    e) LEVEL="W" ;;           # warnings+errores solamente
    f) OUTFILE="$OPTARG" ;;
    d) DUMP_ONLY="-d" ;;
  esac
done

if ! adb devices 2>/dev/null | grep -q "device$"; then
  echo "No hay ningún dispositivo adb conectado." >&2
  exit 1
fi

# -v threadtime: fecha + hora + nivel + tag, sin el pid noise.
# El filtro -s OctoStream deja fuera el ruido del resto del sistema.
if [ -n "$OUTFILE" ]; then
  adb logcat $DUMP_ONLY -v threadtime -s "OctoStream:$LEVEL" | tee "$OUTFILE"
else
  adb logcat $DUMP_ONLY -v threadtime -s "OctoStream:$LEVEL"
fi
