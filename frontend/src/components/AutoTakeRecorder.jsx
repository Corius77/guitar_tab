import { useEffect, useRef, useState } from 'react'
import { deleteTake, startTake, stopTake, updateTake } from '../api/practice'
import useCameraCapture, {
  fmtClock, store, toggleAutoTakePanel, togglePreviewHidden, useAutoTakePanelHidden, usePreviewHidden,
} from '../hooks/useCameraCapture'
import { IconClose, IconEye, IconEyeOff, IconMinimize } from './icons'
import './AutoTakeRecorder.css'

// AUTO-REC na tabie: każde Play (albo odliczanie przed nim) = osobny take wideo do
// dziennika. Obraz z kamery tutaj, dźwięk z wtyczki (idzie za aktywnym take'iem).
// Po zatrzymaniu take dostaje przebieg pozycji w tabie (fragment + timeline).

// Pętla z odliczaniem robi stop()+play() na każdym okrążeniu — bez okresu łaski
// każde okrążenie byłoby osobnym take'iem.
const STOP_GRACE_MS = 2000
// Przypadkowe Play/Pause nie zaśmieca dziennika
const MIN_TAKE_MS = 5000
const COLLAPSED_KEY = 'guitarTab.autoTakeCollapsed'

function pluginStatus(state) {
  const list = state?.plugins || []
  if (!state?.plugin_online && !list.length) return null
  if (!list.length) return 'wtyczka'
  return list.map(p => (p.label || 'bez nazwy') + (p.main ? ' ★' : '')).join(', ')
}

