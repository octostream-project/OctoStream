#!/usr/bin/env node
// Descarga FFmpeg estático (BtbN/FFmpeg-Builds) a build/ffmpeg/<platform>-<arch>/
// para muxear descargas YouTube video-only+audio-only en Electron sin
// recodificar. Release autobuild PINNEADA (nunca la flotante `latest`) y sha256
// del archivo verificado antes de extraer únicamente bin/ffmpeg(.exe).
import { existsSync, mkdirSync, chmodSync, copyFileSync, writeFileSync, readFileSync, statSync, rmSync, lstatSync, openSync, readSync, closeSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'build', 'ffmpeg')

// Auto-Build 2026-12-31 12:43 (fin de mes; URL inmutable). Hashes copiados del
// checksums.sha256 de esa misma release y contrastados con metadata de GitHub.
const TAG = 'autobuild-2026-12-31-12-43'
const BUILD = 'ffmpeg-N-131233-gbb18a56c46'
const BASE = `https://github.com/BtbN/FFmpeg-Builds/releases/download/${TAG}`

const TARGETS = {
  'linux-x64': {
    asset: `${BUILD}-linux64-gpl.tar.xz`,
    sha256: 'b629ad24ababdd92e45756c637d6ef0a7862654fd8e14b67ae7d163bb923d84c',
    kind: 'tar',
    exe: 'ffmpeg',
    elfMachine: 0x3e, // EM_X86_64
    hostPlatform: 'linux',
    hostArch: 'x64',
  },
  'linux-arm64': {
    asset: `${BUILD}-linuxarm64-gpl.tar.xz`,
    sha256: 'e03a7fba0887fabb8c3684a26e8b8a1ca76dfc6b50f5a45b76d92775fb8bcd4f',
    kind: 'tar',
    exe: 'ffmpeg',
    elfMachine: 0xb7, // EM_AARCH64
    hostPlatform: 'linux',
    hostArch: 'arm64',
  },
  'win32-x64': {
    asset: `${BUILD}-win64-gpl.zip`,
    sha256: '22992c7e8dc7562ca1e8997ec17be73a4b912dac186246b7f0879ec8d397cf8e',
    kind: 'zip',
    exe: 'ffmpeg.exe',
    peMachine: 0x8664, // IMAGE_FILE_MACHINE_AMD64
    hostPlatform: 'win32',
    hostArch: 'x64',
  },
}

// Como fetch-mpv: sin filtro explícito solo se prepara la plataforma host.
// Las recetas electron-builder empaquetan cada target en su propio host; para
// cross-build hay que pasar p.ej. `node scripts/fetch-ffmpeg.mjs linux`.
const filter = process.argv[2] || (process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'all')
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

async function fetchBuf(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

function elfMatches(file, machine) {
  let fd = null
  try {
    const head = Buffer.alloc(20)
    fd = openSync(file, 'r')
    const n = readSync(fd, head, 0, head.length, 0)
    if (n < 20 || head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) return false
    if (head[4] !== 2) return false // ELFCLASS64
    return head.readUInt16LE(18) === machine
  } catch {
    return false
  } finally {
    if (fd != null) { try { closeSync(fd) } catch { /* no-op */ } }
  }
}

function peMatches(file, machine) {
  let fd = null
  try {
    const head = Buffer.alloc(1024)
    fd = openSync(file, 'r')
    const n = readSync(fd, head, 0, head.length, 0)
    if (n < 0x40 || head[0] !== 0x4d || head[1] !== 0x5a) return false // MZ
    const peOff = head.readUInt32LE(0x3c)
    if (peOff + 6 > n) return false
    return head.readUInt32LE(peOff) === 0x00004550 // 'PE\0\0'
      && head.readUInt16LE(peOff + 4) === machine
  } catch {
    return false
  } finally {
    if (fd != null) { try { closeSync(fd) } catch { /* no-op */ } }
  }
}

function binaryMatches(file, target) {
  if (target.elfMachine) return elfMatches(file, target.elfMachine)
  if (target.peMachine) return peMatches(file, target.peMachine)
  return false
}

function runsHere(file, target) {
  if (process.platform !== target.hostPlatform || process.arch !== target.hostArch) return null
  try {
    const r = spawnSync(file, ['-hide_banner', '-version'], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
    })
    return r.status === 0 && /ffmpeg version/i.test(String(r.stdout || '') + String(r.stderr || ''))
  } catch {
    return false
  }
}

