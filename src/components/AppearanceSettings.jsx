// Sección Apariencia de Ajustes — modelo cinelite.st: tarjetas con miniatura
// visual del tema/fondo en vez de listas de texto. Los fondos se previsualizan
// con la misma capa CSS animada real a tamaño mini.
import { useEffect, useState } from 'react'
import { Palette, LayoutTemplate, Image as ImageIcon, Play, LayoutGrid, Sparkles, Type, Navigation, ArrowUp, ArrowDown, Eye, EyeOff } from 'lucide-react'
import Toggle from './ui/Toggle.jsx'
import {
  HOME_THEMES, BACKGROUNDS, ACCENTS,
  getAccent, setAccent,
  getHeroAutoplay, setHeroAutoplay,
  getHeroInterval, setHeroInterval,
  getReduceMotion, setReduceMotion,
  PRESETS, applyPreset,
  FONTS, getFont, setFont,
  RADII, getRadius, setRadius,
  getNavLayout, setNavLayout,
  getHomeTheme, setHomeTheme,
  getBackground, setBackground,
  getBackgroundShown, setBackgroundShown,
  getBackgroundIntensity, setBackgroundIntensity, subscribeAppearance,
} from '../utils/appearance.js'
import { getItemSync, setItemSync } from '../utils/storage.js'

function useAppearance() {
  const [, force] = useState(0)
  useEffect(() => subscribeAppearance(() => force(v => v + 1)), [])
  return {
    theme: getHomeTheme(),
    bg: getBackground(),
    bgShown: getBackgroundShown(),
    intensity: getBackgroundIntensity(),
  }
}

// Tamano de tarjetas: vive en las preferencias de portada de Home
// (octostream_home_layout.cardSize) — aqui solo se expone con picker visual.
const HOME_LAYOUT_KEY = 'octostream_home_layout'
function readCardSize() {
  try { return JSON.parse(getItemSync(HOME_LAYOUT_KEY) || '{}').cardSize || 'normal' } catch { return 'normal' }
}
function writeCardSize(size) {
  let prefs = {}
  try { prefs = JSON.parse(getItemSync(HOME_LAYOUT_KEY) || '{}') || {} } catch { prefs = {} }
  setItemSync(HOME_LAYOUT_KEY, JSON.stringify({ ...prefs, cardSize: size }))
  window.dispatchEvent(new CustomEvent('octostream-appearance'))
}

const CARD_SIZES = [
  { id: 'compact', name: 'Compactas', cols: 5 },
  { id: 'normal', name: 'Medianas', cols: 4 },
  { id: 'large', name: 'Grandes', cols: 3 },
]

function CardSizePreview({ cols }) {
  const cell = { width: cols === 3 ? '1.5rem' : cols === 4 ? '1.15rem' : '0.9rem', height: cols === 3 ? '2.25rem' : cols === 4 ? '1.7rem' : '1.35rem' }
  return (
    <div className="h-full w-full overflow-hidden rounded-lg bg-dark-900 p-1.5">
      <div className="flex gap-1 mb-1">
        {Array.from({ length: cols }).map((_, i) => (
          <span key={i} className="flex-none rounded-sm bg-dark-700" style={cell} />
        ))}
      </div>
      <div className="flex gap-1">
        {Array.from({ length: cols }).map((_, i) => (
          <span key={i} className="flex-none rounded-sm bg-dark-700/70" style={cell} />
        ))}
      </div>
    </div>
  )
}

// Secciones ocultables/reordenables de la barra. Inicio y Ajustes quedan
// fuera: no se pueden ocultar. Las claves son las rutas de BottomNav.
const NAV_SECTIONS = [
  { to: '/platforms', label: 'Plataformas' },
  { to: '/live-tv', label: 'TV' },
  { to: '/sports', label: 'Deportes' },
  { to: '/search', label: 'Buscar' },
  { to: '/youtube', label: 'YouTube' },
  { to: '/favorites', label: 'Mi lista' },
  { to: '/history', label: 'Historial' },
  { to: '/calendar', label: 'Calendario' },
  { to: '/add-stream', label: 'Enlaces' },
]
const START_PAGES = [
  { to: '/', label: 'Inicio' },
  { to: '/live-tv', label: 'TV' },
  { to: '/sports', label: 'Deportes' },
  { to: '/favorites', label: 'Mi lista' },
]

