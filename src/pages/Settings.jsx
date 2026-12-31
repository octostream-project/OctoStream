import { useState, useRef, useCallback, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Palette, Settings as SettingsIcon, Key, Check, ExternalLink, AlertCircle, Captions, Monitor, Play, ArrowUp, ArrowDown, Languages, Download, Globe, Image, RefreshCw, Puzzle, ChevronRight, Magnet, List, TrendingUp, Users, Search, Cloud } from 'lucide-react'
import { invalidateImageQuality } from '../plugins/builtIn/tmdb.js'
import { traktDeviceCode, traktDeviceToken, traktMe, clearTraktTokens, getTraktToken } from '../plugins/builtIn/extProviders.js'
import OctoLoader from '../components/OctoLoader.jsx'
import Toggle from '../components/ui/Toggle.jsx'
import PasswordInput from '../components/ui/PasswordInput.jsx'
import Modal from '../components/ui/Modal.jsx'
import LogViewer from '../components/LogViewer.jsx'
import SyncDevices from '../components/SyncDevices.jsx'
import { isAndroidNative, isElectron, isAndroidTv } from '../utils/platform.js'
import { CloudProxy } from '../utils/cloudProxy.js'
import { refreshWarpStatus, subscribeWarpStatus, getWarpDetails, warpStrictEnabled, checkIpLeak } from '../utils/warpStatus.js'
import { getUiScale, setUiScale } from '../utils/uiScale.js'
import { checkForUpdate, isUpdateCheckSupported, downloadDesktopUpdate, installDesktopUpdate } from '../utils/appUpdater.js'
import { exportSettings, importSettings, BACKUP_CATEGORIES } from '../utils/configBackup.js'
import { useStore } from '../store/useStore.js'
import { isAutoBackupEnabled, setAutoBackupEnabled, lastAutoBackupAt, runAutoBackupNow, maybeRunAutoBackup, isAutoBackupSupported } from '../utils/autoBackup.js'
import { getItemSync, setItemSync, removeItemSync } from '../utils/storage.js'
import { httpGetJson } from '../utils/httpClient.js'
import { invalidateLangPriority } from '../utils/streamMeta.js'
import { getSubStyle, saveSubStyle } from '../utils/subStyle.js'
import ProfileSettings from '../components/ProfileSettings.jsx'
import AppearanceSettings from '../components/AppearanceSettings.jsx'
import {
  HOME_THEMES, BACKGROUNDS,
  getHomeTheme, setHomeTheme,
  getBackground, setBackground,
  getBackgroundShown, setBackgroundShown,
  getBackgroundIntensity, setBackgroundIntensity, subscribeAppearance,
} from '../utils/appearance.js'

const LANG_LABELS = {
  ESP: 'Castellano',
  LAT: 'Latino',
  SUB: 'Vose / Subtitulado',
  ENG: 'Inglés',
}

function getDefaultLangPriority() {
  try {
    const saved = JSON.parse(getItemSync('octostream_lang_priority') || '[]')
    if (Array.isArray(saved) && saved.length === 4) return saved
  } catch { /* ignorado */ }
  return ['ESP', 'LAT', 'SUB', 'ENG']
}


// Pestañas reorganizadas: ids antiguos redirigidos para no romper enlaces
// guardados (p.ej. el Sidebar que abre 'profiles').
const LEGACY_TAB_IDS = {
  autoplay: 'playback',
  apis: 'accounts',
  sync: 'devices',
  misc: 'system',
}

const TABS = [
  { id: 'general', name: 'General', icon: Monitor },
  { id: 'appearance', name: 'Apariencia', icon: Palette },
  { id: 'playback', name: 'Reproducción', icon: Play },
  { id: 'subs', name: 'Subtítulos', icon: Captions },
  { id: 'buscador', name: 'Buscador', icon: Search },
  { id: 'accounts', name: 'Cuentas', icon: Key },
  { id: 'profiles', name: 'Perfiles', icon: Users },
  { id: 'red', name: 'Red', icon: Globe },
  { id: 'devices', name: 'Dispositivos', icon: RefreshCw },
  { id: 'system', name: 'Sistema', icon: SettingsIcon },
]

