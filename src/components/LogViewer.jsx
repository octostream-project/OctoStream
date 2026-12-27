// Visor de logs de diagnóstico estilo Kodi (Ajustes → Sistema).
//
// Lee los ring buffers nativos de CloudProxy (WARP + narrativa JS que
// entra por el puente log()) y ExoPlayer (player), los fusiona por
// timestamp y los muestra coloreados por nivel. Formato de línea:
//   MM-dd HH:mm:ss.SSS NIVEL COMPONENTE | mensaje
// Android no permite leer logcat sin permiso de sistema — por eso el
// buffer vive en memoria dentro de la propia app (OctoLog.java).

import { useState, useEffect, useRef, useCallback } from 'react'
import { RefreshCw, Copy, Check } from 'lucide-react'
import { isAndroidNative } from '../utils/platform.js'

async function fetchNativeLogs() {
  const chunks = []
  try {
    const { CloudProxy } = await import('@octostream/cloud-proxy')
    const r = await CloudProxy.getLogs()
    if (r?.logs) chunks.push(r.logs)
  } catch { /* plugin no disponible */ }
  try {
    const { ExoPlayer } = await import('@octostream/exo-player')
    const r = await ExoPlayer.getLogs()
    if (r?.logs) chunks.push(r.logs)
  } catch { /* plugin no disponible */ }
  return chunks
}

// Fusiona los buffers por el timestamp "MM-dd HH:mm:ss.SSS" de cabecera.
function mergeLines(chunks) {
  const lines = []
  for (const chunk of chunks) {
    for (const line of chunk.split('\n')) {
      if (line.trim()) lines.push(line)
    }
  }
  lines.sort((a, b) => a.slice(0, 18).localeCompare(b.slice(0, 18)))
  return lines
}

function levelOf(line) {
  const m = /^.{18}\s([DIWE])/.exec(line)
  return m ? m[1] : 'I'
}

const LEVEL_COLORS = {
  D: 'text-dark-400',
  I: 'text-sky-300',
  W: 'text-amber-400',
  E: 'text-red-400',
}

export default function LogViewer() {
  const [lines, setLines] = useState([])
  const [loading, setLoading] = useState(false)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [copied, setCopied] = useState(false)
  const [lineCount, setLineCount] = useState(0)
  const boxRef = useRef(null)
  const android = isAndroidNative()

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      if (!android) {
        setLines(['El visor nativo solo está disponible en Android. En desktop los logs van a la consola de devtools.'])
        setLineCount(0)
        return
      }
      const chunks = await fetchNativeLogs()
      const merged = mergeLines(chunks)
      setLines(merged.length ? merged : ['(sin líneas todavía — el buffer se llena conforme la app trabaja)'])
      setLineCount(merged.length)
    } finally {
      setLoading(false)
    }
  }, [android])

  useEffect(() => { refresh() }, [refresh])

  // Auto-scroll al final tras cada refresco — lo último es lo importante.
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [lines, errorsOnly])

  const copyAll = async () => {
    const text = visibleLines.join('\n')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Fallback WebView antiguo: selección manual en un textarea temporal.
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      try { document.execCommand('copy') } catch { /* sin portapapeles */ }
      ta.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const visibleLines = errorsOnly
    ? lines.filter(l => levelOf(l) === 'W' || levelOf(l) === 'E')
    : lines

  return (
    <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
          <RefreshCw className="text-primary-400" size={22} />
        </div>
        <div className="flex-1">
          <h3 className="text-white font-bold">Registro de diagnóstico</h3>
          <p className="text-dark-400 text-sm">
            Log interno de la app — WARP, reproducción, resolución de fuentes y errores
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button
          onClick={refresh}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg bg-dark-700 text-dark-200 text-xs font-medium hover:bg-dark-600 disabled:opacity-50 flex items-center gap-1.5"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          Actualizar
        </button>
        <button
          onClick={copyAll}
          className="px-3 py-1.5 rounded-lg bg-dark-700 text-dark-200 text-xs font-medium hover:bg-dark-600 flex items-center gap-1.5"
        >
          {copied ? <Check size={13} className="text-green-400" /> : <Copy size={13} />}
          {copied ? 'Copiado' : 'Copiar todo'}
        </button>
        <label className="flex items-center gap-2 text-xs text-dark-300 ml-auto cursor-pointer">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={e => setErrorsOnly(e.target.checked)}
            className="accent-primary-500"
          />
          Solo avisos y errores
        </label>
        <span className="text-xs text-dark-500">{lineCount} líneas</span>
      </div>

      <div
        ref={boxRef}
        className="bg-dark-950 rounded-lg border border-dark-700 p-3 h-72 overflow-auto font-mono text-[11px] leading-relaxed select-text"
        data-tv-scroll
      >
        {visibleLines.map((line, i) => (
          <div key={i} className={LEVEL_COLORS[levelOf(line)] || 'text-dark-300'} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {line}
          </div>
        ))}
      </div>

      <p className="text-dark-500 text-xs mt-3">
        Memoria de las últimas ~1000 líneas de esta sesión. Úsalo al reportar
        un problema: copia el contenido y adjúntalo.
      </p>
    </div>
  )
}
