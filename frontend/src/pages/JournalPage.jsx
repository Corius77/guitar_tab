import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  addJournalItem, deleteJournalItem, deleteTake, getExerciseProgress,
  getExercises, getJournal, getJournalDay, getTake, saveCaptureSettings, saveJournalDay,
  processTake, getTrackVideo, searchTakes, updateJournalItem, updateTake,
} from '../api/practice'
import { getSongs } from '../api/songs'
import CameraRecorder from '../components/CameraRecorder'
import TakeExport from '../components/TakeExport'
import TakeTabSync from '../components/TakeTabSync'
import { attemptNumber, fragmentLabel, groupTakes } from '../utils/takeTimeline'
import { fileLink, takeBaseName } from '../utils/downloadName'
import { toggleShare, useSharedTakes } from '../hooks/useSharedTakes'
import DuetExport from '../components/coop/DuetExport'
import { IconBook, IconChevronLeft, IconFire, IconTrash, IconVideo } from '../components/icons'
import './JournalPage.css'

// ── Helpery dat (klucze YYYY-MM-DD w lokalnej strefie) ─────────────────────
const pad = (n) => String(n).padStart(2, '0')
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) }
const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec',
  'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień']
const WEEKDAYS = ['pn', 'wt', 'śr', 'cz', 'pt', 'sb', 'nd']

function fmtDayLong(k) {
  return parseKey(k).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}
function fmtDayShort(k) {
  return parseKey(k).toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' })
}
function fmtMinutes(m) {
  if (!m) return '0 min'
  const h = Math.floor(m / 60)
  return h ? `${h}h ${m % 60}m` : `${m} min`
}
function fmtClock(s) {
  if (s == null) return '–'
  const m = Math.floor(s / 60)
  return `${m}:${pad(Math.round(s % 60))}`
}
const heatLevel = (min) => (!min ? 0 : min < 15 ? 1 : min < 30 ? 2 : min < 60 ? 3 : 4)

// ── Kalendarz miesiąca ─────────────────────────────────────────────────────
function MonthCalendar({ month, onMonth, daysByKey, selected, today, onSelect }) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1)
  const offset = (first.getDay() + 6) % 7 // poniedziałek = 0
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const cells = []
  for (let i = 0; i < offset; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(keyOf(new Date(month.getFullYear(), month.getMonth(), d)))

  const shift = (n) => onMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <div className="jr-cal">
      <div className="jr-cal-head">
        <button className="jr-icon-btn" onClick={() => shift(-1)} title="Poprzedni miesiąc">‹</button>
        <span className="jr-cal-title">{MONTHS[month.getMonth()]} {month.getFullYear()}</span>
        <button className="jr-icon-btn" onClick={() => shift(1)} title="Następny miesiąc">›</button>
      </div>
      <div className="jr-cal-grid">
        {WEEKDAYS.map(w => <span key={w} className="jr-cal-wd">{w}</span>)}
        {cells.map((k, i) => {
          if (!k) return <span key={`e${i}`} />
          const row = daysByKey[k]
          const cls = [
            'jr-cal-day', `lvl-${heatLevel(row?.minutes)}`,
            k === selected && 'sel', k === today && 'today', k > today && 'future',
            row?.takes && 'has-take',
          ].filter(Boolean).join(' ')
          return (
            <button key={k} className={cls} onClick={() => onSelect(k)} disabled={k > today}
              title={row ? `${fmtMinutes(row.minutes)}${row.takes ? ` · ${row.takes} nagr.` : ''}` : ''}>
              {parseKey(k).getDate()}
            </button>
          )
        })}
      </div>
      <div className="jr-cal-legend">
        mniej {[0, 1, 2, 3, 4].map(l => <span key={l} className={`jr-cal-sw lvl-${l}`} />)} więcej
        <span className="jr-cal-dot" /> nagranie
      </div>
    </div>
  )
}

// ── Skala 1–5 (nastrój / energia / ocena) ──────────────────────────────────
function Scale({ value, onChange, labels, symbol = '●' }) {
  return (
    <span className="jr-scale">
      {[1, 2, 3, 4, 5].map(n => (
        <button key={n} type="button" className={`jr-scale-btn ${value && n <= value ? 'on' : ''}`}
          title={labels?.[n - 1] || String(n)}
          onClick={() => onChange(value === n ? null : n)}>{symbol}</button>
      ))}
    </span>
  )
}

// ── Przycisk usuwania z potwierdzeniem drugim kliknięciem ─────────────────
function DeleteButton({ onConfirm, label = 'Usuń' }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <button type="button" className={`jr-del ${armed ? 'armed' : ''}`}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      title={armed ? 'Kliknij jeszcze raz' : label}>
      {armed ? 'Na pewno?' : <IconTrash />}
    </button>
  )
}

// ── Nagranie (take) ────────────────────────────────────────────────────────
// Jedno wideo naraz: start take'a zatrzymuje pozostałe (i ich syntezator tabu)
const TAKE_PLAY_EVENT = 'guitarTab:takePlay'

function plural(n, one, few, many) {
  if (n === 1) return one
  const d = n % 10
  const t = n % 100
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many
}

