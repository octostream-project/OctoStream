import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

const require = createRequire(import.meta.url)
const { TorrentEngine } = require('../../electron/torrent.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const magnet = 'magnet:?xt=urn:btih:0123456789012345678901234567890123456789'

function fixture() {
  const files = [
    { name: 'Show.S01E01.mkv', path: 'Show/Show.S01E01.mkv', length: 1000, downloaded: 250 },
    { name: 'Show.S01E02.mkv', path: 'Show/Show.S01E02.mkv', length: 2000, downloaded: 0 },
  ]
  for (const file of files) {
    file.select = vi.fn()
    file.deselect = vi.fn()
  }
  const torrent = Object.assign(new EventEmitter(), {
    ready: true, files, infoHash: 'test', progress: 0.01, downloaded: 300,
    downloadSpeed: 100, uploadSpeed: 0, numPeers: 3,
    destroy: vi.fn((opts, cb) => {
      torrent.destroyed = true
      if (typeof opts === 'function') opts()
      else cb?.()
    }),
  })
  const client = { add: vi.fn(() => torrent) }
  const engine = new TorrentEngine({ sendEvent: vi.fn() })
  vi.spyOn(engine, '_getClient').mockResolvedValue(client)
  vi.spyOn(engine, 'stop').mockResolvedValue()
  vi.spyOn(engine, '_serve').mockImplementation(async () => {
    engine.server = { address: () => ({ port: 12345 }) }
  })
  return { engine, client, torrent, files }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Electron torrent selection and offline lifecycle', () => {
  it('starts with no implicit whole-pack selection and selects only the chosen episode', async () => {
    const { engine, client, files } = fixture()
    await engine.start({ url: magnet, season: 1, episode: 2 })
    expect(client.add).toHaveBeenCalledWith(magnet, expect.objectContaining({
      deselect: true, strategy: 'sequential',
    }))
    expect(files[0].deselect).toHaveBeenCalledOnce()
    expect(files[1].deselect).toHaveBeenCalledOnce()
    expect(files[0].select).not.toHaveBeenCalled()
    expect(files[1].select).toHaveBeenCalledWith()
  })

  it('downloads the entire selected file with rarest-first scheduling, not a playback window', async () => {
    const { engine, client, files } = fixture()
    const result = await engine.download({ url: magnet, fileIndex: 0 })
    expect(client.add).toHaveBeenCalledWith(magnet, expect.objectContaining({
      path: engine.offlineDir, deselect: true, strategy: 'rarest',
    }))
    expect(files[0].select).toHaveBeenCalledWith()
    expect(files[1].select).not.toHaveBeenCalled()
    expect(result.sizeBytes).toBe(files[0].length)
    files[0].downloaded = files[0].length
    vi.advanceTimersByTime(1000)
    expect(engine.status()).toMatchObject({ state: 'finished', progress: 1, totalDone: 1000, totalSize: 1000 })
  })

  it('reports selected-file progress instead of progress across the season pack', async () => {
    const { engine } = fixture()
    await engine.download({ url: magnet, fileIndex: 0 })
    expect(engine.status()).toMatchObject({ progress: 0.25, totalDone: 250, totalSize: 1000 })
  })

  it('reuses ready metadata for repeated picker calls and playback', async () => {
    const { engine, client, torrent } = fixture()
    const first = await engine.listFiles({ url: magnet })
    expect(await engine.listFiles({ url: magnet })).toEqual(first)
    await engine.start({ url: magnet, fileIndex: 1 })
    expect(client.add).toHaveBeenCalledOnce()
    expect(engine.torrent).toBe(torrent)
  })

  it('destroys unrelated picker metadata before starting another torrent', async () => {
    const { engine } = fixture()
    const stale = { destroy: vi.fn(cb => cb()) }
    engine.metaTorrent = stale
    engine.metaUrl = magnet + '&dn=another'
    engine.stop.mockRestore()
    vi.spyOn(fs, 'rmSync').mockImplementation(() => {})
    await engine.start({ url: magnet, fileIndex: 0 })
    expect(stale.destroy).toHaveBeenCalledOnce()
    expect(engine.metaTorrent).toBeNull()
  })

  it('reuses picker metadata when moving a download to the persistent directory', async () => {
    const { engine, client } = fixture()
    const metadata = Buffer.from('offline metainfo fixture')
    engine.metaUrl = magnet
    engine.metaTorrent = { ready: true, destroyed: false, torrentFile: metadata }
    engine.stop.mockImplementation(async () => {
      engine.metaTorrent = null
      engine.metaUrl = null
    })
    await engine.download({ url: magnet, fileIndex: 0 })
    expect(client.add).toHaveBeenCalledWith(metadata, expect.objectContaining({
      path: engine.offlineDir, deselect: true, strategy: 'rarest',
    }))
  })

  it('replaces destroyed cached metadata rather than reusing a dead torrent', async () => {
    const { engine, client, torrent } = fixture()
    engine.metaTorrent = { destroyed: true }
    engine.metaUrl = magnet
    await engine.listFiles({ url: magnet })
    expect(client.add).toHaveBeenCalledOnce()
    expect(engine.metaTorrent).toBe(torrent)
  })

  it('preserves offline data when stopping so resume and completed files survive', async () => {
    const { engine, torrent } = fixture()
    await engine.download({ url: magnet, fileIndex: 0 })
    engine.stop.mockRestore()
    vi.spyOn(fs, 'rmSync').mockImplementation(() => {})
    await engine.stop()
    expect(torrent.destroy).toHaveBeenCalledWith({ destroyStore: false }, expect.any(Function))
    expect(engine.torrent).toBeNull()
    expect(engine.file).toBeNull()
  })

  it('still destroys temporary playback data on stop', async () => {
    const { engine, torrent } = fixture()
    engine.torrent = torrent
    engine.stop.mockRestore()
    vi.spyOn(fs, 'rmSync').mockImplementation(() => {})
    await engine.stop()
    expect(torrent.destroy).toHaveBeenCalledWith({ destroyStore: true }, expect.any(Function))
  })

  it('rejects failed metadata acquisition without keeping the timeout active', async () => {
    const { engine, client } = fixture()
    client.add.mockImplementation(() => { throw new Error('duplicate torrent') })
    await expect(engine._addTorrent(client, magnet)).rejects.toThrow('duplicate torrent')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lists media from the active and historical download roots like Android downloadRoots()', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-roots-'))
    try {
      const active = path.join(base, 'active')
      const old = path.join(base, 'old')
      fs.mkdirSync(path.join(active, 'Show'), { recursive: true })
      fs.mkdirSync(path.join(old, 'Movie'), { recursive: true })
      fs.writeFileSync(path.join(active, 'Show', 'ep.mkv'), 'video')
      fs.writeFileSync(path.join(old, 'Movie', 'movie.m4a'), 'audio')
      const engine = new TorrentEngine({ offlineDir: active, downloadRoots: [active, old] })
      const files = engine.listDownloads().files.map(f => f.path)
      expect(files).toContain(path.join(active, 'Show', 'ep.mkv'))
      expect(files).toContain(path.join(old, 'Movie', 'movie.m4a'))
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('deletes downloads inside historical roots but rejects paths outside every root', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-roots-'))
    try {
      const active = path.join(base, 'active')
      const old = path.join(base, 'old')
      const outside = path.join(base, 'outside')
      fs.mkdirSync(active, { recursive: true })
      fs.mkdirSync(old, { recursive: true })
      fs.mkdirSync(outside, { recursive: true })
      const oldFile = path.join(old, 'movie.mkv')
      const outsideFile = path.join(outside, 'movie.mkv')
      fs.writeFileSync(oldFile, 'video')
      fs.writeFileSync(outsideFile, 'video')
      const engine = new TorrentEngine({ offlineDir: active, downloadRoots: [active, old] })
      expect(engine.deleteDownload({ path: oldFile })).toEqual({ deleted: true })
      expect(fs.existsSync(oldFile)).toBe(false)
      expect(() => engine.deleteDownload({ path: outsideFile })).toThrow('fuera del directorio')
      expect(fs.existsSync(outsideFile)).toBe(true)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})
