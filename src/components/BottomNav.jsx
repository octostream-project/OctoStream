import { memo } from 'react'
import { NavLink } from 'react-router-dom'
import { Home, Search, Heart, Antenna, Clock, Settings as SettingsIcon, Youtube, Calendar as CalendarIcon, Trophy, Link2, PlaySquare } from 'lucide-react'
import { useStore } from '../store/useStore.js'
import { useEffect, useState } from 'react'
import { getNavLayout, subscribeAppearance } from '../utils/appearance.js'

function BottomNav() {
  const favoritesCount = useStore(s => s.favorites.length)
  const historyCount = useStore(s => s.watchHistory.length)
  // El calendario solo lista series TMDB: oculto hasta que haya alguna en
  // favoritos o historial.
  const hasSeries = useStore(s =>
    s.favorites.some(i => i?.type === 'series' && i.id?.startsWith('tmdb-')) ||
    s.watchHistory.some(i => i?.type === 'series' && i.id?.startsWith('tmdb-')))

  // Re-render al cambiar el layout de la barra en Apariencia
  const [, force] = useState(0)
  useEffect(() => subscribeAppearance(() => force(v => v + 1)), [])
  const navLayout = getNavLayout()

  const items = [
    { to: '/', icon: Home, label: 'Inicio' },
    { to: '/platforms', icon: PlaySquare, label: 'Plataformas' },
    { to: '/live-tv', icon: Antenna, label: 'TV' },
    { to: '/sports', icon: Trophy, label: 'Deportes' },
    { to: '/search', icon: Search, label: 'Buscar' },
    { to: '/youtube', icon: Youtube, label: 'YouTube' },
    { to: '/favorites', icon: Heart, label: 'Mi lista', badge: favoritesCount },
    { to: '/history', icon: Clock, label: 'Historial', badge: historyCount },
    ...(hasSeries ? [{ to: '/calendar', icon: CalendarIcon, label: 'Calendario' }] : []),
    { to: '/add-stream', icon: Link2, label: 'Enlaces' },
    { to: '/settings', icon: SettingsIcon, label: 'Ajustes' },
    ]

  // Layout personalizado (Ajustes > Apariencia > Barra de navegacion):
  // ordenar segun el orden guardado y ocultar las secciones desactivadas.
  // Inicio y Ajustes no se pueden ocultar.
  let visibleItems = items
  if (navLayout.order.length) {
    const byTo = new Map(items.map(i => [i.to, i]))
    const ordered = navLayout.order.filter(to => byTo.has(to)).map(to => byTo.get(to))
    const rest = items.filter(i => !navLayout.order.includes(i.to))
    visibleItems = [...ordered, ...rest]
  }
  const hiddenSet = new Set(navLayout.hidden)
  visibleItems = visibleItems.filter(i => i.to === '/' || i.to === '/settings' || !hiddenSet.has(i.to))
  // Inicio siempre el primero y Ajustes el ultimo: no participan en el
  // orden configurable, pero sin esto acababan al final al reordenar.
  const home = visibleItems.find(i => i.to === '/')
  const settings = visibleItems.find(i => i.to === '/settings')
  visibleItems = [
    ...(home ? [home] : []),
    ...visibleItems.filter(i => i !== home && i !== settings),
    ...(settings ? [settings] : []),
  ]

  return (
    <nav
      data-bottom-nav
      data-tv-row
      className="flex-shrink-0 bg-dark-900 border-b border-dark-800 flex items-center justify-around px-1 py-1.5 z-50"
    >
      {visibleItems.map(item => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === '/'}
          tabIndex={0}
          data-tv-card
          className={({ isActive }) =>
            `flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg min-w-0 flex-1 transition-colors touch-manipulation ${
              isActive ? 'text-primary-400 bg-primary-900/20' : 'text-dark-400 active:text-primary-300'
            }`
          }
        >
          <div className="relative">
            <item.icon size={22} />
            {item.badge > 0 && (
              <span className="absolute -top-1.5 -right-2 text-[10px] bg-primary-600 text-white px-1.5 py-0.5 rounded-full leading-none">
                {item.badge}
              </span>
            )}
          </div>
          <span className="text-[10px] truncate w-full text-center leading-tight">{item.label}</span>
        </NavLink>
      ))}
    </nav>
  )
}

export default memo(BottomNav)
