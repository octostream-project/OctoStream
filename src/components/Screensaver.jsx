import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'

// Salvapantallas: backdrops del contenido del usuario (continuar viendo /
// mi lista) rotando con crossfade + reloj grande, estilo media center.
// Si no hay backdrops disponibles, cae al logo flotante de siempre.
// Se descarta con cualquier interaccion, y el toque/tecla que despierta
// NO se propaga a la app (capture + stopImmediatePropagation).

const ROTATE_MS = 10000

function formatTime(d) {
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}
function formatDate(d) {
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
}

export default function Screensaver({ onDismiss }) {
  const dismissedRef = useRef(false)

  // Backdrops unicos del contenido propio (mi lista + historial), maximo 10.
  // Se seleccionan las piezas crudas y se memoriza la union: devolver un array
  // nuevo desde useStore re-renderizaria ante CUALQUIER cambio del store.
  const favorites = useStore(s => s.favorites)
  const watchHistory = useStore(s => s.watchHistory)
  const backdrops = useMemo(() => {
    const urls = []
    for (const item of [...(favorites || []), ...(watchHistory || [])]) {
      const bd = item?.backdrop
      if (bd && !urls.includes(bd)) urls.push(bd)
      if (urls.length >= 10) break
    }
    return urls
  }, [favorites, watchHistory])

  const [index, setIndex] = useState(0)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    if (backdrops.length < 2) return undefined
    const t = setInterval(() => setIndex(i => (i + 1) % backdrops.length), ROTATE_MS)
    return () => clearInterval(t)
  }, [backdrops.length])

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15000)
    return () => clearInterval(t)
  }, [])

  // Dismiss on any interaction (ver comentario de captura arriba).
  useEffect(() => {
    const dismiss = (e) => {
      e?.preventDefault?.()
      e?.stopImmediatePropagation?.()
      if (dismissedRef.current) return
      dismissedRef.current = true
      onDismiss?.()
    }
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'touchmove', 'wheel', 'click']
    events.forEach(e => window.addEventListener(e, dismiss, { once: true, capture: true }))
    return () => {
      events.forEach(e => window.removeEventListener(e, dismiss, { capture: true }))
    }
  }, [onDismiss])

  const hasBackdrops = backdrops.length > 0

  return (
    <div
      className="fixed inset-0 z-[100] bg-black flex items-center justify-center cursor-pointer"
      style={{ animation: 'screensaver-fade-in 0.6s ease-out' }}
      onClick={() => {
        if (!dismissedRef.current) {
          dismissedRef.current = true
          onDismiss?.()
        }
      }}
    >
      {/* Backdrops rotando con crossfade (o nada si no hay — cae el logo) */}
      {hasBackdrops && backdrops.map((url, i) => (
        <img
          key={url}
          src={url.replace('/w780/', '/w1280/')}
          alt=""
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-[2000ms]"
          style={{ opacity: i === index % backdrops.length ? 0.55 : 0 }}
          draggable={false}
        />
      ))}
      {hasBackdrops && (
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-black/40" />
      )}

      {/* Logo flotante solo cuando no hay backdrops */}
      {!hasBackdrops && (
        <div className="absolute" style={{ animation: 'screensaver-drift-x 14s ease-in-out infinite alternate', left: '15%', right: '15%', top: 0, bottom: 0 }}>
          <div className="absolute left-0 right-0" style={{ animation: 'screensaver-drift-y 11s ease-in-out infinite alternate', top: '15%', bottom: '15%' }}>
            <div className="flex flex-col items-center gap-4 opacity-80" style={{ animation: 'screensaver-tilt 9s ease-in-out infinite alternate' }}>
              <img
                src="/logo-full.png"
                alt="OctoStream"
                className="w-64 h-auto"
                style={{ filter: 'drop-shadow(0 0 40px rgba(124, 58, 237, 0.45))' }}
                draggable={false}
              />
            </div>
          </div>
        </div>
      )}

      {/* Reloj + fecha abajo a la derecha */}
      <div className="absolute bottom-8 right-8 text-right select-none">
        <p className="text-white/90 font-extralight leading-none drop-shadow-lg" style={{ fontSize: 'clamp(2.5rem, 7vw, 5rem)' }}>
          {formatTime(now)}
        </p>
        <p className="text-white/60 text-sm lg:text-lg mt-1 capitalize drop-shadow">
          {formatDate(now)}
        </p>
      </div>

      {/* Logo pequeño abajo a la izquierda cuando hay backdrops */}
      {hasBackdrops && (
        <img
          src="/logo-full.png"
          alt=""
          className="absolute bottom-8 left-8 w-32 h-auto opacity-70"
          draggable={false}
        />
      )}

      {/* Hint at bottom center */}
      <div className="absolute bottom-8 left-0 right-0 text-center pointer-events-none">
        <p className="text-dark-600 text-sm animate-pulse">
          Toca la pantalla o pulsa una tecla para continuar
        </p>
      </div>

      <style>{`
        @keyframes screensaver-fade-in {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes screensaver-drift-x {
          from { transform: translateX(0); }
          to { transform: translateX(100%); }
        }
        @keyframes screensaver-drift-y {
          from { transform: translateY(0); }
          to { transform: translateY(100%); }
        }
        @keyframes screensaver-tilt {
          from { transform: rotate(-8deg); }
          to { transform: rotate(8deg); }
        }
      `}</style>
    </div>
  )
}
