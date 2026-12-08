import axios from './axios'

export const startSession    = (songId)          => axios.post('/practice/sessions/', { song: songId })
export const endSession      = (id, data)         => axios.patch(`/practice/sessions/${id}/`, data)
export const getSongStats    = (songId)           => axios.get(`/practice/songs/${songId}/stats/`)
export const getDashboard    = ()                 => axios.get('/practice/dashboard/')

export const getSavedLoops   = (songId)           => axios.get(`/practice/songs/${songId}/saved-loops/`)
export const createSavedLoop = (songId, data)     => axios.post(`/practice/songs/${songId}/saved-loops/`, data)
export const deleteSavedLoop = (id)               => axios.delete(`/practice/saved-loops/${id}/`)

export const getBarNotes     = (songId)           => axios.get(`/practice/songs/${songId}/bar-notes/`)
// Pusty tekst = usunięcie notatki
export const saveBarNote     = (songId, bar, text) => axios.put(`/practice/songs/${songId}/bar-notes/${bar}/`, { text })

export const getRecordings   = (songId)           => axios.get(`/practice/songs/${songId}/recordings/`)
export const uploadRecording = (songId, formData) => axios.post(
  `/practice/songs/${songId}/recordings/`, formData,
  { headers: { 'Content-Type': 'multipart/form-data' } }
)
export const deleteRecording = (id)               => axios.delete(`/practice/recordings/${id}/`)

// ── Dziennik + take'i z pluginu VST3 ─────────────────────────────────────────
export const getJournal       = (params)          => axios.get('/practice/journal/', { params })
export const getJournalDay    = (day)             => axios.get(`/practice/journal/${day}/`)
export const saveJournalDay   = (day, data)       => axios.put(`/practice/journal/${day}/`, data)
export const addJournalItem   = (day, data)       => axios.post(`/practice/journal/${day}/items/`, data)
export const updateJournalItem = (id, data)       => axios.patch(`/practice/journal-items/${id}/`, data)
export const deleteJournalItem = (id)             => axios.delete(`/practice/journal-items/${id}/`)

export const getExercises     = ()                => axios.get('/practice/exercises/')
export const getExerciseProgress = (id)           => axios.get(`/practice/exercises/${id}/progress/`)

export const getTake          = (id)              => axios.get(`/practice/takes/${id}/`)
// Szukanie nagrań ze wszystkich dni: słowa w tytule take'a, tytule/wykonawcy utworu
export const searchTakes      = (q)               => axios.get('/practice/takes/', { params: { q } })
export const updateTake       = (id, data)        => axios.patch(`/practice/takes/${id}/`, data)
export const deleteTake       = (id)              => axios.delete(`/practice/takes/${id}/`)
export const processTake      = (id)              => axios.post(`/practice/takes/${id}/process/`)
// Eksport MP4: obraz + ścieżka wtyczki + dźwięk tabu (FormData: track, plugin_gain, tab_gain, tab_audio)
export const renderTake       = (id, formData)    => axios.post(`/practice/takes/${id}/render/`, formData,
  { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 0 })
// MP4 z obrazem take'a i inną ścieżką wtyczki (DI, Amp…) — sklejane na żądanie
export const getTrackVideo    = (id, trackId)     => axios.post(`/practice/takes/${id}/tracks/${trackId}/video/`, null, { timeout: 0 })
// AUTO-REC z playera: start/stop konkretnego take'a (z utworem)
export const startTake        = (data = {})       => axios.post('/practice/takes/', data)
export const stopTake         = (id)              => axios.post(`/practice/takes/${id}/stop/`)
// Kamera w przeglądarce: stan nagrania (to też heartbeat "kamera gotowa"), REC/STOP, wysyłka obrazu
export const getCaptureState  = (client)          => axios.get('/practice/capture/state/', { params: { client } })
export const toggleCapture    = (data = {})       => axios.post('/practice/capture/toggle/', data)
// Kalibracja A/V z błysków ekranu (video, video_started_at, flashes) → domyślne przesunięcie
export const calibrateCapture = (formData)        => axios.post('/practice/capture/calibrate/', formData,
  { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 0 })
export const uploadTakeVideo  = (id, formData, onProgress) => axios.post(
  `/practice/takes/${id}/video/`, formData,
  {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
    onUploadProgress: (e) => onProgress?.(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
  }
)
export const saveCaptureSettings = (data)         => axios.put('/practice/capture/settings/', data)
