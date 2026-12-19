// Preferencias de apariencia (modelo cinelite.st): tema de portada, fondo
// animado de la app, visibilidad e intensidad. Todo se guarda en localStorage
// via storage.js y se aplica al instante — sin recargar.
import { getItemSync, setItemSync } from './storage.js'

const THEME_KEY = 'octostream_appearance_theme'
const BG_KEY = 'octostream_appearance_bg'
const BG_SHOW_KEY = 'octostream_appearance_bg_show'
const BG_INTENSITY_KEY = 'octostream_appearance_bg_intensity'
const ACCENT_KEY = 'octostream_appearance_accent'
const HERO_AUTOPLAY_KEY = 'octostream_appearance_hero_autoplay'
const HERO_INTERVAL_KEY = 'octostream_appearance_hero_interval'
const REDUCE_MOTION_KEY = 'octostream_appearance_reduce_motion'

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
  { id: 'dynamic', name: 'Dinámico', desc: 'Backdrop del destacado desenfocado' },
  { id: 'topo', name: 'Topografía', desc: 'Curvas de nivel tenues' },
]

// Fondo especial: usa el backdrop del titulo destacado, desenfocado y tenue.
// La URL la publica HomeHero via dynamicBg.js — sin trafico extra porque la
// imagen ya se descarga para el hero.
// Colores de acento de la app. El primero es el violeta/indigo de siempre.
// Se aplican sobrescribiendo las variables --color-primary-* de Tailwind v4
// en :root via data-accent (ver index.css).
export const ACCENTS = [
  { id: 'violeta', name: 'Violeta', dot: '#6366f1' },
  { id: 'azul', name: 'Azul', dot: '#3b82f6' },
  { id: 'cyan', name: 'Cyan', dot: '#06b6d4' },
  { id: 'verde', name: 'Verde', dot: '#10b981' },
  { id: 'rosa', name: 'Rosa', dot: '#f43f5e' },
  { id: 'ambar', name: 'Ámbar', dot: '#f59e0b' },
]

export function getAccent() {
  const v = getItemSync(ACCENT_KEY)
  return ACCENTS.some(a => a.id === v) ? v : 'violeta'
}
export function setAccent(id) {
  setItemSync(ACCENT_KEY, id)
  applyAccent()
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}
export function applyAccent() {
  const id = getAccent()
  if (id === 'violeta') delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = id
}

