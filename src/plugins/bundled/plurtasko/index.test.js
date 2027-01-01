import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONTENT_TYPES } from '../../base.js'
import { CHANNELS, plurtaskoFactory, titleRelevance, rankSearchResults, titleSeasonMarker, extractPageYear, dedupeTorrentStreams, isAnimeContent, isTitleMatch } from './index.js'
import { matchesQueryLoose } from './scraper.js'

// fetchHtml se mockea a nivel de módulo: la verificación por año descarga
// la página del resultado y los tests no deben tocar la red. Por defecto
// devuelve '' (sin año) → el match se conserva por beneficio de la duda.
vi.mock('./http.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, fetchHtml: vi.fn(async () => '') }
})
import { fetchHtml } from './http.js'

// MegaPlay resuelve por anilist/mal id vía api.ani.zip — fuera del scope de
// estos tests (y de la red): stub para no inyectar embeds en los resultados.
vi.mock('./channels/megaplay.js', () => ({ megaplayStreams: vi.fn(async () => []) }))

// idProviders (moviebox/vidrift/embed69/xupalace) resuelven por TMDB/IMDb id
// contra APIs externas — stub: ningún test debe tocar la red.
vi.mock('./idProviders/index.js', () => ({ idProviderStreams: vi.fn(async () => []) }))

vi.mock('./resolver.js', async () => {
  const { isFetchableUrl } = await import('../../netguard.js')
  return {
    isFetchableUrl,
    DEAD_LINK: 'dead-link',
    resolveEmbedWithMeta: vi.fn(async () => ({ url: '', meta: {} })),
    resolveEmbed69All: vi.fn(async () => []),
    probeM3u8Quality: vi.fn(async () => ''),
    hasResolver: vi.fn(() => false),
  }
})
import { resolveEmbedWithMeta, resolveEmbed69All } from './resolver.js'

const channel = CHANNELS.find(item => item.id === 'animeflvone')
const originalGetMeta = channel.getMeta
const originalGetStreams = channel.getStreams
const originalSearch = channel.search

// getStreams con un id de catálogo (p.ej. anilist-anime-…) recorre todos los
// canales: stub de `search` en todos para que el test no toque la red. El
// mapa recibe los items que debe devolver cada canal; el resto devuelve [].
function stubAllSearches(resultsByChannel = {}) {
  const originals = new Map(CHANNELS.map(ch => [ch, ch.search]))
  for (const ch of CHANNELS) {
    ch.search = vi.fn().mockResolvedValue(resultsByChannel[ch.id] || [])
  }
  return {
    restore() {
      for (const ch of CHANNELS) ch.search = originals.get(ch)
    },
  }
}

afterEach(() => {
  channel.getMeta = originalGetMeta
  channel.getStreams = originalGetStreams
  channel.search = originalSearch
  vi.restoreAllMocks()
  resolveEmbedWithMeta.mockReset().mockResolvedValue({ url: '', meta: {} })
  resolveEmbed69All.mockReset().mockResolvedValue([])
})

