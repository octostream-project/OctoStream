// Tests del helper opt-in de redirects revalidados. Corre en Node (rama
// fetch/Electron); la rama Android usa disableRedirects de CapacitorHttp.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { httpGetTextRedirectChecked, httpGetBlobWithHeadersRedirectChecked } from '../../../utils/httpClient.js'
import { isFetchableUrl } from '../../netguard.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('httpGetTextRedirectChecked', () => {
  it('bloquea un 302 a loopback antes de emitir el segundo fetch', async () => {
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1:8765/pair' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(httpGetTextRedirectChecked(
      'https://cdn.test/start', {}, null, isFetchableUrl,
    )).rejects.toMatchObject({ code: 'URL_BLOCKED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sigue redirects relativos públicos y devuelve la URL final', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === 'https://cdn.test/start') {
        return new Response(null, { status: 302, headers: { location: '/next' } })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const r = await httpGetTextRedirectChecked(
      'https://cdn.test/start', {}, null, isFetchableUrl)
    expect(r.data).toBe('ok')
    expect(r.finalUrl).toBe('https://cdn.test/next')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe('https://cdn.test/next')
  })

  it('valida response.url final aunque una implementación ignore redirect manual', async () => {
    const res = new Response('ok', { status: 200 })
    Object.defineProperty(res, 'url', { value: 'http://192.168.1.20/admin' })
    const fetchMock = vi.fn(async () => res)
    vi.stubGlobal('fetch', fetchMock)

    await expect(httpGetTextRedirectChecked(
      'https://cdn.test/start', {}, null, isFetchableUrl,
    )).rejects.toMatchObject({ code: 'URL_BLOCKED' })
  })

  it('la variante blob aplica el mismo gate antes de seguir a LAN', async () => {
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://192.168.1.1/ticket' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(httpGetBlobWithHeadersRedirectChecked(
      'https://cdn.test/ticket', {}, null, isFetchableUrl,
    )).rejects.toMatchObject({ code: 'URL_BLOCKED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('corta cadenas por encima del límite de redirects', async () => {
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'https://cdn.test/loop' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(httpGetTextRedirectChecked(
      'https://cdn.test/loop', {}, null, isFetchableUrl, 2,
    )).rejects.toThrow('too many redirects')
    expect(fetchMock).toHaveBeenCalledTimes(3) // inicial + 2 redirects permitidos
  })
})
