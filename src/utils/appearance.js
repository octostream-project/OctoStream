// Preferencias de apariencia (modelo cinelite.st): tema de portada, fondo
// animado de la app, visibilidad e intensidad. Todo se guarda en localStorage
// via storage.js y se aplica al instante — sin recargar.
import { getItemSync, setItemSync } from './storage.js'

const THEME_KEY = 'octostream_appearance_theme'
const BG_KEY = 'octostream_appearance_bg'
const BG_SHOW_KEY = 'octostream_appearance_bg_show'
const BG_INTENSITY_KEY = 'octostream_appearance_bg_intensity'

// Temas de portada. 'clasico' es el layout actual (filas de pósters).
// 'destacado' añade un héroe a pantalla completa con el backdrop del primer
// título de la primera fila (estilo Marquee de cinelite). 'rejilla' convierte
// la portada en una parrilla densa de tarjetas (estilo Broadcast).
export const HOME_THEMES = [
  { id: 'clasico', name: 'Clásico', desc: 'Filas de pósters como siempre' },
  { id: 'destacado', name: 'Destacado', desc: 'Héroe a pantalla completa con el título principal' },
  { id: 'rejilla', name: 'Rejilla', desc: 'Parrilla densa de tarjetas' },
]

// Fondos de la app. `dark` es el liso actual; el resto son capas animadas CSS
// (sin imágenes — cero tráfico de red). Los animados respetan
// prefers-reduced-motion y se pausan en segundo plano via visibilitychange.
export const BACKGROUNDS = [
  { id: 'dark', name: 'Oscuro', desc: 'El fondo liso de siempre' },
  { id: 'onyx', name: 'Ónix', desc: 'Negro puro — ideal OLED' },
  { id: 'midnight', name: 'Medianoche', desc: 'Azul profundo en degradado' },
  { id: 'mood', name: 'Ánimo', desc: 'Manchas de color que se mueven despacio' },
  { id: 'galaxy', name: 'Galaxia', desc: 'Campo de estrellas titilantes' },
  { id: 'silk', name: 'Seda', desc: 'Ondas suaves de luz en diagonal' },
  { id: 'snow', name: 'Nieve', desc: 'Copos diminutos cayendo' },
  { id: 'rays', name: 'Rayos de luz', desc: 'Haces de luz en diagonal' },
  { id: 'topo', name: 'Topografía', desc: 'Curvas de nivel tenues' },
]

export function getHomeTheme() {
  const v = getItemSync(THEME_KEY)
  return HOME_THEMES.some(t => t.id === v) ? v : 'clasico'
}
export function setHomeTheme(id) {
  setItemSync(THEME_KEY, id)
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

export function getBackground() {
  const v = getItemSync(BG_KEY)
  return BACKGROUNDS.some(b => b.id === v) ? v : 'dark'
}
export function setBackground(id) {
  setItemSync(BG_KEY, id)
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

export function getBackgroundShown() {
  return getItemSync(BG_SHOW_KEY) !== 'false'
}
export function setBackgroundShown(on) {
  setItemSync(BG_SHOW_KEY, on ? 'true' : 'false')
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

// 0..100 — escala la opacidad de la capa animada. No afecta al fondo liso.
export function getBackgroundIntensity() {
  const v = parseInt(getItemSync(BG_INTENSITY_KEY) || '60', 10)
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 60
}
export function setBackgroundIntensity(pct) {
  setItemSync(BG_INTENSITY_KEY, String(Math.min(100, Math.max(0, Math.round(pct)))))
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

// Suscripción ligera para React (useSyncExternalStore).
export function subscribeAppearance(cb) {
  window.addEventListener('octostream-appearance', cb)
  return () => window.removeEventListener('octostream-appearance', cb)
}
