import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { calibrateCapture } from '../api/practice'
import './AvCalibration.css'

// Kalibracja A/V: telefon patrzy na ekran, strona błyska na biało w nieregularnych odstępach,
// backend znajduje błyski w nagraniu i liczy, o ile obraz z kamery spóźnia się względem zegara
// komputera. Wynik = domyślne przesunięcie nowych nagrań. Bez gitary, wtyczki i mikrofonu.

const SETTLE_MS = 1500          // czerń na start — kamera łapie ekspozycję
const TAIL_MS = 1500            // czerń na koniec — zapas na opóźnienie kamery
const FLASH_MS = 100
// Nieregularne odstępy: wzór pasuje tylko w jednym miejscu
const FLASH_AT = [0, 550, 1370, 1790, 2710, 3120, 3960, 4830, 5210, 6090, 6660, 7480]

const nextFrame = () => new Promise(r => requestAnimationFrame(r))
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }

// Błyski taktowane klatkami ekranu. Zmiana DOM w callbacku rAF pojawia się na ekranie
// przy następnym odświeżeniu, więc chwila błysku ≈ znacznik klatki + jedna klatka.
async function runFlashes(el, abortRef) {
  const perfToEpoch = Date.now() - performance.now()
  el.style.background = '#000'
  // Rozbieg + pomiar długości klatki
  const deltas = []
  let prev = await nextFrame()
  const settleEnd = prev + SETTLE_MS
  while (prev < settleEnd) {
    const ts = await nextFrame()
    deltas.push(ts - prev)
    prev = ts
    if (abortRef.current) throw new Error('przerwano')
  }
  const frame = median(deltas) || 1000 / 60
  const t0 = prev + 200
  const flashes = []
  for (const at of FLASH_AT) {
    const target = t0 + at
    let ts = prev
    while (ts < target - frame / 2) {
      ts = await nextFrame()
      if (abortRef.current) throw new Error('przerwano')
    }
    el.style.background = '#fff'
    const on = ts
    while (ts < on + FLASH_MS - frame / 2) ts = await nextFrame()
    el.style.background = '#000'
    flashes.push([perfToEpoch + on + frame, perfToEpoch + ts + frame])
    prev = ts
  }
  const end = prev + TAIL_MS
  while (prev < end) {
    prev = await nextFrame()
    if (abortRef.current) throw new Error('przerwano')
  }
  return flashes
}

export default function AvCalibration({ cam, disabled }) {
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState('idle')     // idle | flashing | measuring
  const [result, setResult] = useState(null)
  const [err, setErr] = useState('')
  const overlayRef = useRef(null)
  const abortRef = useRef(false)
  const { recordCalibration } = cam

  const start = useCallback(async () => {
    setErr(''); setResult(null)
    abortRef.current = false
    setPhase('flashing')
    try {
      await nextFrame()                                    // overlay już w DOM
      try { await document.documentElement.requestFullscreen?.() } catch { /* bez pełnego ekranu też działa */ }
      const rec = await recordCalibration(() => runFlashes(overlayRef.current, abortRef))
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      setPhase('measuring')
      const fd = new FormData()
      const ext = rec.mime.includes('mp4') ? 'mp4' : 'webm'
      fd.append('video', new File([rec.blob], `calib.${ext}`, { type: rec.mime.split(';')[0] || 'video/webm' }))
      fd.append('video_started_at', String(rec.startedAt))
      fd.append('flashes', JSON.stringify(rec.flashes))
      const { data } = await calibrateCapture(fd)
      setResult(data)
    } catch (e) {
      setErr(e.response?.data?.detail || e.message || 'nie wyszło')
    } finally {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      setPhase('idle')
    }
  }, [recordCalibration])

  // Esc przerywa błyski
  useEffect(() => {
    if (phase !== 'flashing') return
    const h = (e) => { if (e.key === 'Escape') abortRef.current = true }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [phase])

  return (
    <>
      <button className="cr-btn ghost avc-toggle" onClick={() => setOpen(o => !o)} disabled={phase !== 'idle'}
        title="Jednorazowo zmierz, o ile obraz z kamery spóźnia się względem dźwięku z wtyczki">
        Kalibracja A/V {open ? '▴' : '▾'}
      </button>
      {open && (
        <div className="avc">
          <p>
            Jednorazowo: skieruj telefon na ekran laptopa. Przez ~10 s ekran będzie czarny i błyśnie
            12 razy, a z nagrania wyjdzie, o ile kamera się spóźnia. Wynik zostanie domyślnym przesunięciem nowych nagrań.
          </p>
          <ul>
            <li>Ekran może zajmować tylko część kadru, ale niech będzie dobrze widoczny. Jasność w górę.</li>
            <li>Gitara, wtyczka i mikrofon nie są potrzebne. Esc przerywa.</li>
          </ul>
          <button className="cr-btn" onClick={start} disabled={disabled || phase !== 'idle'}>
            {phase === 'measuring' ? 'Liczę…' : '● Start kalibracji'}
          </button>
          {result && (
            <div className="avc-ok">
              Kamera spóźnia się o <b>{result.offset_ms} ms</b> (rozrzut ±{result.spread_ms} ms,
              {' '}{result.edges}/{result.total} zboczy). Zapisane jako domyślne przesunięcie.
            </div>
          )}
          {err && <div className="avc-err">Kalibracja: {err}</div>}
        </div>
      )}
      {phase === 'flashing' && createPortal(
        <div className="avc-overlay" ref={overlayRef}>
          <span className="avc-overlay-hint">kalibracja A/V · Esc = przerwij</span>
        </div>,
        document.body,
      )}
    </>
  )
}
