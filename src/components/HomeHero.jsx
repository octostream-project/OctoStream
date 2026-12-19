// Héroe de portada para el tema "destacado" (modelo Marquee de cinelite.st):
// backdrop a todo lo ancho con degradado, logo/título grande, meta
// (rating · año · tipo), sinopsis y botones Play/Detalles.
import { memo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Play, Star, Info } from 'lucide-react'

const TYPE_LABEL = {
  movie: 'Película',
  series: 'Serie',
  anime: 'Anime',
  dorama: 'Dorama',
}

function HomeHero({ item }) {
  const navigate = useNavigate()
  if (!item) return null
  const go = () => navigate(`/details/${item.type}/${encodeURIComponent(item.id)}`)

  return (
    <div className="relative -mx-4 lg:-mx-6 -mt-4 mb-8 overflow-hidden" data-tv-hero>
      {/* Backdrop a lo ancho con degradado a la página */}
      <div className="relative h-[46vh] min-h-[300px] max-h-[520px] w-full">
        {item.backdrop ? (
          <img
            src={item.backdrop.replace('/w780/', '/w1280/')}
            alt=""
            className="absolute inset-0 h-full w-full object-cover object-top"
            draggable={false}
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-primary-900/60 to-dark-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-dark-950 via-dark-950/40 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-dark-950/70 via-transparent to-transparent" />

        {/* Meta + acciones abajo a la izquierda */}
        <div className="absolute bottom-0 left-0 right-0 p-4 lg:p-8 max-w-2xl">
          <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-primary-400 mb-1.5">
            Destacado
          </p>
          <h2 className="text-2xl lg:text-4xl font-extrabold text-white drop-shadow-lg leading-tight mb-2">
            {item.name}
          </h2>
          <div className="flex items-center gap-2.5 text-sm text-dark-200 mb-2.5">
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
            <p className="text-sm text-dark-200/90 line-clamp-2 mb-4 max-w-xl drop-shadow">
              {item.description}
            </p>
          )}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              data-tv-card
              tabIndex={0}
              onClick={go}
              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-black shadow-lg transition-transform hover:scale-105 focus:scale-105 focus:outline-none focus:ring-2 focus:ring-primary-400"
            >
              <Play size={16} fill="currentColor" /> Ver ahora
            </button>
            <button
              type="button"
              data-tv-card
              tabIndex={0}
              onClick={go}
              className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2.5 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white/25 focus:bg-white/25 focus:outline-none focus:ring-2 focus:ring-primary-400"
            >
              <Info size={16} /> Detalles
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default memo(HomeHero)
