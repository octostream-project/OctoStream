// Hero de portada para el tema "destacado" (modelo Marquee de cinelite.st):
// backdrop a todo lo ancho con degradado, titulo grande, meta
// (rating / ano / tipo), sinopsis y botones Play/Detalles.
// Rota automaticamente entre varios titulos (uno por categoria, asi hay
// variedad de peliculas/series/anime/doramas) con puntos para cambiar a mano.
import { memo, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Play, Star, Info } from 'lucide-react'
import { getHeroAutoplay, getHeroInterval, subscribeAppearance } from '../utils/appearance.js'
import { setDynamicBackdrop } from '../utils/dynamicBg.js'

const TYPE_LABEL = {
  movie: 'Película',
  series: 'Serie',
  anime: 'Anime',
  dorama: 'Dorama',
}

const ROTATE_MS = 8000

function HomeHero({ items }) {
  const navigate = useNavigate()
  const [index, setIndex] = useState(0)
  const list = (items || []).filter(Boolean)

  // Re-render al cambiar preferencias (autoplay/intervalo del carrusel)
  const [, force] = useState(0)
  useEffect(() => subscribeAppearance(() => force(v => v + 1)), [])

  const autoplay = getHeroAutoplay()
  const intervalSec = getHeroInterval()

  useEffect(() => {
    if (!autoplay || list.length < 2) return undefined
    const t = setInterval(() => setIndex(i => (i + 1) % list.length), intervalSec * 1000)
    return () => clearInterval(t)
  }, [list.length, autoplay, intervalSec])

  // Publica el backdrop actual para el fondo dinamico de la app
  const current = list.length ? list[index % list.length] : null
  useEffect(() => {
    if (current?.backdrop) setDynamicBackdrop(current.backdrop.replace('/w780/', '/w1280/'))
  }, [current])
  // Al desmontar el hero (cambio de tema de portada o salir de Inicio) se
  // limpia el fondo dinamico: sin esto quedaba congelado con la ultima
  // imagen del carrusel para siempre.
  useEffect(() => () => setDynamicBackdrop(''), [])

  if (list.length === 0) return null
  const item = list[index % list.length]
  const go = () => navigate(`/details/${item.type}/${encodeURIComponent(item.id)}`)

  return (
    <div className="relative -mx-4 lg:-mx-6 -mt-4 mb-6 overflow-hidden" data-tv-hero>
      {/* Backdrop a lo ancho con degradado a la pagina */}
      <div className="relative h-[36vh] min-h-[240px] max-h-[400px] w-full">
        {list.map((it, i) => (
          <img
            key={`${it.type}-${it.id}`}
            src={it.backdrop ? it.backdrop.replace('/w780/', '/w1280/') : undefined}
            alt=""
            className={`absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-700 ${i === index % list.length ? 'opacity-100' : 'opacity-0'}`}
            draggable={false}
          />
        ))}
        {!item.backdrop && (
          <div className="absolute inset-0 bg-gradient-to-br from-primary-900/60 to-dark-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-dark-950 via-dark-950/40 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-dark-950/70 via-transparent to-transparent" />

        {/* Meta + acciones abajo a la izquierda */}
        <div className="absolute bottom-0 left-0 right-0 p-4 lg:p-6 max-w-2xl">
          <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-primary-400 mb-1">
            Destacado
          </p>
          <h2 key={`${item.type}-${item.id}`} className="text-xl lg:text-3xl font-extrabold text-white drop-shadow-lg leading-tight mb-1.5">
            {item.name}
          </h2>
          <div className="flex items-center gap-2.5 text-sm text-dark-200 mb-2">
            {item.rating != null && item.rating > 0 && (
              <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                <Star size={14} fill="currentColor" /> {item.rating.toFixed(1)}
              </span>
            )}
            {item.year && <span>{item.year}</span>}
            {item.type && (
              <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-medium">
                {TYPE_LABEL[item.type] || item.type}
              </span>
            )}
          </div>
          {item.description && (
            <p className="text-sm text-dark-200/90 line-clamp-2 mb-3 max-w-xl drop-shadow">
              {item.description}
            </p>
          )}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              data-tv-card
              tabIndex={0}
              onClick={go}
              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2 text-sm font-bold text-black shadow-lg transition-transform hover:scale-105 focus:scale-105 focus:outline-none focus:ring-2 focus:ring-primary-400"
            >
              <Play size={16} fill="currentColor" /> Ver ahora
            </button>
            <button
              type="button"
              data-tv-card
              tabIndex={0}
              onClick={go}
              className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white/25 focus:bg-white/25 focus:outline-none focus:ring-2 focus:ring-primary-400"
            >
              <Info size={16} /> Detalles
            </button>
          </div>
        </div>

        {/* Puntos para cambiar de titulo a mano */}
        {list.length > 1 && (
          <div className="absolute bottom-3 right-4 flex items-center gap-1.5">
            {list.map((it, i) => (
              <button
                key={`${it.type}-${it.id}`}
                type="button"
                data-tv-card
                tabIndex={0}
                aria-label={it.name}
                onClick={() => setIndex(i)}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === index % list.length ? 'w-5 bg-white' : 'w-1.5 bg-white/40 hover:bg-white/70'
                }`}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default memo(HomeHero)
