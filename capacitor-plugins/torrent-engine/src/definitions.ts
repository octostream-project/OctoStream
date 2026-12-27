import type { PluginListenerHandle } from '@capacitor/core'

export interface TorrentStartOptions {
  /** magnet: URI or http(s) URL of a .torrent file */
  url: string
  /** Season/episode for picking the right file inside season packs */
  season?: number
  episode?: number
  /** Fuerza un índice de archivo concreto (elegido vía listFiles) */
  fileIndex?: number
  title?: string
}

export interface TorrentFileEntry {
  /** Índice del archivo dentro del torrent */
  index: number
  /** Ruta/nombre dentro del torrent (incluye carpetas del pack) */
  name: string
  size: number
}

export interface TorrentListResult {
  files: TorrentFileEntry[]
  infoHash: string
  numFiles: number
}

export interface TorrentStartResult {
  /** Local streaming endpoint for ExoPlayer, e.g. http://127.0.0.1:PORT/ */
  url: string
  fileName: string
  sizeBytes: number
  infoHash: string
  fileIndex: number
  numFiles: number
}

export interface TorrentStatusResult {
  state: string
  progress: number
  downloadRate: number
  uploadRate: number
  peers: number
  seeds: number
  totalDone: number
  totalSize: number
  fileName: string
}

export interface TorrentProgressEvent {
  state: string
  progress: number
  downloadRate: number
  uploadRate: number
  peers: number
  seeds: number
  totalDone: number
  totalSize: number
  fileName: string
}

export interface TorrentDownloadResult {
  name: string
  path: string
  sizeBytes: number
  infoHash: string
  fileIndex: number
  /** true si el archivo ya estaba completo en disco */
  complete: boolean
}

export interface TorrentDownloadEntry {
  /** Ruta relativa dentro del directorio de descargas */
  name: string
  /** Ruta absoluta (reproducible como file:// con localFile) */
  path: string
  size: number
}

export interface HttpDownloadOptions {
  /** URL http(s) directa de un archivo de vídeo (mp4/mkv, debrid, etc.) */
  url: string
  /** Nombre sugerido del archivo (se sanea; la extensión sale de la URL si falta) */
  name?: string
  /** Cabeceras extra (User-Agent/Referer) para CDNs que las exigen */
  headers?: Record<string, string>
  /** Mantener la salida VPS/WARP del enlace AllDebrid al descargarlo. */
  vps?: boolean
  /**
   * URL del stream de audio acompañante (YouTube video-only + audio-only):
   * ambos se bajan a .part y se muxean a mp4 con MediaMuxer (Android).
   */
  audioUrl?: string
  /**
   * true = red física, ignorando el proxy WARP — lo exigen las URLs firmadas
   * de googlevideo (la resolución ya salió por la IP física).
   */
  direct?: boolean
}

export interface HttpDownloadResult {
  /** Nombre final del archivo dentro del directorio de descargas */
  name: string
  /** Ruta absoluta (reproducible como file:// con localFile) */
  path: string
  sizeBytes: number
  /** true si el archivo ya estaba completo en disco */
  complete: boolean
}

export interface DownloadDirInfo {
  /** Ruta absoluta actual de descargas */
  path: string
  /** true si es una carpeta elegida por el usuario (no la interna de la app) */
  custom: boolean
  /** Android API 30+: false si falta "Acceso a todos los archivos" */
  allFilesAccess?: boolean
}

export interface PickDownloadDirResult {
  /** Ruta elegida (ausente si needsPermission o cancelado) */
  path?: string
  custom?: boolean
  /** Android: hay que conceder "Acceso a todos los archivos" y reintentar */
  needsPermission?: boolean
}

export interface DownloadVolume {
  /** Etiqueta del volumen (p.ej. "Almacenamiento interno", "Tarjeta SD", "USB") */
  label: string
  /** Ruta escribible de la app en ese volumen (…/Android/data/pkg/files/downloads) */
  path: string
  removable: boolean
  freeBytes: number
  writable: boolean
}

export interface TorrentScrapeResult {
  /** Seeders según el tracker (-1 si ninguno respondió) */
  seeds: number
  /** Leechers/peers según el tracker (-1 si ninguno respondió) */
  peers: number
  infoHash?: string
}

export interface TorrentEnginePlugin {
  start(options: TorrentStartOptions): Promise<TorrentStartResult>
  /**
   * Scrape de trackers: seeds/peers del swarm para mostrar en la lista de
   * fuentes. Anuncia el torrent con todas las piezas en IGNORE (sin tráfico
   * de descarga); tarda ~2-14s según el tracker.
   */
  scrape(options: { url: string }): Promise<TorrentScrapeResult>
  /** Lista los archivos de vídeo del torrent (solo metadatos) para picker UI */
  listFiles(options: { url: string }): Promise<TorrentListResult>
  /**
   * Descarga offline: baja el archivo elegido al directorio persistente de
   * descargas. El progreso llega por 'torrentProgress'; complete=true si ya
   * estaba en disco. Comparte el slot del motor con start().
   */
  download(options: TorrentStartOptions): Promise<TorrentDownloadResult>
  /**
   * Descarga directa http(s): baja un archivo de vídeo al directorio de
   * descargas. El progreso llega por 'torrentProgress' (mismo evento que la
   * descarga torrent). No aplica a HLS (m3u8).
   */
  downloadHttp(options: HttpDownloadOptions): Promise<HttpDownloadResult>
  /** Lista los vídeos del directorio de descargas */
  listDownloads(): Promise<{ files: TorrentDownloadEntry[] }>
  /** Borra un archivo del directorio de descargas (path de listDownloads) */
  deleteDownload(options: { path: string }): Promise<{ deleted: boolean }>
  /** Carpeta de descarga actual */
    getDownloadDir(): Promise<DownloadDirInfo>
    /** Consulta el permiso sin acceder al sistema de archivos. */
    getStorageAccess(): Promise<{ granted: boolean }>
  /** Selector de carpeta de descargas (SAF en Android, diálogo en Electron) */
  pickDownloadDir(): Promise<PickDownloadDirResult>

  /**
   * Persiste la carpeta elegida con un picker externo (el SAF tree picker
   * está en @octostream/exo-player). Acepta treeUri content:// y decide
   * modo ruta real (con all-files) o árbol SAF.
   */
  setDownloadDir(options: { treeUri: string }): Promise<PickDownloadDirResult>
  /**
   * Volúmenes montados con carpeta de la app escribible sin permisos
   * (interno, SD, USB OTG). Vía garantizada cuando el SAF tree picker no
   * existe en la ROM o el sistema rechaza la selección (raíz/Descargas).
   */
  downloadVolumes(): Promise<{ volumes: DownloadVolume[] }>
  /** Fija la carpeta por ruta real (de downloadVolumes u otra escribible) */
  setDownloadDirPath(options: { path: string }): Promise<PickDownloadDirResult>
  /**
   * Pide el acceso de escritura al almacenamiento: diálogo runtime en
   * API<=29, pantalla "Acceso a todos los archivos" en API 30+
   * (Storage Scopes en GrapheneOS). Devuelve si quedó concedido.
   */
  requestStorageAccess(): Promise<{ granted: boolean }>
  /** Vuelve a la carpeta por defecto */
  resetDownloadDir(): Promise<void>
  stop(): Promise<void>
  status(): Promise<TorrentStatusResult>
  addListener(eventName: 'torrentProgress', listenerFunc: (event: TorrentProgressEvent) => void): Promise<PluginListenerHandle>
}
