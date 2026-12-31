import { describe, it, expect, vi, beforeEach } from 'vitest'

const localStorageMock = {
  getItem: vi.fn(),
  setItem: vi.fn(),
}

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  configurable: true,
})

vi.mock('./external/externalAdapter.js', () => ({
  createExternalPlugin: vi.fn(),
  fetchManifest: vi.fn(),
}))

vi.mock('./bundled/index.js', () => ({
  getBundledPlugin: vi.fn(),
  isBundledPlugin: vi.fn(() => false),
}))

vi.mock('./builtIn/index.js', () => ({
  builtInPlugins: [
    { id: 'tmdb', name: 'TMDB', manifest: { catalogs: [{ id: 'popular', name: 'Popular', type: 'movie' }] } },
    { id: 'embed-stream', name: 'Embed', manifest: { catalogs: [] } },
  ],
}))

import { PluginManager } from './manager.js'
import { createExternalPlugin } from './external/externalAdapter.js'

beforeEach(() => {
  vi.clearAllMocks()
  PluginManager.clearStreamCache()
  localStorageMock.getItem.mockReturnValue(null)
  localStorageMock.setItem.mockImplementation(() => {})
})

describe('PluginManager', () => {
  it('loads default built-in installed plugins', () => {
    const manager = new PluginManager([], ['tmdb'])
    expect(manager.getInstalledPlugins().map(p => p.id)).toEqual(['tmdb'])
  })

  it('installs and uninstalls built-in plugins', async () => {
    const manager = new PluginManager([], [])
    expect(manager.getInstalledPlugins()).toHaveLength(0)

    await manager.installPlugin('tmdb')
    expect(manager.getInstalledPlugins().map(p => p.id)).toContain('tmdb')
    expect(localStorageMock.setItem).toHaveBeenCalled()

    await manager.uninstallPlugin('tmdb')
    expect(manager.getInstalledPlugins()).toHaveLength(0)
  })

  it('throws when installing an unknown plugin', async () => {
    const manager = new PluginManager([], [])
    await expect(manager.installPlugin('unknown')).rejects.toThrow('Plugin unknown not found')
  })

  it('returns catalogs from installed plugins', async () => {
    const manager = new PluginManager([], ['tmdb'])
    const catalogs = await manager.getAllCatalogs()
    expect(catalogs.length).toBe(1)
    expect(catalogs[0]).toMatchObject({ id: 'popular', pluginId: 'tmdb', pluginName: 'TMDB' })
  })

  it('wraps getCatalog errors and returns empty array', async () => {
    const badPlugin = {
      id: 'bad',
      name: 'Bad',
      manifest: { catalogs: [] },
      getCatalog: vi.fn().mockRejectedValue(new Error('boom')),
    }
    const manager = new PluginManager([], ['bad'])
    manager.plugins = [badPlugin]
    const items = await manager.getCatalogContent('bad', 'top', 'movie')
    expect(items).toEqual([])
  })

  it('rejects remote external plugins', async () => {
    const manager = new PluginManager([], [])
    await expect(manager.addExternalPlugin({
      id: 'ext', name: 'Ext', version: '1.0.0', types: ['movie'],
    })).rejects.toThrow('plugins externos están desactivados')
    expect(createExternalPlugin).not.toHaveBeenCalled()
  })

  it('does not persist remote plugin configurations on startup', () => {
    const manager = new PluginManager([
      { id: 'remote-old', name: 'Old', version: '1.0.0', types: ['movie'] },
    ], [])
    expect(manager.getExternalPlugins().some(plugin => plugin.id === 'remote-old')).toBe(false)
  })

  it('uses timeout for getMeta', async () => {
    vi.useFakeTimers()
    const slowPlugin = {
      id: 'slow',
      name: 'Slow',
      manifest: {},
      getMeta: vi.fn().mockImplementation(() => new Promise(() => {})),
    }
    const manager = new PluginManager([], ['slow'])
    manager.plugins = [slowPlugin]

    const promise = manager.getMeta('movie', 'tt123')
    await vi.advanceTimersByTimeAsync(10000)

    const result = await promise
    expect(result).toBeNull()
    vi.useRealTimers()
  })

  it('queries only the plugin identified by an explicit metadata id', async () => {
    const owner = { id: 'plurtasko', name: 'Owner', manifest: { types: ['movie'] }, getMeta: vi.fn().mockResolvedValue({ id: 'plurtasko:item' }) }
    const unrelated = { id: 'tmdb', name: 'TMDB', manifest: { types: ['movie'] }, getMeta: vi.fn().mockResolvedValue(null) }
    const manager = new PluginManager([], [])
    manager.plugins = [unrelated, owner]
    manager._readyPromise = Promise.resolve()

    await expect(manager.getMeta('movie', 'plurtasko:item')).resolves.toMatchObject({ pluginId: 'plurtasko' })
    expect(owner.getMeta).toHaveBeenCalledOnce()
    expect(unrelated.getMeta).not.toHaveBeenCalled()
  })

  it('does not cache empty progressive stream failures', async () => {
    const plugin = { id: 'source', name: 'Source', manifest: { types: ['movie'] }, getStreams: vi.fn().mockResolvedValue([]) }
    const manager = new PluginManager([], [])
    manager.plugins = [plugin]
    manager._readyPromise = Promise.resolve()

    await manager.getStreamsProgressive('movie', 'item', 'Item')
    await manager.getStreamsProgressive('movie', 'item', 'Item')

    expect(plugin.getStreams).toHaveBeenCalledTimes(2)
  })

  it.each(['getStreams', 'getStreamsProgressive'])('fans out generic TMDB VOD ids in %s instead of locking them to metadata', async method => {
    const stream = { url: 'https://cdn.example/movie.m3u8', streamType: 'hls' }
    const metadata = { id: 'tmdb', name: 'TMDB', manifest: { types: ['movie'] }, getStreams: vi.fn().mockResolvedValue([]) }
    const resolver = { id: 'plurtasko', name: 'Resolver', manifest: { types: ['movie'] }, getStreams: vi.fn().mockResolvedValue([stream]) }
    const manager = new PluginManager([], [])
    manager.plugins = [metadata, resolver]
    manager._readyPromise = Promise.resolve()

    const result = method === 'getStreams'
      ? await manager.getStreams('movie', 'tmdb-movie-123', 'Movie')
      : await manager.getStreamsProgressive('movie', 'tmdb-movie-123', 'Movie')

    expect(result.map(s => s.url)).toEqual([stream.url])
    expect(resolver.getStreams).toHaveBeenCalledOnce()
    // El fan-out incluye todos los compatibles; el proveedor de metadatos no
    // actúa como dueño exclusivo del id aunque su nombre sea el prefijo.
    expect(metadata.getStreams).toHaveBeenCalledOnce()
  })

  it('still uses only TMDB for metadata of a TMDB id', async () => {
    const metadata = { id: 'tmdb', name: 'TMDB', manifest: { types: ['movie'] }, getMeta: vi.fn().mockResolvedValue({ id: 'tmdb-movie-123' }) }
    const resolver = { id: 'plurtasko', name: 'Resolver', manifest: { types: ['movie'] }, getMeta: vi.fn().mockResolvedValue(null) }
    const manager = new PluginManager([], [])
    manager.plugins = [resolver, metadata]
    manager._readyPromise = Promise.resolve()

    await expect(manager.getMeta('movie', 'tmdb-movie-123')).resolves.toMatchObject({ pluginId: 'tmdb' })
    expect(metadata.getMeta).toHaveBeenCalledOnce()
    expect(resolver.getMeta).not.toHaveBeenCalled()
  })

  it.each(['getStreams', 'getStreamsProgressive'])('queries only the stream plugin owner in %s', async method => {
    const stream = { url: 'https://cdn.example/live.m3u8', streamType: 'hls', isLive: true }
    const owner = { id: 'fctv', name: 'FCTV', manifest: { types: ['channel'] }, getStreams: vi.fn().mockResolvedValue([stream]) }
    const unrelated = { id: 'tdtspain', name: 'TDT', manifest: { types: ['channel'] }, getStreams: vi.fn().mockResolvedValue([stream]) }
    const manager = new PluginManager([], [])
    manager.plugins = [unrelated, owner]
    manager._readyPromise = Promise.resolve()

    const result = method === 'getStreams'
      ? await manager.getStreams('channel', 'fctv:1', 'Match')
      : await manager.getStreamsProgressive('channel', 'fctv:1', 'Match')

    expect(result.map(s => s.url)).toEqual([stream.url])
    expect(owner.getStreams).toHaveBeenCalledOnce()
    expect(unrelated.getStreams).not.toHaveBeenCalled()
  })

  it.each(['getStreams', 'getStreamsProgressive'])('hides unresolved VOD embeds in %s and cached results', async method => {
    for (const type of ['movie', 'series', 'anime', 'dorama']) {
      PluginManager.clearStreamCache()
      const direct = { url: 'https://cdn.example/movie.m3u8', streamType: 'hls' }
      const embed = { url: 'https://player.example/embed/1', streamType: 'embed' }
      const iframe = { url: 'https://player.example/frame/1', streamType: 'iframe' }
      const opaque = { url: 'https://player.example/watch/1' }
      const unlabeledDirect = { url: 'https://cdn.example/movie.mp4' }
      const plugin = {
        id: 'source', name: 'Source', manifest: { types: ['movie', 'series', 'anime', 'dorama'] },
        getStreams: vi.fn(async ({ onBatch }) => {
          onBatch?.([direct, unlabeledDirect, embed, iframe, opaque])
          return [direct, unlabeledDirect, embed, iframe, opaque]
        }),
      }
      const manager = new PluginManager([], [])
      manager.plugins = [plugin]
      manager._readyPromise = Promise.resolve()
      const batches = []
      const load = () => method === 'getStreams'
        ? manager.getStreams(type, `item-${type}`, 'Item')
        : manager.getStreamsProgressive(type, `item-${type}`, 'Item', undefined, batch => batches.push(batch))

      expect((await load()).map(s => s.url)).toEqual([direct.url, unlabeledDirect.url])
      for (const batch of batches) expect(batch.map(s => s.url)).toEqual([direct.url, unlabeledDirect.url])
      const cached = [...PluginManager.streamCache.values()][0]
      cached.streams.push(embed, iframe, opaque)
      batches.length = 0
      expect((await load()).map(s => s.url)).toEqual([direct.url, unlabeledDirect.url])
      for (const batch of batches) expect(batch.map(s => s.url)).toEqual([direct.url, unlabeledDirect.url])
      expect(plugin.getStreams).toHaveBeenCalledOnce()
    }
  })

  it('keeps live embed-only sources as hidden-resolution candidates', async () => {
    const embed = { url: 'https://player.example/embed/1', streamType: 'embed', _wvOnly: true }
    const plugin = {
      id: 'sports', name: 'Sports', manifest: { types: ['channel'] },
      getStreams: vi.fn().mockResolvedValue([embed]),
    }
    const manager = new PluginManager([], [])
    manager.plugins = [plugin]
    manager._readyPromise = Promise.resolve()

    const result = await manager.getStreams('channel', 'event-1', 'Event')
    expect(result.map(s => s.url)).toEqual([embed.url])
  })

  it('does not force TDT streams direct in progressive batches', async () => {
    const stream = { url: 'https://cdn.example/live.m3u8' }
    const tdtPlugin = {
      id: 'tdtspain',
      name: 'TDT Spain',
      manifest: { types: ['live'] },
      getStreams: vi.fn(async ({ onBatch }) => {
        onBatch?.([stream])
        return [stream]
      }),
    }
    const manager = new PluginManager([], [])
    manager.plugins = [tdtPlugin]
    manager._readyPromise = Promise.resolve()
    const batches = []

    const result = await manager.getStreamsProgressive(
      'live', 'tdtspain:la1', 'La 1', undefined, batch => batches.push(batch),
    )

    // TDT debe seguir la misma ruta WARP con la que se mintió su token;
    // forzar bypass físico aquí recreaba el mismatch HTTP 492/403.
    expect(result[0].direct).not.toBe(true)
    expect(result[0].bypassVpn).not.toBe(true)
    expect(batches[0][0].direct).not.toBe(true)
    expect(batches[0][0].bypassVpn).not.toBe(true)
  })
})