// Pliki take'a do pobrania: wideo + WAV każdej ścieżki wtyczki (bez ścieżek — stara wtyczka — sam audio_file)
function takeDownloads(take) {
  const base = takeBaseName(take)
  const out = []
  if (take.status === 'ready' && take.video_url) {
    out.push({ key: 'video', label: 'wideo', title: 'Pobierz wideo z główną ścieżką (MP4)', ...fileLink(take.video_url, base, '', 'mp4') })
  }
  const tracks = (take.tracks || []).filter(t => t.url)
  if (tracks.length) {
    for (const t of tracks) {
      const label = t.label || 'ścieżka'
      out.push({ key: t.id, label: `WAV ${label}`, title: `Pobierz ścieżkę ${label} (WAV)`,
        ...fileLink(t.url, base, tracks.length > 1 ? label : '', 'wav') })
    }
  } else if (take.audio_url) {
    out.push({ key: 'main', label: 'WAV', title: 'Pobierz dźwięk (WAV)', ...fileLink(take.audio_url, base, '', 'wav') })
  }
  return out
}

// Coop: udostępnienie take'a koledze (MP4 + WAV + przebieg tabu idą przez relay)
function ShareButton({ take }) {
  const { configured, shared } = useSharedTakes()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  if (!configured || take.status !== 'ready') return null
  const isShared = !!shared[take.id]
  const run = async (share) => {
    setBusy(true); setErr('')
    try { await toggleShare(take.id, share) } catch (e) { setErr(e.response?.data?.detail || 'Nie udało się') }
    setBusy(false)
  }
  return (
    <span className="jr-take-share">
      {isShared ? (
        <>
          <span className="jr-take-share-on" title="Kolega dostanie (albo już ma) to nagranie">udostępnione</span>
          <button onClick={() => run(true)} disabled={busy} title="Wyślij jeszcze raz (np. po zmianie przesunięcia albo gdy wygasło na relayu)">wyślij ponownie</button>
          <button onClick={() => run(false)} disabled={busy} title="Cofnij — u kolegi nagranie zniknie przy jego najbliższym syncu">cofnij</button>
        </>
      ) : (
        <button onClick={() => run(true)} disabled={busy} title="Wyślij nagranie koledze (coop): wideo, WAV i przebieg tabu — u niego kursor tabu pójdzie za wideo">
          {busy ? 'Wysyłam…' : 'Udostępnij koledze'}
        </button>
      )}
      {err && <span className="jr-take-share-err">{err}</span>}
    </span>
  )
}

