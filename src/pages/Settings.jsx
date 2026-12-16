import { useState, useRef, useCallback, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Settings as SettingsIcon, Key, Check, ExternalLink, AlertCircle, Captions, Monitor, Play, ArrowUp, ArrowDown, Languages, Download, Globe, Image, RefreshCw, Puzzle, ChevronRight, Magnet, List, TrendingUp } from 'lucide-react'
import { invalidateImageQuality } from '../plugins/builtIn/tmdb.js'
import { traktDeviceCode, traktDeviceToken, traktMe, clearTraktTokens, getTraktToken } from '../plugins/builtIn/extProviders.js'
import OctoLoader from '../components/OctoLoader.jsx'
import Toggle from '../components/ui/Toggle.jsx'
import SyncDevices from '../components/SyncDevices.jsx'
import { isAndroidNative, isElectron, isAndroidTv } from '../utils/platform.js'
import { CloudProxy } from '../utils/cloudProxy.js'
import { refreshWarpStatus, subscribeWarpStatus, getWarpDetails, warpStrictEnabled, checkIpLeak } from '../utils/warpStatus.js'
import { getUiScale, setUiScale } from '../utils/uiScale.js'
import { checkForUpdate } from '../utils/appUpdater.js'
import { exportSettings, importSettings, BACKUP_CATEGORIES } from '../utils/configBackup.js'
import { isAutoBackupEnabled, setAutoBackupEnabled, lastAutoBackupAt, runAutoBackupNow, maybeRunAutoBackup } from '../utils/autoBackup.js'
import { getItemSync, setItemSync, removeItemSync } from '../utils/storage.js'
import { httpGetJson } from '../utils/httpClient.js'
import { invalidateLangPriority } from '../utils/streamMeta.js'
import { getSubStyle, saveSubStyle } from '../utils/subStyle.js'
import ProfileSettings from '../components/ProfileSettings.jsx'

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
  subs: 'playback',
  sync: 'devices',
  profiles: 'devices',
  misc: 'system',
}