describe('Plurtasko hierarchy', () => {
  it('only exposes direct movie results after resolution, including progressive batches', async () => {
    channel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.example/direct.mp4', streamType: 'embed', server: 'Direct' },
      { url: 'https://player.example/resolved', streamType: 'iframe', server: 'Resolved' },
      { url: 'https://player.example/unresolved', streamType: 'embed', server: 'Unresolved' },
      { url: 'https://embed69.org/empty', streamType: 'embed', server: 'Wrapper' },
    ])
    resolveEmbedWithMeta.mockImplementation(async url => ({
      url: url.endsWith('/resolved') ? 'https://cdn.example/resolved.mp4' : '', meta: {},
    }))
    const onBatch = vi.fn()
    const streams = await plurtaskoFactory({ manifest: {} }).getStreams({
      type: CONTENT_TYPES.MOVIE, id: 'animeflvone:https://provider.example/movie', onBatch,
    })
    expect(streams.map(s => s.url)).toEqual(['https://cdn.example/direct.mp4', 'https://cdn.example/resolved.mp4'])
    expect(resolveEmbedWithMeta).toHaveBeenCalledWith('https://player.example/unresolved', expect.any(AbortSignal))
    expect(resolveEmbed69All).toHaveBeenCalled()
    expect(onBatch).toHaveBeenCalled()
    for (const [batch] of onBatch.mock.calls) {
      expect(batch.every(s => s.streamType === 'mp4')).toBe(true)
    }
  })

  it('propagates playback headers returned by the resolver', async () => {
    channel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://videoapp.zip/e/movie/1', streamType: 'embed', server: 'Mi Player' },
    ])
    resolveEmbedWithMeta.mockResolvedValue({
      url: 'https://s10.vimeos.net/hls2/master.m3u8?pg=token',
      meta: { mediaHeaders: { 'X-XVS-Playback': 'credential', Referer: 'https://vimeos.net/embed-real.html' } },
    })
    const streams = await plurtaskoFactory({ manifest: {} }).getStreams({
      type: CONTENT_TYPES.MOVIE, id: 'animeflvone:https://provider.example/movie',
    })
    expect(streams).toHaveLength(1)
    expect(streams[0].headers['X-XVS-Playback']).toBe('credential')
    expect(streams[0].headers.Referer).toBe('https://vimeos.net/embed-real.html')
  })

  it.each([CONTENT_TYPES.MOVIE, CONTENT_TYPES.SERIES, CONTENT_TYPES.ANIME, CONTENT_TYPES.DORAMA])('drops unresolved-only batches for strict VOD type %s', async type => {
    resolveEmbedWithMeta.mockResolvedValue({ url: '', meta: {} })
    channel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://player.example/unresolved', streamType: 'iframe', server: 'Test' },
    ])
    channel.getMeta = vi.fn().mockResolvedValue({ episodes: [
      { id: 'animeflvone:https://provider.example/episode', season: 1, episode: 1 },
    ] })
    const plugin = plurtaskoFactory({ manifest: {} })
    const onBatch = vi.fn()
    const episodic = type !== CONTENT_TYPES.MOVIE
    const streams = await plugin.getStreams({
      type,
      id: `animeflvone:https://provider.example/${episodic ? 'series' : 'movie'}`,
      season: episodic ? 1 : undefined,
      episode: episodic ? 1 : undefined,
      onBatch,
    })
    expect(streams).toEqual([])
    expect(onBatch).not.toHaveBeenCalled()
  })

  it('does not promote directo labels, query media hints or HTML resolver targets to movie media', async () => {
    const misleading = [
      'https://player.example/watch?file=movie.mp4',
      'https://player.example/hls/watch',
      'https://player.example/master',
      'https://player.example/videoplayback',
      'https://player.example/c1.php',
    ]
    channel.getStreams = vi.fn().mockResolvedValue([
      ...misleading.map(url => ({ url, streamType: 'embed', server: 'directo' })),
      { url: 'https://player.example/source', streamType: 'iframe', server: 'Test' },
      { url: 'https://cdn.example/movie.mpd?next=movie.mp4', streamType: 'embed', server: 'Test' },
    ])
    resolveEmbedWithMeta.mockImplementation(async url => ({
      url: url.endsWith('/source') ? 'https://player.example/other.html?file=movie.m3u8' : url,
      meta: {},
    }))
    const onBatch = vi.fn()
    const streams = await plurtaskoFactory({ manifest: {} }).getStreams({
      type: CONTENT_TYPES.MOVIE, id: 'animeflvone:https://provider.example/movie', onBatch,
    })
    expect(streams).toEqual([expect.objectContaining({
      url: 'https://cdn.example/movie.mpd?next=movie.mp4', streamType: 'dash',
    })])
    expect(resolveEmbedWithMeta).toHaveBeenCalledTimes(misleading.length + 1)
    for (const [batch] of onBatch.mock.calls) expect(batch.every(s => s.streamType === 'dash')).toBe(true)
  })

  it('keeps external movie search batches and cached results free of unresolved embeds', async () => {
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const original = movieChannel.getStreams
    const searchStub = stubAllSearches({ poseidonhd2: [
      { id: 'result:strict', url: 'https://provider.example/movie', name: 'Strict Boundary Movie' },
    ] })
    movieChannel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.example/strict.mp4', streamType: 'mp4', server: 'Direct' },
      { url: 'https://player.example/unresolved', streamType: 'embed', server: 'Unresolved' },
    ])
    const onBatch = vi.fn()
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const request = { type: CONTENT_TYPES.MOVIE, id: 'external-strict-movie', name: 'Strict Boundary Movie', onBatch }
      const first = await plugin.getStreams(request)
      const cached = await plugin.getStreams(request)
      expect(first).toEqual([expect.objectContaining({ url: 'https://cdn.example/strict.mp4' })])
      expect(cached).toEqual(first)
      expect(movieChannel.getStreams).toHaveBeenCalledTimes(1)
      expect(onBatch).toHaveBeenCalled()
      for (const [batch] of onBatch.mock.calls) expect(batch.every(s => s.streamType === 'mp4')).toBe(true)
    } finally {
      movieChannel.getStreams = original
      searchStub.restore()
    }
  })

  it('does not touch the network just while resolving a torrent stream list', async () => {
    const originalFetch = global.fetch
    global.fetch = vi.fn()
    channel.getStreams = vi.fn().mockResolvedValue([{
      url: 'magnet:?xt=urn:btih:0123456789012345678901234567890123456789',
      streamType: 'torrent',
      server: 'Test torrent provider',
    }])

    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'animeflvone:https://provider.example/movie',
        name: 'Test movie',
      })

      expect(streams.some(stream => stream.streamType === 'torrent')).toBe(true)
      expect(global.fetch).not.toHaveBeenCalled()
    } finally {
      global.fetch = originalFetch
    }
  })

  it('derives seasons from provider episodes', async () => {
    channel.getMeta = vi.fn().mockResolvedValue({
      id: 'animeflvone:https://vww.animeflv.one/anime/demo',
      type: CONTENT_TYPES.SERIES,
      name: 'Demo',
      episodes: [
        { id: 'animeflvone:https://vww.animeflv.one/ver/demo-1', season: 1, episode: 1 },
        { id: 'animeflvone:https://vww.animeflv.one/ver/demo-2', season: 1, episode: 2 },
        { id: 'animeflvone:https://vww.animeflv.one/ver/demo-3', season: 2, episode: 1 },
      ],
    })
    const plugin = plurtaskoFactory({ manifest: {} })

    const meta = await plugin.getMeta({ type: CONTENT_TYPES.SERIES, id: 'animeflvone:https://vww.animeflv.one/anime/demo' })

    expect(meta.seasonsList).toEqual([
      expect.objectContaining({ seasonNumber: 1, episodeCount: 2 }),
      expect.objectContaining({ seasonNumber: 2, episodeCount: 1 }),
    ])
  })

  it('does not resolve streams before an episode is selected', async () => {
    channel.getStreams = vi.fn()
    const plugin = plurtaskoFactory({ manifest: {} })

    const streams = await plugin.getStreams({
      type: CONTENT_TYPES.SERIES,
      id: 'animeflvone:https://vww.animeflv.one/anime/demo',
      name: 'Demo',
    })

    expect(streams).toEqual([])
    expect(channel.getStreams).not.toHaveBeenCalled()
  })

  it('resolves only the selected provider episode', async () => {
    channel.getMeta = vi.fn().mockResolvedValue({
      id: 'animeflvone:https://vww.animeflv.one/anime/demo',
      type: CONTENT_TYPES.SERIES,
      name: 'Demo',
      episodes: [
        { id: 'animeflvone:https://vww.animeflv.one/ver/demo-1', season: 1, episode: 1 },
        { id: 'animeflvone:https://vww.animeflv.one/ver/demo-2', season: 1, episode: 2 },
      ],
    })
    channel.getStreams = vi.fn().mockResolvedValue([{
      url: 'https://cdn.example.com/demo-2.mp4',
      streamType: 'mp4',
      server: 'Directo',
    }])
    const plugin = plurtaskoFactory({ manifest: {} })

    const streams = await plugin.getStreams({
      type: CONTENT_TYPES.SERIES,
      id: 'animeflvone:https://vww.animeflv.one/anime/demo',
      name: 'Demo',
      season: 1,
      episode: 2,
    })

    expect(channel.getStreams).toHaveBeenCalledWith(expect.objectContaining({
      id: 'animeflvone:https://vww.animeflv.one/ver/demo-2',
      season: 1,
      episode: 2,
    }))
    expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.example.com/demo-2.mp4' })])
  })

  it('resuelve episodios por metadata antes que el id de ficha en canales sin _getEpisodes', async () => {
    const laCartoons = CHANNELS.find(ch => ch.id === 'lacartoons')
    const originalMeta = laCartoons.getMeta
    const originalStreams = laCartoons.getStreams
    const searchStub = stubAllSearches({ lacartoons: [
      { id: 'lacartoons:serie-demo', url: 'https://www.lacartoons.com/serie/demo', name: 'Demo Series' },
    ] })
    laCartoons.getMeta = vi.fn().mockResolvedValue({
      episodes: [
        { id: 'lacartoons:ep-1', season: 1, episode: 1 },
        { id: 'lacartoons:ep-2', season: 1, episode: 2 },
      ],
    })
    laCartoons.getStreams = vi.fn().mockResolvedValue([{
      url: 'https://cdn.example/demo-2.mp4', streamType: 'mp4', server: 'Direct',
    }])
    try {
      const streams = await plurtaskoFactory({ manifest: {} }).getStreams({
        type: CONTENT_TYPES.SERIES,
        id: 'external-demo-series',
        name: 'Demo Series',
        season: 1,
        episode: 2,
      })
      expect(laCartoons.getStreams).toHaveBeenCalledWith(expect.objectContaining({ id: 'lacartoons:ep-2' }))
      expect(laCartoons.getStreams).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'lacartoons:serie-demo' }))
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.example/demo-2.mp4' })])
    } finally {
      laCartoons.getMeta = originalMeta
      laCartoons.getStreams = originalStreams
      searchStub.restore()
    }
  })

  it('no usa el id de ficha cuando el catálogo existe pero falta el episodio pedido', async () => {
    const laCartoons = CHANNELS.find(ch => ch.id === 'lacartoons')
    const originalMeta = laCartoons.getMeta
    const originalStreams = laCartoons.getStreams
    const searchStub = stubAllSearches({ lacartoons: [
      { id: 'lacartoons:serie-demo', url: 'https://www.lacartoons.com/serie/demo', name: 'Demo Series' },
    ] })
    laCartoons.getMeta = vi.fn().mockResolvedValue({
      episodes: [{ id: 'lacartoons:ep-1', season: 1, episode: 1 }],
    })
    laCartoons.getStreams = vi.fn().mockResolvedValue([{
      url: 'https://cdn.example/wrong.mp4', streamType: 'mp4', server: 'Direct',
    }])
    try {
      const streams = await plurtaskoFactory({ manifest: {} }).getStreams({
        type: CONTENT_TYPES.SERIES,
        id: 'external-demo-series-missing-ep',
        name: 'Demo Series',
        season: 1,
        episode: 2,
      })
      expect(streams).toEqual([])
      expect(laCartoons.getStreams).not.toHaveBeenCalled()
    } finally {
      laCartoons.getMeta = originalMeta
      laCartoons.getStreams = originalStreams
      searchStub.restore()
    }
  })

  it('rejects provider IDs targeting private hosts', async () => {
    channel.getMeta = vi.fn()
    const plugin = plurtaskoFactory({ manifest: {} })

    const meta = await plugin.getMeta({ type: CONTENT_TYPES.SERIES, id: 'animeflvone:http://127.0.0.1/admin' })

    expect(meta).toBeNull()
    expect(channel.getMeta).not.toHaveBeenCalled()
  })

  it('includes dorama-only channels when genres identify a dorama search', async () => {
    const doramaChannel = CHANNELS.find(ch => ch.id === 'doramasmp4')
    const searchStub = stubAllSearches()
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      await plugin.search({ query: 'demo', type: CONTENT_TYPES.SERIES, genres: ['dorama'] })

      expect(doramaChannel.search).toHaveBeenCalledWith(expect.objectContaining({
        query: 'demo',
        type: CONTENT_TYPES.DORAMA,
      }))
    } finally {
      searchStub.restore()
    }
  })
})

