import { describe, it, expect, beforeAll } from 'vitest'
import { dixmax, hasDixmaxCredentials, dixmaxRegister, dixmaxRescuePassword, dixmaxChangePassword } from './dixmax.js'

// Live test contra la API real de DixMax — solo con LIVE=1.
// Usa la cuenta de prueba creada vía /register: octotest9988.
const RUN = process.env.LIVE === '1'
describe.skipIf(!RUN)('live: dixmax channel', () => {
  beforeAll(() => {
    localStorage.setItem('octostream_dixmax_username', 'octotest9989')
    localStorage.setItem('octostream_dixmax_password', 'OctoTest#9989')
  })

  it('hasDixmaxCredentials', () => {
    expect(hasDixmaxCredentials()).toBe(true)
  })

  it('search devuelve fichas con id dixmax:*', async () => {
    const items = await dixmax.search({ query: 'dune', type: 'movie' })
    console.log('search items:', items.map(i => `${i.id} ${i.name} (${i.year})`))
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].id).toMatch(/^dixmax:/)
  }, 30000)

  it('getStreams película devuelve m3u8 de odistream', async () => {
    const streams = await dixmax.getStreams({ id: 'dixmax:438631', type: 'movie' })
    console.log('streams:', streams)
    expect(streams.length).toBe(1)
    expect(streams[0].url).toContain('odistream.com')
    expect(streams[0].streamType).toBe('hls')
  }, 30000)

  it('getMeta serie devuelve episodios', async () => {
    const meta = await dixmax.getMeta({ id: 'dixmax:4629' })
    expect(meta).not.toBeNull()
    expect(meta.episodes.length).toBeGreaterThan(0)
    console.log('episodes:', meta.episodes.length, meta.episodes[0])
    const s1e1 = meta.episodes.find(e => e.season === 1 && e.episode === 1)
    expect(s1e1).toBeTruthy()
  }, 30000)

  it('getStreams serie S1E1 devuelve m3u8', async () => {
    const streams = await dixmax.getStreams({ id: 'dixmax:4629:1:1', type: 'series' })
    console.log('streams serie:', streams)
    expect(streams.length).toBe(1)
    expect(streams[0].url).toContain('odistream.com')
  }, 30000)

  it('getCatalog top películas devuelve items', async () => {
    const items = await dixmax.getCatalog({ id: 'dixmax-top-movies', skip: 0, top: 5 })
    console.log('catalog:', items.map(i => i.name))
    expect(items.length).toBeGreaterThan(0)
  }, 30000)

  // OJO: rescue invalida la contraseña actual al momento (manda una nueva
  // por correo) — por eso se usa una cuenta desechable creada al vuelo.
  it('rescue sin sesión devuelve ok para email real', async () => {
    const u = `octorescue${Date.now().toString(36).slice(-6)}`
    const reg = await dixmaxRegister({ username: u, email: `${u}@gmail.com`, password: 'Rescue#1234' })
    expect(reg.ok).toBe(true)
    const res = await dixmaxRescuePassword({ email: `${u}@gmail.com` })
    console.log('rescue:', res)
    expect(res.ok).toBe(true)
    expect(res.username).toBe(u)
  }, 30000)

  it('rescue con email inexistente devuelve error', async () => {
    const res = await dixmaxRescuePassword({ email: 'noexiste999@hotmail.com' })
    expect(res.ok).toBe(false)
    console.log('rescue error esperado:', res.error)
  }, 30000)

  it('change password con login ad-hoc (sin creds guardadas)', async () => {
    const res = await dixmaxChangePassword({
      username: 'octotest9989',
      currentPassword: 'OctoTest#9989',
      newPassword: 'OctoTest#9989',
    })
    console.log('change adhoc:', res)
    expect(res.ok).toBe(true)
  }, 30000)

  it('dixmaxRegister rechaza email de dominio no autorizado', async () => {
    const res = await dixmaxRegister({ username: 'octo_bad', email: 'x@example.com', password: 'P@ssw0rd' })
    expect(res.ok).toBe(false)
    console.log('register error esperado:', res.error)
  }, 30000)
})
