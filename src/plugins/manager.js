import { esLanguagePlugin } from './languages/es.js'
import { builtInPlugins } from './builtIn/index.js'
import { createExternalPlugin, fetchManifest } from './external/externalAdapter.js'
import { getBundledPlugin, isBundledPlugin } from './bundled/index.js'
import { logError, logWarn } from '../utils/logger.js'
import { validateExternalPluginConfig } from './schemas.js'
import { withCancelTimeout } from './utils.js'
import { getJsonSync, setJsonSync, removeItemSync, getItemSync, setItemSync } from '../utils/storage.js'
import { isFetchableUrl } from './netguard.js'
import { isWarpPlaneHeld } from '../utils/warpStatus.js'
import { inferStreamType } from '../utils/streamType.js'

const META_TIMEOUT_MS = 8000
const SEARCH_TIMEOUT_MS = 15000
const STREAMS_TIMEOUT_MS = 15000 // resolvers pueden encadenar varios scrapes,
// pero un plugin que no responde en 15s está muerto — no retener el batch.

// Fuentes 4K/2160p/UHD descartadas: casi ningún dispositivo decodifica HEVC
// a esa resolución en tiempo real y los archivos llegan a 80 GB —
// el usuario solo ve fuentes reproducibles de verdad.
const RE_4K = /\b(4k|2160p|uhd)\b/i
function is4kStream(s) {
  if (!s) return false
  if (RE_4K.test(String(s.quality || ''))) return true
  if (RE_4K.test(String(s.name || '')) || RE_4K.test(String(s.title || ''))) return true
  try {
    const file = decodeURIComponent(String(s.url || '').split('?')[0].split('/').pop() || '')
    return RE_4K.test(file)
  } catch { return false }
}
const STRICT_DIRECT_TYPES = new Set(['movie', 'series', 'anime', 'dorama'])
const DIRECT_STREAM_TYPES = new Set(['mp4', 'hls', 'dash', 'torrent', 'usenet'])
const keepDirectStream = (type, stream) => {
  const declared = String(stream?.streamType || '').toLowerCase()
  if (!STRICT_DIRECT_TYPES.has(type)) return true
  if (DIRECT_STREAM_TYPES.has(declared)) return true
  if (declared === 'embed' || declared === 'iframe') return false
  // Segunda línea de defensa para plugins que no etiquetan el tipo: solo
  // entran URLs cuyo contenedor sea inequívoco. Las páginas opacas quedan
  // fuera aunque no vengan marcadas como embed.
  return DIRECT_STREAM_TYPES.has(inferStreamType(stream?.url, ''))
}
const EPG_TIMEOUT_MS = 12000
const EXTERNAL_PLUGINS_KEY = 'octostream_external_plugins'
const INSTALLED_PLUGINS_KEY = 'octostream_installed_plugins'
// Bundled que el usuario eliminó explícitamente: sin tombstone el merge de
// "bundled nuevos de esta versión" los resucitaba en cada reinicio.
const REMOVED_BUNDLED_KEY = 'octostream_removed_bundled'
const PLUGIN_PERF_KEY = 'octostream_plugin_perf_metrics'
function recordPluginPerf(operation, pluginId, durationMs, count = 0, error = '') {
  const metric = { operation, pluginId, durationMs, count, error, ts: Date.now() }
  try {
    const recent = getJsonSync(PLUGIN_PERF_KEY, [])
    setJsonSync(PLUGIN_PERF_KEY, [metric, ...(Array.isArray(recent) ? recent : [])].slice(0, 40))
  } catch { /* métricas opcionales */ }
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('octostream:plugin-perf', { detail: metric }))
  } catch { /* sin eventos en runtimes headless */ }
}
const DEFAULT_INSTALLED = ['tmdb', 'embed-stream', 'tdtspain', 'plurtasko', 'anilist', 'fctv', 'opensubtitles', 'screensaver']

// Solo se conservan plugins incluidos en la aplicación. Los manifiestos
// externos instalados anteriormente se descartan para evitar código remoto
// antiguo o no autorizado en la instalación actual.
const BUILT_IN_IDS = new Set(builtInPlugins.map(plugin => plugin.id))

