import { useEffect, useRef } from 'react'

// Pila de modales: con varios montados (confirm dentro de settings, por
// ejemplo) Escape los cerraba TODOS — solo responde el último apilado.
const modalStack = []

export default function Modal({
  onClose,
  children,
  className = '',
  z = 'z-[95]',
  closeOnBackdrop = true,
  labelledBy,
}) {
  const dialogRef = useRef(null)
  const stackRef = useRef({})

  useEffect(() => {
    modalStack.push(stackRef.current)
    return () => {
      const i = modalStack.indexOf(stackRef.current)
      if (i >= 0) modalStack.splice(i, 1)
    }
  }, [])

  useEffect(() => {
    const prev = document.activeElement
    // Foco inicial en el primer control del diálogo, o el diálogo mismo.
    const target = dialogRef.current?.querySelector('button, input, [tabindex]') || dialogRef.current
    target?.focus?.({ preventScroll: true })
    return () => prev?.focus?.({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      // 'Back' (mando/Android): sin él la tecla caía a los listeners de la
      // página subyacente (Details cerraba la vista con el modal abierto).
      if ((e.key === 'Escape' || e.key === 'Backspace' || e.key === 'Back') && modalStack[modalStack.length - 1] === stackRef.current) {
        e.stopPropagation()
        onClose?.()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      data-tv-modal
      className={`fixed inset-0 ${z} flex items-center justify-center bg-black/70 p-4`}
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className={`w-[min(90vw,480px)] rounded-2xl bg-dark-800 border border-dark-700 p-6 shadow-2xl ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}
