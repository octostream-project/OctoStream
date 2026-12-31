import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../http.js', async () => {
  const actual = await vi.importActual('../http.js')
  return {
    ...actual,
    fetchHtml: vi.fn(),
    postJson: vi.fn(),
    fetchViaWebView: vi.fn(async () => ''),
    openInteractiveWebView: vi.fn(async () => ({ authenticated: false })),
  }
})

import { fetchHtml, postJson } from '../http.js'
import { cinubo } from './cinubo.js'

const HOST = 'https://arbusto-ly.abalos.eu'
const PAD = '<!-- ' + 'x'.repeat(1100) + ' -->'

// Página autenticada: window.userId con valor, sin login-form.
const AUTHED_HOME = `<html><head><meta name="csrf-token" content="csrfABC123">${PAD}</head>
<body><script>window.userId = window.userId || '310175';</script></body></html>`

// Login wall real: id="login-form" + userId null.
const LOGIN_WALL = `<html><head><meta name="csrf-token" content="x">${PAD}</head>
<body><script>window.turnstileSiteKey = "0x4AAAAAACa-o4Kq858TtUP6"; window.userId = null;</script>
<form id="login-form" action="${HOST}" method="POST"></form></body></html>`

const CATALOG_HTML = `<html><body>${PAD}
<div class="media-item relative group mb-4"  data-catalog-initial x-ignore >
<a  href="/p/frsb9g"  class="block relative">
<div class="flex items-center space-x-0.5 text-yellow-400 absolute top-2 left-2 z-10">
<span class="text-white text-2xs" >7.1</span></div>
<div class="media border rounded-lg"><img class="media-img w-full" data-src="https://image.tmdb.org/t/p/w300/abc.jpg" alt="The Book of Sijjin" loading="eager" /></div>
</a><a href="/p/frsb9g"><p class="z-10 text-md">The Book of Sijjin</p></a></div>
<div class="media-item relative group mb-4"  data-catalog-initial x-ignore >
<a  href="/p/qqq111"  class="block relative">
<div class="media"><img class="media-img" src="https://image.tmdb.org/t/p/w300/def.jpg" alt="Otra peli" /></div>
</a></div>
</body></html>`

const SEARCH_JSON = {
  people: [],
  posts: [
    { title: 'Spider-Man: un nuevo universo', link: '/p/dxfbkc', type: 'movie', tmdb_id: 324857,
      poster: 'https://image.tmdb.org/t/p/w300/x.jpg', vote_average: 8.4, item_date: '2018-12-06', slug: 'spider-man' },
    { title: 'Spider-Noir', link: '/s/vcqhcd', type: 'serie', tmdb_id: 220102,
      poster: 'https://image.tmdb.org/t/p/w300/y.jpg', vote_average: 8.2, item_date: '2026-05-25', slug: 'spider-noir' },
  ],
  pagination: { current_page: 1, last_page: 1, per_page: 8, total: 2, has_more: false },
}

const SERIES_HTML = `<html><body>${PAD}
<h1 class="detail-title">Spider-Noir</h1>
<a href="/s/vcqhcd/1x1" wire:navigate class="detail-action detail-action--primary">Ver ahora</a>
<a href="/s/vcqhcd/1x2" wire:navigate>1x2</a><a href="/s/vcqhcd/1x3" wire:navigate>1x3</a>
<a href="/s/vcqhcd/1x1" wire:navigate>dup</a>
</body></html>`

// Fila real: data-server/quality-name/language en el <tr>, playback en el botón.
const linkRow = (id, server, quality, lang) => `<tr wire:key="link-row-${id}" data-server="${server}"
 data-quality="8" data-quality-name="${quality}" data-language="${lang}" data-user="u1" data-updated="1">
 <td><p title="${server}">${server}</p></td>
 <td><button type="button" class="tv-link-action" data-link-playback-id="${id}"
  data-link-playback="{&quot;url&quot;:&quot;${HOST}/t/tok${id}&quot;,&quot;id&quot;:&quot;${id}&quot;}"
  x-on:click="openLink($el)"><span>REPRODUCIR</span></button></td></tr>`

const MOVIE_HTML = `<html><body>${PAD}<h1 class="detail-title">Ray Gunn</h1>
<table><tbody>
${linkRow(1, 'LULUSTREAM', 'HD 1080p', 'Español - España')}
${linkRow(2, 'VIDMOLY', 'HD 720p', 'Español - Latinoamérica')}
${linkRow(3, 'VOE', 'HD 1080p', 'Subtitulado')}
${linkRow(4, 'FIRESTREAM', 'CAM', 'Inglés')}
</tbody></table></body></html>`