// Miniatura del tema de portada: wireframe mini del layout en cuestión.
function ThemePreview({ id }) {
  const bars = (
    <>
      <span className="block h-1 w-8 rounded-full bg-dark-500 mb-1" />
      <span className="block h-1 w-12 rounded-full bg-dark-600 mb-1.5" />
    </>
  )
  if (id === 'destacado') {
    return (
      <div className="relative h-full w-full overflow-hidden rounded-lg bg-gradient-to-br from-primary-900/80 via-dark-800 to-dark-900 p-1.5">
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
        <div className="absolute bottom-1.5 left-1.5 right-1.5">
          <span className="block h-1.5 w-14 rounded-full bg-white/80 mb-1" />
          <span className="block h-1 w-9 rounded-full bg-white/40" />
        </div>
        <div className="absolute bottom-1.5 right-1.5 flex gap-0.5">
          <span className="h-2 w-2 rounded-sm bg-primary-500" />
          <span className="h-2 w-2 rounded-sm bg-dark-500" />
        </div>
      </div>
    )
  }
  if (id === 'rejilla') {
    // Posters mini de tamano fijo (como las filas de clasico): con aspect-ratio
    // en columnas de grid se hacian enormes en pantallas anchas y se desbordaban.
    const cell = { width: '1.1rem', height: '1.65rem' }
    return (
      <div className="h-full w-full overflow-hidden rounded-lg bg-dark-900 p-1.5">
        <div className="flex gap-1 mb-1">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i} className="flex-none rounded-sm bg-dark-700" style={cell} />
          ))}
        </div>
        <div className="flex gap-1">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i} className="flex-none rounded-sm bg-dark-700/70" style={cell} />
          ))}
        </div>
      </div>
    )
  }
  // clasico: filas de pósters
  return (
    <div className="h-full w-full rounded-lg bg-dark-900 p-1.5 space-y-1.5 overflow-hidden">
      {bars}
      <div className="flex gap-1">
        {Array.from({ length: 4 }).map((_, i) => (
          <span key={i} className="h-6 w-4.5 flex-none rounded-sm bg-dark-700" style={{ width: '1.1rem' }} />
        ))}
      </div>
      <div className="flex gap-1">
        {Array.from({ length: 4 }).map((_, i) => (
          <span key={i} className="h-6 flex-none rounded-sm bg-dark-700/70" style={{ width: '1.1rem' }} />
        ))}
      </div>
    </div>
  )
}

// Miniatura del fondo: la misma capa animada real a tamaño mini.
function BgPreview({ id }) {
  if (id === 'dynamic') {
    return (
      <div className="relative h-full w-full overflow-hidden rounded-lg" style={{ background: '#020617' }}>
        <div className="absolute -inset-2 opacity-70" style={{ background: 'linear-gradient(120deg,#312e81 0%,#0e7490 45%,#020617 90%)', filter: 'blur(10px) brightness(0.6)' }} />
      </div>
    )
  }
  if (id === 'dark') {
    return <div className="h-full w-full rounded-lg" style={{ background: '#020617' }} />
  }
  if (id === 'onyx') {
    return <div className="h-full w-full rounded-lg bg-black" />
  }
  return (
    <div className="relative h-full w-full overflow-hidden rounded-lg bg-dark-950">
      <div className={`absolute -inset-2 app-bg-${id}`} />
    </div>
  )
}

function PickerCard({ selected, onClick, label, desc, children }) {
  return (
    <button
      type="button"
      data-tv-card
      tabIndex={0}
      aria-pressed={selected}
      onClick={onClick}
      className={`group text-left rounded-xl border-2 p-1.5 transition-colors focus:outline-none ${
        selected
          ? 'border-primary-500 bg-primary-600/10'
          : 'border-dark-700 bg-dark-900/50 hover:border-dark-500 focus:border-primary-500'
      }`}
    >
      <div className="relative h-20 w-full">
        {children}
        {selected && (
          <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary-500 text-white text-[10px] font-bold shadow-lg">✓</span>
        )}
      </div>
      <p className={`mt-1.5 text-sm font-semibold text-center ${selected ? 'text-white' : 'text-dark-200'}`}>{label}</p>
      {desc && <p className="text-[11px] text-dark-500 text-center leading-tight px-1 pb-0.5">{desc}</p>}
    </button>
  )
}

