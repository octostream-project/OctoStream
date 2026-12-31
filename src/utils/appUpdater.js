// In-app updater: checks a version.json manifest on the repo, compares
// versionCode with the installed APK and drives download + install through
// the AppUpdater Capacitor plugin. Follows the FCTV model:
//   manifest {versionCode, versionName, minCode, apkUrl, sha256, notes}
//   minCode > installed  → forced update (no cancel)
// Web: no-op. Electron usa el bridge update:* del proceso principal.

import AppUpdater from '@optopus/app-updater'
import { isAndroidNative } from './platform.js'
import { httpGetJson } from './httpClient.js'

const UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/octostream-project/OctoStream/main/version.json'

let lastCheck = null

function desktopUpdateBridge() {
  if (typeof window === 'undefined') return null
  const api = window.octostream?.update
  return api && typeof api.check === 'function' ? api : null
}

/** Android o escritorio con bridge update:* disponible. */
export function isUpdateCheckSupported() {
  return isAndroidNative() || !!desktopUpdateBridge()
}

function normalizeDesktopUpdate(r) {
  const rawVersion = String(r?.version || r?.versionName || '').trim()
  const versionName = rawVersion.replace(/^v/i, '') || 'nueva'
  return {
    platform: 'desktop',
    available: true,
    version: rawVersion || versionName,
    versionName,
    notes: r?.notes || '',
    url: r?.url || '',
    downloadUrl: r?.downloadUrl || null,
    downloadSize: r?.downloadSize || 0,
    downloadName: r?.downloadName || '',
    sha256: r?.sha256 || null,
    force: false,
  }
}

/** Descarga el instalador de escritorio con progreso (paridad UpdateChecker). */
export async function downloadDesktopUpdate(update, onProgress) {
  const api = desktopUpdateBridge()
  if (!api) return { ok: false, error: 'actualizador de escritorio no disponible' }
  if (!update?.downloadUrl) {
    if (update?.url && typeof api.open === 'function') await api.open(update.url)
    return { ok: true, opened: true }
  }
  if (typeof api.download !== 'function') return { ok: false, error: 'descarga no soportada' }
  const off = typeof api.onProgress === 'function' && typeof onProgress === 'function'
    ? api.onProgress(onProgress)
    : null
  try {
    return await api.download({ url: update.downloadUrl })
  } finally {
    try { off?.() } catch { /* noop */ }
  }
}

/** Instala una descarga ya verificada por el proceso principal. */
export async function installDesktopUpdate(path) {
  const api = desktopUpdateBridge()
  if (!api || typeof api.install !== 'function') return { ok: false, error: 'instalador no disponible' }
  return api.install({ path })
}

/**
 * Returns an update descriptor when a newer version is published.
 * Android: {platform:'android', versionName, notes, apkUrl, sha256, force}
 * Electron: {platform:'desktop', versionName, notes, url, downloadUrl, ...}
 * or null when up-to-date / check fails / unsupported.
 */
export async function checkForUpdate({ manifestUrl = UPDATE_MANIFEST_URL, force = false } = {}) {
  if (!isAndroidNative()) {
    const api = desktopUpdateBridge()
    if (!api) return null
    if (force) lastCheck = null
    if (lastCheck && Date.now() - lastCheck < 60 * 60 * 1000) return null
    try {
      const r = await api.check()
      // Igual que Android: solo un check que llegó al servidor cuenta para
      // el throttle; sin red se reintenta en la próxima ocasión.
      if (!r?.error) lastCheck = Date.now()
      return r?.available ? normalizeDesktopUpdate(r) : null
    } catch {
      return null
    }
  }
  // Al menos 1h entre checks para no martillear el repo en cada arranque.
  // force: "Buscar actualización" manual en Ajustes — ignora el throttle.
  if (force) lastCheck = null
  if (lastCheck && Date.now() - lastCheck < 60 * 60 * 1000) return null
  try {
    // Cache-buster: raw.githubusercontent.com va detrás de Fastly con varios
    // minutos de caché — tras publicar una release el CDN seguía sirviendo el
    // manifiesto viejo y la app decía "ya estás en la última" con la nueva
    // ya subida. El query param no altera el archivo servido pero sí la clave
    // de caché del CDN.
    const bustedUrl = `${manifestUrl}${manifestUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
    const [manifest, app] = await Promise.all([
      httpGetJson(bustedUrl, { Accept: 'application/json' }),
      AppUpdater.getAppVersion(),
    ])
    if (!manifest || !app) return null
    // El throttle solo se marca con un check exitoso: si el fetch falla la
    // app no debe quedar silenciada una hora sin haber comprobado nada.
    lastCheck = Date.now()
    if (!(manifest.versionCode > app.versionCode)) return null
    // APK por ABI: el manifiesto puede llevar apkUrls{abi:url}+sha256s{abi:sha}.
    // Se prueban los ABIs del dispositivo en orden de preferencia; si el
    // manifiesto no tiene mapa (releases antiguas) se usa apkUrl/sha256.
    const abis = String(app.abis || '').split(',').filter(Boolean)
    let apkUrl = null
    let sha256 = ''
    if (manifest.apkUrls && typeof manifest.apkUrls === 'object') {
      const abi = abis.find(a => manifest.apkUrls[a])
      if (abi) {
        apkUrl = manifest.apkUrls[abi]
        sha256 = (manifest.sha256s && manifest.sha256s[abi]) || ''
      }
    }
    if (!apkUrl) {
      apkUrl = manifest.apkUrl
      sha256 = manifest.sha256 || ''
    }
    if (!apkUrl || !apkUrl.startsWith('https://')) return null
    // certSha256: huella del certificado que firma la nueva APK. Si difiere de
    // la firma instalada el update normal falla — hace falta reinstalar.
    let certSha256 = manifest.certSha256 || null
    let signatureMismatch = false
    if (certSha256) {
      const sig = await AppUpdater.getAppSignature().catch(() => null)
      signatureMismatch = Boolean(sig?.sha256) && sig.sha256 !== certSha256.toLowerCase()
    }
    return {
      platform: 'android',
      available: true,
      versionCode: manifest.versionCode,
      versionName: manifest.versionName || String(manifest.versionCode),
      notes: manifest.notes || '',
      apkUrl,
      sha256,
      certSha256,
      signatureMismatch,
      force: (manifest.minCode || 0) > app.versionCode,
    }
  } catch {
    return null
  }
}

export { AppUpdater }