describe('isTitleMatch strictness', () => {
  it('does not match substrings or unrelated family franchises', () => {
    expect(isTitleMatch('Reacher', 'Preacher')).toBe(false)
    expect(isTitleMatch('Reacher', 'Reacher')).toBe(true)
    expect(isTitleMatch('The Matrix Reloaded', 'Matrix Reloaded')).toBe(true)
    expect(isTitleMatch('Matrix Revolutions', 'Matrix')).toBe(false)
    expect(isTitleMatch('Modern Family', 'Family Guy')).toBe(false)
    expect(isTitleMatch('SPY x FAMILY', 'Family Guy')).toBe(false)
    expect(isTitleMatch('Family Business', 'Family Guy')).toBe(false)
    expect(isTitleMatch('Family Guy', 'Family Guy')).toBe(true)
  })

  it('loose matching requires both distinctive tokens in two-token titles', () => {
    expect(matchesQueryLoose('Family Guy', 'Modern Family')).toBe(false)
    expect(matchesQueryLoose('Family Guy', 'SPY x FAMILY')).toBe(false)
    expect(matchesQueryLoose('Family Guy', 'Family Guy')).toBe(true)
    expect(matchesQueryLoose('Family Guy', 'Family Guy Season 3')).toBe(true)
  })
})