function existingIsUsable(out, tagFile, target) {
  try {
    if (!existsSync(out) || !existsSync(tagFile)) return false
    if (readFileSync(tagFile, 'utf8').trim() !== TAG) return false
    if (statSync(out).size < 1024 * 1024 || !binaryMatches(out, target)) return false
    // Si el artefacto lo creó este script, su digest queda anclado localmente:
    // detecta corrupción/truncado sin volver a bajar 60 MB.
    const digestFile = `${out}.sha256`
    if (existsSync(digestFile)) {
      const expected = readFileSync(digestFile, 'utf8').trim().split(/\s+/)[0]
      if (!/^[0-9a-f]{64}$/i.test(expected) || sha256(readFileSync(out)) !== expected.toLowerCase()) return false
    }
    const runnable = runsHere(out, target)
    // En cross-build no se puede ejecutar el binario de otra plataforma o
    // arquitectura: la verificación estructural ELF/PE + digest local es el
    // chequeo aplicable.
    return runnable !== false
  } catch {
    return false
  }
}

function safeTarEntry(entry) {
  const normalized = path.posix.normalize(entry)
  if (!normalized || path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`entrada tar insegura: ${entry}`)
  }
  return normalized
}

for (const [plat, target] of Object.entries(TARGETS)) {
  if (filter !== 'all' && !plat.startsWith(filter)) continue
  const dir = path.join(OUT_DIR, plat)
  const out = path.join(dir, target.exe)
  const tagFile = `${out}.tag`
  mkdirSync(dir, { recursive: true })
  if (existingIsUsable(out, tagFile, target)) {
    console.log(`✓ ${plat} ya existe (${TAG}) — se omite`)
    continue
  }
  rmSync(out, { force: true })

  process.stdout.write(`↓ ${target.asset} …`)
  const buf = await fetchBuf(`${BASE}/${target.asset}`)
  const digest = sha256(buf)
  if (digest !== target.sha256) {
    throw new Error(`sha256 mismatch en ${target.asset}: ${digest} != ${target.sha256} — posible descarga corrupta o supply-chain; abortado`)
  }
  console.log(` ${(buf.length / 1048576).toFixed(1)} MB sha256 OK`)

  const tmp = path.join(os.tmpdir(), `ffmpeg-fetch-${plat}-${Date.now()}`)
  mkdirSync(tmp, { recursive: true })
  try {
    const archive = path.join(tmp, target.asset)
    writeFileSync(archive, buf)
    // Localizar y extraer SOLO bin/ffmpeg(.exe). `tar` es bsdtar en Windows
    // 10+ (entiende zip) y GNU tar en Linux (tar.xz); execFileSync evita shell.
    const exeNeedle = target.exe.replace(/[.\\]/g, '\\$&')
    const exeEntryRe = new RegExp(`(?:^|/)bin/${exeNeedle}$`)
    const listing = execFileSync('tar', ['-tf', archive], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    const entryLine = listing.split(/\r?\n/).find(line => exeEntryRe.test(line))
    if (!entryLine) throw new Error(`bin/${target.exe} no encontrado dentro de ${target.asset}`)
    const normalizedEntry = safeTarEntry(entryLine)
    const validEntryRe = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._+~-]*/bin/${exeNeedle}$`)
    if (!validEntryRe.test(normalizedEntry)) {
      throw new Error(`ruta de ${target.exe} inesperada en ${target.asset}: ${entryLine}`)
    }
    // Extraer con el nombre EXACTO listado (algunos tar llevan prefijo ./);
    // la ruta local usa su forma normalizada y ya validada.
    execFileSync('tar', ['-xf', archive, '-C', tmp, entryLine], { stdio: 'pipe' })
    const extracted = path.join(tmp, ...normalizedEntry.split('/'))
    if (!existsSync(extracted) || !lstatSync(extracted).isFile()) {
      throw new Error(`no se pudo extraer bin/${target.exe} de ${target.asset}`)
    }
    copyFileSync(extracted, out)
    chmodSync(out, 0o755)
    if (!binaryMatches(out, target)) throw new Error(`el ffmpeg extraído para ${plat} no es un binario de la arquitectura esperada`)
    writeFileSync(`${out}.sha256`, `${sha256(readFileSync(out))}  ${target.exe}\n`)
    writeFileSync(tagFile, `${TAG}\n`)
    const runnable = runsHere(out, target)
    if (runnable === false) throw new Error(`el ffmpeg extraído para ${plat} no responde a -version`)
    console.log(`✓ ${plat} → ${path.relative(ROOT, out)}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
console.log('ffmpeg listo en', OUT_DIR)