// Reordenar/ocultar secciones de la barra + página de arranque.
// Inicio y Ajustes no aparecen: son fijos. El orden por defecto es el de
// NAV_SECTIONS; getNavLayout devuelve {order, hidden, startPage} y BottomNav
// filtra/ordena con ello (claves desconocidas se ignoran por si la lista
// de secciones cambia entre versiones).
function NavSection() {
  const layout = getNavLayout()
  // Orden efectivo: el guardado, rellenando con las que falten al final.
  const effective = [
    ...layout.order.filter(to => NAV_SECTIONS.some(s => s.to === to)),
    ...NAV_SECTIONS.map(s => s.to).filter(to => !layout.order.includes(to)),
  ]
  const save = (order, hidden, startPage) => setNavLayout({ order, hidden, startPage })
  const move = (to, dir) => {
    const next = [...effective]
    const i = next.indexOf(to)
    const j = i + dir
    if (i < 0 || j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    save(next, layout.hidden, layout.startPage)
  }
  const toggleHidden = (to) => {
    const hidden = layout.hidden.includes(to)
      ? layout.hidden.filter(x => x !== to)
      : [...layout.hidden, to]
    save(effective, hidden, layout.startPage)
  }

  return (
    <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
      <div className="flex items-center gap-3 mb-1">
        <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
          <Navigation className="text-primary-400" size={22} />
        </div>
        <div>
          <h3 className="text-white font-bold">Barra de navegación</h3>
          <p className="text-dark-400 text-sm">Oculta secciones que no uses y reordénalas</p>
        </div>
      </div>
      <ul className="mt-4 space-y-2">
        {effective.map((to, idx) => {
          const sec = NAV_SECTIONS.find(s => s.to === to)
          if (!sec) return null
          const hidden = layout.hidden.includes(to)
          return (
            <li key={to} className={`flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-900/50 px-3 py-2 ${hidden ? 'opacity-50' : ''}`}>
              <span className="flex-1 text-sm text-dark-200">{sec.label}</span>
              <button
                type="button"
                data-tv-card
                tabIndex={0}
                aria-label={`Subir ${sec.label}`}
                disabled={idx === 0}
                onClick={() => move(to, -1)}
                className="p-1.5 rounded-md text-dark-400 hover:text-white hover:bg-dark-700 disabled:opacity-30 disabled:pointer-events-none focus:outline-none"
              >
                <ArrowUp size={15} />
              </button>
              <button
                type="button"
                data-tv-card
                tabIndex={0}
                aria-label={`Bajar ${sec.label}`}
                disabled={idx === effective.length - 1}
                onClick={() => move(to, 1)}
                className="p-1.5 rounded-md text-dark-400 hover:text-white hover:bg-dark-700 disabled:opacity-30 disabled:pointer-events-none focus:outline-none"
              >
                <ArrowDown size={15} />
              </button>
              <button
                type="button"
                data-tv-card
                tabIndex={0}
                aria-label={hidden ? `Mostrar ${sec.label}` : `Ocultar ${sec.label}`}
                onClick={() => toggleHidden(to)}
                className={`p-1.5 rounded-md focus:outline-none ${hidden ? 'text-dark-500 hover:text-dark-300' : 'text-primary-400 hover:bg-dark-700'}`}
              >
                {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </li>
          )
        })}
      </ul>

      <div className="mt-5 border-t border-dark-700 pt-4">
        <span className="text-sm text-dark-300 block mb-2">Al abrir la app, empezar en</span>
        <div className="flex flex-wrap gap-2">
          {START_PAGES.map(p => {
            const active = layout.startPage === p.to
            return (
              <button
                key={p.to}
                type="button"
                data-tv-card
                tabIndex={0}
                aria-pressed={active}
                onClick={() => save(effective, layout.hidden, p.to)}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors focus:outline-none ${active ? 'bg-primary-600 text-white' : 'bg-dark-900 text-dark-300 hover:text-white border border-dark-700'}`}
              >
                {p.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export default function AppearanceSettings() {
  const { theme, bg, bgShown, intensity } = useAppearance()

  return (
    <div className="space-y-6">
      {/* Tema de portada */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <LayoutTemplate className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Tema de portada</h3>
            <p className="text-dark-400 text-sm">Cambia cómo se organiza la pantalla de inicio</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 mt-4 max-md:grid-cols-1">
          {HOME_THEMES.map(t => (
            <PickerCard
              key={t.id}
              selected={theme === t.id}
              onClick={() => setHomeTheme(t.id)}
              label={t.name}
              desc={t.desc}
            >
              <ThemePreview id={t.id} />
            </PickerCard>
          ))}
        </div>
      </div>

      {/* Temas predefinidos */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mb-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <Sparkles className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Temas predefinidos</h3>
            <p className="text-dark-400 text-sm">Aplica fondo, acento, tema y densidad de una vez</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 mt-4 lg:grid-cols-4">
          {PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              data-tv-card
              tabIndex={0}
              onClick={() => applyPreset(p.id)}
              className="group text-left rounded-xl border-2 border-dark-700 bg-dark-900/50 p-1.5 transition-colors hover:border-dark-500 focus:border-primary-500 focus:outline-none"
            >
              <div className="relative h-20 w-full overflow-hidden rounded-lg" style={{ background: `linear-gradient(120deg, ${p.swatch[0]} 0%, ${p.swatch[1]} 100%)` }}>
                <span className="absolute bottom-1.5 right-1.5 h-4 w-4 rounded-full shadow-lg" style={{ background: p.swatch[2] }} />
              </div>
              <p className="mt-1.5 text-sm font-semibold text-center text-dark-200">{p.name}</p>
              <p className="text-[11px] text-dark-500 text-center leading-tight px-1 pb-0.5">{p.desc}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Fondo de la app */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <ImageIcon className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Fondo</h3>
            <p className="text-dark-400 text-sm">
              Se muestra detrás de todas las páginas. Los animados se pausan en segundo plano
              y quedan quietos si el sistema pide menos movimiento.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 mt-4 max-md:grid-cols-2">
          {BACKGROUNDS.map(b => (
            <PickerCard
              key={b.id}
              selected={bg === b.id}
              onClick={() => setBackground(b.id)}
              label={b.name}
            >
              <BgPreview id={b.id} />
            </PickerCard>
          ))}
        </div>

        <div className="mt-5 border-t border-dark-700 pt-4 space-y-4">
          <label className="flex items-center justify-between cursor-pointer">
            <div>
              <span className="text-sm text-dark-300 block">Mostrar fondo</span>
              <span className="text-xs text-dark-500">Desactívalo para una página lisa</span>
            </div>
            <Toggle checked={bgShown} onChange={setBackgroundShown} label="Mostrar fondo" />
          </label>

          {bgShown && bg !== 'dark' && bg !== 'onyx' && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-dark-300">Intensidad del fondo</span>
                <span className="text-xs text-dark-500 font-mono">{intensity}%</span>
              </div>
              <input
                type="range"
                min="10"
                max="100"
                step="5"
                value={intensity}
                data-tv-card
                tabIndex={0}
                onChange={e => setBackgroundIntensity(Number(e.target.value))}
                className="w-full accent-primary-500"
                aria-label="Intensidad del fondo"
              />
              <p className="text-xs text-dark-500 mt-1">Sin efecto en los fondos lisos</p>
            </div>
          )}
        </div>
      </div>
      {/* Color de acento */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <Palette className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Color de acento</h3>
            <p className="text-dark-400 text-sm">Botones, selecciones y focos de toda la app</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3 mt-4">
          {ACCENTS.map(a => (
            <button
              key={a.id}
              type="button"
              data-tv-card
              tabIndex={0}
              aria-pressed={getAccent() === a.id}
              onClick={() => setAccent(a.id)}
              className={`flex flex-col items-center gap-1.5 rounded-xl border-2 px-4 py-3 transition-colors focus:outline-none ${
                getAccent() === a.id
                  ? 'border-primary-500 bg-primary-600/10'
                  : 'border-dark-700 bg-dark-900/50 hover:border-dark-500 focus:border-primary-500'
              }`}
            >
              <span
                className="h-8 w-8 rounded-full shadow-lg flex items-center justify-center text-white text-xs font-bold"
                style={{ background: a.dot }}
              >
                {getAccent() === a.id ? '✓' : ''}
              </span>
              <span className={`text-xs font-medium ${getAccent() === a.id ? 'text-white' : 'text-dark-300'}`}>{a.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Tamano de tarjetas */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <LayoutGrid className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Tamaño de tarjetas</h3>
            <p className="text-dark-400 text-sm">Densidad de los pósters en portada y catálogos</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 mt-4 max-md:grid-cols-2">
          {CARD_SIZES.map(s => (
            <PickerCard
              key={s.id}
              selected={readCardSize() === s.id}
              onClick={() => writeCardSize(s.id)}
              label={s.name}
            >
              <CardSizePreview cols={s.cols} />
            </PickerCard>
          ))}
        </div>
      </div>

      {/* Heroe destacado */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <Play className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Héroe destacado</h3>
            <p className="text-dark-400 text-sm">Carrusel de títulos del tema Destacado</p>
          </div>
        </div>
        <div className="mt-4 space-y-4">
          <label className="flex items-center justify-between cursor-pointer">
            <div>
              <span className="text-sm text-dark-300 block">Rotar automáticamente</span>
              <span className="text-xs text-dark-500">El héroe cambia de título solo</span>
            </div>
            <Toggle checked={getHeroAutoplay()} onChange={setHeroAutoplay} label="Rotar automáticamente" />
          </label>
          {getHeroAutoplay() && (
            <div>
              <span className="text-sm text-dark-300 block mb-2">Cambiar cada</span>
              <div className="flex gap-2">
                {[5, 8, 12].map(sec => (
                  <button
                    key={sec}
                    type="button"
                    data-tv-card
                    tabIndex={0}
                    aria-pressed={getHeroInterval() === sec}
                    onClick={() => setHeroInterval(sec)}
                    className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors focus:outline-none ${
                      getHeroInterval() === sec
                        ? 'bg-primary-600 text-white'
                        : 'bg-dark-900 text-dark-300 hover:text-white border border-dark-700'
                    }`}
                  >
                    {sec} s
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Tipografia */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <Type className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Tipografía</h3>
            <p className="text-dark-400 text-sm">La fuente de toda la app</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 mt-4 lg:grid-cols-4">
          {FONTS.map(f => {
            const active = getFont() === f.id
            return (
              <button
                key={f.id}
                type="button"
                data-tv-card
                tabIndex={0}
                aria-pressed={active}
                onClick={() => setFont(f.id)}
                className={`rounded-xl border-2 p-3 text-center transition-colors focus:outline-none ${active ? 'border-primary-500 bg-primary-600/10' : 'border-dark-700 bg-dark-900/50 hover:border-dark-500'}`}
              >
                <span className={`block text-lg leading-tight ${f.id === 'sistema' ? 'font-sans' : f.id === 'redondeada' ? '[font-family:\'Nunito_Variable\',system-ui]' : f.id === 'serif' ? 'font-serif' : ''} ${active ? 'text-white font-semibold' : 'text-dark-200'}`}>Aa</span>
                <span className={`block text-sm mt-1 ${active ? 'text-primary-300 font-medium' : 'text-dark-300'}`}>{f.name}</span>
                <span className="block text-[11px] text-dark-500">{f.desc}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Radio de bordes */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 bg-primary-600/20 rounded-lg flex items-center justify-center">
            <LayoutGrid className="text-primary-400" size={22} />
          </div>
          <div>
            <h3 className="text-white font-bold">Esquinas de las tarjetas</h3>
            <p className="text-dark-400 text-sm">Más redondeadas o más cuadradas</p>
          </div>
        </div>
        <div className="flex gap-3 mt-4">
          {RADII.map(r => {
            const active = getRadius() === r.id
            const shape = r.id === 'cuadrado' ? 'rounded-sm' : r.id === 'redondeado' ? 'rounded-3xl' : 'rounded-xl'
            return (
              <button
                key={r.id}
                type="button"
                data-tv-card
                tabIndex={0}
                aria-pressed={active}
                onClick={() => setRadius(r.id)}
                className={`flex-1 border-2 p-1.5 transition-colors focus:outline-none ${shape} ${active ? 'border-primary-500 bg-primary-600/10' : 'border-dark-700 bg-dark-900/50 hover:border-dark-500'}`}
              >
                <div className={`h-10 w-full bg-dark-600 ${shape}`} />
                <span className={`block text-sm mt-1.5 text-center ${active ? 'text-primary-300 font-medium' : 'text-dark-300'}`}>{r.name}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Barra de navegacion */}
      <NavSection />

      {/* Movimiento */}
      <div className="bg-dark-800 rounded-xl p-5 border border-dark-700 mt-4">
        <label className="flex items-center justify-between cursor-pointer">
          <div>
            <span className="text-white font-bold block">Reducir animaciones</span>
            <span className="text-xs text-dark-500">Quita zooms, transiciones y el movimiento de los fondos</span>
          </div>
          <Toggle checked={getReduceMotion()} onChange={setReduceMotion} label="Reducir animaciones" />
        </label>
      </div>
    </div>
  )
}