const tJson = (url) => JSON.stringify({ e: `<iframe src="${url}" scrolling="no"></iframe>`, player_ratio: 1.78 })

beforeEach(() => {
  vi.clearAllMocks()
  cinubo._resetSession()
})

describe('cinubo', () => {
  it('sin sesión devuelve vacío (login-wall)', async () => {
    fetchHtml.mockResolvedValue(LOGIN_WALL)
    expect(await cinubo.search({ query: 'spider', type: 'movie' })).toEqual([])
    expect(await cinubo.getCatalog({ id: 'cinubo-peliculas' })).toEqual([])
  })

  it('search mapea posts con link/tipo/tmdb_id', async () => {
    fetchHtml.mockResolvedValue(AUTHED_HOME)
    postJson.mockResolvedValue(SEARCH_JSON)
    const items = await cinubo.search({ query: 'spider' })
    expect(items).toHaveLength(2)
    expect(items[0].id).toBe('cinubo:p:dxfbkc')
    expect(items[0].type).toBe('movie')
    expect(items[0].url).toContain('#tmdb=324857')
    expect(items[1].type).toBe('series')
    // filtro por tipo
    const movies = await cinubo.search({ query: 'spider', type: 'movie' })
    expect(movies).toHaveLength(1)
    // extractId para la validación estricta por TMDB
    expect(cinubo.extractId(items[0].url)).toBe(324857)
    expect(cinubo.extractId('https://x/yy')).toBeNull()
  })

  it('getCatalog parsea cards media-item', async () => {
    fetchHtml.mockResolvedValue(AUTHED_HOME)
    fetchHtml.mockImplementation(url => Promise.resolve(url.includes('/peliculas') ? CATALOG_HTML : AUTHED_HOME))
    const items = await cinubo.getCatalog({ id: 'cinubo-peliculas' })
    expect(items).toHaveLength(2)
    expect(items[0].name).toBe('The Book of Sijjin')
    expect(items[0].id).toBe('cinubo:p:frsb9g')
    expect(items[0].poster).toContain('tmdb.org')
    expect(items[0].rating).toBe(7.1)
  })

  it('getMeta extrae episodios SxE de la ficha de serie', async () => {
    fetchHtml.mockImplementation(url => Promise.resolve(url.includes('/s/vcqhcd') ? SERIES_HTML : AUTHED_HOME))
    const meta = await cinubo.getMeta({ id: 'cinubo:s:vcqhcd', type: 'series' })
    expect(meta.name).toBe('Spider-Noir')
    expect(meta.episodes.map(e => e.id)).toEqual([
      'cinubo:s:vcqhcd:1x1', 'cinubo:s:vcqhcd:1x2', 'cinubo:s:vcqhcd:1x3',
    ])
    expect(meta.episodes[0].season).toBe(1)
  })

  it('getStreams resuelve /t/ a embeds con server/lang/quality', async () => {
    fetchHtml.mockImplementation(url => Promise.resolve(
      url.includes('/p/9mrjgx') ? MOVIE_HTML
        : url.includes('/t/tok1') ? tJson('https://luplaylu.com/e/abc')
        : url.includes('/t/tok2') ? tJson('https://vidmoly.net/e/def')
        : url.includes('/t/tok3') ? tJson('https://voe.sx/e/ghi')
        : url.includes('/t/tok4') ? tJson('https://firestream.example/e/jkl')
        : AUTHED_HOME))
    const streams = await cinubo.getStreams({ id: 'cinubo:p:9mrjgx', type: 'movie' })
    // El ranking pone ESP/LAT delante; CAM+inglés el último.
    expect(streams.length).toBe(4)
    expect(streams[0].url).toBe('https://luplaylu.com/e/abc')
    expect(streams[0].streamType).toBe('embed')
    expect(streams[0].lang).toBe('ESP')
    expect(streams[0].quality).toBe('1080p')
    expect(streams[1].lang).toBe('LAT')
    expect(streams[2].lang).toBe('VOSE')
    expect(streams[3].quality).toBe('CAM')
  })

  it('ficha sin sesión en el HTML de enlaces invalida la sesión y devuelve vacío', async () => {
    fetchHtml.mockImplementation(url => Promise.resolve(
      url === `${HOST}/` ? AUTHED_HOME : LOGIN_WALL))
    const streams = await cinubo.getStreams({ id: 'cinubo:p:9mrjgx', type: 'movie' })
    expect(streams).toEqual([])
  })
})