const TABS = [
  { id: 'general', name: 'General', icon: Monitor },
  { id: 'playback', name: 'Reproducción', icon: Play },
  { id: 'accounts', name: 'Cuentas', icon: Key },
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

  const [dixmaxUser, setDixmaxUser] = useState(getItemSync('octostream_dixmax_username') || '')
  const [dixmaxPass, setDixmaxPass] = useState(getItemSync('octostream_dixmax_password') || '')
  const [dixmaxSaved, setDixmaxSaved] = useState(false)
  const [dixmaxTesting, setDixmaxTesting] = useState(false)
  const [dixmaxTestResult, setDixmaxTestResult] = useState('') // 'ok' | 'fail' | ''
  const [dixmaxEmail, setDixmaxEmail] = useState('')
  const [dixmaxRegistering, setDixmaxRegistering] = useState(false)
  const [dixmaxRegResult, setDixmaxRegResult] = useState('') // 'ok' | 'fail' | ''
  const [dixmaxRegError, setDixmaxRegError] = useState('')
  const [dixmaxShowRegister, setDixmaxShowRegister] = useState(false)
  const [dixmaxShowChangePass, setDixmaxShowChangePass] = useState(false)
  const [dixmaxCurrentPass, setDixmaxCurrentPass] = useState('')
  const [dixmaxNewPass, setDixmaxNewPass] = useState('')
  const [dixmaxChangingPass, setDixmaxChangingPass] = useState(false)
  const [dixmaxChangeResult, setDixmaxChangeResult] = useState('') // 'ok' | 'fail' | ''
  const [dixmaxChangeError, setDixmaxChangeError] = useState('')
  const [dixmaxShowRescue, setDixmaxShowRescue] = useState(false)
  const [dixmaxRescueEmail, setDixmaxRescueEmail] = useState('')
  const [dixmaxRescuing, setDixmaxRescuing] = useState(false)
  const [dixmaxRescueResult, setDixmaxRescueResult] = useState('') // 'ok' | 'fail' | ''
  const [dixmaxRescueError, setDixmaxRescueError] = useState('')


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

  const handleDixmaxSave = () => {
    const u = dixmaxUser.trim()
    const p = dixmaxPass.trim()
    if (!u || !p) {
      removeItemSync('octostream_dixmax_username')
      removeItemSync('octostream_dixmax_password')
    } else {
      setItemSync('octostream_dixmax_username', u)
      setItemSync('octostream_dixmax_password', p)
    }
    setDixmaxSaved(true)
    setTimeout(() => setDixmaxSaved(false), 2000)
  }

  const handleDixmaxTest = async () => {
    setDixmaxTesting(true)
    setDixmaxTestResult('')
    try {
      const u = dixmaxUser.trim()
      const p = dixmaxPass.trim()
      if (u) setItemSync('octostream_dixmax_username', u)
      if (p) setItemSync('octostream_dixmax_password', p)
      const { dixmax } = await import('../plugins/bundled/plurtasko/channels/dixmax.js')
      const items = await dixmax.search({ query: 'dune', type: 'movie' })
      setDixmaxTestResult(items.length > 0 ? 'ok' : 'fail')
    } catch (e) {
      setDixmaxTestResult('fail')
      console.warn('[Settings] DixMax test failed:', e?.message || e)
    } finally {
      setDixmaxTesting(false)
    }
  }

  // Crear cuenta → si el alta es correcta, guarda las credenciales y
  // valida el login (autoconecta el canal sin pasos extra).
  const handleDixmaxRegister = async () => {
    setDixmaxRegistering(true)
    setDixmaxRegResult('')
    setDixmaxRegError('')
    setDixmaxTestResult('')
    try {
      const { dixmaxRegister } = await import('../plugins/bundled/plurtasko/channels/dixmax.js')
      const res = await dixmaxRegister({
        username: dixmaxUser.trim(),
        email: dixmaxEmail.trim(),
        password: dixmaxPass.trim(),
      })
      if (!res.ok) {
        setDixmaxRegResult('fail')
        setDixmaxRegError(res.error || 'Error desconocido')
        return
      }
      setDixmaxRegResult('ok')
      setItemSync('octostream_dixmax_username', dixmaxUser.trim())
      setItemSync('octostream_dixmax_password', dixmaxPass.trim())
      // Validar login recién creado → autoconectar
      const { dixmax } = await import('../plugins/bundled/plurtasko/channels/dixmax.js')
      const items = await dixmax.search({ query: 'dune', type: 'movie' })
      setDixmaxTestResult(items.length > 0 ? 'ok' : 'fail')
    } catch (e) {
      setDixmaxRegResult('fail')
      setDixmaxRegError(e?.message || String(e))
    } finally {
      setDixmaxRegistering(false)
    }
  }

  // Cambiar contraseña: abre sesión al vuelo con el usuario + contraseña
  // actual escritos arriba — funciona aunque no haya credenciales guardadas.
  // Si el cambio tiene éxito, esa cuenta queda configurada con la nueva.
  const handleDixmaxChangePass = async () => {
    setDixmaxChangingPass(true)
    setDixmaxChangeResult('')
    setDixmaxChangeError('')
    try {
      const { dixmaxChangePassword } = await import('../plugins/bundled/plurtasko/channels/dixmax.js')
      const res = await dixmaxChangePassword({
        username: dixmaxUser.trim(),
        currentPassword: dixmaxCurrentPass,
        newPassword: dixmaxNewPass,
      })
      if (!res.ok) {
        setDixmaxChangeResult('fail')
        setDixmaxChangeError(res.error || 'Error desconocido')
        return
      }
      setItemSync('octostream_dixmax_username', dixmaxUser.trim())
      setItemSync('octostream_dixmax_password', dixmaxNewPass)
      setDixmaxPass(dixmaxNewPass)
      setDixmaxNewPass('')
      setDixmaxCurrentPass('')
      setDixmaxChangeResult('ok')
    } catch (e) {
      setDixmaxChangeResult('fail')
      setDixmaxChangeError(e?.message || String(e))
    } finally {
      setDixmaxChangingPass(false)
    }
  }

  // Recuperar contraseña: endpoint sin sesión (password/rescue) — el
  // servidor envía un correo con las instrucciones de recuperación.
  const handleDixmaxRescue = async () => {
    setDixmaxRescuing(true)
    setDixmaxRescueResult('')
    setDixmaxRescueError('')
    try {
      const { dixmaxRescuePassword } = await import('../plugins/bundled/plurtasko/channels/dixmax.js')
      const res = await dixmaxRescuePassword({ email: dixmaxRescueEmail.trim() })
      if (!res.ok) {
        setDixmaxRescueResult('fail')
        setDixmaxRescueError(res.error || 'Error desconocido')
        return
      }
      setDixmaxRescueResult('ok')
      if (res.username) setDixmaxUser(res.username)
    } catch (e) {
      setDixmaxRescueResult('fail')
      setDixmaxRescueError(e?.message || String(e))
    } finally {
      setDixmaxRescuing(false)
    }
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
          const st = await CloudProxy.getStatus().catch(() => ({}))
          if (st?.connected) { setVpnStatus('connected'); return }
          if (!st?.connecting && i > 0) break // falló el handshake
          await new Promise(r => setTimeout(r, 1000))
        }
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
    if (vpnStatus === 'connected' && vpnStatus !== 'connecting') {
      setVpnError('')
      try {
        await CloudProxy.disconnect()
        setVpnStatus('connecting')
        await CloudProxy.connect({ exitLoc: id })
        for (let i = 0; i < 60; i++) {
          const st = await CloudProxy.getStatus().catch(() => ({}))
          if (st?.connected) { setVpnStatus('connected'); return }
          if (!st?.connecting && i > 0) break
          await new Promise(r => setTimeout(r, 1000))
        }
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
      {/* Tab: Reproducción — autoplay e idioma (los ajustes de
          subtítulos de la pestaña 'subs' se renderizan también aquí) */}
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
                <input
                  type="password"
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
                <input
                  type="password"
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

          {/* DixMax credentials */}
          <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Key className="text-primary-400" size={22} />
              </div>
              <div>
                <h3 className="text-white font-bold">DixMax</h3>
                <p className="text-dark-400 text-sm">
                  Cuenta necesaria para acceder al catálogo de DixMax (películas y series)
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                  <Key size={14} />
                  Usuario o correo
                </label>
                <input
                  type="text"
                  value={dixmaxUser}
                  onChange={e => setDixmaxUser(e.target.value)}
                  placeholder="Email o usuario de DixMax"
                  className="input w-full"
                  onKeyDown={e => e.key === 'Enter' && handleDixmaxSave()}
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
                <input
                  type="password"
                  value={dixmaxPass}
                  onChange={e => setDixmaxPass(e.target.value)}
                  placeholder="Contraseña de DixMax"
                  className="input w-full"
                  onKeyDown={e => e.key === 'Enter' && handleDixmaxSave()}
                />
              </div>

              {dixmaxSaved && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Configuración guardada correctamente
                </div>
              )}

              {dixmaxTestResult === 'ok' && (
                <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                  <Check size={16} />
                  Login correcto — DixMax responde
                </div>
              )}
              {dixmaxTestResult === 'fail' && (
                <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                  <AlertCircle size={16} />
                  No se pudo iniciar sesión. Verifica tus credenciales.
                </div>
              )}

              <div className="flex gap-2">
                <button onClick={handleDixmaxSave} className="btn-primary">
                  <Check size={18} />
                  Guardar
                </button>
                <button
                  onClick={handleDixmaxTest}
                  disabled={dixmaxTesting || !dixmaxUser.trim() || !dixmaxPass.trim()}
                  className="btn-secondary"
                >
                  {dixmaxTesting ? (
                    <><OctoLoader size={16} /> Probando...</>
                  ) : (
                    <><Key size={16} /> Probar login</>
                  )}
                </button>
              </div>
            </div>

            <div className="mt-4 pt-4 border-t border-dark-700">
              <button
                onClick={() => setDixmaxShowRegister(!dixmaxShowRegister)}
                className="text-primary-400 text-sm hover:text-primary-300"
              >
                {dixmaxShowRegister ? 'Ya tengo cuenta' : '¿No tienes cuenta? Créala aquí'}
              </button>

              {dixmaxShowRegister && (
                <div className="mt-3 space-y-3">
                  <p className="text-dark-500 text-sm">
                    Usa un email de gmail, hotmail o yahoo (otros dominios pueden ser rechazados).
                  </p>
                  <div>
                    <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                      <Key size={14} />
                      Email
                    </label>
                    <input
                      type="email"
                      value={dixmaxEmail}
                      onChange={e => setDixmaxEmail(e.target.value)}
                      placeholder="tu@email.com"
                      className="input w-full"
                      onKeyDown={e => e.key === 'Enter' && handleDixmaxRegister()}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                  </div>
                  <p className="text-dark-500 text-xs">
                    Usa los campos Usuario y Contraseña de arriba para la cuenta nueva.
                  </p>

                  {dixmaxRegResult === 'ok' && (
                    <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                      <Check size={16} />
                      Cuenta creada y conectada
                    </div>
                  )}
                  {dixmaxRegResult === 'fail' && (
                    <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                      <AlertCircle size={16} />
                      No se pudo crear la cuenta{dixmaxRegError ? `: ${dixmaxRegError}` : '.'}
                    </div>
                  )}

                  <button
                    onClick={handleDixmaxRegister}
                    disabled={dixmaxRegistering || !dixmaxUser.trim() || !dixmaxPass.trim() || !dixmaxEmail.trim()}
                    className="btn-secondary"
                  >
                    {dixmaxRegistering ? (
                      <><OctoLoader size={16} /> Creando cuenta...</>
                    ) : (
                      <><Key size={16} /> Registrar y conectar</>
                    )}
                  </button>
                </div>
              )}

              <button
                onClick={() => setDixmaxShowChangePass(!dixmaxShowChangePass)}
                className="text-primary-400 text-sm hover:text-primary-300 block mt-2"
              >
                {dixmaxShowChangePass ? 'Ocultar' : 'Cambiar contraseña'}
              </button>

              {dixmaxShowChangePass && (
                <div className="mt-3 space-y-3">
                  <p className="text-dark-500 text-sm">
                    Usa el usuario o correo del campo de arriba. No hace falta estar logueado.
                  </p>
                  <div>
                    <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                      <Key size={14} />
                      Contraseña actual
                    </label>
                    <input
                      type="password"
                      value={dixmaxCurrentPass}
                      onChange={e => setDixmaxCurrentPass(e.target.value)}
                      placeholder="Contraseña actual"
                      className="input w-full"
                      autoCapitalize="off"
                    />
                  </div>
                  <div>
                    <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                      <Key size={14} />
                      Contraseña nueva
                    </label>
                    <input
                      type="password"
                      value={dixmaxNewPass}
                      onChange={e => setDixmaxNewPass(e.target.value)}
                      placeholder="Contraseña nueva"
                      className="input w-full"
                      onKeyDown={e => e.key === 'Enter' && handleDixmaxChangePass()}
                      autoCapitalize="off"
                    />
                  </div>

                  {dixmaxChangeResult === 'ok' && (
                    <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                      <Check size={16} />
                      Contraseña actualizada y guardada
                    </div>
                  )}
                  {dixmaxChangeResult === 'fail' && (
                    <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                      <AlertCircle size={16} />
                      No se pudo cambiar{dixmaxChangeError ? `: ${dixmaxChangeError}` : '.'}
                    </div>
                  )}

                  <button
                    onClick={handleDixmaxChangePass}
                    disabled={dixmaxChangingPass || !dixmaxUser.trim() || !dixmaxCurrentPass.trim() || !dixmaxNewPass.trim()}
                    className="btn-secondary"
                  >
                    {dixmaxChangingPass ? (
                      <><OctoLoader size={16} /> Cambiando...</>
                    ) : (
                      <><Key size={16} /> Cambiar contraseña</>
                    )}
                  </button>
                </div>
              )}

              <button
                onClick={() => setDixmaxShowRescue(!dixmaxShowRescue)}
                className="text-primary-400 text-sm hover:text-primary-300 block mt-2"
              >
                {dixmaxShowRescue ? 'Ocultar' : '¿Olvidaste tu contraseña? Recupérala por email'}
              </button>

              {dixmaxShowRescue && (
                <div className="mt-3 space-y-3">
                  <p className="text-dark-500 text-sm">
                    DixMax te enviará un correo para restablecer la contraseña.
                    La contraseña actual dejará de funcionar hasta que la restablezcas.
                  </p>
                  <div>
                    <label className="flex items-center gap-2 text-sm text-dark-300 mb-2">
                      <Key size={14} />
                      Email de la cuenta
                    </label>
                    <input
                      type="email"
                      value={dixmaxRescueEmail}
                      onChange={e => setDixmaxRescueEmail(e.target.value)}
                      placeholder="tu@email.com"
                      className="input w-full"
                      onKeyDown={e => e.key === 'Enter' && handleDixmaxRescue()}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                  </div>

                  {dixmaxRescueResult === 'ok' && (
                    <div className="flex items-center gap-2 text-green-400 text-sm bg-green-500/10 rounded-lg p-3">
                      <Check size={16} />
                      Correo de recuperación enviado — revisa tu bandeja
                    </div>
                  )}
                  {dixmaxRescueResult === 'fail' && (
                    <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 rounded-lg p-3">
                      <AlertCircle size={16} />
                      No se pudo enviar{dixmaxRescueError ? `: ${dixmaxRescueError}` : '.'}
                    </div>
                  )}

                  <button
                    onClick={handleDixmaxRescue}
                    disabled={dixmaxRescuing || !dixmaxRescueEmail.trim()}
                    className="btn-secondary"
                  >
                    {dixmaxRescuing ? (
                      <><OctoLoader size={16} /> Enviando...</>
                    ) : (
                      <><Key size={16} /> Enviar recuperación</>
                    )}
                  </button>
                </div>
              )}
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
                <span className="text-dark-400">DixMax</span>
                {getItemSync('octostream_dixmax_username') ? (
                  <span className="flex items-center gap-1 text-green-400">
                    <Check size={14} /> Configurada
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

      {/* Subtítulos — forma parte de Reproducción */}
      {activeTab === 'playback' && (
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
              {isAndroidNative() && (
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
                            Por la app (IPv4): {leakTest.tunnel?.ip || '—'}
                            {leakTest.tunnel?.colo ? ` (${leakTest.tunnel.colo})` : ''}
                            {leakTest.tunnel?.warp ? ` · warp=${leakTest.tunnel.warp}` : ''}
                            {leakTest.tunnel?.error ? ` · ${leakTest.tunnel.error}` : ''}
                          </p>
                          {leakTest.direct && (
                            <p className="text-dark-300">
                              Tu red real: {leakTest.direct.ip || '—'}
                              {leakTest.direct.loc ? ` (${leakTest.direct.loc})` : ''}
                            </p>
                          )}
                          {leakTest.tunnel?.ip && leakTest.direct?.ip && (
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

      {/* Tab: Dispositivos — sincronización LAN + perfiles de usuario */}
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
          <ProfileSettings />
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

          {isAndroidNative() && (
            <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                  <Download className="text-primary-400" size={22} />
                </div>
                <div>
                  <h3 className="text-white font-bold">Actualizaciones</h3>
                  <p className="text-dark-400 text-sm">
                    La app busca novedades sola cada hora — aquí puedes forzarlo
                  </p>
                </div>
              </div>
              <button
                data-tv-card
                tabIndex={0}
                disabled={checkingUpdate}
                onClick={async () => {
                  setCheckingUpdate(true)
                  setUpdateMsg('')
                  try {
                    const u = await checkForUpdate({ force: true })
                    if (u) window.dispatchEvent(new CustomEvent('octostream:show-update', { detail: u }))
                    else setUpdateMsg('Ya estás en la última versión')
                  } catch {
                    setUpdateMsg('No se pudo comprobar — revisa la conexión')
                  } finally {
                    setCheckingUpdate(false)
                  }
                }}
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
                    setBackupMsg(n > 0 ? `Restauradas ${n} claves — reinicia la app para aplicarlo todo` : '')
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

            {isAndroidNative() && (
              <div className="mt-4 pt-4 border-t border-dark-700">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <span className="text-sm text-dark-300 block">Copia automática diaria</span>
                    <span className="text-xs text-dark-500">
                      Descargas/OctoStream — conserva las 7 últimas. Apps como Autosync
                      pueden subir esa carpeta a Google Drive por ti.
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
    </div>
  )
}