function TakeCard({ take: initial, attempt, onDeleted, onDefaultOffset, onUpdated }) {
  const [take, setTakeState] = useState(initial)
  const [offset, setOffset] = useState(initial.av_offset_ms)
  const [note, setNote] = useState(initial.note || '')
  const [playing, setPlaying] = useState(false)
  const [videoEl, setVideoEl] = useState(null)
  const [tabOpen, setTabOpen] = useState(false)
  // Inna ścieżka wtyczki pod obrazem: null = główna (video_url)
  const [trackId, setTrackId] = useState(null)
  const [trackUrl, setTrackUrl] = useState(null)
  const [trackBusy, setTrackBusy] = useState(false)
  const [trackErr, setTrackErr] = useState('')
  const resumeRef = useRef(null)          // { time, play } — po zmianie ścieżki wróć w to samo miejsce

  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated
  const setTake = useCallback((next) => {
    setTakeState(next)
    onUpdatedRef.current?.(next)
  }, [])

  // Fragment/przebieg taba dochodzi PATCH-em po zatrzymaniu — czasem już po tym,
  // jak karta przestała się odpytywać. Dociągnij go z nowszych danych dnia.
  const fragSig = `${initial.measure_start}-${initial.measure_end}-${initial.tab_timeline?.length || 0}`
  useEffect(() => {
    setTakeState(t => ({
      ...t,
      measure_start: initial.measure_start, measure_end: initial.measure_end, loop: initial.loop,
      bpm: initial.bpm, track_index: initial.track_index, tab_timeline: initial.tab_timeline,
      media_started_at: initial.media_started_at ?? t.media_started_at,
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragSig])

  useEffect(() => {
    const h = (e) => { if (e.detail !== take.id && videoEl && !videoEl.paused) videoEl.pause() }
    window.addEventListener(TAKE_PLAY_EVENT, h)
    return () => window.removeEventListener(TAKE_PLAY_EVENT, h)
  }, [take.id, videoEl])

  const onVideoPlay = () => {
    setTabOpen(true)
    window.dispatchEvent(new CustomEvent(TAKE_PLAY_EVENT, { detail: take.id }))
  }
  const hasTab = !!(take.song_file_url && take.tab_timeline?.length)

  // Przetwarzanie w tle → odpytuj, aż będzie gotowe
  useEffect(() => {
    if (take.status !== 'processing' && take.status !== 'recording') return
    const t = setInterval(async () => {
      try {
        const { data } = await getTake(take.id)
        setTake(data)
      } catch { /* backend chwilowo niedostępny */ }
    }, 2500)
    return () => clearInterval(t)
  }, [take.id, take.status, setTake])

  const patch = async (data) => {
    const { data: next } = await updateTake(take.id, data)
    setTake(next)
  }

  // Auto-sync po sklejeniu zmienia av_offset_ms — suwak idzie za tym
  useEffect(() => { setOffset(take.av_offset_ms) }, [take.av_offset_ms])


  const applyOffset = async () => {
    setPlaying(false)
    await patch({ av_offset_ms: offset })
  }

  const waiting = take.waiting_for || []
  const statusLabel = take.status === 'recording' ? 'Nagrywanie…'
    : take.status === 'failed' ? 'Błąd'
      : waiting.length === 2 ? 'Czekam na obraz i dźwięk…'
        : waiting.includes('audio') ? 'Czekam na dźwięk z wtyczki…'
          : waiting.includes('video') ? 'Czekam na obraz z przeglądarki…'
            : take.status === 'processing' ? 'Sklejanie obrazu z dźwiękiem…' : ''

  const forceProcess = async () => {
    const { data } = await processTake(take.id)
    setTake(data)
  }

  const tracks = take.tracks || []
  const mainTrack = tracks.find(t => t.is_main)
  const chooseTrack = async (id) => {
    setTrackErr('')
    const resume = videoEl ? { time: videoEl.currentTime, play: !videoEl.paused } : null
    if (id === null || id === mainTrack?.id) {
      resumeRef.current = resume
      setTrackId(null); setTrackUrl(null)
      return
    }
    setTrackBusy(true)
    try {
      const { data } = await getTrackVideo(take.id, id)
      resumeRef.current = resume
      setTrackId(id); setTrackUrl(data.url)
      setPlaying(true)
    } catch (e) {
      setTrackErr(e.response?.data?.detail || e.message)
    } finally {
      setTrackBusy(false)
    }
  }
  // Ponowne sklejenie (offset A/V, przycięcie) unieważnia wersje z innymi ścieżkami
  useEffect(() => { setTrackId(null); setTrackUrl(null) }, [take.av_offset_ms, take.video_url])
  const onVideoLoaded = (e) => {
    const r = resumeRef.current
    resumeRef.current = null
    if (!r) return
    e.currentTarget.currentTime = r.time
    if (r.play) e.currentTarget.play().catch(() => {})
  }

  const time = new Date(take.created_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
  const downloads = take.status === 'recording' ? [] : takeDownloads(take)
  const videoKey = `${trackUrl || take.video_url}?o=${take.av_offset_ms}`

  return (
    <div className="jr-take" id={`take-${take.id}`}>
      <div className="jr-take-media">
        {take.video_url && take.status === 'ready' ? (
          playing || !take.thumbnail_url ? (
            <video key={videoKey} ref={setVideoEl} src={videoKey} controls autoPlay={playing}
              preload="metadata" onPlay={onVideoPlay} onLoadedMetadata={onVideoLoaded} />
          ) : (
            <button className="jr-take-thumb" onClick={() => setPlaying(true)}>
              <img src={take.thumbnail_url} alt="" />
              <span className="jr-take-play"><IconVideo /></span>
            </button>
          )
        ) : take.audio_url && take.status === 'ready' ? (
          <div className="jr-take-audio">
            <span className="jr-take-audio-lbl">tylko audio</span>
            <audio ref={setVideoEl} src={take.audio_url} controls preload="metadata" onPlay={onVideoPlay} />
          </div>
        ) : (
          <div className="jr-take-pending">
            {take.status !== 'failed' && <div className="spinner" />}
            <span>{statusLabel}</span>
            {waiting.length > 0 && (
              <button className="jr-btn small ghost" onClick={forceProcess}
                title="Nie czekaj na brakujący kawałek">Złóż bez {waiting.includes('audio') ? 'dźwięku' : 'obrazu'}</button>
            )}
          </div>
        )}
      </div>

      <div className="jr-take-body">
        <div className="jr-take-top">
          {attempt != null && <span className="jr-take-attempt" title="Podejście w tym fragmencie">#{attempt}</span>}
          <input className="jr-take-title" defaultValue={take.title} placeholder="Bez tytułu"
            onBlur={e => e.target.value !== take.title && patch({ title: e.target.value })} />
          <span className="jr-take-meta">
            {time} · {fmtClock(take.duration_seconds)}{take.bpm ? ` · ${take.bpm} BPM` : ''}
          </span>
          <DeleteButton onConfirm={async () => { await deleteTake(take.id); onDeleted(take.id) }} label="Usuń nagranie" />
        </div>

        <div className="jr-take-row">
          <Scale value={take.rating} onChange={v => patch({ rating: v })} symbol="★"
            labels={['słabo', 'tak sobie', 'ok', 'dobrze', 'świetnie']} />
          <ShareButton take={take} />
          {take.duet_with && take.status === 'ready' && (
            <DuetExport payload={{ take_id: take.id, with_uid: take.duet_with }} label="Duet z kolegą: MP4" />
          )}
          {downloads.length > 0 && (
            <span className="jr-take-wavs">
              Pobierz:{' '}
              {downloads.map((w, i) => (
                <span key={w.key}>{i > 0 && ' · '}
                  <a href={w.href} download={w.name} title={`${w.title}\n${w.name}`}>{w.label}</a>
                </span>
              ))}
            </span>
          )}
        </div>

        <textarea className="jr-take-note" rows={2} placeholder="Co poszło dobrze, co poprawić…"
          value={note} onChange={e => setNote(e.target.value)}
          onBlur={() => note !== (take.note || '') && patch({ note })} />

        {tracks.length > 1 && take.status === 'ready' && (
          <div className="jr-take-tracks">
            <span className="jr-take-sync-lbl" title="Każda instancja wtyczki w Element nagrywa swoją ścieżkę (np. DI przed TONE3000, Amp za nim)">
              Dźwięk
            </span>
            <div className="jr-take-trackbtns">
              {tracks.map(t => {
                const on = trackId === null ? t.is_main : trackId === t.id
                return (
                  <button key={t.id} className={`jr-btn small ${on ? '' : 'ghost'}`} disabled={trackBusy || !take.video_url}
                    onClick={() => !on && chooseTrack(t.is_main ? null : t.id)}
                    title={t.is_main ? 'Główna ścieżka (w nagraniu)' : 'Odsłuchaj obraz z tą ścieżką'}>
                    {t.label}{t.is_main ? ' ★' : ''}
                  </button>
                )
              })}
            </div>
            {trackBusy && <span className="muted">sklejam…</span>}
            {trackErr && <span className="jr-take-err bad">{trackErr}</span>}
          </div>
        )}

        {take.has_raw_video && take.status !== 'recording' && (
          <div className="jr-take-sync">
            <span className="jr-take-sync-lbl"
              title="Dźwięk przed obrazem (uderzenie w struny słychać, zanim ręka uderzy) → przesuń w prawo, na plus">
              Synchronizacja A/V <span className="muted">(+ = obraz wcześniej)</span>
            </span>
            <input type="range" min={-1000} max={1000} step={1} value={offset}
              onChange={e => setOffset(Number(e.target.value))} />
            <span className="jr-take-sync-val">{offset > 0 ? '+' : ''}{offset} ms</span>
            <button className="jr-btn small" disabled={offset === take.av_offset_ms || take.status === 'processing'}
              onClick={applyOffset}>Zastosuj</button>
            <button className="jr-btn small ghost" onClick={() => onDefaultOffset(offset)}
              title="Nowe nagrania dostaną to przesunięcie od razu">Ustaw jako domyślne</button>
          </div>
        )}

        {take.error && take.status !== 'processing' && (
          <div className={`jr-take-err ${take.status === 'failed' ? 'bad' : ''}`}>{take.error.split('\n')[0]}</div>
        )}

        {hasTab && take.status === 'ready' && !tabOpen && (
          <button className="jr-btn small ghost jr-take-tabbtn" onClick={() => setTabOpen(true)}
            title="Pokaż nagrany fragment tabu — kursor idzie za nagraniem">
            Pokaż tab ({fragmentLabel(take)})
          </button>
        )}

        <TakeExport take={take} onUpdated={setTake} />
      </div>

      {hasTab && tabOpen && take.status === 'ready' && (
        <div className="jr-take-tab">
          <TakeTabSync take={take} video={videoEl} />
        </div>
      )}
    </div>
  )
}

// Nagłówek fragmentu: liczba podejść, najlepsza ocena, tempo od pierwszego do ostatniego
function FragmentHead({ frag }) {
  const n = frag.takes.length
  const rated = frag.takes.map(t => t.rating).filter(Boolean)
  // Podejścia są od najnowszego — trend tempa liczymy chronologicznie
  const bpms = frag.takes.map(t => t.bpm).filter(Boolean).reverse()
  const firstBpm = bpms[0]
  const lastBpm = bpms[bpms.length - 1]
  return (
    <div className="jr-frag-head">
      <span className="jr-frag-range">
        {fragmentLabel({ measure_start: frag.start, measure_end: frag.end, loop: frag.loop })}
      </span>
      <span className="jr-frag-meta">
        {n} {plural(n, 'podejście', 'podejścia', 'podejść')}
        {rated.length > 0 && <> · najlepsze ★{Math.max(...rated)}</>}
        {firstBpm && (firstBpm === lastBpm ? <> · {firstBpm} BPM</> : <> · {firstBpm} → {lastBpm} BPM</>)}
      </span>
    </div>
  )
}

// ── Pozycje dnia (co ćwiczyłem) ────────────────────────────────────────────
function ItemRow({ item, onChange, onDelete }) {
  const save = (field, raw) => {
    const val = field === 'note' ? raw : (raw === '' ? null : Number(raw))
    if (val !== item[field]) onChange(item.id, { [field]: val })
  }
  return (
    <tr>
      <td className="jr-item-name">
        {item.exercise_name || item.song_title || <span className="muted">—</span>}
        {item.song_title && <span className="jr-tag-song">utwór</span>}
      </td>
      <td><input type="number" min={1} max={400} defaultValue={item.bpm ?? ''} placeholder="–"
        onBlur={e => save('bpm', e.target.value)} /></td>
      <td><input type="number" min={1} max={600} defaultValue={item.minutes ?? ''} placeholder="–"
        onBlur={e => save('minutes', e.target.value)} /></td>
      <td><input className="jr-item-note" defaultValue={item.note} placeholder="notatka"
        onBlur={e => save('note', e.target.value)} /></td>
      <td><DeleteButton onConfirm={() => onDelete(item.id)} /></td>
    </tr>
  )
}

function AddItemForm({ day, exercises, onAdded }) {
  const [kind, setKind] = useState('exercise')
  const [name, setName] = useState('')
  const [songs, setSongs] = useState([])
  const [songId, setSongId] = useState('')
  const [bpm, setBpm] = useState('')
  const [minutes, setMinutes] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  // Utwory: wyszukiwanie w bibliotece po wpisanym tekście
  useEffect(() => {
    if (kind !== 'song') return
    const t = setTimeout(async () => {
      try {
        const { data } = await getSongs({ search: name || undefined })
        setSongs(data.results || data)
      } catch { setSongs([]) }
    }, 250)
    return () => clearTimeout(t)
  }, [kind, name])

  const submit = async (e) => {
    e.preventDefault()
    if (kind === 'exercise' && !name.trim()) return
    if (kind === 'song' && !songId) return
    setBusy(true)
    try {
      const payload = {
        bpm: bpm ? Number(bpm) : null,
        minutes: minutes ? Number(minutes) : null,
        note,
        ...(kind === 'exercise' ? { exercise_name: name.trim() } : { song: Number(songId) }),
      }
      const { data } = await addJournalItem(day, payload)
      onAdded(data)
      setName(''); setSongId(''); setBpm(''); setMinutes(''); setNote('')
    } finally { setBusy(false) }
  }

  return (
    <form className="jr-add" onSubmit={submit}>
      <div className="jr-seg">
        <button type="button" className={kind === 'exercise' ? 'on' : ''} onClick={() => setKind('exercise')}>Ćwiczenie</button>
        <button type="button" className={kind === 'song' ? 'on' : ''} onClick={() => setKind('song')}>Utwór</button>
      </div>
      {kind === 'exercise' ? (
        <>
          <input className="jr-add-name" list="jr-exercises" value={name} onChange={e => setName(e.target.value)}
            placeholder="np. alternate picking, legato, skala…" />
          <datalist id="jr-exercises">
            {exercises.map(x => <option key={x.id} value={x.name} />)}
          </datalist>
        </>
      ) : (
        <>
          <input className="jr-add-search" value={name} onChange={e => setName(e.target.value)} placeholder="szukaj utworu" />
          <select value={songId} onChange={e => setSongId(e.target.value)}>
            <option value="">— wybierz —</option>
            {songs.map(s => <option key={s.id} value={s.id}>{s.title} — {s.artist}</option>)}
          </select>
        </>
      )}
      <input type="number" min={1} max={400} value={bpm} onChange={e => setBpm(e.target.value)} placeholder="BPM" />
      <input type="number" min={1} max={600} value={minutes} onChange={e => setMinutes(e.target.value)} placeholder="min" />
      <input className="jr-add-note" value={note} onChange={e => setNote(e.target.value)} placeholder="notatka" />
      <button className="jr-btn" disabled={busy}>Dodaj</button>
    </form>
  )
}

// ── Widok dnia ─────────────────────────────────────────────────────────────
function DayView({ day, exercises, takesVersion, focusTake, onChanged, onExercisesChanged, onDefaultOffset }) {
  const [data, setData] = useState(null)
  const [entry, setEntry] = useState(null)
  const [saveState, setSaveState] = useState('')
  const saveTimer = useRef(null)
  const pending = useRef({})

  const load = useCallback(async () => {
    const { data } = await getJournalDay(day)
    setData(data)
    setEntry(data.entry)
  }, [day])

  useEffect(() => { setData(null); load() }, [load])

  // Dociągnij nowe take'i (co chwilę i od razu po REC/STOP). Nie ruszamy wpisu ani
  // pozycji, żeby nie nadpisać tego, co właśnie piszesz; istniejące take'i odpytują się same.
  const refreshTakes = useCallback(async () => {
    try {
      const { data: fresh } = await getJournalDay(day)
      setData(d => {
        if (!d) return d
        // Fragment i przebieg taba dochodzą po zatrzymaniu take'a — też odśwież
        const sig = (x) => `${x.id}:${x.status}:${x.measure_start}:${x.measure_end}:${x.tab_timeline?.length || 0}`
        const known = new Map(d.takes.map(x => [x.id, x]))
        const changed = fresh.takes.some(x => !known.has(x.id) || sig(known.get(x.id)) !== sig(x))
        if (!changed && fresh.sessions.length === d.sessions.length) return d
        return { ...d, minutes: fresh.minutes, sessions: fresh.sessions,
          takes: fresh.takes.map(x => {
            const k = known.get(x.id)
            return k && sig(k) === sig(x) ? k : x
          }) }
      })
    } catch { /* offline */ }
  }, [day])

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') refreshTakes() }, 8000)
    return () => clearInterval(t)
  }, [refreshTakes])

  useEffect(() => { if (takesVersion) refreshTakes() }, [takesVersion, refreshTakes])

  const flush = useCallback(async () => {
    const payload = pending.current
    pending.current = {}
    if (!Object.keys(payload).length) return
    setSaveState('zapisywanie…')
    try {
      await saveJournalDay(day, payload)
      setSaveState('zapisano')
      onChanged()
    } catch { setSaveState('błąd zapisu') }
  }, [day, onChanged])

  // Zapisz zaległości przy zmianie dnia / wyjściu
  useEffect(() => () => { clearTimeout(saveTimer.current); flush() }, [flush])

  const edit = (field, value, immediate = false) => {
    setEntry(e => ({ ...e, [field]: value }))
    pending.current[field] = value
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(flush, immediate ? 0 : 800)
  }

  const changeItem = async (id, patch) => {
    const { data: item } = await updateJournalItem(id, patch)
    setData(d => ({ ...d, items: d.items.map(i => (i.id === id ? item : i)) }))
    onChanged()
  }
  const removeItem = async (id) => {
    await deleteJournalItem(id)
    setData(d => ({ ...d, items: d.items.filter(i => i.id !== id) }))
    onChanged()
  }

  // Wynik wyszukiwania kliknięty → przewiń do take'a i mignij nim (gdy już jest w DOM-ie)
  const loaded = !!data
  useEffect(() => {
    if (!loaded || !focusTake) return
    const el = document.getElementById(`take-${focusTake.id}`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.remove('jr-take--found')
    void el.offsetWidth
    el.classList.add('jr-take--found')
  }, [loaded, focusTake])

  if (!data || !entry) return <div className="jr-day jr-loading"><div className="spinner" /></div>

  const totalBpmItems = data.items.filter(i => i.bpm).length

  return (
    <div className="jr-day">
      <header className="jr-day-head">
        <div>
          <h2 className="jr-day-title">{fmtDayLong(day)}</h2>
          <div className="jr-day-sub">
            {fmtMinutes(data.minutes)} gry
            {data.takes.length > 0 && <> · {data.takes.length} nagr.</>}
            {data.sessions.length > 0 && <> · {data.sessions.length} sesji z tabów</>}
            {saveState && <span className="jr-save">{saveState}</span>}
          </div>
        </div>
        <div className="jr-day-scales">
          <label>Nastrój <Scale value={entry.mood} onChange={v => edit('mood', v, true)}
            labels={['fatalnie', 'słabo', 'ok', 'dobrze', 'super']} /></label>
          <label>Energia <Scale value={entry.energy} onChange={v => edit('energy', v, true)}
            labels={['brak', 'mało', 'średnio', 'dużo', 'pełna']} /></label>
        </div>
      </header>

      <input className="jr-entry-title" value={entry.title} onChange={e => edit('title', e.target.value)}
        placeholder="Temat dnia, np. „Szybkość w legato”" />

      <textarea className="jr-notes" rows={5} value={entry.notes} onChange={e => edit('notes', e.target.value)}
        placeholder="Jak poszło? Co działało, co nie, na co zwrócić uwagę jutro…" />

      <input className="jr-tags" value={entry.tags} onChange={e => edit('tags', e.target.value)}
        placeholder="tagi po przecinku: rozgrzewka, metal, improwizacja" />

      <section className="jr-section">
        <h3 className="jr-section-title">Co ćwiczyłem</h3>
        {data.items.length > 0 && (
          <table className="jr-items">
            <thead><tr><th>Ćwiczenie / utwór</th><th>BPM</th><th>min</th><th>Notatka</th><th /></tr></thead>
            <tbody>
              {data.items.map(i => <ItemRow key={i.id} item={i} onChange={changeItem} onDelete={removeItem} />)}
            </tbody>
          </table>
        )}
        <AddItemForm day={day} exercises={exercises} onAdded={item => {
          setData(d => ({ ...d, items: [...d.items, item] }))
          onChanged(); onExercisesChanged()
        }} />
        {totalBpmItems === 0 && data.items.length > 0 && (
          <p className="jr-hint">Wpisz BPM, a w zakładce postępu zobaczysz, jak rośnie tempo.</p>
        )}
      </section>

      <section className="jr-section">
        <h3 className="jr-section-title">Nagrania</h3>
        {data.takes.length === 0 ? (
          <p className="jr-empty">
            Brak nagrań. Włącz kamerę u góry i wciśnij REC (klawisz R albo footswitch we wtyczce)
            — albo włącz AUTO-REC na tabie (klawisz K), wtedy każde Play nagra się samo.
          </p>
        ) : (
          groupTakes(data.takes).map(g => {
            const count = g.fragments.reduce((a, f) => a + f.takes.length, 0)
            return (
              <div className="jr-tg" key={g.key}>
                <div className="jr-tg-head">
                  {g.songId
                    ? <Link className="jr-tg-title" to={`/player/${g.songId}`} title="Otwórz tab w playerze">{g.title}</Link>
                    : <span className="jr-tg-title">{g.title}</span>}
                  {g.artist && <span className="muted">— {g.artist}</span>}
                  <span className="jr-tg-count">{count} nagr.</span>
                </div>
                {g.fragments.map(f => (
                  <div className={`jr-frag ${g.songId ? '' : 'jr-frag--plain'}`} key={f.key}>
                    {g.songId && <FragmentHead frag={f} />}
                    <div className="jr-takes">
                      {f.takes.map((t, i) => (
                        <TakeCard key={t.id} take={t} attempt={g.songId ? attemptNumber(f, i) : null}
                          onDefaultOffset={onDefaultOffset}
                          onUpdated={next => setData(d => ({
                            ...d, takes: d.takes.map(x => (x.id === next.id ? next : x)),
                          }))}
                          onDeleted={id => { setData(d => ({ ...d, takes: d.takes.filter(x => x.id !== id) })); onChanged() }} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          })
        )}
      </section>

      {data.sessions.length > 0 && (
        <section className="jr-section">
          <h3 className="jr-section-title">Sesje z tabulatur</h3>
          <ul className="jr-sessions">
            {data.sessions.map(s => (
              <li key={s.id}>
                <Link to={`/player/${s.song}`}>{s.song_title}</Link>
                <span className="muted"> — {s.song_artist}</span>
                <span className="jr-sess-meta">
                  {new Date(s.started_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
                  {' · '}{fmtMinutes(Math.round((s.duration_seconds || 0) / 60))}
                  {s.bpm_percent != null && <> · {Math.round(s.bpm_percent)}% tempa</>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

// ── Postęp ćwiczenia (wykres SVG) ──────────────────────────────────────────
function ProgressChart({ points }) {
  const pts = points.filter(p => p.bpm)
  if (pts.length === 0) return <p className="jr-empty">Brak wpisów z BPM dla tego ćwiczenia.</p>
  const W = 600, H = 200, P = { l: 36, r: 12, t: 12, b: 26 }
  const t0 = parseKey(pts[0].date).getTime()
  const t1 = parseKey(pts[pts.length - 1].date).getTime()
  const span = Math.max(t1 - t0, 86400000)
  const bpms = pts.map(p => p.bpm)
  const lo = Math.floor((Math.min(...bpms) - 5) / 10) * 10
  const hi = Math.ceil((Math.max(...bpms) + 5) / 10) * 10
  const x = (k) => P.l + ((parseKey(k).getTime() - t0) / span) * (W - P.l - P.r)
  const y = (b) => P.t + (1 - (b - lo) / (hi - lo)) * (H - P.t - P.b)
  const ticks = []
  for (let b = lo; b <= hi; b += Math.max(10, Math.round((hi - lo) / 4 / 10) * 10)) ticks.push(b)
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.bpm).toFixed(1)}`).join(' ')

  return (
    <svg className="jr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Tempo w czasie">
      {ticks.map(b => (
        <g key={b}>
          <line x1={P.l} x2={W - P.r} y1={y(b)} y2={y(b)} className="jr-chart-grid" />
          <text x={P.l - 6} y={y(b) + 4} className="jr-chart-lbl" textAnchor="end">{b}</text>
        </g>
      ))}
      <path d={line} className="jr-chart-line" />
      {pts.map(p => (
        <circle key={p.date} cx={x(p.date)} cy={y(p.bpm)} r={3.5} className="jr-chart-dot">
          <title>{fmtDayShort(p.date)}: {p.bpm} BPM{p.minutes ? `, ${p.minutes} min` : ''}</title>
        </circle>
      ))}
      <text x={P.l} y={H - 6} className="jr-chart-lbl">{fmtDayShort(pts[0].date)}</text>
      {pts.length > 1 && (
        <text x={W - P.r} y={H - 6} className="jr-chart-lbl" textAnchor="end">{fmtDayShort(pts[pts.length - 1].date)}</text>
      )}
    </svg>
  )
}

function ExerciseProgress({ exercises }) {
  const [id, setId] = useState('')
  const [data, setData] = useState(null)
  useEffect(() => {
    if (!id && exercises.length) setId(String(exercises[0].id))
  }, [exercises, id])
  useEffect(() => {
    if (!id) return
    getExerciseProgress(id).then(r => setData(r.data)).catch(() => setData(null))
  }, [id])

  if (!exercises.length) {
    return <div className="jr-day"><p className="jr-empty">Dodaj ćwiczenie w którymś dniu, żeby śledzić postęp.</p></div>
  }
  return (
    <div className="jr-day">
      <header className="jr-day-head">
        <h2 className="jr-day-title">Postęp</h2>
        <select className="jr-ex-select" value={id} onChange={e => setId(e.target.value)}>
          {exercises.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </header>
      {data && (
        <>
          <div className="jr-stats">
            <div><span className="jr-stat-val">{data.best_bpm ?? '–'}</span><span className="jr-stat-lbl">najlepsze BPM</span></div>
            <div><span className="jr-stat-val">{fmtMinutes(data.total_minutes)}</span><span className="jr-stat-lbl">łącznie</span></div>
            <div><span className="jr-stat-val">{data.points.length}</span><span className="jr-stat-lbl">dni</span></div>
          </div>
          <ProgressChart points={data.points} />
        </>
      )}
    </div>
  )
}

// ── Strona ─────────────────────────────────────────────────────────────────
export default function JournalPage() {
  const [params, setParams] = useSearchParams()
  const [summary, setSummary] = useState(null)
  const [exercises, setExercises] = useState([])
  const [month, setMonth] = useState(() => new Date())
  const [takesVersion, setTakesVersion] = useState(0)
  const [toast, setToast] = useState('')
  const view = params.get('v') || 'day'

  const today = summary?.today || keyOf(new Date())
  const selected = params.get('d') || today

  const loadSummary = useCallback(async () => {
    const end = new Date(month.getFullYear(), month.getMonth() + 1, 0)
    const realToday = keyOf(new Date())
    const to = keyOf(end) < realToday ? keyOf(end) : realToday
    // Lista dni: ostatnie 120 dni do końca oglądanego miesiąca
    const from = keyOf(new Date(parseKey(to).getTime() - 119 * 86400000))
    const { data } = await getJournal({ from, to })
    setSummary(data)
  }, [month])

  const loadExercises = useCallback(() => {
    getExercises().then(r => setExercises(r.data)).catch(() => {})
  }, [])

  useEffect(() => { loadSummary() }, [loadSummary])
  useEffect(() => { loadExercises() }, [loadExercises])

  // REC/STOP albo wysłany obraz → odśwież listę take'ów i podsumowanie dni
  const onTakeChanged = useCallback(() => {
    setTakesVersion(v => v + 1)
    loadSummary()
  }, [loadSummary])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2500)
    return () => clearTimeout(t)
  }, [toast])

  const daysByKey = useMemo(
    () => Object.fromEntries((summary?.days || []).map(d => [d.date, d])),
    [summary],
  )

  // Szukanie nagrań po tytułach (wszystkie dni); wyniki zastępują listę dni
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(null)
  const [focusTake, setFocusTake] = useState(null)
  const q = query.trim()
  useEffect(() => {
    if (!q) { setFound(null); return }
    let live = true
    const t = setTimeout(() => {
      searchTakes(q).then(r => live && setFound(r.data)).catch(() => live && setFound([]))
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [q, takesVersion])
  const openFound = (t) => {
    setFocusTake({ id: t.id })   // nowy obiekt → przewija też przy ponownym kliknięciu
    setParams({ d: keyOf(new Date(t.created_at)) })
  }

  const select = (k) => { setFocusTake(null); setParams({ d: k }) }
  const setView = (v) => setParams(v === 'day' ? { d: selected } : { v })

  const setDefaultOffset = async (ms) => {
    await saveCaptureSettings({ default_av_offset_ms: ms })
    setToast(`Domyślne przesunięcie: ${ms} ms`)
  }

  return (
    <div className="jr-page">
      <div className="jr-hero">
        <h1 className="jr-heading"><IconBook /> Dziennik</h1>
        <div className="jr-hero-right">
          {summary && summary.streak_days > 0 && (
            <span className="jr-streak"><IconFire /> {summary.streak_days} {summary.streak_days === 1 ? 'dzień' : 'dni'} z rzędu</span>
          )}
        </div>
      </div>

      <div className="jr-layout">
        <aside className="jr-side">
          <div className="jr-seg wide">
            <button className={view === 'day' ? 'on' : ''} onClick={() => setView('day')}>Dzień</button>
            <button className={view === 'progress' ? 'on' : ''} onClick={() => setView('progress')}>Postęp</button>
          </div>

          <MonthCalendar month={month} onMonth={setMonth} daysByKey={daysByKey}
            selected={view === 'day' ? selected : null} today={today} onSelect={select} />

          {selected !== today && view === 'day' && (
            <button className="jr-btn ghost wide" onClick={() => select(today)}><IconChevronLeft /> Dzisiaj</button>
          )}

          <div className="jr-search">
            <input type="search" value={query} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => e.key === 'Escape' && setQuery('')}
              placeholder="Szukaj nagrań (tytuł, utwór)…" />
          </div>

          {q ? (
            <ul className="jr-daylist">
              {found === null && <li className="jr-empty">Szukam…</li>}
              {found?.length === 0 && <li className="jr-empty">Nic nie znaleziono.</li>}
              {found?.map(t => {
                const d = new Date(t.created_at)
                const k = keyOf(d)
                return (
                  <li key={t.id}>
                    <button className={view === 'day' && k === selected && focusTake?.id === t.id ? 'sel' : ''}
                      onClick={() => openFound(t)} title="Przejdź do nagrania">
                      <span className="jr-dl-date">
                        {fmtDayShort(k)} {d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className="jr-dl-meta">
                        {t.bpm ? `${t.bpm} BPM` : ''}{t.rating ? ` ★${t.rating}` : ''}
                      </span>
                      <span className="jr-dl-title jr-found-title">
                        {t.song_title || t.title || 'Bez tytułu'}
                        {t.song_title && t.measure_start != null && <> · {fragmentLabel(t)}</>}
                        {t.song_title && t.title && <> · {t.title}</>}
                      </span>
                    </button>
                  </li>
                )
              })}
              {found?.length === 100 && <li className="jr-empty">Pierwsze 100 — zawęź wyszukiwanie.</li>}
            </ul>
          ) : (
          <ul className="jr-daylist">
            {(summary?.days || []).slice(0, 40).map(d => (
              <li key={d.date}>
                <button className={d.date === selected && view === 'day' ? 'sel' : ''} onClick={() => select(d.date)}>
                  <span className="jr-dl-date">{fmtDayShort(d.date)}</span>
                  <span className="jr-dl-title">{d.title || (d.has_notes ? 'notatka' : '')}</span>
                  <span className="jr-dl-meta">
                    {fmtMinutes(d.minutes)}{d.takes > 0 && <> · <IconVideo /> {d.takes}</>}
                  </span>
                </button>
              </li>
            ))}
            {summary && summary.days.length === 0 && <li className="jr-empty">Jeszcze pusto.</li>}
          </ul>
          )}
        </aside>

        <div className="jr-main">
          {/* Poza DayView, żeby zmiana dnia nie przerywała nagrania */}
          <CameraRecorder onTakeUploaded={onTakeChanged} />
          {view === 'progress' ? (
            <ExerciseProgress exercises={exercises} />
          ) : (
            <DayView key={selected} day={selected} exercises={exercises} takesVersion={takesVersion}
              focusTake={focusTake} onChanged={loadSummary} onExercisesChanged={loadExercises} onDefaultOffset={setDefaultOffset} />
          )}
        </div>
      </div>

      {toast && <div className="jr-toast">{toast}</div>}
    </div>
  )
}
