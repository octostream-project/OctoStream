import { describe, it, expect } from 'vitest'
import { md5Hex, hmacMd5Base64, base64ToBytes } from './hash.js'

describe('hash.js', () => {
  it('md5 vectores RFC 1321', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex('a')).toBe('0cc175b9c0f1b6a831c399e269772661')
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0')
    expect(md5Hex('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6')
  })

  it('md5 multi-bloque y UTF-8', () => {
    // >64 bytes fuerza segundo bloque; ñ/emoji cubren el encoder UTF-8
    expect(md5Hex('abcdefghijklmnopqrstuvwxyz'.repeat(10))).toBe('4e6405697346169610a3a39991c48321')
    expect(md5Hex('pañol ¿qué? 🎬')).toBe('86ef1a2852b1c18ca0042b9f1d5cfd99')
  })

  it('hmac-md5 RFC 2202 test case 1', () => {
    // key = 0x0b * 16, data = "Hi There" → 9294727a3638bb1c13f48ef8158bfc9d
    const key = new Array(16).fill(0x0b)
    const b64 = hmacMd5Base64('Hi There', key)
    expect(b64).toBe('kpRyejY4uxwT9I74FYv8nQ==')
  })

  it('hmac-md5 clave string', () => {
    // verificado contra node:crypto
    expect(hmacMd5Base64('que en pañol', 'clave-secreta')).toBe('GlR0QRFmC6nx+lJ+fjPBNg==')
  })

  it('hmac-md5 clave >64 bytes (se hashea)', () => {
    expect(hmacMd5Base64('msg', 'x'.repeat(100))).toBe('CO1FyM3vOcfrpvRH3lOZ2g==')
  })

  it('base64ToBytes', () => {
    expect(Array.from(base64ToBytes('SGVsbG8='))).toEqual([72, 101, 108, 108, 111])
  })
})
