import './utils/compatPolyfills.js'
import { applyUiScale } from './utils/uiScale.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import { initStorageMirror } from './utils/storage.js'

applyUiScale()

// Hidratar el espejo IndexedDB ANTES de evaluar App.jsx: useStore se crea
// en tiempo de módulo y lee favoritos/historial con getItemSync — con el
// import estático, el store nacía antes de la hidratación y una escritura
// temprana pisaba con [] datos que solo vivían en IDB.
initStorageMirror().finally(async () => {
  const { default: App } = await import('./App.jsx')
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <HashRouter>
        <App />
      </HashRouter>
    </React.StrictMode>,
  )
})
