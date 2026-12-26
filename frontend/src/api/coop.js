import axios from './axios'

export const getCoopStatus   = ()        => axios.get('/coop/status/')
export const runCoopSync     = ()        => axios.post('/coop/sync/')
export const getCoopOverview = ()        => axios.get('/coop/overview/')
export const getCoopSongHeat = (songId)  => axios.get(`/coop/songs/${songId}/heat/`)
export const importPeerSong  = (id)      => axios.post(`/coop/peer-songs/${id}/import/`)
