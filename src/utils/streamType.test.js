import { describe, it, expect } from 'vitest'
import { inferStreamType } from './streamType.js'

describe('inferStreamType', () => {
  it('detecta HLS por extensión .m3u8/.m3u', () => {
    expect(inferStreamType('https://cdn.example.com/master.m3u8')).toBe('hls')
    expect(inferStreamType('https://cdn.example.com/v.m3u8?token=abc')).toBe('hls')
    expect(inferStreamType('https://cdn.example.com/hls/master.m3u?token=abc')).toBe('hls')
  })

  it('detecta mp4/ficheros progresivos', () => {
    expect(inferStreamType('https://cdn.example.com/video.mp4')).toBe('mp4')
    expect(inferStreamType('https://cdn.example.com/video.mp4?sig=x')).toBe('mp4')
  })

  it('detecta .mkv como fichero progresivo (regresión: un .mkv llegaba como hls → 3002)', () => {
    expect(inferStreamType('https://cdn.example.com/dl/abc/Ted.Lasso.4x08.1080p.mkv')).toBe('mp4')
    expect(inferStreamType('https://cdn.example.com/pelicula.mkv?x=1')).toBe('mp4')
    expect(inferStreamType('https://cdn.example.com/peli.avi')).toBe('mp4')
    expect(inferStreamType('https://cdn.example.com/peli.webm')).toBe('mp4')
  })

  it('detecta DASH y torrent', () => {
    expect(inferStreamType('https://cdn.example.com/manifest.mpd')).toBe('dash')
    expect(inferStreamType('magnet:?xt=urn:btih:abc')).toBe('torrent')
    expect(inferStreamType('https://t.example.com/file.torrent')).toBe('torrent')
  })

  it('respeta el fallback cuando la URL no informa', () => {
    expect(inferStreamType('https://server.com/video', 'hls')).toBe('hls')
    expect(inferStreamType('https://server.com/video', 'dash')).toBe('dash')
    expect(inferStreamType('', 'hls')).toBe('hls')
    expect(inferStreamType(null, 'mp4')).toBe('mp4')
  })

  it('does not infer media from query strings, fragments or HTML player paths', () => {
    for (const url of [
      'https://server.com/play?file=movie.mp4',
      'https://server.com/embed?next=master.m3u8',
      'https://server.com/embed#movie.mpd',
      'https://server.com/hls/player',
      'https://server.com/master.m3u8.html',
      'https://server.com/videoplayback.html',
      'https://googlevideo.com.evil.com/videoplayback',
    ]) expect(inferStreamType(url, 'embed')).toBe('embed')
    expect(inferStreamType('https://cdn.example.com/movie.mp4#t=12', 'embed')).toBe('mp4')
  })

  it('videoplayback (googlevideo) es progresivo', () => {
    expect(inferStreamType('https://rr1---sn.googlevideo.com/videoplayback?x=1')).toBe('mp4')
  })

  it('reconoce endpoints finales sin extensión de streamtape y JKAnime', () => {
    expect(inferStreamType('https://streamtape.com/get_video?id=abc&stream=1', 'embed')).toBe('mp4')
    expect(inferStreamType('https://jkanime.net/c1.php?u=abc', 'embed')).toBe('mp4')
    expect(inferStreamType('https://player.example/c1.php?u=abc', 'embed')).toBe('embed')
    expect(inferStreamType('https://streamtape.com/get_video?x=1', 'embed')).toBe('embed')
  })

  it('reconoce el endpoint MP4 sin extensión de OK.ru', () => {
    expect(inferStreamType('https://vd296.okcdn.ru/?expires=1&sig=abc', 'embed')).toBe('mp4')
    expect(inferStreamType('https://okcdn.ru.evil.example/?expires=1', 'embed')).toBe('embed')
  })
})
