import { useCallback, useEffect, useRef, useState } from 'react'
import { getCaptureState, uploadTakeVideo } from '../api/practice'

// Kamera (iPhone przez Camo) nagrywana w przeglądarce — wspólne dla dziennika
// (CameraRecorder) i AUTO-REC na tabie (AutoTakeRecorder). Dźwięk daje wtyczka:
// obie strony patrzą na ten sam "aktywny take" w backendzie (capture/state).

const CAM_KEY = 'guitarTab.cameraId'
const POLL_MS = 500

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
]

export const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* prywatne okno */ } },
}

function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null
  return MIME_CANDIDATES.find(m => MediaRecorder.isTypeSupported(m)) || ''
}

// Ukryty podgląd kamery — nagrywanie działa normalnie, tylko nie widać siebie (bywa
// przytłaczające przy graniu). Globalne: dziennik i AUTO-REC na tabie, skrót P.
const PREVIEW_KEY = 'guitarTab.cameraPreviewHidden'
const PREVIEW_EVENT = 'guitarTab:cameraPreviewHidden'

export function togglePreviewHidden() {
  const next = store.get(PREVIEW_KEY) !== '1'
  store.set(PREVIEW_KEY, next ? '1' : '0')
  window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: next }))
}

export function usePreviewHidden() {
  const [hidden, setHidden] = useState(() => store.get(PREVIEW_KEY) === '1')
  useEffect(() => {
    const h = (e) => setHidden(e.detail)
    window.addEventListener(PREVIEW_EVENT, h)
    return () => window.removeEventListener(PREVIEW_EVENT, h)
  }, [])
  return hidden
}

// Schowane całe okienko AUTO-REC na tabie — nagrywanie działa dalej, stan widać na
// przycisku REC w pasku playera. Skrót O.
const PANEL_KEY = 'guitarTab.autoTakePanelHidden'
const PANEL_EVENT = 'guitarTab:autoTakePanelHidden'

export function toggleAutoTakePanel() {
  const next = store.get(PANEL_KEY) !== '1'
  store.set(PANEL_KEY, next ? '1' : '0')
  window.dispatchEvent(new CustomEvent(PANEL_EVENT, { detail: next }))
}

export function useAutoTakePanelHidden() {
  const [hidden, setHidden] = useState(() => store.get(PANEL_KEY) === '1')
  useEffect(() => {
    const h = (e) => setHidden(e.detail)
    window.addEventListener(PANEL_EVENT, h)
    return () => window.removeEventListener(PANEL_EVENT, h)
  }, [])
  return hidden
}

