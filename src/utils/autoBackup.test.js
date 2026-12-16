import { beforeEach, describe, expect, it, vi } from 'vitest'

const writeAutoBackup = vi.fn(async () => ({ saved: true, filename: 'octostream-auto-2026-01-01.json' }))
let nativePlatform = true

vi.mock('@octostream/exo-player', () => ({
  ExoPlayer: { writeAutoBackup: (...args) => writeAutoBackup(...args) },
}))
vi.mock('../../src/utils/platform.js', () => ({
  isAndroidNative: () => nativePlatform,
}))

import {
  autoBackupDue,
  isAutoBackupEnabled,
  lastAutoBackupAt,
  maybeRunAutoBackup,
  runAutoBackupNow,
  setAutoBackupEnabled,
} from './autoBackup.js'

describe('autoBackup', () => {
  beforeEach(() => {
    localStorage.clear()
    writeAutoBackup.mockClear()
    nativePlatform = true
  })

  it('está activado por defecto y se puede desactivar', () => {
    expect(isAutoBackupEnabled()).toBe(true)
    setAutoBackupEnabled(false)
    expect(isAutoBackupEnabled()).toBe(false)
    expect(autoBackupDue()).toBe(false)
  })

  it('toca copia cuando nunca se hizo una', () => {
    expect(autoBackupDue()).toBe(true)
    expect(lastAutoBackupAt()).toBe(0)
  })

  it('no toca copia si la última es reciente', async () => {
    await runAutoBackupNow()
    expect(autoBackupDue()).toBe(false)
    expect(lastAutoBackupAt()).toBeGreaterThan(0)
  })

  it('toca copia si la última tiene más de 20h', async () => {
    await runAutoBackupNow()
    // retrocede el reloj de la última copia 21h
    const past = Date.now() - 21 * 60 * 60 * 1000
    localStorage.setItem('octostream_autobackup_last', String(past))
    expect(autoBackupDue()).toBe(true)
  })

  it('runAutoBackupNow escribe vía plugin y guarda la marca de tiempo', async () => {
    const name = await runAutoBackupNow()
    expect(writeAutoBackup).toHaveBeenCalledTimes(1)
    const arg = writeAutoBackup.mock.calls[0][0]
    const parsed = JSON.parse(arg.content)
    expect(parsed.app).toBe('octostream')
    expect(parsed.kind).toBe('settings-backup')
    expect(name).toMatch(/^octostream-auto-/)
    expect(lastAutoBackupAt()).toBeGreaterThan(0)
  })

  it('maybeRunAutoBackup no hace nada fuera de Android nativo', async () => {
    nativePlatform = false
    expect(await maybeRunAutoBackup()).toBe(false)
    expect(writeAutoBackup).not.toHaveBeenCalled()
  })

  it('maybeRunAutoBackup respeta el intervalo y ejecuta cuando toca', async () => {
    expect(await maybeRunAutoBackup()).toBe(true)
    expect(writeAutoBackup).toHaveBeenCalledTimes(1)
    // recién hecha: no repite
    expect(await maybeRunAutoBackup()).toBe(false)
    expect(writeAutoBackup).toHaveBeenCalledTimes(1)
  })

  it('un fallo del plugin no lanza ni actualiza la marca de tiempo', async () => {
    writeAutoBackup.mockRejectedValueOnce(new Error('sin espacio'))
    expect(await maybeRunAutoBackup()).toBe(false)
    expect(lastAutoBackupAt()).toBe(0)
  })
})
