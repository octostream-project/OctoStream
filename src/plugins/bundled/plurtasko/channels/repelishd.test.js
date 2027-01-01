import { describe, expect, it } from 'vitest'
import { repelishd } from './repelishd.js'

describe('repelishd extractId', () => {
  it('extrae el id numérico TMDB de películas y series', () => {
    expect(repelishd.extractId('https://repelishd.cam/serie/1434-ver-padre-de-familia-online')).toBe(1434)
    expect(repelishd.extractId('https://repelishd.cam/film/680-ver-pulp-fiction-online')).toBe(680)
  })

  it('devuelve null para URLs sin id numérico', () => {
    expect(repelishd.extractId('https://repelishd.cam/buscar?q=family')).toBeNull()
    expect(repelishd.extractId('')).toBeNull()
  })
})