describe('titleRelevance / rankSearchResults (búsqueda exacta)', () => {
  it('puntúa exact > contiene-palabra > overlap > nada', () => {
    expect(titleRelevance('Naruto', 'Naruto')).toBe(100)
    expect(titleRelevance('Naruto', 'Naruto Shippuden')).toBeGreaterThan(70)
    expect(titleRelevance('Naruto', 'Boruto: Naruto Next Generations')).toBeGreaterThan(60)
    // "Reacher" no puede puntuar contra "Preacher" (substring, no palabra)
    expect(titleRelevance('Reacher', 'Preacher - 1ª Temporada')).toBe(0)
    // "Dune" tampoco contra "The Dunes" (palabra distinta)
    expect(titleRelevance('Dune', 'The Dunes')).toBe(0)
    expect(titleRelevance('Dune', 'Dune: Parte dos')).toBeGreaterThan(70)
  })

  it('ordena por relevancia y descarta los resultados sin relación si hay match bueno', () => {
    const items = [
      { id: 'a:1', name: 'Preacher - 1ª Temporada', type: 'series' },
      { id: 'a:2', name: 'Reacher - 1ª Temporada', type: 'series' },
      { id: 'a:3', name: 'Reacher', type: 'series' },
    ]
    const out = rankSearchResults('Reacher', items)
    expect(out[0].name).toBe('Reacher')
    expect(out.map(i => i.name)).not.toContain('Preacher - 1ª Temporada')
    expect(out).toHaveLength(2)
  })

  it('devuelve vacío cuando ningún resultado tiene relación (no ruido de portada)', () => {
    const items = [{ id: 'a:1', name: 'Cualquier cosa', type: 'movie' }]
    expect(rankSearchResults('Sin nada que ver', items)).toHaveLength(0)
  })

  it('tolera una errata sin confundir palabras contenidas en otras', () => {
    expect(titleRelevance('Los simsons', 'Los Simpson')).toBeGreaterThanOrEqual(30)
    expect(titleRelevance('Reacher', 'Preacher - 1ª Temporada')).toBe(0)
    const noisy = [
      { id: 'a:spy', name: 'Spy x Family', type: 'series' },
      { id: 'a:simpson', name: 'Los Simpson', type: 'series' },
    ]
    const out = rankSearchResults('los simsons', noisy)
    expect(out.map(i => i.name)).toEqual(['Los Simpson'])
  })

  it('deduplica por id/url y colapsa el mismo título emitido por varios canales', () => {
    const items = [
      { id: 'jk:https://x/naruto', name: 'Naruto', type: 'series' },
      { id: 'jk:https://x/naruto', name: 'Naruto', type: 'series' },
      { id: 'flv:https://y/naruto', name: 'Naruto', type: 'series' },
    ]
    const out = rankSearchResults('Naruto', items)
    expect(out).toHaveLength(1)
  })
})