export default function Settings() {
  const navigate = useNavigate()
  const location = useLocation()
  const [activeTab, setActiveTab] = useState(() => {
    const requested = location.state?.settingsTab
    return LEGACY_TAB_IDS[requested] || requested || 'general'
  })
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateMsg, setUpdateMsg] = useState('')
  const [desktopUpdate, setDesktopUpdate] = useState(null)
  const [desktopUpdatePhase, setDesktopUpdatePhase] = useState('prompt') // prompt | downloading | install | error
  const [desktopUpdatePct, setDesktopUpdatePct] = useState(0)
  const [desktopUpdateError, setDesktopUpdateError] = useState('')
  const desktopUpdateFile = useRef(null)
  const [backupMsg, setBackupMsg] = useState('')
  const [autoBkEnabled, setAutoBkEnabled] = useState(() => isAutoBackupEnabled())
  const [autoBkMsg, setAutoBkMsg] = useState('')
  const [backupCats, setBackupCats] = useState(() => Object.fromEntries(BACKUP_CATEGORIES.map(c => [c.id, true])))

  // Móvil y Android TV: las pestañas horizontales quedan mal en pantallas
  // estrechas o con mando — se usa un menú de secciones (lista vertical de
  // tarjetas grandes) con vista de detalle y Back para volver al menú.
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  )
  const menuLayout = isMobile || isAndroidTv()
  const [mobileMenu, setMobileMenu] = useState(true)
  const [uiScale, setUiScalePct] = useState(() => getUiScale() || 100)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const onChange = () => setIsMobile(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // En móvil/TV, el Back del sistema (gesto/botón/mando) vuelve al menú de
  // secciones en vez de salir de Ajustes.
  useEffect(() => {
    if (!menuLayout || mobileMenu) return
    const onBack = event => {
      if (event.key !== 'Back' && event.key !== 'Escape') return
      event.preventDefault()
      setMobileMenu(true)
      document.body.dataset.backConsumed = 'true'
    }
    document.addEventListener('keydown', onBack)
    return () => document.removeEventListener('keydown', onBack)
  }, [menuLayout, mobileMenu])

  const [subStyle, setSubStyle] = useState(() => getSubStyle())
  // Subtítulos en español automáticos cuando el audio no es español
  // (pipeline: OpenSubtitles → traducción IA → transcripción — duck.ai,
  // sin clave extra).
  const [autoSubs, setAutoSubs] = useState(getItemSync('octostream_autosubs') !== 'false')
  const updSubStyle = patch => {
    const next = { ...subStyle, ...patch }
    setSubStyle(next)
    saveSubStyle(patch)
  }

  // Catálogos temáticos externos (Trakt)
  const [traktKey, setTraktKey] = useState(getItemSync('octostream_trakt_key') || '')
  const [traktSecret, setTraktSecret] = useState(getItemSync('octostream_trakt_secret') || '')
  const [traktLists, setTraktLists] = useState(getItemSync('octostream_trakt_lists') || '')
  const [traktSaved, setTraktSaved] = useState(false)
  const [traktError, setTraktError] = useState('')
  const [traktUser, setTraktUser] = useState(getItemSync('octostream_trakt_user') || '')

  // PIN flow state (Trakt OAuth device)
  const [traktPin, setTraktPin] = useState(null) // { userCode, verificationUrl, expiresIn, deviceCode }
  const [traktPinLoading, setTraktPinLoading] = useState(false)
  const [traktPinError, setTraktPinError] = useState('')
  const traktPinTimerRef = useRef(null)
  const traktPinPollingRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => () => { mountedRef.current = false }, [])



  // Clear PIN polling interval on unmount
  useEffect(() => {
    return () => {
      if (traktPinTimerRef.current) clearInterval(traktPinTimerRef.current)
    }
  }, [])

  // Screensaver settings
  const [ssEnabled, setSsEnabled] = useState(getItemSync('octostream_screensaver_enabled') !== 'false')
  const [ssTimeout, setSsTimeout] = useState(parseInt(getItemSync('octostream_screensaver_timeout') || '5', 10))

  // WARP VPN state
  const [vpnStatus, setVpnStatus] = useState('disconnected') // disconnected | connecting | connected
  const [vpnError, setVpnError] = useState('')
  const [warpStrict, setWarpStrict] = useState(warpStrictEnabled())
  // Salida WARP: 'auto' = colo cercano (tu país); 'random' = segundo salto
  // (WARP-en-WARP, otro país cualquiera); o país fijado que el propio
  // aether verifica contra el trace de Cloudflare antes de aceptar el túnel.
  const [warpExitLoc, setWarpExitLoc] = useState(getItemSync('octostream_warp_exit') || 'auto')
  const [leakTest, setLeakTest] = useState(null) // null | {busy:true} | {tunnel, direct}
  const [leakBusy, setLeakBusy] = useState(false)
  const [imgQuality, setImgQuality] = useState(getItemSync('octostream_image_quality') || 'medium')
  const [ssSaved, setSsSaved] = useState(false)

  // Autoplay settings
  const [autoplayEnabled, setAutoplayEnabled] = useState(getItemSync('octostream_autoplay') !== 'false')
  // Auto next episode: si está activo, al terminar un episodio se reproduce
  // automáticamente el siguiente. Si está desactivado, el usuario debe elegir
  // manualmente. Se guarda en localStorage y se lee desde VideoPlayer/Details.
  const [autoNextEp, setAutoNextEp] = useState(getItemSync('octostream_auto_next_ep') !== 'false')

  // Language priority settings
  const [langPriority, setLangPriority] = useState(getDefaultLangPriority())

  // Búsquedas torrent (DonTorrent, GranTorrent, SubTorrents). Apagado = los
  // sitios torrent no se consultan ni emiten streams.
  const [torrentSearch, setTorrentSearch] = useState(getItemSync('octostream_torrent_search') !== 'false')
  // FlareSolverr self-hosted (opcional): solver Cloudflare/Turnstile con
  // Chrome real — desbloquea webs con challenge interactivo.
  const [flareUrl, setFlareUrl] = useState(getItemSync('octostream_flaresolverr_url') || '')
  const [flareKey, setFlareKey] = useState(getItemSync('octostream_flaresolverr_key') || '')

  // Cinubo (plurtasko): login-wall total — email+contraseña hace el login
  // por HTTP; si el sitio pide el código de dispositivo solo hay que
  // teclearlo en el WebView que se abre al usar el canal.
  const [cinuboEmail, setCinuboEmail] = useState(getItemSync('octostream_cinubo_email') || '')
  const [cinuboPass, setCinuboPass] = useState(getItemSync('octostream_cinubo_pass') || '')
  const [cinuboSaved, setCinuboSaved] = useState(false)
  // Verificación en vivo contra el sitio: null | 'checking' | 'ok' |
  // 'device' | 'invalid' | 'unreachable' (ver cinubo.js testCredentials).
  const [cinuboCheck, setCinuboCheck] = useState(null)
  const [cinuboRegistering, setCinuboRegistering] = useState(false)
  const [cinuboPwResetting, setCinuboPwResetting] = useState(false)

  const handleScreensaverSave = () => {
    setItemSync('octostream_screensaver_enabled', ssEnabled ? 'true' : 'false')
    setItemSync('octostream_screensaver_timeout', String(ssTimeout))
    setSsSaved(true)
    setTimeout(() => setSsSaved(false), 2000)
  }

  const handleTraktSave = async () => {
    setTraktError('')
    const key = traktKey.trim()
    if (!key) {
      removeItemSync('octostream_trakt_key')
    } else {
      // Trakt valida el Client ID consultando un endpoint público con los headers.
      try {
        await httpGetJson('https://api.trakt.tv/movies/trending?limit=1', {
          'trakt-api-version': '2',
          'trakt-api-key': key,
        }, AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined)
      } catch (e) {
        if (e?.httpStatus === 401 || e?.httpStatus === 403) {
          setTraktError('Client ID inválido. Verifícalo en trakt.tv/oauth/applications')
        } else {
          setTraktError('No se pudo verificar el Client ID. Revisa tu conexión.')
        }
        return
      }
      setItemSync('octostream_trakt_key', key)
    }
    const secret = traktSecret.trim()
    if (secret) setItemSync('octostream_trakt_secret', secret)
    else removeItemSync('octostream_trakt_secret')
    const lists = traktLists.trim()
    if (lists) setItemSync('octostream_trakt_lists', lists)
    else removeItemSync('octostream_trakt_lists')
    setTraktSaved(true)
    setTimeout(() => setTraktSaved(false), 2000)
  }


  // Refleja el estado real del túnel WARP/Aether (también si se conecta o cae
  // desde otra pantalla). No pisa 'connecting' mientras el handshake arranca.
  useEffect(() => {
    return subscribeWarpStatus(connected => {
      setVpnStatus(prev => connected ? 'connected' : prev === 'connecting' ? prev : 'disconnected')
    })
  }, [])

  // Detalle del túnel para el indicador (transporte, guardián, caídas).
  // Poll cada 10s mientras WARP está activo — es info de diagnóstico,
  // no necesita ser instantáneo.
  const [warpDetails, setWarpDetails] = useState(null)
  useEffect(() => {
    if (vpnStatus === 'disconnected') return // el render ya oculta datos viejos
    let alive = true
    const poll = async () => {
      const d = await getWarpDetails()
      if (alive && d) setWarpDetails(d)
    }
    poll()
    const t = setInterval(poll, 10000)
    return () => { alive = false; clearInterval(t) }
  }, [vpnStatus])

  const toggleVpn = async () => {
    if (vpnStatus === 'connecting') return
    setVpnError('')
    try {
      if (vpnStatus === 'connected') {
        // Desconexión solo de sesión: WARP es siempre-activo y volverá a
        // conectarse solo en el próximo arranque o al volver a foreground.
        await CloudProxy.disconnect()
        await refreshWarpStatus()
        setVpnStatus('disconnected')
      } else {
        setVpnStatus('connecting')
        await CloudProxy.connect({ exitLoc: warpExitLoc })
        // El handshake puede tardar (hasta ~3min en modo doble salto la
        // primera vez): sondea el estado mientras el nativo lo reporta.
        for (let i = 0; i < 60; i++) {
          if (!mountedRef.current) return
          const st = await CloudProxy.getStatus().catch(() => ({}))
          if (st?.connected) {
            await refreshWarpStatus().catch(() => false)
            setVpnStatus('connected'); return
          }
          if (!st?.connecting && i > 0) break // falló el handshake
          await new Promise(r => setTimeout(r, 1000))
        }
        if (!mountedRef.current) return
        await refreshWarpStatus().catch(() => false)
        setVpnStatus('disconnected')
        setVpnError('WARP no conectó — comprueba la red e inténtalo de nuevo')
      }
    } catch (e) {
      setVpnError(e?.message || 'Error con WARP')
      setVpnStatus('disconnected')
    }
  }

  const toggleWarpStrict = () => {
    const next = !warpStrict
    setWarpStrict(next)
    setItemSync('octostream_warp_strict', next ? 'true' : 'false')
    CloudProxy.setStrictMode(next).catch(() => {})
  }

  const changeWarpExit = async (id) => {
    setWarpExitLoc(id)
    setItemSync('octostream_warp_exit', id)
    // Con el túnel vivo el cambio solo aplica reconectando — la
    // reconexión pasa por el mismo path que toggleVpn (con el nuevo modo).
    if (vpnStatus === 'connected') {
      setVpnError('')
      try {
        await CloudProxy.disconnect()
        setVpnStatus('connecting')
        await CloudProxy.connect({ exitLoc: id })
        for (let i = 0; i < 60; i++) {
          if (!mountedRef.current) return
          const st = await CloudProxy.getStatus().catch(() => ({}))
          if (st?.connected) {
            await refreshWarpStatus().catch(() => false)
            setVpnStatus('connected'); return
          }
          if (!st?.connecting && i > 0) break
          await new Promise(r => setTimeout(r, 1000))
        }
        if (!mountedRef.current) return
        await refreshWarpStatus().catch(() => false)
        setVpnStatus('disconnected')
        setVpnError('WARP no conectó con esa salida — prueba otra')
      } catch (e) {
        setVpnError(e?.message || 'Error con WARP')
        setVpnStatus('disconnected')
      }
    }
  }

  const runLeakTest = async () => {
    setLeakBusy(true)
    try {
      setLeakTest(await checkIpLeak())
    } catch (e) {
      setLeakTest({ error: e?.message || 'falló la prueba' })
    }
    setLeakBusy(false)
  }

  // --- Trakt PIN flow (OAuth device auth) ---
  // Necesita Client ID guardado; el Secret se usa para canjear el código.
  const handleTraktPinStart = useCallback(async () => {
    setTraktPinError('')
    const key = traktKey.trim() || getItemSync('octostream_trakt_key') || ''
    const secret = traktSecret.trim() || getItemSync('octostream_trakt_secret') || ''
    if (!key || !secret) {
      setTraktPinError('Guarda primero el Client ID y el Client Secret')
      return
    }
    setItemSync('octostream_trakt_key', key)
    setItemSync('octostream_trakt_secret', secret)
    setTraktPinLoading(true)
    setTraktPin(null)
    if (traktPinTimerRef.current) clearInterval(traktPinTimerRef.current)
    try {
      const dc = await traktDeviceCode(key)
      setTraktPin(dc)
      const startTime = Date.now()
      traktPinTimerRef.current = setInterval(async () => {
        if (traktPinPollingRef.current) return
        if (Date.now() - startTime > dc.expiresIn * 1000) {
          clearInterval(traktPinTimerRef.current)
          setTraktPinError('El código ha expirado')
          setTraktPin(null)
          setTraktPinLoading(false)
          return
        }
        traktPinPollingRef.current = true
        try {
          const result = await traktDeviceToken(dc.deviceCode, key, secret)
          if (result?.access_token) {
            clearInterval(traktPinTimerRef.current)
            setTraktPin(null)
            setTraktPinLoading(false)
            const me = await traktMe().catch(() => null)
            setTraktUser(me?.username || 'conectado')
          }
        } catch (e) {
          clearInterval(traktPinTimerRef.current)
          setTraktPinError(e?.message || 'Error al verificar el código')
          setTraktPin(null)
          setTraktPinLoading(false)
        } finally {
          traktPinPollingRef.current = false
        }
      }, dc.interval * 1000)
    } catch (e) {
      setTraktPinError(e?.message || 'Error al obtener el código')
      setTraktPinLoading(false)
    }
  }, [traktKey, traktSecret])

  const handleTraktPinCancel = useCallback(() => {
    if (traktPinTimerRef.current) clearInterval(traktPinTimerRef.current)
    setTraktPin(null)
    setTraktPinLoading(false)
  }, [])

  const handleTraktDisconnect = useCallback(() => {
    clearTraktTokens()
    setTraktUser('')
  }, [])

  const handleCinuboSave = async () => {
    const email = cinuboEmail.trim()
    if (email && cinuboPass) {
      setItemSync('octostream_cinubo_email', email)
      setItemSync('octostream_cinubo_pass', cinuboPass)
    } else {
      removeItemSync('octostream_cinubo_email')
      removeItemSync('octostream_cinubo_pass')
      setCinuboCheck(null)
      setCinuboSaved(true)
      setTimeout(() => setCinuboSaved(false), 2000)
      return
    }
    setCinuboSaved(true)
    setTimeout(() => setCinuboSaved(false), 2000)
    // Verificación en vivo contra el sitio — las credenciales solo se
    // usan en Android (el canal es Android-only); en otras plataformas
    // el test no puede correr y se informa como inalcanzable.
    setCinuboCheck('checking')
    try {
      const { testCinuboCredentials } = await import('../plugins/bundled/plurtasko/channels/cinubo.js')
      const result = await testCinuboCredentials(email, cinuboPass,
        AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined)
      setCinuboCheck(result)
    } catch {
      setCinuboCheck('unreachable')
    }
  }

  const handleCinuboRegister = async () => {
    if (cinuboRegistering) return
    setCinuboRegistering(true)
    try {
      const { openCinuboRegister } = await import('../plugins/bundled/plurtasko/channels/cinubo.js')
      const res = await openCinuboRegister()
      if (res?.authenticated) setCinuboCheck('ok')
    } catch { /* el cierre manual no es error */ }
    setCinuboRegistering(false)
  }

  const handleCinuboPasswordReset = async () => {
    if (cinuboPwResetting) return
    setCinuboPwResetting(true)
    try {
      const { openCinuboPasswordReset } = await import('../plugins/bundled/plurtasko/channels/cinubo.js')
      // El email guardado se pre-rellena solo en la página (y se auto-clicka
      // el enlace de recuperación) — el usuario no tiene que teclear nada.
      await openCinuboPasswordReset(cinuboEmail.trim())
    } catch { /* el cierre manual no es error */ }
    setCinuboPwResetting(false)
  }

  const closeDesktopUpdate = () => {
    setDesktopUpdate(null)
    setDesktopUpdatePhase('prompt')
    setDesktopUpdateError('')
    setDesktopUpdatePct(0)
  }

  const handleManualUpdateCheck = async () => {
    setCheckingUpdate(true)
    setUpdateMsg('')
    try {
      const u = await checkForUpdate({ force: true })
      if (u?.platform === 'desktop') {
        // El UpdateChecker de escritorio auto-chequea al arrancar pero no
        // tiene canal externo de reapertura; aquí se reutiliza la superficie
        // común de appUpdater con el mismo flujo visual de descarga/instalación.
        setDesktopUpdateError('')
        setDesktopUpdatePct(0)
        setDesktopUpdatePhase('prompt')
        setDesktopUpdate(u)
      } else if (u) {
        window.dispatchEvent(new CustomEvent('octostream:show-update', { detail: u }))
      } else {
        setUpdateMsg('Ya estás en la última versión')
      }
    } catch {
      setUpdateMsg('No se pudo comprobar — revisa la conexión')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const startDesktopUpdateDownload = async () => {
    if (!desktopUpdate) return
    setDesktopUpdatePhase('downloading')
    setDesktopUpdatePct(0)
    setDesktopUpdateError('')
    try {
      const r = await downloadDesktopUpdate(desktopUpdate, p => {
        if (p?.percent >= 0) setDesktopUpdatePct(p.percent)
      })
      if (r?.ok && r.path) {
        desktopUpdateFile.current = r.path
        setDesktopUpdatePhase('install')
      } else if (r?.ok && r.opened) {
        closeDesktopUpdate()
      } else {
        setDesktopUpdateError(r?.error || 'La descarga falló')
        setDesktopUpdatePhase('error')
      }
    } catch (e) {
      setDesktopUpdateError(String(e?.message || e))
      setDesktopUpdatePhase('error')
    }
  }

  const startDesktopUpdateInstall = async () => {
    const r = await installDesktopUpdate(desktopUpdateFile.current)
    if (!r?.ok) {
      if (r?.manual) {
        window.octostream?.update?.open?.(desktopUpdate?.url)
        closeDesktopUpdate()
      } else {
        setDesktopUpdateError(r?.error || 'No se pudo instalar')
        setDesktopUpdatePhase('error')
      }
      return
    }
    closeDesktopUpdate()
  }

  const leakApp = leakTest?.app || leakTest?.tunnel

  return (
    <div className="p-4 lg:p-6 max-w-2xl settings-page">
      {!menuLayout && (
      <div className="flex items-center gap-3 mb-6">
        <SettingsIcon className="text-primary-500" size={28} />
        <h1 className="text-2xl font-bold text-white">Configuración</h1>
      </div>
      )}

      {/* Móvil/TV: menú de secciones a pantalla completa */}
      {menuLayout && mobileMenu && (
        <div className="space-y-2">
          {menuLayout && !isMobile && (
            <h1 className="text-2xl font-bold text-white mb-4 flex items-center gap-3">
              <SettingsIcon className="text-primary-500" size={28} /> Configuración
            </h1>
          )}
          {TABS.map(tab => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                data-tv-item
                onClick={() => { setActiveTab(tab.id); setMobileMenu(false) }}
                className="w-full flex items-center gap-3 p-4 bg-dark-800 rounded-xl border border-dark-700 text-left active:bg-dark-700 focus:bg-dark-700 focus:border-primary-500 focus:outline-none"
              >
                <div className="w-9 h-9 bg-primary-600/20 rounded-lg flex items-center justify-center shrink-0">
                  <Icon className="text-primary-400" size={20} />
                </div>
                <span className="flex-1 text-white font-medium">{tab.name}</span>
                <ChevronRight size={18} className="text-dark-500" />
              </button>
            )
          })}
        </div>
      )}

      {(!menuLayout || !mobileMenu) && (
      <div className="settings-body">
      {/* Móvil/TV: nombre de la sección + botón Menú (Back también vuelve) */}
      {menuLayout && (() => {
        const tab = TABS.find(t => t.id === activeTab)
        return (
          <div className="flex items-center gap-3 mb-3">
            <button
              type="button"
              data-tv-item
              onClick={() => setMobileMenu(true)}
              className="rounded-lg p-1.5 text-dark-300 hover:text-white hover:bg-dark-700 focus:bg-dark-700 focus:text-white focus:outline-none"
              aria-label="Volver al menú de ajustes"
            >
              <ChevronRight size={20} className="rotate-180" />
            </button>
            <h2 className="text-base font-semibold text-white">{tab?.name}</h2>
          </div>
        )
      })()}
      {/* Tabs — fila horizontal bajo el título (no en móvil/TV: van por menú) */}
      {!menuLayout && (
      <div className="settings-tabs flex gap-2 mb-6 border-b border-dark-700 overflow-x-auto whitespace-nowrap" data-tv-row>
        {TABS.map((tab, idx) => {
          const Icon = tab.icon
          const isActive = activeTab === tab.id
          return (
            <button
              key={tab.id}
              tabIndex={0}
              data-tv-item
              {...(idx === 0 ? { 'data-tv-initial': true } : {})}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 shrink-0 ${
                isActive
                  ? 'text-primary-400 border-primary-500'
                  : 'text-dark-400 border-transparent hover:text-white hover:border-dark-600'
              }`}
            >
              <Icon size={18} />
              {tab.name}
            </button>
          )
        })}
      </div>
      )}

      <div className="settings-content">
      {/* Tab: Apariencia — tema, fondos, acentos y calidad de imágenes */}
      {activeTab === 'appearance' && (
        <div className="space-y-6">
          <AppearanceSettings />
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Image className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Calidad de imágenes</h3>
                <p className="text-dark-400 text-sm">
                  Baja la resolución de pósters y fondos para ahorrar datos y memoria
                </p>
              </div>
            </div>

            <div className="flex gap-2">
              {[['high', 'Alta'], ['medium', 'Media'], ['low', 'Baja']].map(([value, label]) => (
                <button
                  key={value}
                  data-tv-card
                  onClick={() => {
                    setImgQuality(value)
                    setItemSync('octostream_image_quality', value)
                    invalidateImageQuality()
                  }}
                  className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    imgQuality === value ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'playback' && (
        <div className="space-y-6">
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Play className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Reproducción automática</h3>
                <p className="text-dark-400 text-sm">
                  Reproduce automáticamente el siguiente episodio al terminar
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm text-dark-300">Activar autoplay de episodios</span>
                <Toggle
                  checked={autoplayEnabled}
                  label="Activar autoplay de episodios"
                  onChange={newVal => {
                    setAutoplayEnabled(newVal)
                    setItemSync('octostream_autoplay', newVal ? 'true' : 'false')
                  }}
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer pt-3 border-t border-dark-700/50">
                <div>
                  <span className="text-sm text-dark-300 block">Cambio automático de capítulo</span>
                  <span className="text-xs text-dark-500">Al terminar un episodio, reproduce el siguiente automáticamente</span>
                </div>
                <Toggle
                  checked={autoNextEp}
                  label="Cambio automático de capítulo"
                  onChange={newVal => {
                    setAutoNextEp(newVal)
                    setItemSync('octostream_auto_next_ep', newVal ? 'true' : 'false')
                  }}
                />
              </label>
            </div>
          </div>

          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Languages className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Prioridad de idioma</h3>
                <p className="text-dark-400 text-sm">
                  Orden en el que se seleccionan los enlaces al reproducir
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {langPriority.map((lang, idx) => (
                <div key={lang} className="flex items-center gap-3 bg-dark-700/50 rounded-lg p-3">
                  <span className="text-xs text-dark-400 font-mono w-6 text-center">{idx + 1}º</span>
                  <span className="flex-1 text-sm text-white font-medium">{LANG_LABELS[lang] || lang}</span>
                  <div className="flex gap-1">
                    <button
                      tabIndex={0}
                      onClick={() => {
                        if (idx === 0) return
                        const newArr = [...langPriority]
                        ;[newArr[idx - 1], newArr[idx]] = [newArr[idx], newArr[idx - 1]]
                        setLangPriority(newArr)
                        setItemSync('octostream_lang_priority', JSON.stringify(newArr))
                        invalidateLangPriority()
                      }}
                      disabled={idx === 0}
                      className={`p-1.5 rounded ${idx === 0 ? 'text-dark-600 cursor-not-allowed' : 'text-dark-300 hover:bg-dark-600 hover:text-white'}`}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      tabIndex={0}
                      onClick={() => {
                        if (idx === langPriority.length - 1) return
                        const newArr = [...langPriority]
                        ;[newArr[idx + 1], newArr[idx]] = [newArr[idx], newArr[idx + 1]]
                        setLangPriority(newArr)
                        setItemSync('octostream_lang_priority', JSON.stringify(newArr))
                        invalidateLangPriority()
                      }}
                      disabled={idx === langPriority.length - 1}
                      className={`p-1.5 rounded ${idx === langPriority.length - 1 ? 'text-dark-600 cursor-not-allowed' : 'text-dark-300 hover:bg-dark-600 hover:text-white'}`}
                    >
                      <ArrowDown size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-dark-500 text-xs mt-3">
              Al reproducir, se elegirá automáticamente el primer enlace disponible según este orden.
            </p>
          </div>
        </div>
      )}

      {/* Tab: Cuentas — todas las API keys y credenciales de catálogo */}
      {activeTab === 'accounts' && (
        <div className="space-y-6">
          {/* Trakt Client ID */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <TrendingUp className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Trakt Client ID</h3>
                <p className="text-dark-400 text-sm">
                  Habilita tendencias y listas públicas de Trakt.tv
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <Key size={14} />
                  Client ID
                </label>
                <PasswordInput
                  value={traktKey}
                  onChange={e => setTraktKey(e.target.value)}
                  placeholder="Introduce tu Trakt Client ID"
                  className="input w-full"
                  onKeyDown={e => e.key === 'Enter' && handleTraktSave()}
                />
              </div>

              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <Key size={14} />
                  Client Secret <span className="text-dark-500">(para conectar tu cuenta)</span>
                </label>
                <PasswordInput
                  value={traktSecret}
                  onChange={e => setTraktSecret(e.target.value)}
                  placeholder="Introduce tu Trakt Client Secret"
                  className="input w-full"
                  onKeyDown={e => e.key === 'Enter' && handleTraktSave()}
                />
              </div>

              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <List size={14} />
                  Listas públicas (opcional)
                </label>
                <input
                  type="text"
                  value={traktLists}
                  onChange={e => setTraktLists(e.target.value)}
                  placeholder="usuario/slug, usuario/slug2:Nombre"
                  className="input w-full"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                />
                <p className="text-dark-500 text-xs mt-1">
                  Separadas por coma. Ej: trakt/most-anticipated-movies
                </p>
              </div>

              {traktError && (
                <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                  <AlertCircle size={16} />
                  {traktError}
                </div>
              )}

              {traktSaved && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Configuración guardada correctamente
                </div>
              )}

              <button onClick={handleTraktSave} className="btn-primary">
                <Check size={18} />
                Guardar
              </button>

              {/* Cuenta Trakt por PIN: watchlist, recomendaciones y listas propias */}
              <div className="pt-4 border-t border-dark-700">
                <p className="text-dark-400 text-sm mb-3">
                  Conecta tu cuenta para ver tu watchlist, recomendaciones y tus listas:
                </p>
                {(traktUser || getTraktToken()) && !traktPin && !traktPinLoading && (
                  <div className="flex items-center justify-between bg-green-500/10 border border-green-500/30 rounded-lg p-3">
                    <span className="flex items-center gap-2 text-green-400 text-sm">
                      <Check size={16} />
                      Conectado{traktUser ? ` como @${traktUser}` : ''}
                    </span>
                    <button onClick={handleTraktDisconnect} className="text-dark-400 text-sm hover:text-red-400">
                      Desconectar
                    </button>
                  </div>
                )}
                {!traktUser && !getTraktToken() && !traktPin && !traktPinLoading && (
                  <button onClick={handleTraktPinStart} className="btn-secondary">
                    <Key size={16} />
                    Conectar con PIN
                  </button>
                )}
                {traktPinLoading && !traktPin && (
                  <div className="flex items-center gap-2 text-dark-400 text-sm">
                    <OctoLoader size={16} />
                    Obteniendo código...
                  </div>
                )}
                {traktPin && (
                  <div className="bg-primary-600/10 border border-primary-600/30 rounded-lg p-4 space-y-3">
                    <div className="flex items-center gap-3">
                      <div className="text-3xl font-bold text-primary-400 tracking-wider">{traktPin.userCode}</div>
                      <div className="flex items-center gap-1 text-dark-400 text-sm">
                        <OctoLoader size={14} />
                        Esperando autorización...
                      </div>
                    </div>
                    <a
                      href={traktPin.verificationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary-400 text-sm hover:text-primary-300"
                    >
                      Introduce el código en trakt.tv/activate
                      <ExternalLink size={14} />
                    </a>
                    <button onClick={handleTraktPinCancel} className="text-dark-400 text-sm hover:text-red-400">
                      Cancelar
                    </button>
                  </div>
                )}
                {traktPinError && (
                  <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3 mt-2">
                    <AlertCircle size={16} />
                    {traktPinError}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 pt-4 border-t border-dark-700">
              <p className="text-dark-400 text-sm mb-2">¿Cómo obtener un Client ID gratuito?</p>
              <ol className="text-dark-500 text-sm space-y-1 list-decimal list-inside">
                <li>Regístrate en trakt.tv</li>
                <li>Ve a Settings → Your API Applications → New</li>
                <li>Rellena el formulario (redirect URI puede ser cualquier URL)</li>
                <li>Copia el &quot;Client ID&quot; (y el &quot;Client Secret&quot; para conectar tu cuenta)</li>
              </ol>
              <a
                href="https://trakt.tv/oauth/applications"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary-400 text-sm mt-2 hover:text-primary-300"
              >
                Ir a trakt.tv
                <ExternalLink size={14} />
              </a>
            </div>
          </div>

          {/* Cinubo — canal plurtasko con login-wall */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Key className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Cinubo</h3>
                <p className="text-dark-400 text-sm">
                  Cuenta del canal Cinubo (arbusto-ly) — exige sesión para todo
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <Key size={14} />
                  Usuario o email
                </label>
                <input
                  type="text"
                  value={cinuboEmail}
                  onChange={e => setCinuboEmail(e.target.value)}
                  placeholder="Tu usuario de Cinubo"
                  className="input w-full"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                />
              </div>

              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <Key size={14} />
                  Contraseña
                </label>
                <PasswordInput
                  value={cinuboPass}
                  onChange={e => setCinuboPass(e.target.value)}
                  placeholder="Tu contraseña de Cinubo"
                  className="input w-full"
                  onKeyDown={e => e.key === 'Enter' && handleCinuboSave()}
                />
              </div>

              <p className="text-dark-500 text-xs">
                La primera vez el sitio puede pedir un código de 6 dígitos enviado
                a tu email (verificación de dispositivo) — al usar el canal se abre
                una pantalla solo para teclearlo.
              </p>

              {cinuboSaved && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Cuenta guardada correctamente
                </div>
              )}

              {cinuboCheck === 'checking' && (
                <div className="flex items-center gap-2 text-dark-300 text-sm bg-dark-700/50 rounded-lg p-3">
                  <OctoLoader size={14} />
                  Verificando credenciales contra el sitio…
                </div>
              )}
              {cinuboCheck === 'ok' && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Credenciales correctas — sesión iniciada en el sitio
                </div>
              )}
              {cinuboCheck === 'device' && (
                <div className="flex items-center gap-2 text-amber-400 text-sm bg-amber-500/10 rounded-lg p-3">
                  <AlertCircle size={16} />
                  Credenciales correctas, pero el sitio pide el código de 6 dígitos
                  enviado a tu email — se abrirá la pantalla para teclearlo al usar el canal.
                </div>
              )}
              {cinuboCheck === 'invalid' && (
                <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                  <AlertCircle size={16} />
                  Credenciales rechazadas por el sitio — revisa usuario y contraseña
                </div>
              )}
              {cinuboCheck === 'unreachable' && (
                <div className="flex items-center gap-2 text-dark-300 text-sm bg-dark-700/50 rounded-lg p-3">
                  <AlertCircle size={16} />
                  No se pudo verificar (el sitio no respondió — revisa WARP/red)
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button onClick={handleCinuboSave} className="btn-primary">
                  <Check size={18} />
                  Guardar y verificar
                </button>
                {isAndroidNative() && (
                  <button
                    onClick={handleCinuboRegister}
                    disabled={cinuboRegistering}
                    className="px-4 py-2 rounded-lg bg-dark-700 text-dark-200 text-sm font-medium hover:bg-dark-600 disabled:opacity-50 flex items-center gap-2"
                  >
                    <ExternalLink size={16} />
                    {cinuboRegistering ? 'Registro abierto…' : 'Crear cuenta'}
                  </button>
                )}
                {isAndroidNative() && (
                  <button
                    onClick={handleCinuboPasswordReset}
                    disabled={cinuboPwResetting}
                    title="Abre el flujo de recuperación del sitio: recibirás un email con el enlace para fijar la nueva contraseña"
                    className="px-4 py-2 rounded-lg bg-dark-700 text-dark-200 text-sm font-medium hover:bg-dark-600 disabled:opacity-50 flex items-center gap-2"
                  >
                    <ExternalLink size={16} />
                    {cinuboPwResetting ? 'Abierto…' : 'Cambiar contraseña'}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="bg-dark-800/50 rounded-xl p-5 border border-dark-700">
            <h3 className="text-white font-bold mb-2">Estado de la configuración</h3>
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-dark-400">Trakt Client ID</span>
                {getItemSync('octostream_trakt_key') ? (
                  <span className="flex items-center gap-1 text-green-400">
                    <Check size={14} /> Configurada
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-dark-500">
                    <AlertCircle size={14} /> No configurada
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-dark-400">Trakt cuenta</span>
                {getItemSync('octostream_trakt_token') ? (
                  <span className="flex items-center gap-1 text-green-400">
                    <Check size={14} /> Conectada{getItemSync('octostream_trakt_user') ? ` (@${getItemSync('octostream_trakt_user')})` : ''}
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-dark-500">
                    <AlertCircle size={14} /> No conectada
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-dark-400">Cinubo cuenta</span>
                {getItemSync('octostream_cinubo_email') ? (
                  <span className="flex items-center gap-1 text-green-400">
                    <Check size={14} /> Guardada
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-dark-500">
                    <AlertCircle size={14} /> No configurada
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Subtítulos */}
      {activeTab === 'subs' && (
        <div className="space-y-6">
          {/* Subtítulos automáticos en español */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Captions className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Subtítulos automáticos</h3>
                <p className="text-dark-400 text-sm">
                  Si el audio no es español, busca y aplica subs en español al reproducir
                </p>
              </div>
            </div>

            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-sm text-dark-300">
                Subtítulos en español automáticos
                <span className="block text-xs text-dark-500">
                  OpenSubtitles → traducción IA → transcripción de audio (duck.ai, sin claves)
                </span>
              </span>
              <Toggle
                checked={autoSubs}
                onChange={newVal => {
                  setAutoSubs(newVal)
                  setItemSync('octostream_autosubs', newVal ? 'true' : 'false')
                }}
                label="Subtítulos automáticos en español"
                color="green"
              />
            </label>
          </div>

          {/* Estilo de subtítulos: se aplica en caliente al SubtitleView
              nativo (Android) o a mpv (Electron). */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Captions className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Estilo de subtítulos</h3>
                <p className="text-dark-400 text-sm">
                  Tamaño, color, fondo y posición — se aplica en el momento
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <p className="text-dark-300 text-sm mb-2">Tamaño</p>
                <div className="flex gap-2 flex-wrap">
                  {[[0.75, '75%'], [1.0, '100%'], [1.25, '125%'], [1.5, '150%']].map(([v, label]) => (
                    <button
                      key={v}
                      onClick={() => updSubStyle({ scale: v })}
                      className={`px-3 py-1.5 rounded-lg text-sm ${
                        subStyle.scale === v ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300'
                      }`}
                    >{label}</button>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-dark-300 text-sm mb-2">Color del texto</p>
                <div className="flex gap-2 flex-wrap">
                  {[['#FFFFFF', 'Blanco'], ['#FFE135', 'Amarillo'], ['#33FFFF', 'Cian'], ['#7CFC00', 'Verde'], ['#FF9E3D', 'Naranja']].map(([hex, label]) => (
                    <button
                      key={hex}
                      onClick={() => updSubStyle({ color: hex })}
                      className={`px-3 py-1.5 rounded-lg text-sm flex items-center gap-2 ${
                        subStyle.color === hex ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300'
                      }`}
                    >
                      <span className="w-3.5 h-3.5 rounded-full border border-white/40" style={{ backgroundColor: hex }} />
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-dark-300 text-sm mb-2">Fondo</p>
                <div className="flex gap-2 flex-wrap">
                  {[['#00000000', 'Sin fondo'], ['#80000000', 'Semi'], ['#FF000000', 'Opaco']].map(([hex, label]) => (
                    <button
                      key={hex}
                      onClick={() => updSubStyle({ bg: hex })}
                      className={`px-3 py-1.5 rounded-lg text-sm ${
                        subStyle.bg === hex ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300'
                      }`}
                    >{label}</button>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-dark-300 text-sm mb-2">Posición vertical</p>
                <div className="flex gap-2 flex-wrap">
                  {[[0.02, 'Bajo'], [0.08, 'Medio'], [0.16, 'Alto']].map(([v, label]) => (
                    <button
                      key={v}
                      onClick={() => updSubStyle({ bottom: v })}
                      className={`px-3 py-1.5 rounded-lg text-sm ${
                        subStyle.bottom === v ? 'bg-primary-600 text-white' : 'bg-dark-700 text-dark-300'
                      }`}
                    >{label}</button>
                  ))}
                </div>
              </div>

              {/* Vista previa aproximada del resultado */}
              <div className="bg-black rounded-lg h-20 flex items-end justify-center pb-2 overflow-hidden">
                <span
                  className="px-2 rounded leading-snug text-center"
                  style={{
                    color: subStyle.color,
                    backgroundColor: subStyle.bg,
                    fontSize: `${Math.round(13 * subStyle.scale)}px`,
                    marginBottom: `${Math.round(subStyle.bottom * 100)}px`,
                    textShadow: '0 0 3px #000, 0 0 3px #000',
                  }}
                >Así se verán los subtítulos</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Red */}
      {activeTab === 'red' && (
        <div className="space-y-6">
          {/* Cloudflare WARP */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Globe className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Cloudflare WARP</h3>
                <p className="text-dark-400 text-sm">
                  Conexión WARP propia de este dispositivo.
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm text-dark-300">
                  {vpnStatus === 'connecting' ? 'Conectando...' : vpnStatus === 'connected' ? 'Conectado' : 'Desconectado'}
                </span>
                <Toggle
                  checked={vpnStatus === 'connected' || vpnStatus === 'connecting'}
                  onChange={toggleVpn}
                  disabled={vpnStatus === 'connecting'}
                  label="Cloudflare WARP"
                  color={vpnStatus === 'connecting' ? 'yellow' : 'green'}
                />
              </label>
              {vpnError && (
                <p className="text-red-400 text-sm">{vpnError}</p>
              )}
              {vpnStatus !== 'disconnected' && warpDetails && (
                <p className="text-dark-400 text-xs">
                  {warpDetails.protocol
                    ? `Transporte: ${warpDetails.protocol === 'masque-h2' ? 'MASQUE/HTTP2 (TCP)' : warpDetails.protocol === 'wg' ? 'WireGuard' : warpDetails.protocol === 'gool' ? 'WARP·WARP (doble salto)' : warpDetails.protocol === 'mim' ? 'MASQUE·MASQUE (doble salto)' : 'MASQUE (QUIC)'}`
                    : 'Transporte: —'}
                  {warpDetails.exitCountry ? ` · salida ${warpDetails.exitCountry}${warpDetails.exitColo ? '/' + warpDetails.exitColo : ''}` : ''}
                  {warpDetails.guard ? ' · guardián activo' : ''}
                  {warpDetails.tunnelFails > 0 ? ` · inestable (${warpDetails.tunnelFails} caídas)` : ''}
                  {warpDetails.reconnects > 0 ? ` · ${warpDetails.reconnects} reconexión${warpDetails.reconnects > 1 ? 'es' : ''}` : ''}
                  {warpDetails.uptimeMs > 0 ? ` · arriba ${Math.round(warpDetails.uptimeMs / 60000)} min` : ''}
                </p>
              )}
              <details className="rounded-lg border border-dark-700 px-3 py-2">
                <summary className="cursor-pointer text-sm text-dark-300">País de salida</summary>
                <div className="pt-2">
                <p className="text-sm text-dark-300">
                  <span className="block text-xs text-dark-500">
                    Doble salto Cloudflare. Automático suele ser la mejor opción.
                  </span>
                </p>
                <div className="flex flex-wrap gap-2 mt-2">
                  {[
                    { id: 'auto', label: 'Automático' },
                    { id: 'random', label: 'Otro país' },
                    { id: 'DE', label: 'Alemania' },
                    { id: 'NL', label: 'Países Bajos' },
                    { id: 'IS', label: 'Islandia' },
                    { id: 'FR', label: 'Francia' },
                    { id: 'GB', label: 'Reino Unido' },
                    { id: 'US', label: 'EE.UU.' },
                    { id: 'CH', label: 'Suiza' },
                  ].map(o => (
                    <button
                      key={o.id}
                      onClick={() => changeWarpExit(o.id)}
                      disabled={vpnStatus === 'connecting'}
                      className={`text-xs px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 ${warpExitLoc === o.id ? 'bg-primary-600 text-white' : 'bg-dark-700 hover:bg-dark-600 text-dark-200'}`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                </div>
              </details>
              <details className="rounded-lg border border-dark-700 px-3 py-2">
                <summary className="cursor-pointer text-sm text-dark-300">Protección y diagnóstico</summary>
                <div className="space-y-3 pt-3">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm text-dark-300">
                  Kill-switch estricto
                  <span className="block text-xs text-dark-500">
                    Si el túnel cae, toda la red se corta en vez de salir por tu IP real
                  </span>
                </span>
                <Toggle
                  checked={warpStrict}
                  onChange={toggleWarpStrict}
                  label="Kill-switch estricto WARP"
                  color="yellow"
                />
              </label>
              {(isAndroidNative() || isElectron()) && (
                <div className="pt-1">
                  <button
                    onClick={runLeakTest}
                    disabled={leakBusy}
                    className="text-xs bg-dark-700 hover:bg-dark-600 disabled:opacity-50 text-dark-200 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    {leakBusy ? 'Comprobando…' : 'Comprobar fugas de IP'}
                  </button>
                  {leakTest && !leakBusy && (
                    <div className="mt-2 text-xs space-y-1">
                      {leakTest.error ? (
                        <p className="text-red-400">{leakTest.error}</p>
                      ) : (
                        <>
                          <p className="text-dark-300">
                            Por la app (IPv4): {leakApp?.ip || '—'}
                            {leakApp?.colo ? ` (${leakApp.colo})` : ''}
                            {leakApp?.loc ? ` · ${leakApp.loc}` : ''}
                            {leakApp?.warp ? ` · warp=${leakApp.warp}` : ''}
                            {leakApp?.error ? ` · ${leakApp.error}` : ''}
                          </p>
                          {leakTest.direct?.unavailable ? (
                            <p className="text-dark-500">
                              Comparación con tu red real no disponible en escritorio — la sesión completa de la app es la ruta medida.
                            </p>
                          ) : leakTest.direct && (
                            <p className="text-dark-300">
                              Tu red real: {leakTest.direct.ip || '—'}
                              {leakTest.direct.loc ? ` (${leakTest.direct.loc})` : ''}
                            </p>
                          )}
                          {leakTest.direct?.unavailable && leakApp?.warp && (
                            <p className={leakApp.warp === 'off' ? 'text-amber-400' : 'text-green-400'}>
                              {leakApp.warp === 'off'
                                ? 'Cloudflare no detecta WARP en la ruta de la app (si WARP está apagado, es lo esperado)'
                                : 'La ruta de la app está saliendo por WARP'}
                            </p>
                          )}
                          {!leakTest.direct?.unavailable && leakTest.tunnel?.ip && leakTest.direct?.ip && (
                            <p className={leakTest.tunnel.ip !== leakTest.direct.ip ? 'text-green-400' : 'text-red-400'}>
                              {leakTest.tunnel.ip !== leakTest.direct.ip
                                ? 'Sin fuga: la app sale por una IP distinta a la tuya'
                                : 'FUGA: el tráfico sale por tu IP real'}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
                </div>
              </details>
            </div>
          </div>

        </div>
      )}

      {/* Tab: Perfiles — perfiles de usuario (infantil, PIN, avatar) */}
      {activeTab === 'profiles' && (
        <div className="space-y-6">
          <ProfileSettings />
        </div>
      )}

      {/* Tab: Dispositivos — sincronización LAN */}
      {activeTab === 'devices' && (
        <div className="space-y-6">
          {(isAndroidNative() || isElectron()) ? (
            <SyncDevices />
          ) : (
            <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                  <RefreshCw className="text-primary-400" size={22} />
                </div>
                <div>
                  <h3 className="text-white font-bold">Sincronizar dispositivos</h3>
                  <p className="text-sm text-dark-400">Disponible en la app de Android y de escritorio (Windows/Linux)</p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab: Sistema — plugins, actualizaciones, copia de seguridad y torrents */}
      {activeTab === 'system' && (
        <div className="space-y-6">
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Puzzle className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Plugins</h3>
                <p className="text-dark-400 text-sm">
                  Gestiona los catálogos y fuentes de contenido instalados
                </p>
              </div>
            </div>
            <button
              data-tv-card
              tabIndex={0}
              onClick={() => navigate('/plugins')}
              className="btn-primary px-4 py-3 flex items-center gap-2"
            >
              <Puzzle size={18} />
              Gestionar plugins
            </button>
          </div>

          {isUpdateCheckSupported() && (
            <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                  <Download className="text-primary-400" size={22} />
                </div>
                <div>
                  <h3 className="text-white font-bold">Actualizaciones</h3>
                  <p className="text-dark-400 text-sm">
                    {isAndroidNative()
                      ? 'La app busca novedades sola cada hora — aquí puedes forzarlo'
                      : 'La app busca novedades al arrancar — aquí puedes forzarlo'}
                  </p>
                </div>
              </div>
              <button
                data-tv-card
                tabIndex={0}
                disabled={checkingUpdate}
                onClick={handleManualUpdateCheck}
                className="btn-primary px-4 py-3 flex items-center gap-2"
              >
                <RefreshCw size={18} className={checkingUpdate ? 'animate-spin' : ''} />
                {checkingUpdate ? 'Comprobando…' : 'Buscar actualización'}
              </button>
              {updateMsg && <p className="text-dark-400 text-sm mt-3">{updateMsg}</p>}
            </div>
          )}

          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Download className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Copia de seguridad</h3>
                <p className="text-dark-400 text-sm">
                  Elige qué incluir en el archivo JSON
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 mb-4">
              {BACKUP_CATEGORIES.map(cat => (
                <label
                  key={cat.id}
                  data-tv-card
                  tabIndex={0}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setBackupCats(c => ({ ...c, [cat.id]: !c[cat.id] })) } }}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer select-none text-sm transition-colors ${backupCats[cat.id] ? 'bg-primary-600/20 border-primary-500 text-white' : 'bg-dark-900 border-dark-700 text-dark-400'}`}
                >
                  <input
                    type="checkbox"
                    tabIndex={-1}
                    checked={backupCats[cat.id]}
                    onChange={() => setBackupCats(c => ({ ...c, [cat.id]: !c[cat.id] }))}
                    className="accent-primary-500"
                  />
                  {cat.label}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                data-tv-card
                tabIndex={0}
                onClick={async () => {
                  setBackupMsg('')
                  try {
                    const cats = BACKUP_CATEGORIES.filter(c => backupCats[c.id]).map(c => c.id)
                    if (!cats.length) { setBackupMsg('Marca al menos una sección'); return }
                    const ok = await exportSettings(cats)
                    setBackupMsg(ok
                      ? (isAndroidNative() ? 'Copia guardada en Descargas/OctoStream' : 'Copia guardada')
                      : '')
                  } catch (e) {
                    setBackupMsg(`No se pudo exportar: ${e?.message || 'error'}`)
                  }
                }}
                className="btn-secondary px-4 py-3 flex items-center gap-2"
              >
                <Download size={18} /> Exportar
              </button>
              <button
                data-tv-card
                tabIndex={0}
                onClick={async () => {
                  setBackupMsg('')
                  try {
                    const cats = BACKUP_CATEGORIES.filter(c => backupCats[c.id]).map(c => c.id)
                    if (!cats.length) { setBackupMsg('Marca al menos una sección'); return }
                    const n = await importSettings(cats)
                    // Recargar el store desde el storage restaurado — sin
                    // esto la app seguía con los datos viejos en memoria
                    // hasta reiniciar.
                    if (n > 0) useStore.getState().reloadPersisted()
                    setBackupMsg(n > 0 ? `Restauradas ${n} claves` : '')
                  } catch (e) {
                    setBackupMsg(e?.message || 'No se pudo importar')
                  }
                }}
                className="btn-secondary px-4 py-3 flex items-center gap-2"
              >
                <RefreshCw size={18} /> Importar
              </button>
            </div>
            {backupMsg && <p className="text-dark-400 text-sm mt-3">{backupMsg}</p>}

            {isAutoBackupSupported() && (
              <div className="mt-4 pt-4 border-t border-dark-700">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <span className="text-sm text-dark-300 block">Copia automática diaria</span>
                    <span className="text-xs text-dark-500">
                      {isAndroidNative()
                        ? 'Descargas/OctoStream — conserva las 7 últimas. Apps como Autosync pueden subir esa carpeta a Google Drive por ti.'
                        : 'Copia local en este equipo — se ejecuta al arrancar la app o mientras está abierta cuando toca.'}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoBkEnabled}
                    onChange={e => {
                      setAutoBackupEnabled(e.target.checked)
                      setAutoBkEnabled(e.target.checked)
                      if (e.target.checked) maybeRunAutoBackup()
                    }}
                    className="w-5 h-5 accent-primary-500"
                  />
                </label>
                <div className="flex items-center justify-between mt-3">
                  <span className="text-xs text-dark-500">
                    {lastAutoBackupAt() > 0
                      ? `Última copia: ${new Date(lastAutoBackupAt()).toLocaleString()}`
                      : 'Aún no hay copia automática'}
                  </span>
                  <button
                    onClick={async () => {
                      setAutoBkMsg('')
                      try {
                        const name = await runAutoBackupNow()
                        setAutoBkMsg(`Copia guardada: ${name}`)
                      } catch (e) {
                        setAutoBkMsg(`No se pudo copiar: ${e?.message || 'error'}`)
                      }
                    }}
                    className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1"
                  >
                    <Check size={14} /> Copiar ahora
                  </button>
                </div>
                {autoBkMsg && <p className="text-dark-400 text-xs mt-2">{autoBkMsg}</p>}
              </div>
            )}
          </div>

          <LogViewer />

        </div>
      )}

      {/* Tab: Buscador — qué fuentes participan al buscar enlaces */}
      {activeTab === 'buscador' && (
        <div className="space-y-6">
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Magnet className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Torrents</h3>
                <p className="text-dark-400 text-sm">
                  Búsqueda en sitios torrent (DonTorrent, GranTorrent, SubTorrents)
                </p>
              </div>
            </div>

            <div className="space-y-4">
            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <span className="text-sm text-dark-300 block">Buscar enlaces torrent</span>
                <span className="text-xs text-dark-500">Si se apaga, los sitios torrent no se consultan ni aparecen sus enlaces</span>
              </div>
              <Toggle
                checked={torrentSearch}
                label="Buscar enlaces torrent"
                onChange={newVal => {
                  setTorrentSearch(newVal)
                  setItemSync('octostream_torrent_search', newVal ? 'true' : 'false')
                }}
              />
            </label>

            </div>
          </div>

          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Cloud className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">FlareSolverr</h3>
                <p className="text-dark-400 text-sm">
                  Solver anti-Cloudflare propio — desbloquea webs con Turnstile que el móvil no puede pasar
                </p>
              </div>
            </div>

            <div>
              <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                <Globe size={14} />
                URL del servidor (opcional)
              </label>
              <input
                type="text"
                value={flareUrl}
                onChange={e => {
                  setFlareUrl(e.target.value)
                  setItemSync('octostream_flaresolverr_url', e.target.value.trim())
                }}
                placeholder="http://192.168.1.10:8191"
                className="input w-full"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
              />
              <p className="text-dark-500 text-xs mt-1">
                FlareSolverr corriendo en tu PC/NAS/Raspberry, un VPS o un Hugging Face Space. Solo se usa cuando una web responde con challenge Cloudflare.
              </p>
            </div>
            <div className="mt-3">
              <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                <Key size={14} />
                Token (solo si tu solver lo pide)
              </label>
              <PasswordInput
                value={flareKey}
                onChange={e => {
                  setFlareKey(e.target.value)
                  setItemSync('octostream_flaresolverr_key', e.target.value.trim())
                }}
                placeholder="Opcional — se envía como cabecera x-token"
                className="input w-full"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
              />
            </div>
          </div>
        </div>
      )}

      {/* Tab: General — apariencia y preferencias de dispositivo */}
      {activeTab === 'general' && (
        <div className="space-y-6">
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Monitor className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Tamaño de interfaz</h3>
                <p className="text-dark-400 text-sm">
                  Agrandar o reducir toda la UI — útil en TVs/boxes donde se ve pequeña
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                data-tv-card
                tabIndex={0}
                onClick={() => setUiScalePct(setUiScale(Math.max(80, uiScale - 10)))}
                className="btn-secondary px-4 py-2 font-bold"
              >−</button>
              <span className="text-white font-mono text-lg w-16 text-center">{uiScale}%</span>
              <button
                data-tv-card
                tabIndex={0}
                onClick={() => setUiScalePct(setUiScale(Math.min(200, uiScale + 10)))}
                className="btn-secondary px-4 py-2 font-bold"
              >+</button>
              <button
                data-tv-card
                tabIndex={0}
                onClick={() => setUiScalePct(setUiScale(0))}
                className="btn-ghost px-3 py-2 text-sm"
              >Auto</button>
            </div>
          </div>

          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Monitor className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Salvapantallas</h3>
                <p className="text-dark-400 text-sm">
                  Se activa tras un periodo de inactividad mostrando el logo animado
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm text-dark-300">Activar salvapantallas automático</span>
                <Toggle
                  checked={ssEnabled}
                  onChange={setSsEnabled}
                  label="Activar salvapantallas automático"
                />
              </label>

              {ssEnabled && (
                <div>
                  <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                    Tiempo de inactividad (minutos)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={ssTimeout}
                    onChange={e => setSsTimeout(Math.max(1, parseInt(e.target.value) || 5))}
                    className="input w-24"
                  />
                </div>
              )}

              {ssSaved && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Configuración guardada correctamente
                </div>
              )}

              <button onClick={handleScreensaverSave} className="btn-primary">
                <Check size={18} />
                Guardar
              </button>
            </div>
          </div>

          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <AlertCircle className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">Aviso legal</h3>
                <p className="text-dark-400 text-sm">
                  Responsabilidad sobre el contenido mostrado
                </p>
              </div>
            </div>

            <p className="text-dark-400 text-sm leading-relaxed">
              OctoStream es un navegador y agregador: <span className="text-dark-300">no aloja, almacena ni distribuye ningún contenido</span>.
              Todo el material se enlaza desde fuentes públicas ya disponibles en Internet, que son
              responsabilidad exclusiva de los sitios de terceros que lo sirven. Si eres titular de
              derechos y quieres retirar un enlace, contacta con la web que aloja el contenido.
            </p>
          </div>
        </div>
      )}
      </div>
      </div>
      )}

      {desktopUpdate && (
        <Modal onClose={desktopUpdatePhase === 'downloading' ? undefined : closeDesktopUpdate}>
          <h2 className="text-xl font-bold text-white">
            {desktopUpdatePhase === 'error' ? 'Error al actualizar' : `Nueva versión ${desktopUpdate.versionName}`}
          </h2>
          {desktopUpdatePhase === 'prompt' && (
            <>
              {desktopUpdate.notes ? (
                <p className="mt-3 whitespace-pre-line text-sm text-dark-300 max-h-40 overflow-y-auto">{desktopUpdate.notes}</p>
              ) : null}
              {desktopUpdate.downloadSize ? (
                <p className="mt-2 text-xs text-dark-400">
                  {desktopUpdate.downloadName} · {Math.round(desktopUpdate.downloadSize / 1048576)} MB
                </p>
              ) : null}
              <div className="mt-6 flex justify-end gap-3">
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={closeDesktopUpdate}>
                  Ahora no
                </button>
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={startDesktopUpdateDownload} autoFocus>
                  {desktopUpdate.downloadUrl ? 'Descargar' : 'Abrir descarga'}
                </button>
              </div>
            </>
          )}
          {desktopUpdatePhase === 'downloading' && (
            <div className="mt-5">
              <div className="h-3 w-full overflow-hidden rounded-full bg-dark-700">
                <div className="h-full bg-emerald-500 transition-all" style={{ width: `${Math.max(desktopUpdatePct, 3)}%` }} />
              </div>
              <p className="mt-2 text-center text-sm text-dark-400">
                Descargando… {desktopUpdatePct > 0 ? `${desktopUpdatePct}%` : ''}
              </p>
            </div>
          )}
          {desktopUpdatePhase === 'install' && (
            <>
              <p className="mt-3 text-sm text-dark-300">
                Descarga completada. La app se cerrará y se iniciará la instalación de la nueva versión.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={closeDesktopUpdate}>
                  Más tarde
                </button>
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={startDesktopUpdateInstall} autoFocus>
                  Instalar y reiniciar
                </button>
              </div>
            </>
          )}
          {desktopUpdatePhase === 'error' && (
            <>
              <p className="mt-3 text-sm text-red-400">{desktopUpdateError}</p>
              <div className="mt-6 flex justify-end gap-3">
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={closeDesktopUpdate}>
                  Cerrar
                </button>
                <button className="rounded-lg bg-dark-700 px-6 py-3 font-medium text-white focus:bg-emerald-600 focus:outline-none" onClick={startDesktopUpdateDownload} autoFocus>
                  Reintentar
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}