// Plugins externos incluidos en el APK (bundled, no requieren servidor remoto).
const DEFAULT_BUNDLED_PLUGINS = [
  {
    bundled: true,
    manifest: {
      id: 'tdtspain',
      name: 'TDT Spain',
      version: '1.0.0',
      description: 'TDT España: directos, EPG y últimos 7 días.',
      bundled: true,
      types: ['live', 'channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'teleonline',
      name: 'Teleonline',
      version: '1.0.0',
      description: 'Teleonline: canales en abierto por país y temática.',
      bundled: true,
      types: ['live', 'channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'plurtasko',
      name: 'Plurtasko',
      version: '1.0.0',
      description: 'Canales de películas, series y anime.',
      bundled: true,
      types: ['movie', 'series', 'anime', 'dorama'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'anilist',
      name: 'AniList',
      version: '1.0.0',
      description: 'Catálogo de anime con sinopsis, géneros y estudios desde AniList.',
      bundled: true,
      types: ['anime', 'series'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'fctv',
      name: 'FCTV Deportes',
      version: '1.0.0',
      description: 'Deportes en directo: fútbol, baloncesto, tenis, motor y más.',
      bundled: true,
      types: ['channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'dlive',
      name: 'DLive Deportes',
      version: '1.0.0',
      description: 'Deportes en directo desde dlive (DaddyLive).',
      bundled: true,
      types: ['channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'offside',
      name: 'Offside Deportes',
      version: '1.0.0',
      description: 'Deportes en directo desde offside.st.',
      bundled: true,
      types: ['channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'matchora',
      name: 'Matchora Deportes',
      version: '1.0.0',
      description: 'Deportes en directo desde matchora.st.',
      bundled: true,
      types: ['channel'],
    },
  },
  {
    bundled: true,
    manifest: {
      id: 'streamxhd',
      name: 'StreamXHD Deportes',
      version: '1.0.0',
      description: 'Deportes en directo desde streamxhd.com.',
      bundled: true,
      types: ['channel'],
    },
  },
]

const INCLUDED_PLUGIN_IDS = new Set(DEFAULT_BUNDLED_PLUGINS.map(cfg => cfg.manifest.id))

// Create a plugin from an external config. If the config is marked as `bundled`,
// use the internal implementation instead of the REST/Stremio adapter.
// Async: las factories bundled se cargan con import() dinámico bajo demanda.
async function createPluginFromConfig(config) {
  if (isBundledPlugin(config)) {
    const manifest = config.manifest || config
    const factory = await getBundledPlugin(manifest.id)
    if (factory) {
      return factory(config)
    }
    throw new Error(`Bundled plugin "${manifest.id}" is not available in this build`)
  }
  return createExternalPlugin(config)
}

export class PluginManager {
  constructor(externalPluginConfigs = null, installedIds = null) {
    // Si hay lista guardada se respeta tal cual (un "Desinstalar" del usuario
    // debe sobrevivir al reinicio); solo se siembran los defaults en el
    // primer arranque o si el valor persistido está corrupto.
    const storedInstalled = getJsonSync(INSTALLED_PLUGINS_KEY, null)
    const hasStoredList = Array.isArray(storedInstalled)
    const installedArr = (hasStoredList ? storedInstalled : DEFAULT_INSTALLED)
      .filter(id => BUILT_IN_IDS.has(id) || INCLUDED_PLUGIN_IDS.has(id))
    const storedExternal = getJsonSync(EXTERNAL_PLUGINS_KEY, [])
    const storedExternalArr = Array.isArray(storedExternal) ? storedExternal : []
    // Eliminar configuraciones de addons remotos antiguos. Se conservan solo
    // los plugins bundled que forman parte del APK.
    const bundledIds = new Set(DEFAULT_BUNDLED_PLUGINS.map(cfg => cfg.manifest.id))
    const localStoredExternal = storedExternalArr
      .filter(cfg => bundledIds.has(cfg?.manifest?.id || cfg?.id))
    // Merge stored bundled plugins with defaults (avoid duplicates by id).
    // freshBundledIds = bundled nuevos en esta versión → se auto-instalan
    // para que las migraciones los activen sin pisar las desinstalaciones.
    const removedBundled = new Set(getJsonSync(REMOVED_BUNDLED_KEY, []) || [])
    const mergedExternal = []
    const freshBundledIds = []
    for (const cfg of DEFAULT_BUNDLED_PLUGINS) {
      const id = cfg.manifest?.id || cfg.id
      if (id && !removedBundled.has(id) && !storedExternalArr.some(e => (e.manifest?.id || e.id) === id)) {
        mergedExternal.push(cfg)
        freshBundledIds.push(id)
      }
    }
    for (const cfg of localStoredExternal) {
      if (!mergedExternal.some(e => (e.manifest?.id || e.id) === (cfg.manifest?.id || cfg.id))) {
        mergedExternal.push(cfg)
      }
    }
    for (const id of freshBundledIds) {
      if (!installedArr.includes(id)) installedArr.push(id)
    }
    this.installedPluginIds = new Set(installedIds ?? installedArr)
    const providedExternal = Array.isArray(externalPluginConfigs) ? externalPluginConfigs : mergedExternal
    this.externalPluginConfigs = providedExternal.filter(cfg =>
      INCLUDED_PLUGIN_IDS.has(cfg?.manifest?.id || cfg?.id)
    )
    this.externalPlugins = []
    this.plugins = []
    this.languagePlugins = [esLanguagePlugin]
    this.builtInPlugins = builtInPlugins
    // Persist merged external plugins so new bundled plugins are saved
    setJsonSync(EXTERNAL_PLUGINS_KEY, this.externalPluginConfigs)
    // Persist updated installed list
    setJsonSync(INSTALLED_PLUGINS_KEY, [...this.installedPluginIds])
    // Los plugins bundled (plurtasko, tdtspain) NO se cargan aquí: sus módulos
    // se importan dinámicamente en ensureReady() para no bloquear el arranque.
    this._readyPromise = null
    this.loadInstalled()
  }

  // Carga diferida de plugins bundled/externos. Todos los métodos públicos que
  // tocan this.plugins la esperan; es idempotente y comparte la misma promise.
  ensureReady() {
    if (!this._readyPromise) {
      // Si la carga falla (storage corrupto, import dinámico fallido), la
      // promise rechazada NO debe quedar fijada: antes todos los métodos
      // rechazaban para el resto de la sesión. Resetear para reintentar.
      this._readyPromise = this.loadExternalPlugins()
        .catch(e => { this._readyPromise = null; throw e })
    }
    return this._readyPromise
  }

  // Built-in plugins ----------------------------------------------------------
  getBuiltInPlugins() {
    return this.builtInPlugins
  }

  isBuiltInPlugin(pluginId) {
    return this.builtInPlugins.some(p => p.id === pluginId)
  }

  // External plugins (Stremio-style or bundled) -------------------------------
  async loadExternalPlugins() {
    this.externalPlugins = []
    console.log('[PluginManager] Loading external plugins, configs:', this.externalPluginConfigs.map(c => c?.manifest?.id || c?.id))
    // En paralelo: N plugins externos no se encadenan en el arranque.
    const loaded = await Promise.allSettled(
      this.externalPluginConfigs.map(config => createPluginFromConfig(config))
    )
    for (let i = 0; i < loaded.length; i++) {
      const r = loaded[i]
      const cfg = this.externalPluginConfigs[i]
      if (r.status === 'fulfilled' && r.value) {
        this.externalPlugins.push(r.value)
        console.log('[PluginManager] Loaded plugin:', r.value.id)
      } else if (r.status === 'rejected') {
        console.error('[PluginManager] Failed to load plugin:', cfg?.manifest?.id || cfg?.id, r.reason?.message)
      }
    }
    console.log('[PluginManager] All external plugins loaded:', this.externalPlugins.map(p => p.id))
    this.loadInstalled()
  }

  saveExternalPlugins() {
    setJsonSync(EXTERNAL_PLUGINS_KEY, this.externalPluginConfigs)
  }

  getExternalPlugins() {
    return this.externalPlugins
  }

  async addExternalPluginByUrl(manifestUrl) {
    await this.ensureReady()
    // Gate ANTES del GET: una URL arbitraria (http://192.168.x.x, .local, …)
    // no debe recibir una petición aunque luego se rechace el manifest.
    if (!isFetchableUrl(manifestUrl)) {
      throw new Error('URL de plugin externo no permitida')
    }
    const manifest = await fetchManifest(manifestUrl)
    // baseUrl = directorio del manifest (los endpoints Stremio son relativos
    // a él) — el replace anterior solo servía si el path era /manifest.json.
    let baseUrl
    try { baseUrl = new URL('.', manifestUrl).href.replace(/\/$/, '') }
    catch { baseUrl = manifestUrl.replace(/\/manifest\.json$/, '') }
    const config = { manifestUrl, manifest, baseUrl }
    return this.addExternalPlugin(config)
  }

  async addExternalPlugin(config) {
    const candidateId = config.manifest?.id || config.id
    if (!INCLUDED_PLUGIN_IDS.has(candidateId)) {
      throw new Error('Los plugins externos están desactivados en esta versión')
    }
    // Un id bundled solo es legítimo si el config declara bundled:true —
    // un manifest remoto que se haga llamar "plurtasko" sin ese flag se
    // montaría como adapter Stremio y se persistiría.
    if (!isBundledPlugin(config)) {
      throw new Error('Los plugins externos están desactivados en esta versión')
    }
    const validation = validateExternalPluginConfig(config.manifest || config)
    if (!validation.success) {
      throw new Error('Invalid plugin manifest: ' + validation.error.errors.map(e => e.message).join(', '))
    }
    const plugin = await createPluginFromConfig(config)
    if (this.externalPlugins.some(p => p.id === plugin.id)) {
      throw new Error(`External plugin ${plugin.id} is already installed`)
    }
    // Reinstalación de un bundled eliminado: levantar el tombstone — si no,
    // el merge del próximo arranque lo volvía a excluir (plugin "fantasma"
    // que desaparecía tras reiniciar).
    const removed = new Set(getJsonSync(REMOVED_BUNDLED_KEY, []) || [])
    if (removed.delete(plugin.id)) setJsonSync(REMOVED_BUNDLED_KEY, [...removed])
    this.externalPlugins.push(plugin)
    this.externalPluginConfigs.push(config)
    this.saveExternalPlugins()
    // Auto-install bundled plugins so they appear immediately.
    if (plugin.isBundled) {
      this.installedPluginIds.add(plugin.id)
      setJsonSync(INSTALLED_PLUGINS_KEY, [...this.installedPluginIds])
    }
    this.loadInstalled()
    return plugin
  }

  async removeExternalPlugin(pluginId) {
    await this.ensureReady()
    this.externalPlugins = this.externalPlugins.filter(p => p.id !== pluginId)
    this.externalPluginConfigs = this.externalPluginConfigs.filter(c => (c.manifest?.id || c.id) !== pluginId)
    // Tombstone: si era bundled, recordar la desinstalación para que el
    // merge de bundled-nuevos no lo resucite en el próximo arranque.
    if (DEFAULT_BUNDLED_PLUGINS.some(cfg => (cfg.manifest?.id || cfg.id) === pluginId)) {
      const removed = new Set(getJsonSync(REMOVED_BUNDLED_KEY, []) || [])
      removed.add(pluginId)
      setJsonSync(REMOVED_BUNDLED_KEY, [...removed])
    }
    this.installedPluginIds.delete(pluginId)
    this.saveExternalPlugins()
    setJsonSync(INSTALLED_PLUGINS_KEY, [...this.installedPluginIds])
    this.loadInstalled()
  }

  // All plugins --------------------------------------------------------------
  getAllAvailablePlugins() {
    return [...this.builtInPlugins, ...this.externalPlugins]
  }

  getPlugins() {
    return this.getAllAvailablePlugins()
  }

  loadInstalled() {
    this.plugins = this.getAllAvailablePlugins().filter(p =>
      this.installedPluginIds.has(p.id)
    )
  }

  getInstalledPlugins() {
    return this.plugins
  }

  async installPlugin(pluginId) {
    await this.ensureReady()
    if (!this.getAllAvailablePlugins().some(p => p.id === pluginId)) {
      throw new Error(`Plugin ${pluginId} not found`)
    }
    this.installedPluginIds.add(pluginId)
    setJsonSync(INSTALLED_PLUGINS_KEY, [...this.installedPluginIds])
    this.loadInstalled()
  }

  async uninstallPlugin(pluginId) {
    await this.ensureReady()
    this.installedPluginIds.delete(pluginId)
    setJsonSync(INSTALLED_PLUGINS_KEY, [...this.installedPluginIds])
    this.loadInstalled()
  }

  // Language packs -----------------------------------------------------------
  getLanguagePlugins() {
    return this.languagePlugins
  }

  getLanguagePack(pluginId) {
    const plugin = this.languagePlugins.find(p => p.id === pluginId)
    if (!plugin || typeof plugin.getLanguagePack !== 'function') return null
    return plugin.getLanguagePack()
  }

  // Catalogs / content -------------------------------------------------------
  async getAllCatalogs() {
    await this.ensureReady()
    const catalogs = []
    this.plugins.forEach(plugin => {
      if (plugin.manifest.catalogs) {
        plugin.manifest.catalogs.forEach(cat => {
          catalogs.push({ ...cat, pluginId: plugin.id, pluginName: plugin.name })
        })
      }
    })
    return catalogs
  }

  async getCatalogContent(pluginId, catalogId, type, skip = 0, top = 50, signal) {
    await this.ensureReady()
    const plugin = this.plugins.find(p => p.id === pluginId)
    if (!plugin) {
      logWarn(`getCatalogContent: plugin ${pluginId} no instalado (instalados: ${this.plugins.map(p=>p.id).join(',')})`)
      return []
    }
    try {
      return await withCancelTimeout(
        sig => plugin.getCatalog({ type, id: catalogId, skip, top, signal: sig }),
        SEARCH_TIMEOUT_MS, signal || null, `getCatalog timeout in ${plugin.id}`)
    } catch (e) {
      logError(`getCatalog failed in plugin ${plugin.id}`, String(e?.message || e))
      return []
    }
  }

  matchingPlugins(type, id, purpose = 'meta') {
    const compatible = this.plugins.filter(p =>
      !p.manifest?.types || p.manifest.types.includes(type)
    )
    const rawExplicitId = typeof id === 'string'
      ? (id.match(/^([a-z0-9-]+):/i)?.[1]
        // Prefijos de items sin ':': sin ellos el id caía a TODOS los
        // plugins compatibles (un 'fctv-x' lo intentaba resolver tdtspain).
        || id.match(/^(tdtspain|tmdb|anilist|fctv|dlive|offside|matchora|sxhd|streamxhd|trakt|plurtasko)-/i)?.[1])
      : null
    // Los ids de StreamXHD son sxhd:<...>; su plugin registrado es streamxhd.
    const normalizedExplicitId = rawExplicitId?.toLowerCase()
    let explicitId = normalizedExplicitId === 'sxhd' ? 'streamxhd' : normalizedExplicitId
    // TMDB/AniList/Trakt son proveedores de METADATOS, no dueños de streams:
    // sus ids identifican la obra para los resolvers VOD (plurtasko busca por
    // título/año/episodio). Limitarlos al plugin de metadatos dejaba las
    // fichas sin una sola fuente. En getMeta sí siguen acotando al proveedor.
    if (purpose === 'streams' && ['tmdb', 'anilist', 'trakt'].includes(explicitId)) explicitId = null
    if (!explicitId) return compatible
    const owner = compatible.find(plugin => plugin.id === explicitId)
    return owner ? [owner] : compatible
  }

  // Caché de metadatos: la ficha re-abierta (volver atrás, "Continuar
  // viendo", relacionadas) no re-pide getMeta a los plugins/TMDB.
  // Solo en memoria — seasonsList puede ser grande para disco.
  static metaCache = new Map()
  static META_CACHE_TTL_MS = 30 * 60 * 1000 // 30 minutos
  static META_CACHE_MAX = 100

  async getMeta(type, id, signal) {
    await this.ensureReady()
    const cacheKey = `${type}:${id}`
    const cachedMeta = PluginManager.metaCache.get(cacheKey)
    if (cachedMeta && Date.now() - cachedMeta.ts < PluginManager.META_CACHE_TTL_MS) {
      return { ...cachedMeta.meta }
    }
    const candidates = this.matchingPlugins(type, id)
    const results = await Promise.allSettled(
      candidates.map(plugin =>
        withCancelTimeout(sig => plugin.getMeta({ type, id, signal: sig }), META_TIMEOUT_MS, signal, plugin.id)
      )
    )
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'fulfilled' && result.value) {
        const meta = { ...result.value, pluginId: candidates[i].id }
        PluginManager.metaCache.set(cacheKey, { meta, ts: Date.now() })
        if (PluginManager.metaCache.size > PluginManager.META_CACHE_MAX) {
          const oldest = PluginManager.metaCache.keys().next().value
          if (oldest) PluginManager.metaCache.delete(oldest)
        }
        return meta
      }
      if (result.status === 'rejected') {
        logWarn(`getMeta failed in plugin ${candidates[i].id}`, String(result.reason?.message || result.reason))
      }
    }
    return null
  }

  // In-memory stream cache: key = type+id, value = { streams, ts }
  // Streams expire quickly because tokens/URLs are short-lived (5 min TTL)
  static streamCache = new Map()
  static STREAM_TTL_MS = 4 * 60 * 1000 // 4 minutes
  // Persistencia a disco: las fichas re-abiertas tras reiniciar la app no
  // re-resuelven nada si la entrada tiene <60min. En memoria el TTL sigue
  // siendo 4min (frescura); en disco 60min (utilidad real).
  static STREAM_DISK_TTL_MS = 60 * 60 * 1000
  static STREAM_DISK_KEY = 'octostream_stream_cache_v3'
  static _diskLoaded = false

  static _loadDiskCache() {
    if (PluginManager._diskLoaded) return
    PluginManager._diskLoaded = true
    try {
      const raw = JSON.parse(getItemSync(PluginManager.STREAM_DISK_KEY) || '[]')
      const now = Date.now()
      for (const [k, v] of raw) {
        if (v?.ts && now - v.ts < PluginManager.STREAM_DISK_TTL_MS
            && Array.isArray(v.streams) && !v.streams.some(s => s._noCache)) {
          PluginManager.streamCache.set(k, { streams: v.streams, ts: v.ts, disk: true })
        }
      }
    } catch { /* JSON corrupto */ }
  }

  static _persistDiskCache() {
    try {
      const arr = [...PluginManager.streamCache.entries()]
        // _refreshUrl es una FUNCIÓN — JSON.stringify la descarta y el
        // stream rehidratado ya no puede re-resolver su URL caducada
        // (moría al primer 4xx del CDN). Esas entradas no se persisten.
        .filter(([, v]) => !v.streams?.some(s => s._noCache || typeof s._refreshUrl === 'function'))
        .slice(-30)
      setItemSync(PluginManager.STREAM_DISK_KEY, JSON.stringify(arr))
    } catch { /* cuota llena */ }
  }

  // La clave de caché incluye un hash del set de plugins compatibles:
  // añadir/quitar un plugin con entradas de hasta 60min en disco servía el
  // conjunto viejo — el plugin nuevo no aparecía nunca hasta el TTL.
  static _pluginSetKey(candidates) {
    const ids = candidates.map(p => p.id).sort().join(',')
    let h = 0
    for (let i = 0; i < ids.length; i++) h = ((h << 5) - h + ids.charCodeAt(i)) | 0
    return h.toString(36)
  }

  // Sello de ruta en el momento de RESOLUCIÓN: un stream resuelto con WARP
  // arriba quedó ligado a la IP del túnel (token "expected ip") — si para
  // cuando el usuario pulsa play WARP ha caído, debe reproducir por túnel
  // igualmente (y viceversa). Ser property del stream hace que sobreviva
  // (correctamente) a la caché: la marca es del momento en que se mintió.
  static _tagStream(s, plugin, resolvedViaWarp) {
    const direct = s.direct === true
    const bypassVpn = s.bypassVpn === true
    return {
      ...s,
      pluginId: plugin.id,
      pluginName: plugin.name,
      direct,
      bypassVpn,
      warpBound: direct || bypassVpn ? false : (s.warpBound === true || resolvedViaWarp),
    }
  }

  static _cacheValid(cached) {
    const ttl = cached?.disk ? PluginManager.STREAM_DISK_TTL_MS : PluginManager.STREAM_TTL_MS
    return cached && (Date.now() - cached.ts < ttl)
  }

  // Clear stale stream cache (called on app init). Solo memoria: el disco
  // no se borra — _loadDiskCache ya filtra por TTL y borrarlo aquí mataba
  // la persistencia entera (las fichas re-abiertas tras reiniciar sí deben
  // reutilizar la caché de <60min).
  static clearStreamCache() {
    PluginManager.streamCache.clear()
  }

  // Invalida las entradas cacheadas de UN item (memoria y disco). Las URLs
  // firmadas de los CDN van ligadas a la IP que las resolvió (atresmedia
  // responde HTTP 492 al reproducirlas desde otra IP) — si la red cambia
  // (flap WiFi↔celular, nueva IP del ISP) la entrada cacheada es un token
  // muerto y servirla de nuevo solo repite el fallo. El re-resolve de
  // emergencia (refresh tras error HTTP) la invalida antes de re-resolver,
  // o pediría al caché la misma URL podrida que acaba de fallar.
  static invalidateStreamCache(type, id) {
    const prefix = `${type}:${id}:`
    let removed = false
    for (const k of [...PluginManager.streamCache.keys()]) {
      if (k.startsWith(prefix)) {
        PluginManager.streamCache.delete(k)
        removed = true
      }
    }
    if (removed) PluginManager._persistDiskCache()
  }

  async getStreams(type, id, name, signal, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year) {
    await this.ensureReady()
    // Check cache first - avoids re-fetching when navigating back.
    // S/E siempre explícitos: `season ? …` colisionaba episodios sueltos
    // (season=0/sin season) con la entrada sin sufijo.
    const candidates = this.matchingPlugins(type, id, 'streams')
    const cacheKey = `${type}:${id}:S${season ?? ''}E${episode ?? ''}:P${PluginManager._pluginSetKey(candidates)}`
    PluginManager._loadDiskCache()
    const cached = PluginManager.streamCache.get(cacheKey)
    if (PluginManager._cacheValid(cached)) {
      return cached.streams.filter(s => keepDirectStream(type, s))
    }

    // Sello por RUTA REAL: durante un swap/reconnect connected=false pero
    // el plano sigue armado — las peticiones van al proxy igualmente y la
    // URL queda ligada al túnel. Se evalúa cuando cada plugin TERMINA de
    // resolver, no antes de esperar gates WARP/scrapes de varios segundos.
    // Streams en paralelo en todos los plugins a la vez (multihilo).
    const promises = candidates.map(async plugin => {
      const t0 = Date.now()
      try {
        const streams = await withCancelTimeout(
          sig => plugin.getStreams({ type, id, name, signal: sig, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year }),
          plugin.streamsTimeoutMs || STREAMS_TIMEOUT_MS, signal, `getStreams timeout in ${plugin.id}`)
        const duration = Date.now() - t0
        recordPluginPerf('getStreams', plugin.id, duration, streams?.length || 0)
        console.log(`[PM perf] getStreams ${plugin.id}: ${duration}ms (${streams?.length || 0})`)
        if (streams && streams.length > 0) {
          return streams.map(s => PluginManager._tagStream(s, plugin, isWarpPlaneHeld()))
        }
        return []
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        const duration = Date.now() - t0
        recordPluginPerf('getStreams', plugin.id, duration, 0, e?.message || String(e))
        console.warn(`[PM perf] getStreams ${plugin.id}: falló tras ${duration}ms - ${e?.message || e}`)
        logError(`getStreams failed in plugin ${plugin.id}`, String(e?.message || e))
        return []
      }
    })
    const arrays = await Promise.all(promises)
    let allStreams = arrays.flat().filter(s => keepDirectStream(type, s))

    // Ajuste "Búsquedas torrent" (Settings): cuando está apagado se descartan
    // los streams torrent/magnet de cualquier plugin (interno o externo).
    if (getItemSync('octostream_torrent_search') === 'false') {
      allStreams = allStreams.filter(s =>
        s.streamType !== 'torrent' && !/magnet:|\.torrent(\?|$)/i.test(String(s.url || '')))
    }
    // Fuentes 4K fuera: bitrate/tamaño inasumible en casi todo hardware.
    allStreams = allStreams.filter(s => !is4kStream(s))

    // Only cache non-empty results (don't cache failures). Streams marked
    // _noCache carry short-lived signed URLs (p.ej. DLive, ~4 min) — caching
    // them would serve dead tokens on retry. Tampoco en abort: los canales
    // cancelados salen con 0 y el conjunto parcial se serviría como completo.
    if (allStreams.length > 0 && !signal?.aborted && !allStreams.some(s => s._noCache)) {
      PluginManager.streamCache.set(cacheKey, { streams: allStreams, ts: Date.now() })
      if (PluginManager.streamCache.size > 50) {
        const oldest = PluginManager.streamCache.keys().next().value
        if (oldest) PluginManager.streamCache.delete(oldest)
      }
      PluginManager._persistDiskCache()
    }

    return allStreams
  }

  // Progressive stream loading: calls onBatch as each plugin returns streams.
  // Returns the full list when all plugins finish.
  async getStreamsProgressive(type, id, name, signal, onBatch, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year) {

    await this.ensureReady()
    // Check cache first
    const candidates = this.matchingPlugins(type, id, 'streams')
    const cacheKey = `${type}:${id}:S${season ?? ''}E${episode ?? ''}:P${PluginManager._pluginSetKey(candidates)}`
    PluginManager._loadDiskCache()
    const cached = PluginManager.streamCache.get(cacheKey)
    if (PluginManager._cacheValid(cached)) {
      const streams = cached.streams.filter(s => keepDirectStream(type, s))
      if (onBatch) onBatch(streams)
      return streams
    }

    let allStreams = []
    // Ajuste "Búsquedas torrent" (Settings) — también en carga progresiva.
    const torrentsOff = getItemSync('octostream_torrent_search') === 'false'
    const noTorrent = (s) => !(torrentsOff &&
      (s.streamType === 'torrent' || /magnet:|\.torrent(\?|$)/i.test(String(s.url || ''))))
    const keep = (s) => noTorrent(s) && !is4kStream(s) && keepDirectStream(type, s)

    const promises = candidates.map(async plugin => {
      const t0 = Date.now()
      try {
        const pluginOnBatch = onBatch ? (batch) => {
          // Un batch tardío de un plugin abortado no debe reintroducir fuentes
          // después de que el usuario zapeó/cerró la ficha.
          if (signal?.aborted) return
          const tagged = batch.map(s => PluginManager._tagStream(s, plugin, isWarpPlaneHeld())).filter(keep)
          allStreams = allStreams.filter(s => s.pluginId !== plugin.id)
          allStreams = allStreams.concat(tagged)
          onBatch(allStreams)
        } : null
        const streams = await withCancelTimeout(
          sig => plugin.getStreams({ type, id, name, signal: sig, genres, season, episode, originalName, originCountry, originalLanguage, seasonsList, englishName, year, onBatch: pluginOnBatch }),
          plugin.streamsTimeoutMs || STREAMS_TIMEOUT_MS, signal, `getStreams timeout in ${plugin.id}`)
        const duration = Date.now() - t0
        recordPluginPerf('getStreams*', plugin.id, duration, streams?.length || 0)
        console.log(`[PM perf] getStreams* ${plugin.id}: ${duration}ms (${streams?.length || 0})`)
        if (streams && streams.length > 0) {
          const tagged = streams.map(s => PluginManager._tagStream(s, plugin, isWarpPlaneHeld())).filter(keep)
          allStreams = allStreams.filter(s => s.pluginId !== plugin.id)
          allStreams = allStreams.concat(tagged)
          if (onBatch) onBatch(allStreams)
          return tagged
        }
        return []
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        const duration = Date.now() - t0
        recordPluginPerf('getStreams*', plugin.id, duration, 0, e?.message || String(e))
        console.warn(`[PM perf] getStreams* ${plugin.id}: falló tras ${duration}ms - ${e?.message || e}`)
        logError(`getStreams failed in plugin ${plugin.id}`, String(e?.message || e))
        return []
      }
    })
    await Promise.all(promises)

    // Mismo criterio que getStreams: los streams _noCache (URLs firmadas de
    // vida corta, p.ej. DLive ~4 min) no se cachean — servirían tokens
    // muertos. En abort el conjunto parcial tampoco se persiste.
    if (allStreams.length > 0 && !signal?.aborted && !allStreams.some(s => s._noCache)) {
      PluginManager.streamCache.set(cacheKey, { streams: allStreams, ts: Date.now() })
      if (PluginManager.streamCache.size > 50) {
        const oldest = PluginManager.streamCache.keys().next().value
        if (oldest) PluginManager.streamCache.delete(oldest)
      }
      PluginManager._persistDiskCache()
    }

    return allStreams
  }

  // Search cache: key = query, value = { results, ts }
  static searchCache = new Map()
  static SEARCH_TTL_MS = 30 * 60 * 1000 // 30 minutes

  // Progressive search: calls onBatch with partial results as each plugin completes
  async searchAllProgressive(query, signal, onBatch) {
    await this.ensureReady()
    const q = (query || '').trim().toLowerCase()
    if (!q) return []

    // Check cache
    const cached = PluginManager.searchCache.get(q)
    if (cached && (Date.now() - cached.ts < PluginManager.SEARCH_TTL_MS)) {
      if (onBatch) onBatch(cached.results)
      return cached.results
    }

    const results = []
    let anyPluginOk = false
    const promises = this.plugins.map(async plugin => {
      const t0 = Date.now()
      try {
        const items = await withCancelTimeout(
          sig => plugin.search({ query, signal: sig }),
          SEARCH_TIMEOUT_MS, signal,
          `search timeout in ${plugin.id}`
        )
        anyPluginOk = true
        const duration = Date.now() - t0
        recordPluginPerf('search', plugin.id, duration, items?.length || 0)
        console.log(`[PM perf] search ${plugin.id}: ${duration}ms (${items?.length || 0})`)
        if (items && items.length > 0) {
          const tagged = items.map(item => ({ ...item, pluginId: plugin.id, pluginName: plugin.name }))
          results.push(...tagged)
          if (onBatch) onBatch([...results])
          return tagged
        }
        return []
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        const duration = Date.now() - t0
        recordPluginPerf('search', plugin.id, duration, 0, e?.message || String(e))
        console.warn(`[PM perf] search ${plugin.id}: falló tras ${duration}ms - ${e?.message || e}`)
        logError(`search failed in plugin ${plugin.id}`, String(e?.message || e))
        return []
      }
    })

    await Promise.allSettled(promises)

    // No cachear si todos los plugins fallaron (caída de red/WARP) o la
    // búsqueda se abortó a medias: un [] congelado 30 min ocultaría
    // resultados reales cuando la red volviera.
    if (!signal?.aborted && anyPluginOk) {
      PluginManager.searchCache.set(q, { results, ts: Date.now() })
    }
    if (PluginManager.searchCache.size > 30) {
      const oldest = PluginManager.searchCache.keys().next().value
      if (oldest) PluginManager.searchCache.delete(oldest)
    }

    return results
  }

  async getEpg(date, channelId, signal) {
    await this.ensureReady()
    // En paralelo: antes era secuencial y cada plugin lento bloqueaba al siguiente
    const results = await Promise.all(this.plugins.map(async plugin => {
      try {
        if (typeof plugin.getEpg === 'function') {
          const programs = await withCancelTimeout(
            sig => plugin.getEpg({ date, channelId, signal: sig }),
            EPG_TIMEOUT_MS, signal || null,
            `getEpg timeout in ${plugin.id}`)
          if (programs && programs.length > 0) {
            return programs.map(p => ({ ...p, pluginId: plugin.id, pluginName: plugin.name }))
          }
        }
      } catch (e) {
        logError(`getEpg failed in plugin ${plugin.id}`, String(e?.message || e))
      }
      return []
    }))
    return results.flat()
  }
}

// Clear stale TMDB disk cache and stream cache on startup
try { removeItemSync('octostream_tmdb_cache') } catch { /* ignorado */ }
PluginManager.clearStreamCache()

export const pluginManager = new PluginManager()
export default pluginManager

// Hook de depuración para auditorías en vivo desde el WebView (CDP):
// window.__pluginManager.getCatalogContent/getStreams — mismo patrón que
// window.__plurtaskoAudit. No ejecuta nada por sí solo.
if (typeof window !== 'undefined') window.__pluginManager = pluginManager
