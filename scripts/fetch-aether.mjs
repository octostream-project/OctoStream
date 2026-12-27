#!/usr/bin/env node
// Descarga los binarios de Aether (CluvexStudio/Aether — cliente WARP
// userspace) a build/aether/<platform>-<arch>/ — van como extraResources
// en el paquete Electron y electron/main.cjs los lanza cuando el usuario
// activa WARP (SOCKS5 :1819 + HTTP CONNECT :1820, igual que en Android).
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, rmSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TAG = 'v2.5.0'
const BASE = `https://github.com/CluvexStudio/Aether/releases/download/${TAG}`
const OUT_DIR = path.join(ROOT, 'build', 'aether')

// sha256 de SHA256SUMS.txt de la release (verificación de integridad).
const TARGETS = {
  'linux-x64': {
    asset: 'aether-linux-x86_64.tar.gz',
    sha256: '9568f2a608bc8807edd8e9730199905748b45cf4751d460570fa99045db74ca3',
    exe: 'aether',
  },
  'linux-arm64': {
    asset: 'aether-linux-arm64.tar.gz',
    sha256: '5ec83bc752b77d5413e6699ec1e4b734d6ceeded238be911a2dbd08f314cb679',
    exe: 'aether',
  },
  'win32-x64': {
    asset: 'aether-windows-x86_64.zip',
    sha256: '5e1200abf0c4ad0ed26677d4af8622b08aa4adb8005abd9bd28ed1e03102ed0e',
    exe: 'aether.exe',
  },
}

const filter = process.argv[2] || 'all'

async function fetchBuf(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

for (const [plat, t] of Object.entries(TARGETS)) {
  if (filter !== 'all' && !plat.startsWith(filter)) continue
  const dir = path.join(OUT_DIR, plat)
  const out = path.join(dir, t.exe)
  // El binario va acompañado de <exe>.tag con el TAG descargado — sin él
  // el existsSync ignoraba la versión y subir TAG no refrescaba binarios
  // viejos. Solo se omite si binario Y tag coinciden con el TAG actual.
  const tagFile = `${out}.tag`
  if (existsSync(out) && existsSync(tagFile) && readFileSync(tagFile, 'utf8').trim() === TAG) {
    console.log(`✓ ${plat} ya existe (${TAG}) — se omite`)
    continue
  }
  mkdirSync(dir, { recursive: true })
  process.stdout.write(`↓ ${t.asset} …`)
  const buf = await fetchBuf(`${BASE}/${t.asset}`)
  const digest = createHash('sha256').update(buf).digest('hex')
  if (digest !== t.sha256) {
    throw new Error(`sha256 mismatch en ${t.asset}: ${digest} != ${t.sha256} — posible descarga corrupta o supply-chain; abortado`)
  }
  // Extraer el binario del tar.gz / zip a un temporal y moverlo.
  const tmp = path.join(os.tmpdir(), `aether-${plat}-${Date.now()}`)
  mkdirSync(tmp, { recursive: true })
  const arc = path.join(tmp, t.asset)
  writeFileSync(arc, buf)
  try {
    // bsdtar (tar de Windows) también extrae .zip — un solo camino.
    execSync(`tar -xf "${arc}" -C "${tmp}"`, { stdio: 'pipe' })
    // Localizar el binario dentro de lo extraído (puede llevar subdirectorio).
    const stack = [tmp]
    let found = null
    while (stack.length) {
      const dir = stack.pop()
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) stack.push(p)
        else if (e.name === t.exe) { found = p; stack.length = 0; break }
      }
    }
    if (!found) throw new Error(`no se encontró ${t.exe} dentro de ${t.asset}`)
    writeFileSync(out, readFileSync(found)) // copy — /tmp puede ser otro FS
    chmodSync(out, 0o755)
    writeFileSync(tagFile, TAG + '\n')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log(` OK → ${out}`)
}
console.log('aether listo en', OUT_DIR)
