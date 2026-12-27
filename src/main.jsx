import './utils/compatPolyfills.js'
import { applyUiScale } from './utils/uiScale.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import { initStorageMirror } from './utils/storage.js'
import { installConsoleHook } from './utils/nativeLog.js'

applyUiScale()
installConsoleHook()

// Desactivar el logging del bridge Capacitor: con loggingBehavior=production
// CADA llamada a plugin nativo imprime "LOG TO/FROM NATIVE" en la consola del
// WebView — cada console.log cruza a logcat por el hilo principal
// (BridgeWebChromeClient.onConsoleMessage). Con tráfico intenso (EPG, HLS,
// catálogos) la tormenta de logs congela la UI → ANR. El console.log propio
// de la app sigue llegando a logcat igual.
if (typeof window !== 'undefined' && window.Capacitor) {
  window.Capacitor.isLoggingEnabled = false
}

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
