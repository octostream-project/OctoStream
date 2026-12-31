import { describe, it, expect } from 'vitest'
import {
  _unixMs,
  _waitShared,
  _mergeLiveIntoSchedule,
  _hasRealCoverage,
  _matchoraTest,
} from './index.js'

describe('matchora helpers estáticos', () => {
  it('normaliza kickoff en segundos/ms y descarta valores inválidos', () => {
    expect(_unixMs(1700000000)).toBe(1700000000000)
    expect(_unixMs(1700000000000)).toBe(1700000000000)
    expect(_unixMs('1700000000')).toBe(1700000000000)
    expect(_unixMs('no-date')).toBeNull()
    expect(_unixMs(Infinity)).toBeNull()
    expect(_matchoraTest.toItem({
      id: 'abc123', home: 'A', away: 'B', sport: 'soccer', kickoff: 1700000000000,
    }, 'matchora-football')._matchDate).toBe(1700000000000)
  })

  it('parseMatchPicker extrae canal principal, variantes e idioma por anchors', () => {
    const html = `
      <html><body>
        <div class="chan" data-lang="English">
          <a class="chanmain" href="?ch=1047261"><span class="nm">TNT SPORTS 2</span></a>
          <a class="qb" href="?ch=1905814">HD</a>
          <a class="qb" href="?ch=1905815">SD</a>
        </div>
        <div class="chan" data-lang="Spanish">
          <a class="chanmain" href="?ch=2047261"><span class="nm">LA LIGA TV</span></a>
          <a class="qb" href="?ch=2905814">FHD</a>
        </div>
      </body></html>`
    const channels = _matchoraTest.parseMatchPicker(html)
    expect(channels).toEqual([
      { id: '1047261', name: 'TNT SPORTS 2', quality: '', lang: 'English' },
      { id: '1905814', name: 'TNT SPORTS 2', quality: 'HD', lang: 'English' },
      { id: '1905815', name: 'TNT SPORTS 2', quality: 'SD', lang: 'English' },
      { id: '2047261', name: 'LA LIGA TV', quality: '', lang: 'Spanish' },
      { id: '2905814', name: 'LA LIGA TV', quality: 'FHD', lang: 'Spanish' },
    ])
  })

  it('merge live/schedule no deja que null o undefined borren datos buenos', () => {
    const schedChannel = { id: 'ch1', name: 'Canal', dead: false }
    const merged = _mergeLiveIntoSchedule(
      {
        id: 'abc123', home: 'Home', away: 'Away', kickoff: 1700000000,
        home_badge: 'home.png', channels: [schedChannel], live: true, score: '1-0',
      },
      {
        id: 'abc123', home: null, away: undefined, kickoff: null,
        home_badge: null, channels: null, live: false, score: null, minute: '67',
      },
    )
    expect(merged).toMatchObject({
      id: 'abc123', home: 'Home', away: 'Away', kickoff: 1700000000,
      home_badge: 'home.png', channels: [schedChannel], live: false, score: '1-0', minute: '67',
      _liveApi: true,
    })
  })

  it('merge live/schedule respeta false y arrays vacíos como estado deliberado', () => {
    const merged = _mergeLiveIntoSchedule(
      { id: 'abc123', live: true, channels: [{ id: 'old', dead: false }] },
      { id: 'abc123', live: false, channels: [] },
    )
    expect(merged.live).toBe(false)
    expect(merged.channels).toEqual([])
  })

  it('hasRealCoverage da prioridad a canales dead sobre channel_count stale', () => {
    expect(_hasRealCoverage({
      channel_count: 3,
      channels: [{ id: 'dead1', dead: true }, { id: 'dead2', dead: true }],
    })).toBe(false)
    expect(_hasRealCoverage({
      _liveApi: true,
      channels: [{ id: 'dead1', dead: true }],
    })).toBe(false)
    expect(_hasRealCoverage({
      channels: [{ id: 'live1', dead: false }],
    })).toBe(true)
    expect(_hasRealCoverage({ channel_count: 2 })).toBe(true)
    expect(_hasRealCoverage({ channel_count: 0 })).toBe(false)
  })

  it('valida ids remotos y los usa encodeados al construir URLs', () => {
    expect(_matchoraTest.encodedRemoteId('abcXYZ_123-')).toBe('abcXYZ_123-')
    expect(_matchoraTest.encodedRemoteId('../traversal')).toBeNull()
    expect(_matchoraTest.eventId({ id: '../traversal' })).toMatch(/^matchora:invalid-[a-z0-9]+$/)
    const stream = _matchoraTest.channelToStream(
      { id: 'abc123', name: 'TNT', quality: 'HD', lang: 'Spanish' },
      'Liga',
    )
    expect(stream.url).toBe('https://matchora.pro/embed/channel/abc123')
    expect(stream.quality).toBe('HD')
    expect(stream.lang).toBe('Esp')
  })

  it('_waitShared aborta al waiter sin cancelar la promesa compartida', async () => {
    let resolveShared
    const shared = new Promise(resolve => { resolveShared = resolve })
    const ctl1 = new AbortController()
    const ctl2 = new AbortController()
    const p1 = _waitShared(shared, ctl1.signal)
    const p2 = _waitShared(shared, ctl2.signal)
    ctl1.abort()
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    resolveShared('ok')
    await expect(p2).resolves.toBe('ok')
  })
})
