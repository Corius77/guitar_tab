import { useEffect, useMemo, useRef, useState } from 'react'
import { tabStateAt, isContinuous } from '../utils/takeTimeline'
import TabView from '../tabengine/TabView'
import { useOwnEngine } from '../tabengine/useOwnEngine'
import { playOrder } from '../utils/barTimeline'
import './TakeTabSync.css'

// Tab pod nagraniem w dzienniku: renderuje nagrany fragment, kursor idzie za wideo
// (przebieg take.tab_timeline zapisany przez AlphaTabPlayer). Opcjonalnie syntezator
// alphaTab gra tab po cichu pod nagraniem, w tempie z nagrania.

const SYNTH_VOL_KEY = 'guitarTab.takeSynthVolume'
const SYNTH_ON_KEY = 'guitarTab.takeSynthOn'
const CURSOR_FPS_MS = 66
const SYNC_CHECK_MS = 250
const MAX_DRIFT_MS = 80
const QUARTER_TICKS = 960

const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* prywatne okno */ } },
}

function loadVol() {
  const v = parseFloat(store.get(SYNTH_VOL_KEY))
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.35
}

export default function TakeTabSync({ take, video }) {
  const containerRef = useRef(null)
  const apiRef = useRef(null)
  const readyRef = useRef(false)
  const tempoRef = useRef(120)
  // Własny silnik (ten sam przełącznik co w playerze): alphaTab wtedy tylko wczytuje plik i gra
  const ownEngine = useOwnEngine()
  const engineRef = useRef(null)
  const [score, setScore] = useState(null)
  const tracks = useMemo(() => {
    if (!score) return null
    return score.tracks[take.track_index] ? [score.tracks[take.track_index]] : score.tracks
  }, [score, take.track_index])
  const own = ownEngine && !!score
  const orderRef = useRef({ cache: null, score: null, list: [] })
  const getOrder = () => {
    const cache = apiRef.current?.tickCache ?? null
    if (orderRef.current.cache !== cache || orderRef.current.score !== score) {
      const plain = score.masterBars.map(mb => ({ start: mb.start, end: mb.start + mb.calculateDuration() }))
      orderRef.current = { cache, score, list: playOrder(cache, score, plain) }
    }
    return orderRef.current.list
  }
  const tickNow = () => {
    const s = video && points?.length && t0 != null ? tabStateAt(points, t0 + video.currentTime * 1000) : null
    return s?.tick ?? points?.[0]?.[1] ?? 0
  }
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [synthOn, setSynthOn] = useState(() => store.get(SYNTH_ON_KEY) === 'true')
  const [synthVol, setSynthVol] = useState(loadVol)
  const synthOnRef = useRef(synthOn)
  synthOnRef.current = synthOn

  const points = take.tab_timeline
  const t0 = take.media_started_at

  // ── alphaTab: tylko nagrany fragment ────────────────────────────────────
  useEffect(() => {
    let destroyed = false
    ;(async () => {
      try {
        const { AlphaTabApi } = await import('@coderline/alphatab')
        if (destroyed || !containerRef.current) return
        const display = { layoutMode: 0, staveProfile: 1 }
        if (take.measure_start != null) {
          display.startBar = take.measure_start
          display.barCount = Math.max(1, (take.measure_end ?? take.measure_start) - take.measure_start + 1)
        }
        const at = new AlphaTabApi(containerRef.current, {
          core: { useWorkers: true },
          player: {
            enablePlayer: true,
            enableCursor: true,
            enableUserInteraction: false,
            soundFont: 'https://cdn.jsdelivr.net/npm/@coderline/alphatab@latest/dist/soundfont/sonivox.sf2',
            scrollMode: 0,   // bez przewijania strony dziennika
          },
          display,
        })
        apiRef.current = at
        at.metronomeVolume = 0
        at.masterVolume = synthVol
        at.scoreLoaded.on((score) => {
          if (destroyed) return
          tempoRef.current = score.tempo || 120
          setScore(score)
          const idx = take.track_index
          if (idx != null && score.tracks[idx]) at.renderTracks([score.tracks[idx]])
        })
        at.renderFinished.on(() => { if (!destroyed) setLoading(false) })
        at.playerReady.on(() => { if (!destroyed) readyRef.current = true })
        at.load(take.song_file_url)
      } catch (e) {
        if (!destroyed) { setError(`Tab: ${e.message}`); setLoading(false) }
      }
    })()
    return () => {
      destroyed = true
      readyRef.current = false
      try { apiRef.current?.destroy() } catch { /* już zniszczony */ }
      apiRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take.id, take.song_file_url])

  useEffect(() => {
    if (apiRef.current) apiRef.current.masterVolume = synthVol
    store.set(SYNTH_VOL_KEY, String(synthVol))
  }, [synthVol])

  // ── Synchronizacja z wideo ──────────────────────────────────────────────
  useEffect(() => {
    if (!video || !points?.length || t0 == null) return
    let raf = 0
    let lastCursor = 0
    let lastSeg = -1
    let lastCheck = 0

    const stateNow = () => tabStateAt(points, t0 + video.currentTime * 1000)
    const ticksPerMs = (speed) => (tempoRef.current * QUARTER_TICKS / 60000) * (speed || 1)

    const seekTab = (tick) => {
      engineRef.current?.setPosition(tick, false, tempoRef.current)
      const at = apiRef.current
      if (!at || !readyRef.current) return
      try { at.tickPosition = Math.max(0, Math.round(tick)) } catch { /* player jeszcze nie gotowy */ }
    }

    const pauseSynth = () => {
      const at = apiRef.current
      if (at && at.playerState === 1) at.pause()
    }

    const syncSynth = (s, force) => {
      const at = apiRef.current
      if (!at || !readyRef.current) return
      if (!s.playing || video.paused) { pauseSynth(); if (force) seekTab(s.tick); return }
      if (Math.abs((at.playbackSpeed || 1) - s.speed) > 0.001) at.playbackSpeed = s.speed
      const drift = Math.abs(at.tickPosition - s.tick) / ticksPerMs(s.speed)
      if (force || drift > MAX_DRIFT_MS) seekTab(s.tick)
      if (at.playerState !== 1) at.play()
    }

    const frame = (now) => {
      raf = requestAnimationFrame(frame)
      const s = stateNow()
      if (!s) return
      engineRef.current?.setPosition(s.tick, false, tempoRef.current, true)
      // Skok albo pauza w nagraniu → twardy resync
      const jumped = lastSeg >= 0 && s.segment !== lastSeg && !isContinuous(points, lastSeg, s.segment)
      lastSeg = s.segment
      if (synthOnRef.current) {
        if (jumped || now - lastCheck > SYNC_CHECK_MS) {
          lastCheck = now
          syncSynth(s, jumped)
        }
      } else if (!engineRef.current && now - lastCursor > CURSOR_FPS_MS) {
        lastCursor = now
        seekTab(s.tick)
      }
    }

    const onPlay = () => {
      cancelAnimationFrame(raf)
      lastSeg = -1
      const s = stateNow()
      if (s && synthOnRef.current) syncSynth(s, true)
      raf = requestAnimationFrame(frame)
    }
    const onPause = () => {
      cancelAnimationFrame(raf)
      pauseSynth()
      const s = stateNow()
      if (s) seekTab(s.tick)
    }
    const onSeeked = () => {
      const s = stateNow()
      if (!s) return
      lastSeg = s.segment
      if (synthOnRef.current && !video.paused) syncSynth(s, true)
      else seekTab(s.tick)
    }

    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('ended', onPause)
    video.addEventListener('seeked', onSeeked)
    if (!video.paused) onPlay()
    return () => {
      cancelAnimationFrame(raf)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('ended', onPause)
      video.removeEventListener('seeked', onSeeked)
      pauseSynth()
    }
  }, [video, points, t0])

  const toggleSynth = () => {
    const next = !synthOn
    setSynthOn(next)
    synthOnRef.current = next
    store.set(SYNTH_ON_KEY, next ? 'true' : 'false')
    const at = apiRef.current
    if (!at || !video) return
    if (!next) { if (at.playerState === 1) at.pause(); return }
    if (!video.paused) {
      const s = tabStateAt(points, t0 + video.currentTime * 1000)
      if (s?.playing) {
        at.playbackSpeed = s.speed
        at.tickPosition = Math.round(s.tick)
        at.play()
      }
    }
  }

  const canSync = points?.length > 0 && t0 != null

  return (
    <div className="tts">
      <div className="tts-bar">
        <span className="tts-label">Tab{take.bpm ? ` · ${take.bpm} BPM` : ''}</span>
        {canSync ? (
          <>
            <button className={`tts-synth ${synthOn ? 'on' : ''}`} onClick={toggleSynth}
              title={synthOn ? 'Wyłącz dźwięk tabu' : 'Graj tab syntezatorem pod nagraniem (w tempie z nagrania)'}>
              ♪ syntezator {synthOn ? 'ON' : 'OFF'}
            </button>
            {synthOn && (
              <input type="range" min="0" max="1" step="0.05" value={synthVol}
                onChange={e => setSynthVol(Number(e.target.value))} title={`Głośność syntezatora ${Math.round(synthVol * 100)}%`} />
            )}
          </>
        ) : (
          <span className="tts-muted">brak czasu startu nagrania — kursor nie pójdzie za wideo</span>
        )}
      </div>
      <div className={`tts-score ${own ? 'tts-score--own' : ''}`}>
        {loading && !error && <div className="tts-loading"><div className="spinner" /> wczytuję tab…</div>}
        {error && <div className="tts-error">{error}</div>}
        {own && (
          <TabView
            ref={engineRef}
            score={score}
            tracks={tracks}
            from={take.measure_start ?? undefined}
            to={take.measure_start != null ? take.measure_end ?? take.measure_start : undefined}
            getOrder={getOrder}
            getPosition={() => ({ tick: tickNow(), playing: false, tempo: tempoRef.current })}
            scroller=".tts-score"
            scrollMargin={8}
          />
        )}
        <div ref={containerRef} className="tts-alphatab" />
      </div>
    </div>
  )
}