describe('isAnimeContent (series de animación occidental)', () => {
  it('no clasifica Los Simpson/Padre de familia como anime aunque sean JP+animación', () => {
    expect(isAnimeContent({ genres: [16], originCountry: ['JP'] })).toBe(true)
    expect(isAnimeContent({ genres: ['16'], originCountry: ['JP'] })).toBe(true)
    expect(isAnimeContent({ genres: [16], originCountry: ['US'] })).toBe(false)
    expect(isAnimeContent({ genres: [], originCountry: [] })).toBe(false)
  })
})

describe('titleSeasonMarker (marcador de temporada en el título)', () => {
  it('extrae el número de los formatos habituales', () => {
    expect(titleSeasonMarker('Kusuriya no Hitorigoto 3rd Season')).toBe(3)
    expect(titleSeasonMarker('Black Clover 2nd Season')).toBe(2)
    expect(titleSeasonMarker('The Apothecary Diaries Season 3')).toBe(3)
    expect(titleSeasonMarker('Tantei wa mou, Shindeiru. Season 2')).toBe(2)
    expect(titleSeasonMarker('Reacher - 2ª Temporada')).toBe(2)
    expect(titleSeasonMarker('Reacher Temporada 4')).toBe(4)
    expect(titleSeasonMarker('Attack on Titan Final Season Part 2')).toBe(2)
    expect(titleSeasonMarker('Attack on Titan Final Season')).toBe('final')
    expect(titleSeasonMarker('Cyberpunk: Edgerunners II')).toBe(2)
    expect(titleSeasonMarker('Rocky III')).toBe(3)
  })

  it('devuelve null cuando el título no lleva marcador', () => {
    expect(titleSeasonMarker('Black Clover')).toBeNull()
    expect(titleSeasonMarker('Kusuriya no Hitorigoto')).toBeNull()
    // "District 9" da 9 con la regla de número pelado — ambigüedad aceptada:
    // el marcador solo desempata cuando coincide con la temporada pedida, y
    // en películas (season null) no afecta. Sin ella las webs de anime
    // ("One Punch Man 3") no se reconocen como página de temporada.
    expect(titleSeasonMarker('')).toBeNull()
    expect(titleSeasonMarker(null)).toBeNull()
  })

  it('distingue temporada pedida de la vieja al resolver streams', async () => {
    // Regresión: los canales de anime etiquetan todos sus items con
    // season:1 — el picker no puede fiarse de it.season y debe usar el
    // marcador del título. Aquí el canal devuelve la franquicia y la S3;
    // el match correcto es la S3 aunque llegue después en la lista.
    const searchStub = stubAllSearches({
      animeflvone: [
        { id: 'ch:s1', url: 'https://x/kusuriya', name: 'Kusuriya no Hitorigoto', season: 1 },
        { id: 'ch:s2', url: 'https://x/kusuriya-2', name: 'Kusuriya no Hitorigoto 2nd Season', season: 1 },
        { id: 'ch:s3', url: 'https://x/kusuriya-3', name: 'Kusuriya no Hitorigoto 3rd Season', season: 1 },
      ],
    })
    channel.getMeta = vi.fn().mockResolvedValue({
      id: 'ch:s3', name: 'Kusuriya no Hitorigoto 3rd Season', type: CONTENT_TYPES.SERIES,
      episodes: [{ id: 'ch:s3e1', season: 1, episode: 1 }],
    })
    channel.getStreams = vi.fn().mockResolvedValue([{ url: 'https://cdn.x/s3e1.mp4', streamType: 'mp4', server: 'Directo' }])
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.ANIME,
        id: 'anilist-anime-k50021',
        name: 'Kusuriya no Hitorigoto 3rd Season',
        season: 1,
        episode: 1,
      })
      expect(channel.getStreams).toHaveBeenCalledWith(expect.objectContaining({ id: 'ch:s3e1' }))
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.x/s3e1.mp4' })])
    } finally {
      searchStub.restore()
    }
  })

  it('desambigua remakes con el mismo título por año', async () => {
    // Regresión: "Llamada perdida" existe como película japonesa (2003) y
    // remake americano (2008) — el sitio devuelve ambas y el match debe
    // preferir la del año pedido por la ficha.
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const origGetStreams = movieChannel.getStreams
    const searchStub = stubAllSearches({
      poseidonhd2: [
        { id: 'r:old', url: 'https://x/llamada-perdida-2003', name: 'Llamada perdida', year: 2003 },
        { id: 'r:new', url: 'https://x/llamada-perdida-2008', name: 'Llamada perdida', year: 2008 },
      ],
    })
    movieChannel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.x/llamada-2008.mp4', streamType: 'mp4', server: 'Directo' },
    ])
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'tmdb-movie-480',
        name: 'Llamada perdida',
        year: 2008,
      })
      expect(movieChannel.getStreams).toHaveBeenCalledWith(expect.objectContaining({ id: 'r:new' }))
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.x/llamada-2008.mp4' })])
    } finally {
      movieChannel.getStreams = origGetStreams
      searchStub.restore()
    }
  // Estos tests con id tmdb-movie-* ejercitan el path real de getStreams
  // (timeouts internos de resolución ~6-10s) — superan el default de 5s.
  }, 15000)

  it('sin año pedido, conserva el mejor match por título aunque haya varios', async () => {
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const origGetStreams = movieChannel.getStreams
    const searchStub = stubAllSearches({
      poseidonhd2: [
        { id: 'r:old', url: 'https://x/llamada-perdida-2003', name: 'Llamada perdida', year: 2003 },
        { id: 'r:new', url: 'https://x/llamada-perdida-2008', name: 'Llamada perdida', year: 2008 },
      ],
    })
    movieChannel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.x/llamada.mp4', streamType: 'mp4', server: 'Directo' },
    ])
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'tmdb-movie-480',
        name: 'Llamada perdida',
      })
      expect(movieChannel.getStreams).toHaveBeenCalled()
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.x/llamada.mp4' })])
    } finally {
      movieChannel.getStreams = origGetStreams
      searchStub.restore()
    }
  }, 15000)

  it('no reproduce la temporada vieja cuando el sitio solo tiene la franquicia', async () => {
    // Regresión del bug reportado: la query pide "2nd Season" y el sitio
    // solo tiene la página de la franquicia (S1) o una temporada distinta →
    // antes se aceptaba y se reproducía la temporada vieja. Ahora el canal
    // no aporta streams.
    const searchStub = stubAllSearches({
      animeflvone: [
        { id: 'ch:s1', url: 'https://x/blue-box', name: 'Ao no Hako', season: 1 },
        { id: 'ch:other', url: 'https://x/edens-zero-2', name: 'Edens Zero 2nd Season', season: 1 },
      ],
    })
    channel.getMeta = vi.fn()
    channel.getStreams = vi.fn()
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.ANIME,
        id: 'anilist-anime-k49752',
        name: 'Ao no Hako 2nd Season',
        season: 1,
        episode: 1,
      })
      expect(streams).toEqual([])
      expect(channel.getStreams).not.toHaveBeenCalled()
    } finally {
      searchStub.restore()
    }
  })
})

