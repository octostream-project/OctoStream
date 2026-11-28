import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: {
    alias: {
      // Alias a src/ (no dist/): los dist no están en git y Vite transpila TS.
      // Así el build funciona en CI/fresh clone sin compilar los plugins antes.
      '@octostream/exo-player': path.resolve(projectRoot, 'capacitor-plugins/exoplayer/src/index.ts'),
      '@octostream/youtube': path.resolve(projectRoot, 'capacitor-plugins/youtube/src/index.ts'),
      '@octostream/torrent-engine': path.resolve(projectRoot, 'capacitor-plugins/torrent-engine/src/index.ts'),
      '@octostream/cloud-proxy': path.resolve(projectRoot, 'capacitor-plugins/cloud-proxy/src/index.ts'),
      '@optopus/sync-server': path.resolve(projectRoot, 'capacitor-plugins/sync-server/src/index.js'),
      '@optopus/app-updater': path.resolve(projectRoot, 'capacitor-plugins/app-updater/src/index.js'),
      '@octostream/palantir': path.resolve(projectRoot, 'capacitor-plugins/palantir/src/index.js'),
      '@optopus/webview-scraper': path.resolve(projectRoot, 'capacitor-plugins/webview-scraper/src/index.js'),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  // Elimina console.log/debug/info del bundle de producción (hay ~250 llamadas,
  // incluyendo hot loops por segmento HLS y por stream resuelto). En WebViews
  // de TV cada console.* tiene coste real de serialización. Se conservan
  // console.warn y console.error.
  // NOTA: Vite 8 usa rolldown+oxc — `esbuild.pure` se ignora; el equivalente
  // es treeshake.manualPureFunctions.
  build: {
    // TVs Android antiguos (9 y anteriores) traen WebView Chromium ~66 sin
    // actualizar — el default de Vite (Chrome ~87+) emite sintaxis que no
    // parsean (optional chaining, class fields…) → pantalla negra al arrancar.
    target: 'es2015',
    rolldownOptions: {
      treeshake: {
        manualPureFunctions: ['console.log', 'console.debug', 'console.info'],
      },
    },
    outDir: 'dist',
    // 'hidden' genera .map sin referenciarlos en el bundle: depuración en
    // producción sin exponer el código fuente a usuarios del APK/web.
    sourcemap: 'hidden',
    chunkSizeWarningLimit: 700,
    commonjsOptions: {
      transformMixedEsModules: true,
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@capacitor/')) return 'capacitor'
          if (id.includes('/node_modules/react') ||
              id.includes('/node_modules/react-dom') ||
              id.includes('/node_modules/react-router-dom') ||
              id.includes('/node_modules/zustand')) return 'vendor'
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
  },
})
