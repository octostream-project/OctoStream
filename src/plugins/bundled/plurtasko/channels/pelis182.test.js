import { describe, it, expect, vi, afterEach } from 'vitest'

// fetchHtml mockeado: los tests sirven HTML falso, no tocan la red.
vi.mock('../http.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, fetchHtml: vi.fn(async () => '') }
})
import { fetchHtml } from '../http.js'
import { pelis182 } from './pelis182.js'

const SEARCH_HTML = `
<article class="p182-card"><a href="https://pelis182.net/avatar-el-camino-del-agua/" aria-label="Avatar: El camino del agua">
<div class="p182-card__image"><img src="x.jpg"></div></a></article>
<article class="p182-card"><a href="https://pelis182.net/avatar-la-leyenda-de-aang-temporada-2/" aria-label="Avatar: La leyenda de Aang – Temporada 2">
<div class="p182-card__image"><img src="y.jpg"></div></a></article>
`

const FICHA_HTML = `<html><body>
<iframe src="https://paulinito.com/player/HASH123/"></iframe>
<iframe src="https://www.youtube.com/embed/trailer"></iframe>
</body></html>`

const PAULINITO_HTML = `<script>var config = {
  sources: [{"file":"https://spark.9bg.net/abc/video.m3u8","label":"HD","type":"application/x-mpegURL"}],
  tracks: [{"file":"https://spark.9bg.net/abc/sub.srt","label":"SUB-1","kind":"captions"}]
};</script>`

afterEach(() => vi.restoreAllMocks())

describe('pelis182', () => {
  it('search parsea tarjetas p182-card y marca temporadas', async () => {
    fetchHtml.mockResolvedValueOnce(SEARCH_HTML)
    const items = await pelis182.search({ query: 'avatar' })
    expect(items.length).toBe(2)
    expect(items[0].type).toBe('movie')
    expect(items[0].name).toBe('Avatar: El camino del agua')
    expect(items[1].type).toBe('series')
    expect(items[1].season).toBe(2)
    expect(items[1].name).toBe('Avatar: La leyenda de Aang')
  })

  it('getCatalog usa /catalogo/ y pagina', async () => {
    fetchHtml.mockResolvedValueOnce(SEARCH_HTML)
    const items = await pelis182.getCatalog({ id: 'pelis182-peliculas', skip: 0, top: 10 })
    expect(fetchHtml).toHaveBeenCalledWith('https://pelis182.net/catalogo/', undefined)
    expect(items.length).toBe(2)

    fetchHtml.mockResolvedValueOnce(SEARCH_HTML)
    await pelis182.getCatalog({ id: 'pelis182-series', skip: 40, top: 40 })
    expect(fetchHtml).toHaveBeenCalledWith('https://pelis182.net/category/series/page/2/', undefined)
  })

  it('getStreams extrae el m3u8 de paulinito y descarta youtube', async () => {
    fetchHtml.mockImplementation(async (url) => {
      if (url.includes('paulinito.com')) return PAULINITO_HTML
      return FICHA_HTML
    })
    const streams = await pelis182.getStreams({ id: 'https://pelis182.net/avatar-el-camino-del-agua/' })
    expect(streams.length).toBe(1)
    expect(streams[0].streamType).toBe('hls')
    expect(streams[0].url).toBe('https://spark.9bg.net/abc/video.m3u8')
    expect(streams[0].subtitles?.[0]?.url).toContain('.srt')
  })

  it('getStreams emite embed si paulinito no da m3u8', async () => {
    fetchHtml.mockImplementation(async (url) => {
      if (url.includes('paulinito.com')) return '<html>sin player</html>'
      if (url.includes('pelis182.net')) return `<iframe src="https://paulinito.com/player/XX/"></iframe><iframe src="https://otro.host/e/1"></iframe>`
      return ''
    })
    const streams = await pelis182.getStreams({ id: 'https://pelis182.net/x/' })
    expect(streams.length).toBe(2)
    expect(streams.every(s => s.streamType === 'embed')).toBe(true)
  })

  it('search/getStreams devuelven [] con html vacío', async () => {
    fetchHtml.mockResolvedValue('')
    expect(await pelis182.search({ query: 'x' })).toEqual([])
    expect(await pelis182.getStreams({ id: 'https://pelis182.net/x/' })).toEqual([])
  })
})