describe('verificación por año de la página del resultado', () => {
  it('extractPageYear lee los formatos habituales', () => {
    // DonTorrent: "Año 2002" en <title>/meta
    expect(extractPageYear('<title>Año 2002 Torrent Gratis - DonTorrent</title>')).toBe(2002)
    // GranTorrent: Año:</span><span>2020
    expect(extractPageYear('<span>Año:</span>\n<span class="x">2020</span>')).toBe(2020)
    // Pelispedia: <span class="year fa-calendar far">2013</span>
    expect(extractPageYear('<span class="year fa-calendar far">2013</span>')).toBe(2013)
    // JSON-LD releaseDate
    expect(extractPageYear('{"releaseDate":"2007-12-27"}')).toBe(2007)
    // "(2013)" en el <title>
    expect(extractPageYear('<title>Ver Peli (2013) Online</title>')).toBe(2013)
    // datePublished NO es el año de la peli (fecha del artículo)
    expect(extractPageYear('{"datePublished":"2021"}')).toBeNull()
    expect(extractPageYear('<p>sin año por ningún lado</p>')).toBeNull()
    expect(extractPageYear('')).toBeNull()
    expect(extractPageYear(null)).toBeNull()
  })

  it('rechaza el match cuando la página declara otro año (peli homónima)', async () => {
    // Regresión: buscar "Hansel y Gretel" (2007, coreana) devolvía
    // "Hansel y Gretel: Cazadores de brujas" (2013) y la reproducía.
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const origGetStreams = movieChannel.getStreams
    const searchStub = stubAllSearches({
      poseidonhd2: [
        { id: 'r:hg2013', url: 'https://t.example/peli/hansel-cazadores', name: 'Hansel y Gretel: Cazadores de brujas' },
      ],
    })
    vi.mocked(fetchHtml).mockImplementation(async (url) =>
      url === 'https://t.example/peli/hansel-cazadores'
        ? '<span class="year fa-calendar far">2013</span>' : '')
    movieChannel.getStreams = vi.fn()
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'tmdb-movie-15185',
        name: 'Hansel y Gretel',
        year: 2007,
      })
      expect(streams).toEqual([])
      expect(movieChannel.getStreams).not.toHaveBeenCalled()
    } finally {
      movieChannel.getStreams = origGetStreams
      searchStub.restore()
      vi.mocked(fetchHtml).mockReset().mockResolvedValue('')
    }
  }, 15000)

  it('prefiere al rival cuyo año coincide cuando el favorito declara otro', async () => {
    // Dos candidatos homónimos: el de mejor título declara 2013 pero el
    // segundo declara 2007 → debe ganar el segundo.
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const origGetStreams = movieChannel.getStreams
    const searchStub = stubAllSearches({
      poseidonhd2: [
        { id: 'r:hg2013', url: 'https://t2.example/peli/hg-2013', name: 'Hansel y Gretel: Cazadores de brujas' },
        { id: 'r:hg2007', url: 'https://t2.example/peli/hg-2007', name: 'Hansel y Gretel: El cuento' },
      ],
    })
    vi.mocked(fetchHtml).mockImplementation(async (url) => ({
      'https://t2.example/peli/hg-2013': '<span class="year">2013</span>',
      'https://t2.example/peli/hg-2007': '<span class="year">2007</span>',
    })[url] || '')
    movieChannel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.x/hg-coreana.mp4', streamType: 'mp4', server: 'Directo' },
    ])
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'tmdb-movie-15185',
        name: 'Hansel y Gretel',
        year: 2007,
      })
      expect(movieChannel.getStreams).toHaveBeenCalledWith(expect.objectContaining({ id: 'r:hg2007' }))
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.x/hg-coreana.mp4' })])
    } finally {
      movieChannel.getStreams = origGetStreams
      searchStub.restore()
      vi.mocked(fetchHtml).mockReset().mockResolvedValue('')
    }
  }, 15000)

  it('conserva el match cuando la página no declara año (beneficio de la duda)', async () => {
    const movieChannel = CHANNELS.find(ch => ch.id === 'poseidonhd2')
    const origGetStreams = movieChannel.getStreams
    const searchStub = stubAllSearches({
      poseidonhd2: [
        { id: 'r:hg', url: 'https://t3.example/peli/hg', name: 'La Peli Sin Año' },
      ],
    })
    // fetchHtml ya devuelve '' por defecto → sin año en la página
    movieChannel.getStreams = vi.fn().mockResolvedValue([
      { url: 'https://cdn.x/hg.mp4', streamType: 'mp4', server: 'Directo' },
    ])
    try {
      const plugin = plurtaskoFactory({ manifest: {} })
      const streams = await plugin.getStreams({
        type: CONTENT_TYPES.MOVIE,
        id: 'tmdb-movie-99991',
        name: 'La Peli Sin Año',
        year: 2007,
      })
      expect(movieChannel.getStreams).toHaveBeenCalledWith(expect.objectContaining({ id: 'r:hg' }))
      expect(streams).toEqual([expect.objectContaining({ url: 'https://cdn.x/hg.mp4' })])
    } finally {
      movieChannel.getStreams = origGetStreams
      searchStub.restore()
    }
  })
})