// Carrusel del hero del tema destacado.
export function getHeroAutoplay() {
  return getItemSync(HERO_AUTOPLAY_KEY) !== 'false'
}
export function setHeroAutoplay(on) {
  setItemSync(HERO_AUTOPLAY_KEY, on ? 'true' : 'false')
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}
// Segundos entre titulos (5/8/12). Por defecto 8.
export function getHeroInterval() {
  const v = parseInt(getItemSync(HERO_INTERVAL_KEY) || '8', 10)
  return [5, 8, 12].includes(v) ? v : 8
}
export function setHeroInterval(sec) {
  setItemSync(HERO_INTERVAL_KEY, String(sec))
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

// Reducir animaciones globalmente (zooms, transiciones, fondos animados).
export function getReduceMotion() {
  return getItemSync(REDUCE_MOTION_KEY) === 'true'
}
export function setReduceMotion(on) {
  setItemSync(REDUCE_MOTION_KEY, on ? 'true' : 'false')
  applyReduceMotion()
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}
export function applyReduceMotion() {
  document.documentElement.classList.toggle('reduce-motion', getReduceMotion())
}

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

// ---- Temas predefinidos: combos fondo+acento+tema+densidad de un tap ----
export const PRESETS = [
  {
    id: 'cine', name: 'Cine nocturno', desc: 'Destacado + dinámico + violeta',
    theme: 'destacado', bg: 'dynamic', accent: 'violeta', cardSize: 'normal',
    swatch: ['#312e81', '#0f172a', '#6366f1'],
  },
  {
    id: 'oled', name: 'OLED puro', desc: 'Rejilla + ónix + cyan',
    theme: 'rejilla', bg: 'onyx', accent: 'cyan', cardSize: 'compact',
    swatch: ['#000000', '#164e63', '#06b6d4'],
  },
  {
    id: 'nebulosa', name: 'Nebulosa', desc: 'Destacado + ánimo + rosa',
    theme: 'destacado', bg: 'mood', accent: 'rosa', cardSize: 'normal',
    swatch: ['#4c0519', '#1e1b4b', '#f43f5e'],
  },
  {
    id: 'clasico-azul', name: 'Clásico azul', desc: 'Clásico + oscuro + azul',
    theme: 'clasico', bg: 'dark', accent: 'azul', cardSize: 'normal',
    swatch: ['#020617', '#1e3a8a', '#3b82f6'],
  },
]

export function applyPreset(id) {
  const p = PRESETS.find(x => x.id === id)
  if (!p) return
  // Una sola escritura por clave y un solo evento al final.
  const { setItemSync: set } = { setItemSync }
  set(THEME_KEY, p.theme)
  set(BG_KEY, p.bg)
  set(ACCENT_KEY, p.accent)
  applyAccent()
  // Densidad vive en las preferencias de portada de Home.
  try {
    const prefs = JSON.parse(getItemSync('octostream_home_layout') || '{}') || {}
    set('octostream_home_layout', JSON.stringify({ ...prefs, cardSize: p.cardSize }))
  } catch { /* storage lleno */ }
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

// ---- Tipografia ----
export const FONTS = [
  { id: 'inter', name: 'Inter', desc: 'La de siempre' },
  { id: 'sistema', name: 'Sistema', desc: 'La del dispositivo' },
  { id: 'redondeada', name: 'Redondeada', desc: 'Nunito, mas amable' },
  { id: 'serif', name: 'Serif', desc: 'Elegante en títulos' },
]
const FONT_KEY = 'octostream_appearance_font'
export function getFont() {
  const v = getItemSync(FONT_KEY)
  return FONTS.some(f => f.id === v) ? v : 'inter'
}
export function setFont(id) {
  setItemSync(FONT_KEY, id)
  applyFont()
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}
export function applyFont() {
  const id = getFont()
  if (id === 'inter') delete document.documentElement.dataset.font
  else document.documentElement.dataset.font = id
}

// ---- Radio de bordes ----
export const RADII = [
  { id: 'normal', name: 'Normal' },
  { id: 'redondeado', name: 'Redondeado' },
  { id: 'cuadrado', name: 'Cuadrado' },
]
const RADIUS_KEY = 'octostream_appearance_radius'
export function getRadius() {
  const v = getItemSync(RADIUS_KEY)
  return RADII.some(r => r.id === v) ? v : 'normal'
}
export function setRadius(id) {
  setItemSync(RADIUS_KEY, id)
  applyRadius()
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}
export function applyRadius() {
  const id = getRadius()
  if (id === 'normal') delete document.documentElement.dataset.radius
  else document.documentElement.dataset.radius = id
}

// ---- Barra de navegacion y arranque ----
const NAV_LAYOUT_KEY = 'octostream_nav_layout'
export function getNavLayout() {
  try {
    const v = JSON.parse(getItemSync(NAV_LAYOUT_KEY) || '{}') || {}
    return { order: v.order || [], hidden: v.hidden || [], startPage: v.startPage || '/' }
  } catch {
    return { order: [], hidden: [], startPage: '/' }
  }
}
export function setNavLayout(next) {
  setItemSync(NAV_LAYOUT_KEY, JSON.stringify(next))
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

// Suscripción ligera para React (useSyncExternalStore).
export function subscribeAppearance(cb) {
  window.addEventListener('octostream-appearance', cb)
  return () => window.removeEventListener('octostream-appearance', cb)
}

// Aplicar lo guardado nada mas cargar el modulo (antes del primer paint).
if (typeof document !== 'undefined') {
  applyAccent()
  applyReduceMotion()
  applyFont()
  applyRadius()
}
