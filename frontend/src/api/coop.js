import axios from './axios'

export const getCoopStatus   = ()        => axios.get('/coop/status/')
export const runCoopSync     = ()        => axios.post('/coop/sync/')
export const getCoopNews     = ()        => axios.get('/coop/news/')
// ids = lista albo null (wszystkie)
export const markCoopNewsSeen = (ids)    => axios.post('/coop/news/seen/', ids ? { ids } : {})
export const getCoopOverview = ()        => axios.get('/coop/overview/')
export const getCoopSongHeat = (songId)  => axios.get(`/coop/songs/${songId}/heat/`)
export const importPeerSong  = (id)      => axios.post(`/coop/peer-songs/${id}/import/`)

// Etap 2: take'i, komentarze, wyzwania
export const getSharedTakes  = ()            => axios.get('/coop/shared-takes/')
export const shareTake       = (takeId)      => axios.post(`/coop/takes/${takeId}/share/`)
export const unshareTake     = (takeId)      => axios.delete(`/coop/takes/${takeId}/share/`)
export const getCoopFeed     = ()            => axios.get('/coop/feed/')
export const addComment      = (data)        => axios.post('/coop/comments/', data)
export const deleteComment   = (uid)         => axios.delete(`/coop/comments/${uid}/`)
export const getChallenges   = ()            => axios.get('/coop/challenges/')
export const createChallenge = (data)        => axios.post('/coop/challenges/', data)
export const setChallengeClosed = (uid, closed) => axios.patch(`/coop/challenges/${uid}/`, { closed })

// Etap 3: duet
export const getCoopSongPeerTakes = (songId) => axios.get(`/coop/songs/${songId}/peer-takes/`)
export const renderDuet           = (data)   => axios.post('/coop/duet/', data)
