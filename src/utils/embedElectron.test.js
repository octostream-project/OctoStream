import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Embed = require('../../electron/embed.cjs')

describe('Electron embed scraper helpers', () => {
  it('detecta solo challenges Cloudflare activos', () => {
    expect(Embed._test.looksLikeChallenge('<html><script>window._cf_chl_opt={}</script></html>')).toBe(true)
    expect(Embed._test.looksLikeChallenge('<html><head><title>Just a moment...</title></head></html>')).toBe(true)
    expect(Embed._test.looksLikeChallenge('<html><head><title>Attention Required! | Cloudflare</title></head></html>')).toBe(true)
    expect(Embed._test.looksLikeChallenge('<html><body class="cf-challenge-running"></body></html>')).toBe(true)
  })

  it('no usa cf-turnstile ni scripts CF inertes como señal genérica', () => {
    expect(Embed._test.looksLikeChallenge('<html><body><div class="cf-turnstile"></div>' + 'x'.repeat(3000) + '</body></html>')).toBe(false)
    expect(Embed._test.looksLikeChallenge('<html><body><script src="/cdn-cgi/challenge-platform/x.js"></script>' + 'x'.repeat(3000) + '</body></html>')).toBe(false)
    expect(Embed._test.looksLikeChallenge('<html><body>cf-chl-token mencionado en texto' + 'x'.repeat(3000) + '</body></html>')).toBe(false)
  })

  it('rechaza esquemas no-http y loopback literal antes de crear ventanas', async () => {
    await expect(Embed._test.validatePublicHttpUrl('file:///C:/Windows/win.ini')).resolves.toBeNull()
    await expect(Embed._test.validatePublicHttpUrl('javascript:alert(1)')).resolves.toBeNull()
    await expect(Embed._test.validatePublicHttpUrl('http://127.0.0.1:8765/')).resolves.toBeNull()
    await expect(Embed._test.validatePublicHttpUrl('https://192.168.1.20/')).resolves.toBeNull()
    await expect(Embed._test.validatePublicHttpUrl('http://[::ffff:7f00:1]/')).resolves.toBeNull()
    await expect(Embed._test.validatePublicHttpUrl('https://user:pass@example.com/')).resolves.toBeNull()
  })

  it('memoriza sesiones scrapeadas por scheme+host para inyección acotada en main', () => {
    Embed._test.rememberScrapedSession('https://example.com/path', 'cf_clearance=abc; sess=1', 'UA-test')
    expect(Embed._test.sessionHeadersForUrl('https://example.com/api')).toEqual({
      cookies: 'cf_clearance=abc; sess=1',
      userAgent: 'UA-test',
    })
    // Las cookies no cruzan de esquema ni de host: mismas reglas de aislamiento
    // que el jar de plurtasko.
    expect(Embed._test.sessionHeadersForUrl('http://example.com/api')).toBeNull()
    expect(Embed._test.sessionHeadersForUrl('https://other.example.com/api')).toBeNull()
  })
})
