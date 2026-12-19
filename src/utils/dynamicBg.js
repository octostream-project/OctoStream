// Publica el backdrop del titulo destacado actual para el fondo "dinamico"
// de la app (Apariencia). HomeHero lo llama al rotar el carrusel; AppBackground
// escucha el evento y pinta la imagen desenfocada detras de todo.
// Sin trafico extra: la imagen ya se descarga para el propio hero.

export function setDynamicBackdrop(url) {
  window.dispatchEvent(new CustomEvent('octostream-dynamic-bg', { detail: url || '' }))
}

export function subscribeDynamicBackdrop(cb) {
  const handler = (e) => cb(e.detail || '')
  window.addEventListener('octostream-dynamic-bg', handler)
  return () => window.removeEventListener('octostream-dynamic-bg', handler)
}
