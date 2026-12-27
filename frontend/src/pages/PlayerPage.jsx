import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { useParams, Link, useLocation, useNavigate } from 'react-router-dom'
import { getSong, deleteSong, playSong, addSongVideo, deleteSongVideo, updateSongVideo, ensureBackingAudio } from '../api/songs'
import { getSongStats } from '../api/practice'
import AlphaTabPlayer from '../components/AlphaTabPlayer'
import HeatmapModal from '../components/HeatmapModal'
import { autoSyncBacking } from '../utils/autoSyncBacking'
import { useAuth } from '../context/AuthContext'
import { useLibrary } from '../context/LibraryContext'
import { useFeedback } from '../components/ui/Feedback'
import { parsePlayerParams } from '../utils/playerLink'
import { IconVideo, IconPlus, IconEdit, IconClose, IconChevronLeft, IconTrash } from '../components/icons'
import SongMenu from '../components/SongMenu'
import './PlayerPage.css'
import '../components/HeatmapModal.css'

const DIFF_LABELS = ['', 'Dla początkujących', 'Łatwy', 'Średni', 'Trudny', 'Ekspert']

export default function PlayerPage() {
  const { id } = useParams()
  const { user } = useAuth()
  const { touchSong, removeSong } = useLibrary()
  const navigate = useNavigate()
  const location = useLocation()
  const { confirm, form, toast } = useFeedback()
  // Wejście „prosto do grania” (?from&to&bpm&duet&ch); key = każde kliknięcie linku działa od nowa
  const preset = useMemo(() => {
    const p = parsePlayerParams(location.search)
    return p && { ...p, key: location.key, songId: Number(id) }
  }, [location.search, location.key, id])
  const [headSlot, setHeadSlot] = useState(null)   // tu player wkłada „100% · nowe od t. X”
  const [song, setSong] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [stats, setStats] = useState(null)
  const [heatmapOpen, setHeatmapOpen] = useState(false)
  const [showYoutube, setShowYoutube] = useState(false)
  const [activeVideoIndex, setActiveVideoIndex] = useState(0)
  const ytPlayerRef = useRef(null)
  const ytHostRef = useRef(null)
  const lastYtTimesRef = useRef({}) // { videoId: czas }
  // Odliczanie 1·2·3·4 przed filmem — funkcje dostarcza AlphaTabPlayer
  const countInApiRef = useRef(null)
  const ytCountInCancelRef = useRef(null)
  const [ytCountInOn, setYtCountInOn] = useState(false)
  const [ytCountingIn, setYtCountingIn] = useState(false)

  // Backing track z YT zamiast syntezatora (klucz guitarTab.backingYt, skrót Y)
  const [backingOn, setBackingOn] = useState(() => localStorage.getItem('guitarTab.backingYt') === 'true')
  const [syncState, setSyncState] = useState(null) // { videoId, stage, progress, error }
  const [backingAudioErr, setBackingAudioErr] = useState(null)
  // URL tabu dla playera — z wersją (updated_at), żeby po edycji przeglądarka nie dała
  // starego pliku z cache. Ustawiany przy wczytaniu utworu, NIE po zapisie z edytora
  // (model w playerze już jest zmieniony, przeładowanie tylko zgubiłoby pozycję).
  const [tabUrl, setTabUrl] = useState(null)
  useEffect(() => { localStorage.setItem('guitarTab.backingYt', String(backingOn)) }, [backingOn])

  const getYouTubeId = (url) => {
    if (!url) return null
    const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/
    const match = url.match(regExp)
    return (match && match[2].length === 11) ? match[2] : match && match[2].length > 11 ? match[2].substring(0, 11) : null
  }

  const handleAddYoutube = async () => {
    const data = await form({
      title: 'Dodaj film z YouTube', ok: 'Dodaj',
      fields: [
        { name: 'url', label: 'Adres filmu', type: 'url', placeholder: 'https://www.youtube.com/watch?v=…', required: true },
        { name: 'title', label: 'Nazwa (opcjonalnie)', placeholder: 'np. wersja z koncertu' },
      ],
    })
    if (!data) return
    if (!getYouTubeId(data.url)) { toast('To nie wygląda na link do filmu z YouTube.', 'error'); return }
    try {
      const { data: video } = await addSongVideo({ song: id, url: data.url, title: data.title })
      setSong(prev => ({ ...prev, videos: [...prev.videos, video] }))
      toast('Dodano film')
    } catch {
      toast('Nie udało się dodać filmu.', 'error')
    }
  }

  const handleDeleteVideo = async (video, e) => {
    e.stopPropagation()
    if (!await confirm({
      title: 'Usunąć film?', ok: 'Usuń', danger: true,
      text: video.sync_points?.length ? 'Zniknie też jego synchronizacja z tabem (backing YT).' : undefined,
    })) return
    try {
      await deleteSongVideo(video.id)
      const removedIndex = song.videos.findIndex(v => v.id === video.id)
      const newVideos = song.videos.filter(v => v.id !== video.id)
      setSong(prev => ({ ...prev, videos: newVideos }))
      // usuniecie karty przed aktywna przesuwa indeksy - trzymaj sie tego samego wideo
      setActiveVideoIndex(idx => {
        const next = removedIndex < idx ? idx - 1 : idx
        return Math.min(Math.max(0, next), Math.max(0, newVideos.length - 1))
      })
    } catch {
      toast('Nie udało się usunąć filmu.', 'error')
    }
  }

  const handleRenameVideo = async (video, e) => {
    e.stopPropagation()
    const data = await form({
      title: 'Nazwa filmu', ok: 'Zapisz', fields: [{ name: 'title', label: 'Nazwa', value: video.title || '' }],
    })
    if (!data) return
    try {
      const { data: updated } = await updateSongVideo(video.id, { title: data.title })
      patchVideo(updated)
    } catch {
      toast('Nie udało się zmienić nazwy.', 'error')
    }
  }

  const videos = song?.videos
  // film do backing tracka: zaznaczony i zsynchronizowany (aktywna karta ma pierwszeństwo)
  const isBackingReady = (v) => v?.is_backing && v.sync_points?.length > 0
  const backingVideo = isBackingReady(videos?.[activeVideoIndex]) ? videos[activeVideoIndex] : videos?.find(isBackingReady)
  const backingYtId = getYouTubeId(backingVideo?.url)
  const backingAudioUrl = backingVideo?.backing_audio_url || null
  const backingActive = backingOn && !!backingYtId && !!backingAudioUrl
  const backingSyncPoints = backingVideo?.sync_points
  const backingProp = useMemo(
    () => (backingActive ? { audioUrl: backingAudioUrl, syncPoints: backingSyncPoints } : null),
    [backingActive, backingAudioUrl, backingSyncPoints],
  )

  const patchVideo = (data) => setSong(prev => ({ ...prev, videos: prev.videos.map(v => v.id === data.id ? data : v) }))

  // Sync zrobiony starszą wersją (sam WAV do analizy) → dociągnij audio do odsłuchu
  const backingVideoIdNum = backingVideo?.id
  useEffect(() => {
    if (!backingOn || !backingVideoIdNum || backingAudioUrl) return
    let cancelled = false
    setBackingAudioErr(null)
    ensureBackingAudio(backingVideoIdNum)
      .then(({ data }) => { if (!cancelled) patchVideo(data) })
      .catch((e) => { if (!cancelled) setBackingAudioErr(e?.response?.data?.detail || 'Nie udało się pobrać audio filmu.') })
    return () => { cancelled = true }
  }, [backingOn, backingVideoIdNum, backingAudioUrl])

  const handleToggleBackingFlag = async (video) => {
    try {
      const { data } = await updateSongVideo(video.id, { is_backing: !video.is_backing })
      patchVideo(data)
    } catch {
      toast('Nie udało się zmienić ustawienia.', 'error')
    }
  }

  const handleAutoSync = async (video) => {
    setSyncState({ videoId: video.id, stage: 'Start…', progress: 0 })
    try {
      const data = await autoSyncBacking({
        fileUrl: song.tab_file_url,
        videoId: video.id,
        onStage: (stage) => setSyncState(st => ({ ...st, stage })),
        onProgress: (progress) => setSyncState(st => st && ({ ...st, progress })),
      })
      patchVideo(data)
      setSyncState(null)
    } catch (e) {
      const msg = e?.response?.data?.detail || e?.message || 'Synchronizacja nie powiodła się.'
      setSyncState({ videoId: video.id, error: msg })
    }
  }
  const activeVideo = videos?.[activeVideoIndex]
  const activeVideoId = getYouTubeId(activeVideo?.url)

  const saveYtTime = () => {
    const p = ytPlayerRef.current
    if (!p || !p.getCurrentTime || !activeVideoId) return
    try {
      lastYtTimesRef.current[activeVideoId] = p.getCurrentTime()
    } catch { /* ramka juz zamknieta */ }
  }

  // YouTube API initialization
  useEffect(() => {
    if (!showYoutube || !activeVideoId) return
    let cancelled = false
    // Ostatni stan poza buforowaniem — seek/zacięcie w trakcie grania
    // (PLAYING → BUFFERING → PLAYING) nie może odpalać odliczania
    let lastState = -1
    // Nasze własne playVideo() po odliczaniu — przepuszczamy bez przechwytu
    let passNext = false

    const cancelCountIn = () => {
      ytCountInCancelRef.current?.()
      ytCountInCancelRef.current = null
      setYtCountingIn(false)
    }

    // YT nie da się zatrzymać przed startem, więc łapiemy pierwsze PLAYING:
    // pauza, takt klików, powrót do miejsca startu i play
    const onStateChange = (event) => {
      const S = window.YT.PlayerState
      const p = event.target
      const prev = lastState
      if (event.data !== S.BUFFERING) lastState = event.data
      if (event.data !== S.PLAYING || prev === S.PLAYING) return
      if (passNext) { passNext = false; return }
      // Play wciśnięty w trakcie odliczania — nie czekaj, niech gra
      if (ytCountInCancelRef.current) { cancelCountIn(); return }
      const api = countInApiRef.current
      if (!api?.isOn()) return
      let t = 0
      try {
        t = p.getCurrentTime()
        p.pauseVideo()
      } catch { return }
      setYtCountingIn(true)
      ytCountInCancelRef.current = api.run(p.getPlaybackRate?.() || 1, () => {
        ytCountInCancelRef.current = null
        setYtCountingIn(false)
        if (cancelled) return
        passNext = true
        try {
          p.seekTo(t, true)
          p.playVideo()
        } catch { passNext = false }
      })
    }

    const createPlayer = () => {
      const host = ytHostRef.current
      if (cancelled || !host) return
      // YT podmienia podany element na <iframe>, wiec przy kazdej zmianie karty
      // dajemy mu swiezy kontener. Bez tego drugi Player tylko podpina sie do
      // starej ramki (ten sam id) i wideo sie nie przelacza.
      host.innerHTML = ''
      const mount = document.createElement('div')
      host.appendChild(mount)
      ytPlayerRef.current = new window.YT.Player(mount, {
        videoId: activeVideoId,
        playerVars: {
          'autoplay': 1,
          'start': Math.floor(lastYtTimesRef.current[activeVideoId] || 0),
        },
        events: {
          'onReady': (event) => {
            if (cancelled) { try { event.target.destroy() } catch { /* ignore */ } }
          },
          'onStateChange': onStateChange,
        }
      })
    }

    if (window.YT && window.YT.Player) {
      createPlayer()
    } else {
      if (!window.YT) {
        const tag = document.createElement('script')
        tag.src = "https://www.youtube.com/iframe_api"
        const firstScriptTag = document.getElementsByTagName('script')[0]
        firstScriptTag.parentNode.insertBefore(tag, firstScriptTag)
      }
      const prevReady = window.onYouTubeIframeAPIReady
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === 'function') prevReady()
        createPlayer()
      }
    }

    return () => {
      cancelled = true
      cancelCountIn()
      saveYtTime()
      try { ytPlayerRef.current?.destroy?.() } catch { /* ignore */ }
      ytPlayerRef.current = null
      if (ytHostRef.current) ytHostRef.current.innerHTML = ''
    }
  }, [showYoutube, activeVideoId]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleCloseYoutube = useCallback(() => {
    saveYtTime()
    setShowYoutube(false)
  }, [activeVideoId]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSwitchVideo = (index) => {
    if (index === activeVideoIndex) return
    saveYtTime()
    setActiveVideoIndex(index)
  }

  const fetchStats = useCallback(() => {
    if (!user) return
    getSongStats(id).then(({ data }) => setStats(data)).catch(() => {})
  }, [id, user])

  useEffect(() => {
    let cancelled = false
    // Pierwsze wejście (brak utworu) → pełny spinner. Kolejne przejścia →
    // zostaw poprzedni utwór widoczny aż nowy się załaduje, żeby layout się
    // nie zwijał (płynny crossfade jak przy przełączaniu czatów). Przy zmianie
    // `id` render ma jeszcze stary `song`, więc spinner pokaże się tylko za
    // pierwszym razem.
    if (!song) setLoading(true)
    setError('')
    getSong(id)
      .then(({ data }) => {
        if (cancelled) return
        setSong(data)
        setTabUrl(data.tab_file_url ? `${data.tab_file_url}?v=${encodeURIComponent(data.updated_at || '')}` : null)
        playSong(id).then(() => touchSong(Number(id))).catch(() => {})
      })
      .catch(() => { if (!cancelled) setError('Nie znaleziono tego utworu.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fetchStats() }, [fetchStats])

  useEffect(() => {
    const handleKeyDown = (e) => {
      // Ctrl+V / Cmd+V to wklejanie, nie skrót do wideo
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      if (document.querySelector('.modal')) return
      // Don't trigger if user is typing in an input
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return

      if (e.key.toLowerCase() === 'y' && backingYtId) {
        setBackingOn(on => !on)
        return
      }
      if (e.key.toLowerCase() === 'v') {
        if (song?.videos?.length > 0) {
          if (showYoutube) {
            handleCloseYoutube()
          } else {
            setShowYoutube(true)
          }
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showYoutube, song?.videos, handleCloseYoutube, backingYtId])

  const handleDelete = async () => {
    if (!await confirm({
      title: `Usunąć „${song.title}”?`, ok: 'Usuń utwór', danger: true,
      text: 'Znikną też statystyki ćwiczeń, zapisane pętle, notatki, filmy i nagrania audio tego utworu. Nagrania wideo w dzienniku zostaną. Tego nie da się cofnąć.',
    })) return
    setDeleting(true)
    try {
      await deleteSong(id)
      removeSong(song.id)
      toast('Utwór usunięty')
      navigate('/')
    } catch {
      toast('Nie udało się usunąć utworu.', 'error')
      setDeleting(false)
    }
  }

  if (loading && !song) return (
    <div className="player-loading">
      <div className="spinner" />
    </div>
  )

  if (error) return (
    <div className="player-error">
      <p>{error}</p>
      <Link to="/" className="btn btn-ghost"><IconChevronLeft /> Wróć</Link>
    </div>
  )

  const isOwner = user && (user.username === song.uploaded_by || user.is_staff)

  return (
    <div className="player-page">
      <div className="player-head" key={song.id}>
      <div className="player-meta">
        <div className="player-title-area">
          <h1>{song.title}</h1>
          <p className="player-sub">
            <span className="player-artist">{song.artist}</span>
            {['',
              song.album, song.year, song.genre?.name, song.difficulty && DIFF_LABELS[song.difficulty],
              `${song.play_count.toLocaleString('pl-PL')} odtworzeń`,
              song.uploaded_by && song.uploaded_by !== user?.username && `od: ${song.uploaded_by}`,
            ].filter((x, i) => i === 0 || x).join(' · ')}
          </p>
        </div>
        <div className="song-actions">
          <span ref={setHeadSlot} className="song-head-slot" />
          {song.videos?.length > 0 ? (
            <button className={`song-btn ${showYoutube ? 'on' : ''}`}
              onClick={() => showYoutube ? handleCloseYoutube() : setShowYoutube(true)}
              title="Otwórz film z YouTube (V)">
              <IconVideo /> {song.videos.length > 1 ? `Filmy (${song.videos.length})` : 'Film'}
            </button>
          ) : isOwner && (
            <button className="song-btn" onClick={handleAddYoutube} title="Dodaj film z YouTube">
              <IconPlus /> Dodaj film
            </button>
          )}
          {isOwner && (
            <SongMenu items={[
              song.videos?.length > 0 && { label: 'Dodaj kolejny film', Icon: IconPlus, onClick: handleAddYoutube },
              { label: 'Usuń utwór', Icon: IconTrash, onClick: handleDelete, danger: true, disabled: deleting },
            ]} />
          )}
        </div>
      </div>

      {song.description && (
        <p className="player-description">{song.description}</p>
      )}
      </div>

      {showYoutube && song.videos?.length > 0 && (
        <div className="player-yt-modal-backdrop" onClick={handleCloseYoutube}>
          <div className="player-youtube-modal" onClick={e => e.stopPropagation()}>
            <div className="player-youtube-header">
              <div className="player-youtube-tabs">
                {song.videos.map((v, i) => (
                  <div key={v.id} className={`yt-tab-wrapper ${activeVideoIndex === i ? 'active' : ''}`}>
                    <button 
                      className="yt-tab-btn"
                      onClick={() => handleSwitchVideo(i)}
                    >
                      {v.title || `Wideo ${i + 1}`}
                    </button>
                    {isOwner && (
                      <div className="yt-tab-actions">
                        <button className="yt-tab-action yt-tab-rename" onClick={(e) => handleRenameVideo(v, e)} title="Zmień nazwę"><IconEdit /></button>
                        <button className="yt-tab-action yt-tab-delete" onClick={(e) => handleDeleteVideo(v, e)} title="Usuń wideo"><IconClose /></button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <button
                className={`yt-countin ${ytCountInOn ? 'yt-countin--on' : ''} ${ytCountingIn ? 'yt-countin--counting' : ''}`}
                onClick={() => countInApiRef.current?.toggle()}
                title={ytCountInOn
                  ? 'Odliczanie włączone — jeden takt metronomu przed każdym startem filmu (C)'
                  : 'Włącz odliczanie (jeden takt metronomu) przed startem filmu (C)'}
              >1·2·3·4</button>
              <button className="player-youtube-close" onClick={handleCloseYoutube}><IconClose /></button>
            </div>
            {activeVideo && isOwner && (
              <div className="yt-backing-bar">
                <label title="Użyj audio tego filmu jako podkładu pod tab zamiast syntezatora">
                  <input type="checkbox" checked={!!activeVideo.is_backing} onChange={() => handleToggleBackingFlag(activeVideo)} /> Backing track
                </label>
                {activeVideo.is_backing && (
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={syncState && !syncState.error}
                    onClick={() => handleAutoSync(activeVideo)}
                    title="Pobiera audio filmu i automatycznie dopasowuje do niego takty tabu"
                  >
                    {activeVideo.sync_points?.length ? 'Synchronizuj ponownie' : 'Synchronizuj'}
                  </button>
                )}
                {syncState?.videoId === activeVideo.id && !syncState.error && (
                  <span>{syncState.stage} {syncState.progress ? `${Math.round(syncState.progress * 100)}%` : ''}</span>
                )}
                {syncState?.videoId === activeVideo.id && syncState.error && (
                  <span className="yt-backing-err">{syncState.error}</span>
                )}
                {activeVideo.sync_points?.length > 0 && activeVideo.sync_confidence != null && !syncState && (
                  <span>zsynchronizowano, pewność {Math.round(activeVideo.sync_confidence * 100)}%</span>
                )}
              </div>
            )}
            <div className="player-youtube-body">
              <div className="player-youtube-mount" ref={ytHostRef}></div>
            </div>
          </div>
        </div>
      )}

      <AlphaTabPlayer
        fileUrl={tabUrl}
        songId={song.id}
        canEdit={!!isOwner}
        onTabSaved={(data) => setSong(prev => ({ ...prev, tab_file: data.tab_file, tab_file_url: data.tab_file_url, updated_at: data.updated_at }))}
        songTitle={song.title}
        stats={stats}
        onStatsChange={fetchStats}
        countInApiRef={countInApiRef}
        onCountInChange={setYtCountInOn}
        preset={preset}
        onChallenge={({ from, to, bpm }) => navigate(
          `/coop?tab=challenges&song=${song.id}&from=${from}&to=${to}&bpm=${bpm}`)}
        moreItems={[
          song.videos?.length > 0
            ? { label: 'Film z YouTube', keys: 'V', badge: song.videos.length, onClick: () => setShowYoutube(true) }
            : isOwner && { label: 'Dodaj film z YouTube', onClick: handleAddYoutube },
          user && stats?.total_sessions > 0 && { label: 'Statystyki ćwiczeń', onClick: () => setHeatmapOpen(true) },
        ].filter(Boolean)}
        headSlot={headSlot}
        backing={backingProp}
        backingYt={backingYtId ? {
          on: backingOn,
          loading: backingOn && !backingAudioUrl && !backingAudioErr,
          error: backingAudioErr,
          toggle: () => setBackingOn(on => !on),
        } : null}
      />

      {heatmapOpen && stats && (
        <HeatmapModal stats={stats} onClose={() => setHeatmapOpen(false)} />
      )}
    </div>
  )
}
