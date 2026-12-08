import { useCallback, useEffect, useState } from 'react'
import { toggleCapture } from '../api/practice'
import useCameraCapture, { fmtClock, store, togglePreviewHidden, usePreviewHidden } from '../hooks/useCameraCapture'
import AvCalibration from './AvCalibration'
import { IconEye, IconEyeOff, IconVideo } from './icons'
import './CameraRecorder.css'

// Kamera (iPhone przez Camo) nagrywana w przeglądarce. Dźwięk daje wtyczka w Element:
// obie strony patrzą na ten sam "aktywny take" w backendzie (capture/state), więc REC
// działa i stąd, i z footswitcha we wtyczce. Logika kamery: hooks/useCameraCapture.

const ON_KEY = 'guitarTab.cameraOn'

function pluginStatus(state) {
  const list = state?.plugins || []
  if (!state?.plugin_online && !list.length) return null
  if (!list.length) return 'wtyczka'
  return list.map(p => (p.label || 'bez nazwy') + (p.main ? ' ★' : '')).join(', ')
}

export default function CameraRecorder({ onTakeUploaded }) {
  const [enabled, setEnabled] = useState(() => store.get(ON_KEY) === '1')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const cam = useCameraCapture({ enabled, onTakeUploaded })
  const { follow, isRecording, setError } = cam
  const previewHidden = usePreviewHidden()

  const toggle = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { data } = await toggleCapture(isRecording() ? {} : { title })
      follow(data.recording ? data.take : null)
      if (!data.recording) onTakeUploaded?.(data.take.id)
    } catch (e) {
      setError(`REC: ${e.response?.data?.detail || e.message}`)
    } finally {
      setBusy(false)
    }
  }, [busy, title, follow, isRecording, setError, onTakeUploaded])

  // Skrót: R (poza polami tekstowymi)
  useEffect(() => {
    if (!enabled) return
    const h = (e) => {
      const k = e.key.toLowerCase()
      if (k !== 'r' && k !== 'p') return
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      e.preventDefault()
      if (k === 'r') toggle()
      else togglePreviewHidden()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [enabled, toggle])

  const turnOn = (on) => { setEnabled(on); store.set(ON_KEY, on ? '1' : '0') }

  if (!enabled) {
    return (
      <div className="cr cr-off">
        <IconVideo />
        <span>Kamera wyłączona</span>
        <button className="cr-btn" onClick={() => turnOn(true)}>Włącz kamerę</button>
      </div>
    )
  }

  const { state, recTake, elapsed, uploads, info, devices, deviceId, chooseDevice, calibrating, ready, error } = cam
  const recording = recTake !== null
  const pluginOk = state?.plugin_online
  const otherActive = state?.active_take && !recording

  return (
    <div className={`cr ${recording ? 'is-rec' : ''} ${previewHidden ? 'preview-hidden' : ''}`}>
      {previewHidden ? (
        <div className="cr-preview cr-preview--hidden">
          {recording
            ? <span className="cr-hidden-rec"><span className="cr-dot" /> REC {fmtClock(elapsed)}</span>
            : <span className="cr-hidden-lbl">{ready ? 'Kamera gotowa' : 'Włączam kamerę…'}</span>}
          <span className="cr-hidden-sub">podgląd ukryty — nagrywanie działa normalnie</span>
          <button className="cr-btn ghost" onClick={togglePreviewHidden} title="Pokaż podgląd kamery (P)">
            <IconEye /> Pokaż podgląd
          </button>
        </div>
      ) : (
        <div className="cr-preview">
          <video ref={cam.videoRef} autoPlay muted playsInline />
          {recording && <span className="cr-badge"><span className="cr-dot" /> REC {fmtClock(elapsed)}</span>}
          {info && <span className="cr-info">{info}</span>}
          <button className="cr-hide" onClick={togglePreviewHidden}
            title="Ukryj podgląd — nagrywanie działa dalej (P)"><IconEyeOff /></button>
        </div>
      )}

      <div className="cr-side">
        <div className="cr-row">
          <select value={deviceId} onChange={e => chooseDevice(e.target.value)} disabled={recording}>
            {devices.length === 0 && <option value="">kamera domyślna</option>}
            {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || 'kamera'}</option>)}
          </select>
          <button className="cr-btn ghost" onClick={() => turnOn(false)} disabled={recording}>Wyłącz</button>
        </div>

        <input className="cr-title" value={title} onChange={e => setTitle(e.target.value)} disabled={recording}
          placeholder="Co ćwiczę (tytuł nagrania)" />

        <button className={`cr-rec ${recording ? 'on' : ''}`} onClick={toggle}
          disabled={busy || calibrating || (!recording && !ready)}>
          {recording ? <>■ STOP <span className="cr-kbd">R</span></> : <>● REC <span className="cr-kbd">R</span></>}
        </button>

        {!recording && <AvCalibration cam={cam} disabled={!ready} />}

        <ul className="cr-status">
          <li className={state ? 'ok' : 'bad'}>{state ? 'backend OK' : 'backend nie odpowiada'}</li>
          <li className={pluginOk ? 'ok' : 'warn'}>
            {pluginOk ? `dźwięk z Element: ${pluginStatus(state)}` : 'wtyczka offline — nagranie bez dźwięku z Element'}
          </li>
          {state && !state.ffmpeg && <li className="bad">brak ffmpeg — obraz nie zostanie sklejony</li>}
          {otherActive && <li className="warn">trwa nagranie take&apos;a #{state.active_take.id} (bez obrazu stąd)</li>}
          {Object.entries(uploads).map(([id, p]) => (
            <li key={id} className="ok">wysyłam obraz #{id}: {p}%</li>
          ))}
        </ul>

        {error && <div className="cr-error">{error}</div>}
      </div>
    </div>
  )
}