describe('dedupeTorrentStreams + propagación de seeds', () => {
  it('copia seeds por infoHash a streams sin dato', () => {
    const hash = 'b225cee791c84dac9783da48531cc2684d5cdeb3'
    const streams = [
      // Torrentio trae seeds para el mismo release
      { url: `magnet:?xt=urn:btih:${hash}&dn=Dune`, streamType: 'torrent', server: 'Torrentio', seeds: 84 },
      // PelisPanda no publica seeds
      { url: `magnet:?xt=urn:btih:${hash.toUpperCase()}&dn=Dune`, streamType: 'torrent', server: 'PelisPanda' },
      // Otro release sin seeds — no debe tocarlo
      { url: 'magnet:?xt=urn:btih:aaaa1111bbbb2222cccc3333dddd4444eeee5555', streamType: 'torrent', server: 'PelisPanda' },
      // Embed no torrent pasa intacto
      { url: 'https://embed.x/v/1', streamType: 'embed', server: 'voe' },
    ]
    const out = dedupeTorrentStreams(streams)
    expect(out.find(s => s.server === 'Torrentio').seeds).toBe(84)
    const panda = out.filter(s => s.server === 'PelisPanda')
    expect(panda.find(s => s.url.includes(hash.toUpperCase())).seeds).toBe(84)
    expect(panda.find(s => s.url.includes('aaaa1111')).seeds).toBeUndefined()
    expect(out.find(s => s.streamType === 'embed').seeds).toBeUndefined()
  })
})
