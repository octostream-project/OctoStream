import { describe, it, expect, beforeEach } from 'vitest'
import { useStore } from './useStore.js'

describe('yt playlists persistencia', () => {
  beforeEach(() => {
    localStorage.clear()
    useStore.setState({ youtubePlaylists: [], _ytHistoryHydrated: false })
  })
  it('crear + a?adir + rehidratar conserva items', () => {
    const pl = useStore.getState().createYoutubePlaylist('Mi playlist')
    expect(pl).toBeTruthy()
    const item = { url: 'https://youtu.be/abc123', name: 'V', thumbnailUrl: 't', duration: 10, uploader: 'u' }
    useStore.getState().addToYoutubePlaylist(pl.id, item)
    // estado en memoria
    expect(useStore.getState().youtubePlaylists[0].items.length).toBe(1)
    // disco
    const raw = localStorage.getItem('octostream_youtube_playlists')
    expect(JSON.parse(raw)[0].items[0].url).toBe(item.url)
    // simular reinicio: estado limpio + hidratar
    useStore.setState({ youtubePlaylists: [], _ytHistoryHydrated: false })
    useStore.getState().ensureYoutubeHistory()
    expect(useStore.getState().youtubePlaylists[0].items.length).toBe(1)
  })
  it('add a playlist existente (destino por defecto)', () => {
    const st = useStore.getState()
    const pl = st.createYoutubePlaylist('Music')
    st.addToYoutubePlaylist(pl.id, { url: 'u1', name: 'a' })
    expect(useStore.getState().youtubePlaylists[0].items.length).toBe(1)
  })
})


