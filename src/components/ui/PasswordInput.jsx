// Campo de contraseña con toggle ver/ocultar (ojo). Misma superficie que
// un <input> normal — className se aplica al input, el wrapper solo
// posiciona el botón del ojo a la derecha.
import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

export default function PasswordInput({ className = '', ...props }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative">
      <input
        type={visible ? 'text' : 'password'}
        className={`${className} pr-11`}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
        {...props}
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => setVisible(v => !v)}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-dark-400 hover:text-white focus:text-white focus:outline-none"
        aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
      >
        {visible ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>
  )
}