export default function AutoTakeRecorder({ active, songId, songTitle, beginTimeline, endTimeline, onClose, onRecordingChange }) {
  const [collapsed, setCollapsed] = useState(() => store.get(COLLAPSED_KEY) === '1')
  const [notice, setNotice] = useState('')
  const cam = useCameraCapture({ enabled: true })
  const previewHidden = usePreviewHidden()
  const panelHidden = useAutoTakePanelHidden()

  // Pasek playera pokazuje nagrywanie na przycisku REC (ważne, gdy okienko schowane)
  const isRec = cam.recTake !== null
  const onRecRef = useRef(onRecordingChange)
  onRecRef.current = onRecordingChange
  useEffect(() => { onRecRef.current?.(isRec) }, [isRec])
  useEffect(() => () => onRecRef.current?.(false), [])

  // Wszystko, co czytają asynchroniczne start/stop — przez refy (świeże wartości)
  const camRef = useRef(cam)
  camRef.current = cam
  const propsRef = useRef({ songId, songTitle, beginTimeline, endTimeline })
  propsRef.current = { songId, songTitle, beginTimeline, endTimeline }
  const activeRef = useRef(active)

  const takeRef = useRef(null)       // { id, startedAt }
  const startingRef = useRef(false)
  const graceRef = useRef(null)

  const finish = async () => {
    clearTimeout(graceRef.current)
    graceRef.current = null
    const t = takeRef.current
    if (!t) return
    takeRef.current = null
    const meta = propsRef.current.endTimeline()
    const short = Date.now() - t.startedAt < MIN_TAKE_MS
    // Najpierw stop w backendzie, potem kamera — inaczej polling zdążyłby
    // zobaczyć "aktywny take" i nagrywać go dalej.
    try { await stopTake(t.id) } catch { /* i tak spróbujemy dalej */ }
    if (short) {
      camRef.current.stopRec({ discard: true })
      try { await deleteTake(t.id) } catch (e) { setNotice(`Take #${t.id}: ${e.response?.data?.detail || e.message}`) }
      return
    }
    // Fragment taba przed obrazem: sklejanie od razu go widzi i przycina klip do startu taba
    // (bez odliczania). Jak dojdzie później, backend i tak przytnie ponownie.
    try {
      if (meta) await updateTake(t.id, meta)
    } catch (e) {
      setNotice(`Take #${t.id}: ${e.response?.data?.detail || e.message}`)
    }
    camRef.current.stopRec()
  }

  const begin = async () => {
    if (takeRef.current || startingRef.current) return
    if (!camRef.current.ready) { setNotice('Kamera jeszcze niegotowa — to podejście bez nagrania.'); return }
    startingRef.current = true
    setNotice('')
    const { songId: sid, songTitle: title, beginTimeline: bt, endTimeline: et } = propsRef.current
    bt()
    try {
      const { data } = await startTake({ title: title || '', song: sid })
      takeRef.current = { id: data.id, startedAt: Date.now() }
      camRef.current.startRec(data.id)
    } catch (e) {
      et()
      setNotice(`AUTO-REC: ${e.response?.data?.detail || e.message}`)
    } finally {
      startingRef.current = false
    }
    // Pauza w trakcie startu — zamknij po okresie łaski jak zwykle
    if (!activeRef.current && takeRef.current && !graceRef.current) {
      graceRef.current = setTimeout(finish, STOP_GRACE_MS)
    }
  }

  const beginRef = useRef(begin)
  beginRef.current = begin
  const finishRef = useRef(finish)
  finishRef.current = finish

  useEffect(() => {
    activeRef.current = active
    if (active) {
      clearTimeout(graceRef.current)
      graceRef.current = null
      beginRef.current()
    } else if (takeRef.current && !graceRef.current) {
      graceRef.current = setTimeout(() => finishRef.current(), STOP_GRACE_MS)
    }
  }, [active])

  // Zmiana utworu / wyłączenie AUTO-REC / wyjście z taba — zamknij take od razu
  useEffect(() => () => { finishRef.current() }, [songId])

  const toggleCollapsed = () => setCollapsed(c => { store.set(COLLAPSED_KEY, c ? '0' : '1'); return !c })

  const { recTake, elapsed, state, ready, error, info, devices, deviceId, chooseDevice, uploads } = cam
  const recording = recTake !== null
  const pluginOk = state?.plugin_online
  const uploading = Object.entries(uploads)
  const statusText = error ? 'błąd kamery'
    : !ready ? 'włączam kamerę…'
      : recording ? `REC ${fmtClock(elapsed)}`
        : 'czeka na Play'

  // Schowane okienko: komponent zostaje (kamera i nagrywanie działają), widać tylko błędy
  if (panelHidden) {
    return (error || notice) ? (
      <div className="atr atr--hidden-msg">
        <div className="atr-error">{error || notice}</div>
        <button className="atr-close" onClick={toggleAutoTakePanel} title="Pokaż okienko AUTO-REC (O)"><IconEye /></button>
      </div>
    ) : null
  }

  return (
    <div className={`atr ${recording ? 'is-rec' : ''} ${collapsed ? 'is-collapsed' : ''}`}>
      <div className="atr-head">
        <button className="atr-toggle" onClick={toggleCollapsed}
          title={collapsed ? 'Pokaż podgląd kamery' : 'Zwiń podgląd'}>
          <span className="atr-dot" />
          <span className="atr-label">AUTO-REC</span>
          <span className="atr-status">{statusText}</span>
          {!pluginOk && state && <span className="atr-warn" title="Wtyczka w Element offline — nagranie bez dźwięku">bez dźwięku</span>}
          {uploading.length > 0 && <span className="atr-up">↑ {uploading[0][1]}%</span>}
        </button>
        <button className={`atr-eye ${previewHidden ? 'is-hidden' : ''}`} onClick={togglePreviewHidden}
          title={previewHidden ? 'Pokaż podgląd kamery (P)' : 'Ukryj podgląd — nagrywanie działa dalej (P)'}>
          {previewHidden ? <IconEyeOff /> : <IconEye />}
        </button>
        <button className="atr-eye" onClick={toggleAutoTakePanel}
          title="Schowaj okienko — AUTO-REC nagrywa dalej, stan widać na przycisku REC (O)"><IconMinimize /></button>
        <button className="atr-close" onClick={onClose} title="Wyłącz AUTO-REC (K)"><IconClose /></button>
      </div>

      {!collapsed && (
        <div className="atr-body">
          {previewHidden ? (
            <button className="atr-preview-hidden" onClick={togglePreviewHidden} title="Pokaż podgląd kamery (P)">
              podgląd ukryty — nagrywanie działa normalnie · pokaż (P)
            </button>
          ) : (
            <div className="atr-preview">
              <video ref={cam.videoRef} autoPlay muted playsInline />
              {info && <span className="atr-info">{info}</span>}
            </div>
          )}
          <div className="atr-row">
            <select value={deviceId} onChange={e => chooseDevice(e.target.value)} disabled={recording}>
              {devices.length === 0 && <option value="">kamera domyślna</option>}
              {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || 'kamera'}</option>)}
            </select>
          </div>
          <ul className="atr-list">
            <li className={state ? 'ok' : 'bad'}>{state ? 'backend OK' : 'backend nie odpowiada'}</li>
            <li className={pluginOk ? 'ok' : 'warn'}>
              {pluginOk ? `dźwięk: ${pluginStatus(state)}` : 'wtyczka offline — take bez dźwięku'}
            </li>
            {state && !state.ffmpeg && <li className="bad">brak ffmpeg — obraz nie zostanie sklejony</li>}
            <li className="muted">każde Play = osobny take (krótsze niż {MIN_TAKE_MS / 1000} s idą do kosza)</li>
          </ul>
        </div>
      )}

      {(error || notice) && <div className="atr-error">{error || notice}</div>}
    </div>
  )
}
