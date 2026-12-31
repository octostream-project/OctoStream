import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getScraper, fetchViaWebView, openInteractiveWebView, postJson } from './http.js'

const okHtml = '<html><head><title>ok</title></head><body>' + 'x'.repeat(2400) + '</body></html>'

function installElectronEmbed(overrides = {}) {
  const embed = {
    scrape: vi.fn(async () => ({
      html: okHtml,
      finalUrl: 'https://example.com/',
      challenged: false,
      userAgent: 'ElectronTestUA',
      cookies: 'cf_clearance=abc; sess=1',
    })),
    openInteractive: vi.fn(async () => ({ authenticated: true })),
    closeInteractive: vi.fn(async () => ({ closed: true })),
    ...overrides,
  }
  window.octostream = { isElectron: true, embed }
  return embed
}

beforeEach(() => {
  vi.restoreAllMocks()
  delete window.octostream
})

afterEach(() => {
  vi.useRealTimers()
  delete window.octostream
})

describe('plurtasko getScraper Electron', () => {
  it('devuelve null en web sin bridge octostream', async () => {
    expect(await getScraper()).toBeNull()
  })

  it('usa window.octostream.embed con la forma fetchHtml/openInteractive', async () => {
    const embed = installElectronEmbed()
    const scraper = await getScraper()
    expect(typeof scraper.fetchHtml).toBe('function')
    expect(typeof scraper.openInteractive).toBe('function')
    const res = await scraper.fetchHtml({ url: 'https://example.com/', timeoutMs: 1000 })
    expect(embed.scrape).toHaveBeenCalledWith({ url: 'https://example.com/', timeoutMs: 1000 })
    expect(res.html).toBe(okHtml)
  })

  it('aplica hard timeout si el canal IPC no resuelve', async () => {
    installElectronEmbed({ scrape: vi.fn(() => new Promise(() => {})) })
    vi.useFakeTimers()
    const scraper = await getScraper()
    const pending = scraper.fetchHtml({ url: 'https://example.com/', timeoutMs: 50 })
    const rejection = expect(pending).rejects.toThrow('IPC WebView scraper timeout')
    await vi.advanceTimersByTimeAsync(5100)
    await rejection
  })

  it('fetchViaWebView acepta HTML scrapeado en Electron y conserva cookies/UA en el jar', async () => {
    const embed = installElectronEmbed()
    const html = await fetchViaWebView('https://example.com/pagina', 1000)
    expect(html).toBe(okHtml)
    expect(embed.scrape).toHaveBeenCalledWith({ url: 'https://example.com/pagina', timeoutMs: 1000 })

    // El jar sembrado se reenvía en la siguiente petición del host. En
    // Electron la inyección real a red la hace main desde la sesión scrapeada
    // (no testable aquí sin BrowserWindow), pero el jar/UA JS deben mantener
    // exactamente la misma forma para Android/CapacitorHttp.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }))
    await postJson('https://example.com/api/search', { q: 'x' })
    const sentHeaders = fetchMock.mock.calls[0]?.[1]?.headers || {}
    expect(sentHeaders.Cookie).toContain('cf_clearance=abc')
    expect(sentHeaders.Cookie).toContain('sess=1')
    expect(sentHeaders['User-Agent']).toBe('ElectronTestUA')
  })

  it('openInteractiveWebView delega en el bridge y comparte single-flight', async () => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const embed = installElectronEmbed({ openInteractive: vi.fn(() => gate) })
    const p1 = openInteractiveWebView({ url: 'https://example.com/login', authExpr: '!!window.userId', timeoutMs: 1000 })
    const p2 = openInteractiveWebView({ url: 'https://example.com/otra', authExpr: 'true', timeoutMs: 1000 })
    await vi.waitFor(() => expect(embed.openInteractive).toHaveBeenCalledTimes(1))
    release({ authenticated: true })
    await expect(p1).resolves.toEqual({ authenticated: true })
    await expect(p2).resolves.toEqual({ authenticated: true })
  })
})
