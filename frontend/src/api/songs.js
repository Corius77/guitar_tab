import api from './axios'

export const getSongs = (params) =>
  api.get('/songs/', { params })

export const getSong = (id) =>
  api.get(`/songs/${id}/`)

export const uploadSong = (formData) =>
  api.post('/songs/', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })

export const updateSong = (id, formData) =>
  api.patch(`/songs/${id}/`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })

export const deleteSong = (id) =>
  api.delete(`/songs/${id}/`)

export const playSong = (id) =>
  api.post(`/songs/${id}/play/`)

export const addSongVideo = (data) =>
  api.post('/songs/videos/', data)

export const deleteSongVideo = (videoId) =>
  api.delete(`/songs/videos/${videoId}/`)

export const updateSongVideo = (videoId, data) =>
  api.patch(`/songs/videos/${videoId}/update/`, data)

export const getGenres = () =>
  api.get('/genres/')

export const syncBackingVideo = (videoId, wavBlob, bars) => {
  const fd = new FormData()
  fd.append('tab_audio', wavBlob, 'tab.wav')
  fd.append('bars', JSON.stringify(bars))
  return api.post(`/songs/videos/${videoId}/auto-sync/`, fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 600000,
  })
}

// dociąga audio filmu do odsłuchu (backing track), oddaje zaktualizowany SongVideo
export const ensureBackingAudio = (videoId) =>
  api.post(`/songs/videos/${videoId}/backing-audio/`, null, { timeout: 600000 })

// zapis tabu z edytora w playerze (.gp); stary plik backend odkłada do kopii
export const saveTabFile = (songId, blob) => {
  const fd = new FormData()
  fd.append('tab_file', blob, 'tab.gp')
  return api.post(`/songs/${songId}/tab-file/`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
}
