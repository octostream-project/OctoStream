// Copia de seguridad automática diaria (estilo WhatsApp, pero local):
// escribe el backup completo en Descargas/OctoStream/octostream-auto-<fecha>.json
// vía el plugin nativo, que conserva las 7 últimas y poda las viejas.
//
// Scheduling catch-up: se chequea al arrancar la app y cada hora mientras
// corre; si la última copia tiene más de 20h se hace una nueva. Android no
// garantiza timers en segundo plano sin WorkManager, así que "diario a las
// 12 de la noche" en la práctica es "la primera vez que la app está abierta
// después de que toque" — mismo modelo que WhatsApp cuando no abres la app.
//
// Una app de sincronización (Autosync for Google Drive, FolderSync…) puede
// subir la carpeta Download/OctoStream a la nube sin que OctoStream necesite
// credenciales OAuth propias.

import { isAndroidNative } from './platform.js'
import { ExoPlayer } from '@octostream/exo-player'
import { getItemSync, setItemSync } from './storage.js'
import { buildBackupJson } from './configBackup.js'

const LAST_KEY = 'octostream_autobackup_last'
const ENABLED_KEY = 'octostream_autobackup_enabled'
// 20h de margen: una copia "diaria" no se retrasa unos minutos cada día
// (con 24h exactas la copia iría derivando más tarde día a día).
const INTERVAL_MS = 20 * 60 * 60 * 1000
const CHECK_EVERY_MS = 60 * 60 * 1000
const STARTUP_DELAY_MS = 20000

export function isAutoBackupEnabled() {
  return getItemSync(ENABLED_KEY) !== 'false'
}

export function setAutoBackupEnabled(on) {
  setItemSync(ENABLED_KEY, on ? 'true' : 'false')
}

export function lastAutoBackupAt() {
  const v = parseInt(getItemSync(LAST_KEY) || '0', 10)
  return Number.isFinite(v) ? v : 0
}

export function autoBackupDue(now = Date.now()) {
  return isAutoBackupEnabled() && now - lastAutoBackupAt() >= INTERVAL_MS
}

function electronBackupWriter() {
  if (typeof window === 'undefined') return null
  const fn = window.octostream?.writeAutoBackup
  return typeof fn === 'function' ? fn : null
}

/** Android SAF/Descargas o Electron con el bridge writeAutoBackup. */
export function isAutoBackupSupported() {
  return isAndroidNative() || !!electronBackupWriter()
}

// Fuerza una copia ahora. Lanza si el plugin/bridge no confirma el guardado.
export async function runAutoBackupNow() {
  const content = buildBackupJson(null)
  if (isAndroidNative()) {
    const r = await ExoPlayer.writeAutoBackup({ content })
    if (!r?.saved) throw new Error('el plugin no confirmó el guardado')
    setItemSync(LAST_KEY, String(Date.now()))
    return r.filename || null
  }
  const write = electronBackupWriter()
  if (!write) throw new Error('copia automática no disponible en esta plataforma')
  // Contrato Electron: writeAutoBackup(jsonString) — a diferencia del plugin
  // Android, que recibe un objeto {content}.
  const r = await write(content)
  if (!r?.ok) throw new Error(r?.error || 'el escritorio no confirmó el guardado')
  setItemSync(LAST_KEY, String(Date.now()))
  return r.filename || r.path || 'copia local'
}

let inFlight = null

// Copia solo si toca (catch-up). Nunca lanza: un fallo se reintenta en el
// próximo chequeo sin molestar al usuario.
export async function maybeRunAutoBackup() {
  if (!isAutoBackupSupported() || !autoBackupDue()) return false
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      await runAutoBackupNow()
      return true
    } catch (e) {
      console.warn('[autoBackup] fallo, se reintentará:', e?.message || e)
      return false
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

let timer = null
let startTimeout = null

export function startAutoBackupScheduler() {
  if (timer || !isAutoBackupSupported()) return
  startTimeout = setTimeout(() => { maybeRunAutoBackup() }, STARTUP_DELAY_MS)
  timer = setInterval(() => { maybeRunAutoBackup() }, CHECK_EVERY_MS)
}

export function stopAutoBackupScheduler() {
  if (startTimeout) { clearTimeout(startTimeout); startTimeout = null }
  if (timer) { clearInterval(timer); timer = null }
}