export function fmtClock(ms) {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export default function useCameraCapture({ enabled, onTakeUploaded }) {
  const [devices, setDevices] = useState([])
  const [deviceId, setDeviceId] = useState(() => store.get(CAM_KEY) || '')
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')          // np. rozdzielczość
  const [ready, setReady] = useState(false)     // strumień kamery działa
  const [state, setState] = useState(null)       // odpowiedź capture/state
  const [recTake, setRecTake] = useState(null)   // id take'a nagrywanego tutaj
  const [elapsed, setElapsed] = useState(0)
  const [uploads, setUploads] = useState({})     // takeId → % wysyłki
  const [calibrating, setCalibrating] = useState(false)   // trwa nagranie kalibracji A/V

  const videoElRef = useRef(null)
  const streamRef = useRef(null)
  const recRef = useRef(null)                    // { recorder, takeId, startedAt, chunks, discard }
  const calibRef = useRef(null)                  // MediaRecorder kalibracji (wtedy brak take'ów)
  // Lokalny start/stop podbija licznik — odpowiedzi z pollingu wysłane wcześniej są
  // nieaktualne (stare "brak take'a" zatrzymałoby świeżo wystartowane nagranie).
  const seqRef = useRef(0)
  const onUploadedRef = useRef(onTakeUploaded)
  onUploadedRef.current = onTakeUploaded

  // Callback-ref: podgląd może się pojawiać i znikać (zwijany PiP), strumień zostaje
  const videoRef = useCallback((el) => {
    videoElRef.current = el
    if (el) el.srcObject = streamRef.current
  }, [])

  // ── Kamera ──────────────────────────────────────────────────────────────
  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    if (videoElRef.current) videoElRef.current.srcObject = null
    setReady(false)
  }, [])

  useEffect(() => {
    if (!enabled) { stopStream(); return }
    let cancelled = false
    ;(async () => {
      setError('')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 },
          },
          audio: false,
        })
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
        stopStream()
        streamRef.current = stream
        if (videoElRef.current) videoElRef.current.srcObject = stream
        setReady(true)
        const s = stream.getVideoTracks()[0]?.getSettings() || {}
        setInfo(s.width ? `${s.width}×${s.height}${s.frameRate ? ` · ${Math.round(s.frameRate)} fps` : ''}` : '')

        // Etykiety kamer są dostępne dopiero po zgodzie — teraz lista ma nazwy
        const devs = await navigator.mediaDevices.enumerateDevices()
        if (cancelled) return
        const all = devs.filter(d => d.kind === 'videoinput')
        setDevices(all)
        const current = s.deviceId
        if (!deviceId) {
          // Pierwszy raz: wybierz Camo, jeśli jest
          const camo = all.find(d => /camo/i.test(d.label))
          if (camo && camo.deviceId !== current) { setDeviceId(camo.deviceId); store.set(CAM_KEY, camo.deviceId); return }
          if (current) { setDeviceId(current); store.set(CAM_KEY, current) }
        }
      } catch (e) {
        if (cancelled) return
        if (e.name === 'OverconstrainedError' && deviceId) {
          // Zapamiętana kamera zniknęła — wróć do domyślnej
          store.set(CAM_KEY, ''); setDeviceId('')
          return
        }
        setError(e.name === 'NotAllowedError'
          ? 'Brak zgody na kamerę — zezwól w pasku adresu przeglądarki.'
          : e.name === 'NotReadableError'
            ? 'Kamera zajęta przez inny program (zamknij podgląd w Camo Studio/OBS?).'
            : `Kamera: ${e.message || e.name}`)
      }
    })()
    return () => { cancelled = true }
  }, [enabled, deviceId, stopStream])

  useEffect(() => () => stopStream(), [stopStream])

  // ── Nagrywanie ──────────────────────────────────────────────────────────
  const upload = useCallback(async (takeId, blob, startedAt, mime) => {
    const fd = new FormData()
    const ext = mime.includes('mp4') ? 'mp4' : 'webm'
    fd.append('video', new File([blob], `take_${takeId}.${ext}`, { type: mime.split(';')[0] || 'video/webm' }))
    fd.append('video_started_at', String(startedAt))
    setUploads(u => ({ ...u, [takeId]: 0 }))
    try {
      await uploadTakeVideo(takeId, fd, (p) => setUploads(u => ({ ...u, [takeId]: p })))
      onUploadedRef.current?.(takeId)
    } catch (e) {
      // 404 = take skasowany w międzyczasie (np. za krótki) — nie ma o czym mówić
      if (e.response?.status !== 404) {
        setError(`Nie udało się wysłać obrazu take'a #${takeId}: ${e.response?.data?.detail || e.message}`)
      }
    } finally {
      setUploads(u => { const n = { ...u }; delete n[takeId]; return n })
    }
  }, [])

  const startRec = useCallback((takeId) => {
    const stream = streamRef.current
    if (!stream || recRef.current || calibRef.current) return false
    const mime = pickMime()
    if (mime === null) { setError('Ta przeglądarka nie umie nagrywać wideo (MediaRecorder).'); return false }
    let recorder
    try {
      recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 })
    } catch (e) {
      setError(`Nagrywanie: ${e.message}`); return false
    }
    seqRef.current++
    const rec = { recorder, takeId, startedAt: null, chunks: [], mime: recorder.mimeType || mime, discard: false }
    recRef.current = rec
    recorder.onstart = () => { rec.startedAt = Date.now() }
    recorder.ondataavailable = (e) => { if (e.data?.size) rec.chunks.push(e.data) }
    recorder.onstop = () => {
      if (rec.discard) return
      const blob = new Blob(rec.chunks, { type: rec.mime })
      upload(rec.takeId, blob, rec.startedAt ?? Date.now(), rec.mime)
    }
    recorder.start(1000)
    setRecTake(takeId)
    return true
  }, [upload])

  // Kalibracja A/V: nagrywa obraz tak samo jak take (ten sam MediaRecorder, ten sam
  // video_started_at = onstart), a w trakcie odpala run() — sekwencję błysków na ekranie,
  // która zwraca ich chwile. Wynik: { blob, mime, startedAt, flashes } do capture/calibrate/.
  const recordCalibration = useCallback(async (run) => {
    const stream = streamRef.current
    if (!stream) throw new Error('kamera nie działa')
    if (recRef.current || calibRef.current) throw new Error('trwa nagrywanie')
    const mime = pickMime()
    if (mime === null) throw new Error('ta przeglądarka nie umie nagrywać wideo')
    const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 })
    const chunks = []
    calibRef.current = recorder
    setCalibrating(true)
    try {
      const startedAt = await new Promise((resolve, reject) => {
        recorder.onstart = () => resolve(Date.now())
        recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder'))
        recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
        recorder.start(1000)
      })
      const flashes = await run()
      await new Promise((resolve) => {
        recorder.onstop = resolve
        recorder.stop()
      })
      return { blob: new Blob(chunks, { type: recorder.mimeType || mime }), mime: recorder.mimeType || mime, startedAt, flashes }
    } finally {
      if (recorder.state !== 'inactive') recorder.stop()
      calibRef.current = null
      setCalibrating(false)
    }
  }, [])

  // discard = nie wysyłaj obrazu (take i tak idzie do kosza)
  const stopRec = useCallback(({ discard = false } = {}) => {
    const rec = recRef.current
    if (!rec) return
    seqRef.current++
    recRef.current = null
    rec.discard = discard
    setRecTake(null)
    if (rec.recorder.state !== 'inactive') rec.recorder.stop()
  }, [])

  // Idziemy za stanem z backendu (REC stąd albo z footswitcha we wtyczce)
  const follow = useCallback((active) => {
    const current = recRef.current?.takeId ?? null
    const wanted = active?.id ?? null
    if (current === wanted) return
    if (current !== null) stopRec()
    if (wanted !== null && streamRef.current) startRec(wanted)
  }, [startRec, stopRec])

  useEffect(() => {
    if (!enabled) return
    let stop = false
    const tick = async () => {
      const seq = seqRef.current
      try {
        const { data } = await getCaptureState('browser')
        if (stop) return
        setState(data)
        if (seq === seqRef.current) follow(data.active_take)
      } catch {
        if (!stop) setState(null)
      }
    }
    tick()
    const t = setInterval(tick, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [enabled, follow])

  // Wyłączenie kamery w trakcie — zamknij nagranie, żeby obraz nie przepadł
  useEffect(() => { if (!enabled) stopRec() }, [enabled, stopRec])
  useEffect(() => () => stopRec(), [stopRec])

  // Licznik
  useEffect(() => {
    if (recTake === null) { setElapsed(0); return }
    const t = setInterval(() => {
      const s = recRef.current?.startedAt
      setElapsed(s ? Date.now() - s : 0)
    }, 250)
    return () => clearInterval(t)
  }, [recTake])

  // Nie zamykaj karty w trakcie nagrywania/wysyłki
  const uploading = Object.keys(uploads).length > 0
  useEffect(() => {
    if (recTake === null && !uploading) return
    const h = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [recTake, uploading])

  const chooseDevice = useCallback((id) => { setDeviceId(id); store.set(CAM_KEY, id) }, [])
  const isRecording = useCallback(() => recRef.current !== null, [])
  const recTakeId = useCallback(() => recRef.current?.takeId ?? null, [])

  return {
    videoRef, devices, deviceId, chooseDevice, recordCalibration, calibrating, error, setError, info, ready,
    state, recTake, elapsed, uploads, startRec, stopRec, follow, isRecording, recTakeId,
  }
}
