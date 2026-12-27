// Puente de logs JS → logcat estilo Kodi (tag unificado "OctoStream").
//
// POR QUÉ no basta console.log: capacitor.config.json lleva
// loggingBehavior:"none" a propósito — el flood de consola por el bridge
// causó un ANR documentado (ver AGENTS.md). Aquí el rate-limit es parte
// del diseño: máximo 1 mensaje cada 150ms con cola FIFO de 20 (las
// entradas que no caben se descartan contadas, y el descarte se informa
// una sola vez). Solo deben pasar por aquí eventos de NARRATIVA (qué
// fuente se eligió, qué falló, qué decidió la app) — nunca spam por
// frame/segmento/sonda.
//
// Uso:  nlog('RESOLVER', 'fuente elegida | server=voe calidad=1080p')
//       nlog.warn('PLAYER', 'stream caído — probando mirror 2/4')
//       nlog.err('APP', 'crash en ficha', err)

import { CloudProxy as NativeCloudProxy } from '@octostream/cloud-proxy'

const isAndroid = typeof window !== 'undefined'
  && typeof window.Capacitor !== 'undefined'
  && window.Capacitor.isNativePlatform?.()

const queue = []
let flushing = false
let dropped = 0
const MIN_INTERVAL_MS = 150
const MAX_QUEUE = 20

function fmtErr(err) {
  if (!err) return ''
  const m = err.message || String(err)
  return m.length > 160 ? m.slice(0, 160) : m
}

async function flush() {
  if (flushing) return
  flushing = true
  while (queue.length) {
    const item = queue.shift()
    try {
      await NativeCloudProxy.log(item)
    } catch {
      // El log nunca rompe la app — un bridge caído se ignora.
    }
    if (queue.length) await new Promise(r => setTimeout(r, MIN_INTERVAL_MS))
  }
  if (dropped > 0) {
    try {
      await NativeCloudProxy.log({
        component: 'APP', level: 'w',
        msg: `se descartaron ${dropped} líneas de log por saturación — sube el nivel de detalle del que las emite`,
      })
    } catch { /* ignorar */ }
    dropped = 0
  }
  flushing = false
}

function enqueue(component, level, msg, err) {
  if (!isAndroid) return // en web/desktop la consola ya cumple esta función
  let line = msg
  const em = fmtErr(err)
  if (em) line += ` | error=${em}`
  if (queue.length >= MAX_QUEUE) { dropped++; return }
  queue.push({ component, level, msg: line })
  flush()
}

export const nlog = (component, msg, err) => enqueue(component, 'i', msg, err)
nlog.debug = (component, msg, err) => enqueue(component, 'd', msg, err)
nlog.warn = (component, msg, err) => enqueue(component, 'w', msg, err)
nlog.err = (component, msg, err) => enqueue(component, 'e', msg, err)

// Hook global estilo Kodi: TODOS los console.warn/error de la app aterrizan
// en logcat (con el rate-limit de arriba como cortafuegos). El componente
// se extrae del prefijo `[Tag]` habitual en los mensajes de la app;
// sin prefijo se clasifica como APP. console.log NO se engancha — es el
// canal verboso de depuración y ahí sí viviría el flood.
//
// Las excepciones no capturadas y los promise-rejections también pasan por
// aquí: en Kodi cualquier crash deja rastro en el log, y aquí igual.
let hookInstalled = false
export function installConsoleHook() {
  if (hookInstalled || !isAndroid) return
  hookInstalled = true
  const TAG_RE = /^\[([^\]]{1,24})\]\s*/
  const wrap = (level, original) => (...args) => {
    original(...args)
    try {
      let text = args.map(a => {
        if (a instanceof Error) return a.message
        if (typeof a === 'object') { try { return JSON.stringify(a).slice(0, 200) } catch { return '[obj]' } }
        return String(a)
      }).join(' ')
      if (text.length > 400) text = text.slice(0, 400)
      const m = TAG_RE.exec(text)
      const comp = m ? m[1].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) : 'APP'
      enqueue(comp || 'APP', level, m ? text.slice(m[0].length) : text)
    } catch { /* el log nunca rompe la app */ }
  }
  console.warn = wrap('w', console.warn.bind(console))
  console.error = wrap('e', console.error.bind(console))
  window.addEventListener('error', (ev) => {
    enqueue('APP', 'e', `excepción no capturada | ${ev.message || '?'} en ${(ev.filename || '').split('/').pop()}:${ev.lineno || 0}`)
  })
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason
    enqueue('APP', 'e', `promise rechazada sin capturar | ${r?.message || r || '?'}`)
  })
  nlog('APP', 'log de sesión iniciado — narrativa completa en tag OctoStream')
}
