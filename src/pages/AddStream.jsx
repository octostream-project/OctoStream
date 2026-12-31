import { useState, useRef } from 'react'
import VideoPlayer from '../components/VideoPlayer.jsx'
import DownloadsList from '../components/DownloadsList.jsx'
import { embedStreamPlugin } from '../plugins/builtIn/index.js'
import { pickLocalVideo, pickLocalSubtitle, playLocalFile, canPickLocalVideo, canPickLocalSubtitle } from '../utils/exoPlayer.js'
import { isAndroidNative, isElectron } from '../utils/platform.js'
import { resolveYouTubeStream } from '../utils/youtube.js'
import { inferStreamType } from '../utils/streamType.js'
import { Play, Link2, Plus, Trash2, Clapperboard, Usb, Subtitles, X } from 'lucide-react'
import EmptyState from '../components/ui/EmptyState.jsx'
import { getItemSync, setItemSync } from '../utils/storage.js'

const STORAGE_KEY = 'octostream_custom_streams'

function loadCustomStreams() {
  try {
    return JSON.parse(getItemSync(STORAGE_KEY) || '[]')
  } catch {
    return []
  }
}

function saveCustomStreams(streams) {
  setItemSync(STORAGE_KEY, JSON.stringify(streams))
}

export default function AddStream() {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [playing, setPlaying] = useState(null)
  const [customStreams, setCustomStreams] = useState(loadCustomStreams)
  const [localError, setLocalError] = useState('')
  const [localPick, setLocalPick] = useState(null)
  const urlRef = useRef(null)
  const canDownload = isAndroidNative() || isElectron()
  const canOpenLocal = canPickLocalVideo()
  const canOpenLocalSubtitle = canPickLocalSubtitle()

  const handleLocalFile = async () => {
    setLocalError('')
    try {
      const res = await pickLocalVideo()
      const files = res?.files?.length ? res.files : (res?.uri ? [res] : [])
      if (!files.length) return
      // Multi-selección: el .srt/.vtt elegido junto al vídeo se engancha solo.
      const isSub = f => /\.(srt|vtt|ass|ssa)$/i.test(f.name || '')
        || /subrip|subtitle|vtt|srt/i.test(f.mimeType || '')
      const subtitle = files.find(isSub) || null
      const video = files.find(f => !isSub(f)) || null
      if (!video?.uri) { setLocalError('No se seleccionó ningún vídeo'); return }
      setLocalPick({ video, subtitle })
    } catch (e) {
      if (e?.message !== 'cancelled') {
        setLocalError(e?.message || 'No se pudo abrir el archivo')
      }
    }
  }

  const handleLocalSubtitle = async () => {
    setLocalError('')
    try {
      const sub = await pickLocalSubtitle()
      if (!sub?.uri) return
      setLocalPick(p => p && { ...p, subtitle: sub })
    } catch (e) {
      if (e?.message !== 'cancelled') {
        setLocalError(e?.message || 'No se pudo abrir el subtítulo')
      }
    }
  }

  const handleLocalPlay = async () => {
    if (!localPick?.video?.uri) return
    setLocalError('')
    try {
      const subName = localPick.subtitle?.name || ''
      const subMime = /\.vtt$/i.test(subName) ? 'text/vtt'
        : /\.(ass|ssa)$/i.test(subName) ? 'text/x-ssa'
        : 'application/x-subrip'
      const subtitles = localPick.subtitle?.uri
        ? [{
            url: localPick.subtitle.uri,
            path: localPick.subtitle.path || null,
            mimeType: subMime,
            label: subName || 'Subtítulos',
          }]
        : null
      const uri = localPick.video.uri
      // Reanudar donde lo dejaste: playLocalFile guarda la posición por URI
      // y la aplica solo al volver a abrir el mismo archivo. En Electron el
      // path real es lo que mpv abre; en Android todo sigue siendo SAF uri.
      await playLocalFile({
        uri,
        path: localPick.video.path || null,
        title: localPick.video.name || 'Archivo local',
        subtitles,
      })
      setLocalPick(null)
    } catch (e) {
      setLocalError(e?.message || 'No se pudo reproducir el archivo')
    }
  }

  const handlePlay = async (streamUrl, streamName) => {
    // YouTube siempre por el extractor (NewPipe/yt-dlp) — nunca iframe.
    // youtube-nocookie.com también (dominio "privacy" de YT).
    if (/(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(streamUrl)) {
      if (!(isAndroidNative() || isElectron())) {
        setLocalError('YouTube solo se reproduce con el extractor nativo')
        return
      }
      try {
        const stream = await resolveYouTubeStream(streamUrl)
        if (stream?.url) {
          setPlaying({
            url: stream.url,
            streamType: stream.streamType || 'mp4',
            name: streamName || 'YouTube',
            quality: stream.quality || 'Auto',
            subtitles: stream.subtitles,
            _refreshUrl: async () => (await resolveYouTubeStream(streamUrl, { force: true }))?.url || null,
          })
          return
        }
        setLocalError('No se pudo resolver el vídeo de YouTube')
      } catch (e) {
        setLocalError(`Error al resolver YouTube: ${e?.message || 'desconocido'}`)
      }
      return
    }
    // magnet: no es embebible — un iframe src="magnet:…" muere en silencio.
    // El player nativo/torrent engine lo resuelve por esquema.
    if (/^magnet:/i.test(streamUrl)) {
      setPlaying({
        url: streamUrl,
        streamType: 'torrent',
        name: streamName || 'Torrent',
        quality: 'Auto',
      })
      return
    }
    const resolved = embedStreamPlugin.resolveEmbed(streamUrl)
    // No etiquetar todo como embed: un mp4/m3u8/mpd pegado por el usuario es
    // reproducción directa y no debe pasar por la cadena de resolución de
    // páginas embed. Las URLs opacas sí siguen como candidatas a resolver;
    // si no producen medio directo, el player las descarta sin mostrar iframe.
    setPlaying({
      url: resolved,
      streamType: inferStreamType(resolved, 'embed'),
      name: streamName || 'Reproductor Embed',
      quality: 'Auto',
    })
  }

  const handleAdd = () => {
    const raw = url.trim()
    if (!raw) return
    // Solo http(s)/magnet persisten — cualquier otra cadena quedaba como
    // entrada muerta (y un javascript:/file: no debe guardarse ni de lejos).
    let ok = /^magnet:/i.test(raw)
    if (!ok) {
      try { ok = ['http:', 'https:'].includes(new URL(raw).protocol) } catch { ok = false }
    }
    if (!ok) {
      setLocalError('URL no válida — usa http(s) o magnet')
      return
    }
    setLocalError('')
    const stream = {
      id: `custom-${Date.now()}`,
      url: raw,
      name: name.trim() || raw.substring(0, 40),
      addedAt: Date.now(),
    }
    const updated = [stream, ...customStreams]
    setCustomStreams(updated)
    saveCustomStreams(updated)
    setUrl('')
    setName('')
  }

  const handleDelete = (id) => {
    const updated = customStreams.filter(s => s.id !== id)
    setCustomStreams(updated)
    saveCustomStreams(updated)
  }

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) {
        setUrl(text.trim())
        urlRef.current?.focus()
      }
    } catch {
      // clipboard not available
    }
  }

  return (
    <div className="p-4 lg:p-6">
      {playing && (
        <VideoPlayer
          mode="vod"
          stream={playing}
          title={playing.name}
          onClose={() => setPlaying(null)}
        />
      )}

      <div className="flex items-center gap-3 mb-6">
        <Link2 className="text-primary-500" size={28} />
        <h1 className="text-2xl font-bold text-white">Añadir Enlace</h1>
      </div>

      <p className="text-dark-400 text-sm mb-6">
        Pega cualquier URL de video embed (YouTube, Vimeo, Dailymotion, Streamable, o cualquier iframe) y reprodúcela al instante.
      </p>

      {canOpenLocal && (
        <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mb-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex-shrink-0 w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                <Usb className="text-primary-400" size={20} />
              </div>
              <div className="min-w-0">
                <p className="text-white font-medium">Abrir desde USB o archivo</p>
                <p className="text-xs text-dark-500">
                  {isAndroidNative()
                    ? 'Vídeos locales: USB OTG, SD o cualquier carpeta (mkv, mp4, avi…)'
                    : 'Vídeos locales de este equipo: disco interno, USB o red montada (mkv, mp4, avi…)'}
                </p>
              </div>
            </div>
            <button onClick={handleLocalFile} className="btn-secondary flex-shrink-0">
              Examinar
            </button>
          </div>
          {localPick && (
            <div className="mt-4 space-y-3">
              <p className="text-sm text-dark-300 truncate">
                <span className="text-dark-500">Vídeo:</span> {localPick.video.name || localPick.video.uri}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {canOpenLocalSubtitle && (
                  <button onClick={handleLocalSubtitle} className="btn-secondary flex items-center gap-1.5">
                    <Subtitles size={16} />
                    {localPick.subtitle ? 'Cambiar subtítulos' : 'Subtítulos (.srt/.vtt)'}
                  </button>
                )}
                {localPick.subtitle && (
                  <span className="text-xs text-dark-400 flex items-center gap-1 truncate">
                    {localPick.subtitle.name || 'subtítulos'}
                    <button
                      onClick={() => setLocalPick(p => p && { ...p, subtitle: null })}
                      className="text-dark-500 hover:text-red-400"
                    >
                      <X size={14} />
                    </button>
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={handleLocalPlay} className="btn-primary flex items-center gap-1.5">
                  <Play size={16} />
                  Reproducir
                </button>
                <button onClick={() => setLocalPick(null)} className="btn-ghost text-sm">
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {canDownload && (
        <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mb-6">
          <DownloadsList />
        </div>
      )}

      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mb-6">
        <div className="space-y-4">
          <div>
            <label className="block text-sm text-dark-300 mb-2">Nombre (opcional)</label>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Ej: Mi película favorita"
              className="input w-full"
            />
          </div>

          <div>
            <label className="block text-sm text-dark-300 mb-2">URL del video</label>
            <div className="flex gap-2">
              <input
                ref={urlRef}
                type="text"
                value={url}
                onChange={e => setUrl(e.target.value)}
                placeholder="https://youtube.com/watch?v=... o URL embed"
                className="input flex-1"
                onKeyDown={e => e.key === 'Enter' && handleAdd()}
              />
              <button onClick={handlePaste} className="btn-secondary">
                Pegar
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <button onClick={handleAdd} disabled={!url.trim()} className="btn-primary">
              <Plus size={18} />
              Guardar enlace
            </button>
            {url.trim() && (
              <button
                onClick={() => handlePlay(url.trim(), name.trim() || 'Reproducción directa')}
                className="btn-secondary"
              >
                <Play size={18} />
                Reproducir ahora
              </button>
            )}
          </div>
          {/* Error junto al formulario — antes solo se pintaba dentro del
          bloque de archivos locales (Android) y en Electron/web los fallos
          de validación/resolución eran silenciosos. */}
          {localError && <p className="text-red-400 text-xs">{localError}</p>}
        </div>
      </div>

      <div>
        <h2 className="text-xl font-bold text-white mb-4">Enlaces guardados</h2>

        {customStreams.length === 0 ? (
          <EmptyState icon={Clapperboard} minH="min-h-[20vh]">
            No tienes enlaces guardados
            <span className="text-dark-500 text-sm">Añade una URL arriba para empezar</span>
          </EmptyState>
        ) : (
          <div className="space-y-2">
            {customStreams.map(stream => (
              <div
                key={stream.id}
                className="flex items-center gap-4 bg-dark-800 rounded-lg p-4 hover:bg-dark-700 transition-colors group"
              >
                <div className="flex-shrink-0 w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
                  <Link2 className="text-primary-400" size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-white font-medium truncate">{stream.name}</p>
                  <p className="text-xs text-dark-500 truncate">{stream.url}</p>
                </div>
                <button
                  onClick={() => handlePlay(stream.url, stream.name)}
                  aria-label={`Reproducir ${stream.name}`}
                  className="btn-ghost p-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 transition-opacity"
                >
                  <Play size={20} />
                </button>
                <button
                  onClick={() => handleDelete(stream.id)}
                  aria-label={`Borrar ${stream.name}`}
                  className="btn-ghost p-2 text-red-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 transition-opacity"
                >
                  <Trash2 size={18} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
