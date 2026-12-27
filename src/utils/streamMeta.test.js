import { describe, it, expect } from 'vitest'
import { langFromChannelLabel, parseStreamLang } from './streamMeta.js'

describe('langFromChannelLabel', () => {
  it('detects language words in channel names', () => {
    expect(langFromChannelLabel('Tod Arabic')).toBe('Ara')
    expect(langFromChannelLabel('beIN Sports English')).toBe('Eng')
    expect(langFromChannelLabel('Movistar Spanish')).toBe('Esp')
    expect(langFromChannelLabel('Canal+ French')).toBe('Fra')
    expect(langFromChannelLabel('Sky Sport Deutsch')).toBe('Ale')
  })

  it('detects flag emojis', () => {
    expect(langFromChannelLabel('Sky Sports 🇬🇧')).toBe('Eng')
    expect(langFromChannelLabel('Movistar 🇪🇸')).toBe('Esp')
    expect(langFromChannelLabel('beIN 🇫🇷')).toBe('Fra')
  })

  it('returns Dual for two different flags', () => {
    expect(langFromChannelLabel('Multi 🇪🇸 / 🇬🇧')).toBe('Dual')
  })

  it('detects trailing country codes', () => {
    expect(langFromChannelLabel('Sky Sports (IT)')).toBe('Ita')
    expect(langFromChannelLabel('DAZN - ES')).toBe('Esp')
    expect(langFromChannelLabel('beIN Sports US')).toBe('Eng')
  })

  it('returns empty when no language is declared', () => {
    expect(langFromChannelLabel('Sky Sports Main Event')).toBe('')
    expect(langFromChannelLabel('HD')).toBe('')
    expect(langFromChannelLabel('Stream 1')).toBe('')
    expect(langFromChannelLabel('')).toBe('')
    expect(langFromChannelLabel(null)).toBe('')
  })
})

describe('parseStreamLang', () => {
  it('reconoce las variantes de VyseTV', () => {
    expect(parseStreamLang({ name: 'Release [SPA] 1080p' })).toBe('ESP')
    expect(parseStreamLang({ name: 'Movie castilian bluray' })).toBe('ESP')
    expect(parseStreamLang({ name: 'Title ES-ES x264' })).toBe('ESP')
    expect(parseStreamLang({ name: 'Title latin american 720p' })).toBe('LAT')
    expect(parseStreamLang({ name: 'Movie mexican audio' })).toBe('LAT')
    expect(parseStreamLang({ name: 'Show ES-419 webrip' })).toBe('LAT')
    expect(parseStreamLang({ name: 'Show ES-LA hd' })).toBe('LAT')
  })

  it('latino gana cuando el nombre mezcla ambos', () => {
    expect(parseStreamLang({ name: 'Pelicula Spanish Latino 1080p' })).toBe('LAT')
  })

  it('sigue reconociendo los formatos anteriores', () => {
    expect(parseStreamLang({ name: 'vidhide (LAT)' })).toBe('LAT')
    expect(parseStreamLang({ name: 'HDFull Esp hd1080' })).toBe('ESP')
    expect(parseStreamLang({ name: 'vose subtitulado' })).toBe('SUB')
    expect(parseStreamLang({ name: 'dual audio eng' })).toBe('DUAL')
  })
})
