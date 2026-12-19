// Capa de fondo animado de la app, fija detrás de todo el contenido.
// Modelo cinelite.st: fondos generativos CSS (cero imágenes/red), pausados
// cuando la pestaña no es visible y quietos si el sistema pide menos movimiento.
import { useEffect, useState } from 'react'
import {
  getBackground, getBackgroundShown, getBackgroundIntensity, subscribeAppearance,
} from '../utils/appearance.js'

const REDUCED = typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export default function AppBackground() {
  // Re-render al cambiar cualquier preferencia de apariencia.
  const [, force] = useState(0)
  useEffect(() => subscribeAppearance(() => force(v => v + 1)), [])

  const bg = getBackground()
  const shown = getBackgroundShown()
  const intensity = getBackgroundIntensity() / 100
  const [hidden, setHidden] = useState(document.hidden)
  useEffect(() => {
    const onVis = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const paused = hidden || REDUCED
  const opacity = shown ? intensity : 0

  // Fondos lisos: se pintan con color, sin capa animada.
  if (bg === 'dark') return <div aria-hidden className="app-bg" style={{ background: '#020617' }} />
  if (bg === 'onyx') return <div aria-hidden className="app-bg" style={{ background: '#000000' }} />

  return (
    <div aria-hidden className="app-bg" data-bg={bg}>
      <div
        className={`app-bg-layer app-bg-${bg}`}
        style={{ opacity, animationPlayState: paused ? 'paused' : undefined }}
        data-paused={paused ? '' : undefined}
      />
    </div>
  )
}
