import { useEffect, useMemo, useRef, useState } from 'react'
import './AlphaTabPlayer.css'
import KeyboardShortcutsModal from './KeyboardShortcutsModal'
import RecordingPanel from './RecordingPanel'
import RiffsModal from './RiffsModal'
import AutoTakeRecorder from './AutoTakeRecorder'
import PlayerMoreMenu from './PlayerMoreMenu'
import ChallengeStrip from './coop/ChallengeStrip'
import { useCoop } from '../context/CoopContext'
import { toggleAutoTakePanel, togglePreviewHidden, useAutoTakePanelHidden } from '../hooks/useCameraCapture'
import { IconPlay, IconPause, IconStop, IconDrum, IconReset, IconLoop, IconClose, IconWarning, IconMusicNote, IconTrash } from './icons'
import { paintBarHeat, clearBarHeat, paintLoopRange, paintBarNotes, BAR_NOTE_CLASS } from './barHeatOverlay'
import { barAt, barStart, playOrder, rangeTicks } from '../utils/barTimeline'
import { RAMP_GRADIENT_CSS, makeIntensityAt, songProgress, LEARNED_PLAYS } from '../utils/practiceHeat'
import { getCoopSongHeat, getCoopSongPeerTakes } from '../api/coop'
import { useAuth } from '../context/AuthContext'
import { usePlayer } from '../context/PlayerContext'
import { createBackingAudio } from '../utils/backingAudio'
import { makeTakeMapper, takeLabel } from '../utils/duetAudio'
import { barsLabel } from '../utils/playerLink'
import { canEditStaff, useTabEditor } from '../hooks/useTabEditor'
import TabEditPanel from './TabEditPanel'
import TabView from '../tabengine/TabView'
import { canRender } from '../tabengine/layout'
import { toggleOwnEngine, useOwnEngine } from '../tabengine/useOwnEngine'
import { startSession, endSession, getSavedLoops, createSavedLoop, deleteSavedLoop, getBarNotes, saveBarNote } from '../api/practice'

const BPM_MIN = 20
const BPM_MAX = 300
const ALPHATAB_METRONOME_EVENT_TYPE = 242
// Rozdzielczość MIDI alphaTab: ticków na ćwierćnutę
const ALPHATAB_QUARTER_TICKS = 960

// Mapa takt → ile razy zagrany, spakowana w zakresy sąsiednich taktów o tej
// samej liczbie przejść. Backend trzyma to jako LoopEventy (takt od–do × ile),
// więc jedno przegranie utworu to zwykle jeden wpis, a nie sto.
function barCountsToEvents(counts) {
  const entries = [...counts.entries()]
    .filter(([bar, count]) => bar > 0 && count > 0)
    .sort((a, b) => a[0] - b[0])

  const events = []
  let run = null
  for (const [bar, count] of entries) {
    if (run && bar === run.measure_end + 1 && count === run.loop_count) {
      run.measure_end = bar
    } else {
      run = { measure_start: bar, measure_end: bar, loop_count: count }
      events.push(run)
    }
  }
  return events
}

// Klawisze, przy których przytrzymanie ma sens (regulacja wartości / przewijanie).
// Reszta to przełączniki — tam auto-powtarzanie tylko miga stanem.
const REPEATABLE_KEYS = new Set([
  '=', '+', '-', '_', '[', ']', '{', '}',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
])

// ── Web Audio metronome ────────────────────────────────────────────────────
// `when` (opcjonalne) — czas audioCtx, na który zaplanować klik (sec).
// Wspólne wyjście klików: limiter przed głośnikami. Głośność metronomu idzie
// powyżej 100%, więc bez niego głośne kliki by przesterowały (twardy clip).
const clickOutByCtx = new WeakMap()

function clickOut(audioCtx) {
  let out = clickOutByCtx.get(audioCtx)
  if (!out) {
    out = audioCtx.createDynamicsCompressor()
    out.threshold.value = -3
    out.knee.value = 0
    out.ratio.value = 20
    out.attack.value = 0
    out.release.value = 0.05
    out.connect(audioCtx.destination)
    clickOutByCtx.set(audioCtx, out)
  }
  return out
}

function playClick(audioCtx, isAccent, volume, when) {
  if (!audioCtx) return
  if (audioCtx.state === 'suspended') audioCtx.resume()

  const startAt = when ?? audioCtx.currentTime
  const duration = isAccent ? 0.06 : 0.045
  const freq = isAccent ? 1050 : 580
  const gainPeak = volume * (isAccent ? 1.0 : 0.55)

  const osc = audioCtx.createOscillator()
  const gain = audioCtx.createGain()

  osc.type = isAccent ? 'triangle' : 'sine'
  osc.frequency.setValueAtTime(freq, startAt)
  osc.frequency.exponentialRampToValueAtTime(freq * 0.4, startAt + duration)

  gain.gain.setValueAtTime(gainPeak, startAt)
  gain.gain.exponentialRampToValueAtTime(0.001, startAt + duration)

  osc.connect(gain)
  gain.connect(clickOut(audioCtx))
  osc.start(startAt)
  osc.stop(startAt + duration + 0.005)
}

// Odliczanie 1·2·3·4 — inna barwa niż metronom, żeby było słychać, kiedy kończy
// się odliczanie i rusza muzyka. Coś jak pałeczki stuknięte o siebie: krótki
// szum przez wąski pasmowy filtr + wysoki ton, zamiast „piknięcia” metronomu.
function playCountInClick(audioCtx, isAccent, volume, when) {
  if (!audioCtx) return []
  if (audioCtx.state === 'suspended') audioCtx.resume()

  const startAt = when ?? audioCtx.currentTime
  const duration = 0.035
  const freq = isAccent ? 2600 : 2100
  const gainPeak = volume * (isAccent ? 1.0 : 0.7)

  // szum — „drewniany” atak
  const len = Math.ceil(audioCtx.sampleRate * duration)
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
  const noise = audioCtx.createBufferSource()
  noise.buffer = buf
  const bp = audioCtx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.frequency.setValueAtTime(freq, startAt)
  bp.Q.setValueAtTime(6, startAt)
  const noiseGain = audioCtx.createGain()
  noiseGain.gain.setValueAtTime(gainPeak * 1.6, startAt)
  noiseGain.gain.exponentialRampToValueAtTime(0.001, startAt + duration)
  noise.connect(bp)
  bp.connect(noiseGain)
  noiseGain.connect(clickOut(audioCtx))

  // ton pod szumem — daje wysokość (akcent na „1” wyżej)
  const osc = audioCtx.createOscillator()
  osc.type = 'square'
  osc.frequency.setValueAtTime(freq / 2, startAt)
  const oscGain = audioCtx.createGain()
  oscGain.gain.setValueAtTime(gainPeak * 0.35, startAt)
  oscGain.gain.exponentialRampToValueAtTime(0.001, startAt + duration * 0.8)
  osc.connect(oscGain)
  oscGain.connect(clickOut(audioCtx))

  noise.start(startAt)
  noise.stop(startAt + duration + 0.005)
  osc.start(startAt)
  osc.stop(startAt + duration + 0.005)
  // Kliki są zaplanowane z wyprzedzeniem — zwracamy źródła, żeby pauza
  // w trakcie odliczania mogła je uciszyć
  return [noise, osc]
}

// O ile sekund odsunąć klik, żeby trafił w moment, w którym zdarzenie MIDI
// naprawdę zabrzmi. `bpm` to tempo, w którym utwór faktycznie gra.
// Zwraca 0, gdy zdarzenie już minęło albo brakuje danych.
const MAX_CLICK_DELAY = 0.5

function clickDelayFromTicks(tickDiff, bpm) {
  if (!bpm || !(tickDiff > 0)) return 0
  const ticksPerSecond = (ALPHATAB_QUARTER_TICKS * bpm) / 60
  return Math.min(tickDiff / ticksPerSecond, MAX_CLICK_DELAY)
}

// ── Pamięć ostatnio wybranej ścieżki dla utworu ─────────────────────────────
// Zapis: number = indeks ścieżki, null = 'all'. Brak klucza → użyj domyślnej.
const TRACK_STORAGE_KEY = 'guitarTab.selectedTrackBySong'

// Zwraca { value: number | null } gdy istnieje wpis, albo null gdy brak.
function loadSavedTrackIndex(songId) {
  try {
    const raw = localStorage.getItem(TRACK_STORAGE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw)
    const key = String(songId)
    if (!(key in map)) return null
    const v = map[key]
    if (v === null) return { value: null }
    if (typeof v === 'number' && v >= 0) return { value: v }
    return null
  } catch {
    return null
  }
}

function saveTrackIndex(songId, idx) {
  try {
    const raw = localStorage.getItem(TRACK_STORAGE_KEY)
    const map = raw ? JSON.parse(raw) : {}
    map[String(songId)] = idx
    localStorage.setItem(TRACK_STORAGE_KEY, JSON.stringify(map))
  } catch {}
}

// ── Solo: słyszalna tylko wybrana ścieżka ──────────────────────────────────
// Globalna preferencja (nie per utwór) — 'true' / brak klucza.
const SOLO_STORAGE_KEY = 'guitarTab.soloSelectedTrack'

function loadSoloPref() {
  try {
    return localStorage.getItem(SOLO_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function saveSoloPref(on) {
  try { localStorage.setItem(SOLO_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// ── Podkład: wybrana ścieżka wyciszona, gra reszta zespołu ─────────────────
// Odwrotność sola — patrzysz na swoją tabulaturę, słyszysz backing z syntezatora.
// Globalna preferencja (nie per utwór) — 'true' / brak klucza.
const BACKING_STORAGE_KEY = 'guitarTab.backingTrack'

function loadBackingPref() {
  try {
    return localStorage.getItem(BACKING_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function saveBackingPref(on) {
  try { localStorage.setItem(BACKING_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// ── Głośność (globalnie) i tempo (per utwór) ───────────────────────────────
const MASTER_VOLUME_STORAGE_KEY = 'guitarTab.masterVolume'
const METRO_VOLUME_STORAGE_KEY = 'guitarTab.metronomeVolume'
const METRO_ON_STORAGE_KEY = 'guitarTab.metronomeOn'
const BPM_STORAGE_KEY = 'guitarTab.bpmBySong'
const DUET_VOLUME_STORAGE_KEY = 'guitarTab.duetVolume'

// Głośność ścieżek do 200%, suwak kwadratowy: dół skali drobniejszy (ciszej
// da się ustawić precyzyjnie), 100% wypada na ~70% suwaka.
const MASTER_VOLUME_MAX = 2
const volToPos = (v) => Math.sqrt(Math.max(0, v) / MASTER_VOLUME_MAX)
const posToVol = (p) => Math.round(MASTER_VOLUME_MAX * p * p * 1000) / 1000

// Metronom może iść ponad 100% — przy głośnym podkładzie/gitarze 1.0 to za mało.
const METRO_VOLUME_MAX = 3

function loadVolume(key, max = 1) {
  try {
    const raw = parseFloat(localStorage.getItem(key))
    return isNaN(raw) ? 1 : Math.max(0, Math.min(max, raw))
  } catch {
    return 1
  }
}

function saveVolume(key, v) {
  try { localStorage.setItem(key, String(v)) } catch {}
}

// Włącznik metronomu — globalny, przeżywa zmianę utworu i odświeżenie strony.
function loadMetroOnPref() {
  try {
    return localStorage.getItem(METRO_ON_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function saveMetroOnPref(on) {
  try { localStorage.setItem(METRO_ON_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// Zapamiętane tempo ćwiczenia — wracasz do utworu i masz to samo BPM co ostatnio.
// Zwraca liczbę albo null (brak wpisu / śmieci).
function loadSavedBpm(songId) {
  if (songId == null) return null
  try {
    const raw = localStorage.getItem(BPM_STORAGE_KEY)
    if (!raw) return null
    const v = JSON.parse(raw)[String(songId)]
    return typeof v === 'number' && v >= BPM_MIN && v <= BPM_MAX ? v : null
  } catch {
    return null
  }
}

function saveBpm(songId, bpm) {
  if (songId == null) return
  try {
    const raw = localStorage.getItem(BPM_STORAGE_KEY)
    const map = raw ? JSON.parse(raw) : {}
    map[String(songId)] = bpm
    localStorage.setItem(BPM_STORAGE_KEY, JSON.stringify(map))
  } catch {}
}

// ── Odliczanie przed startem pętli ─────────────────────────────────────────
const COUNT_IN_STORAGE_KEY = 'guitarTab.loopCountIn'

function loadCountInPref() {
  try {
    return localStorage.getItem(COUNT_IN_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function saveCountInPref(on) {
  try { localStorage.setItem(COUNT_IN_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// ── AUTO-REC: każde Play = take wideo do dziennika ─────────────────────────
const AUTO_TAKE_STORAGE_KEY = 'guitarTab.autoTake'

function loadAutoTakePref() {
  try { return localStorage.getItem(AUTO_TAKE_STORAGE_KEY) === 'true' } catch { return false }
}

function saveAutoTakePref(on) {
  try { localStorage.setItem(AUTO_TAKE_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// ── Kolorowanie ostatnio ćwiczonych taktów na tabulaturze ──────────────────
const BAR_HEAT_STORAGE_KEY = 'guitarTab.barHeat'

function loadBarHeatPref() {
  try {
    // domyślnie WŁĄCZONE — cały sens tej funkcji to widzieć ślady bez klikania
    return localStorage.getItem(BAR_HEAT_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

function saveBarHeatPref(on) {
  try { localStorage.setItem(BAR_HEAT_STORAGE_KEY, on ? 'true' : 'false') } catch {}
}

// ── Zastój na jednej pętli ─────────────────────────────────────────────────
// Po tylu minutach grania tego samego zakresu w jednej sesji wyskakuje
// przypomnienie, że reszta utworu czeka. Liczy się tylko czas, gdy pętla
// faktycznie gra (z odliczaniem między okrążeniami), nie pauzy.
const STUCK_MINUTES = 8
const STUCK_SNOOZE_MINUTES = 5

function formatMinSec(secs) {
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// Ustawia miks wg trybu: solo → słychać tylko wybraną ścieżkę,
// podkład → słychać wszystko POZA wybraną (grasz ją sam na żywo).
// idx === null (wszystkie ścieżki) → oba tryby bez sensu, czyścimy.
function applyMixToApi(at, score, solo, backing, idx) {
  if (!at || !score?.tracks?.length) return
  const tracks = [...score.tracks]
  try {
    at.changeTrackSolo(tracks, false)
    at.changeTrackMute(tracks, false)
    if (idx == null || !tracks[idx]) return
    if (solo) at.changeTrackSolo([tracks[idx]], true)
    else if (backing) at.changeTrackMute([tracks[idx]], true)
  } catch {}
}

// ── Component ──────────────────────────────────────────────────────────────
export default function AlphaTabPlayer({ fileUrl, songId, songTitle, stats, onStatsChange, countInApiRef, onCountInChange, backing, backingYt, canEdit, onTabSaved, preset, moreItems, onChallenge }) {
  // Backing track z YT: { audioUrl, syncPoints } albo null. Tab gra normalnie (syntezator
  // wyciszony), a audio filmu idzie za kursorem — patrz utils/backingAudio.js.
  const backingRef = useRef(backing)
  backingRef.current = backing
  const backingAudioRef = useRef(null)
  const containerRef = useRef(null)
  const apiRef = useRef(null)
  const originalBpmRef = useRef(null)
  const metronomeOnRef = useRef(loadMetroOnPref())
  const metronomeVolumeRef = useRef(loadVolume(METRO_VOLUME_STORAGE_KEY, METRO_VOLUME_MAX))
  const audioCtxRef = useRef(null)

  // Bar positions: array of { index: number, start: number (tick) }
  const barPositionsRef = useRef([])
  // Takty w kolejności grania (z repetycjami) — wszystko, co przelicza takt ↔ tick, idzie tędy
  const orderRef = useRef({ key: null, bars: null, list: [] })
  const getOrder = () => {
    const at = apiRef.current
    const o = orderRef.current
    const key = at?.tickCache ?? null
    if (o.key !== key || o.bars !== barPositionsRef.current) {
      orderRef.current = { key, bars: barPositionsRef.current, list: playOrder(key, at?.score, barPositionsRef.current) }
    }
    return orderRef.current.list
  }
  // Własny silnik tabów (eksperyment, G): rysuje zamiast alphaTaba, który dalej wczytuje plik i gra.
  // engineRef = null, gdy widać alphaTab.
  const ownEngine = useOwnEngine()
  const [engineScore, setEngineScore] = useState(null)
  const engineRef = useRef(null)
  const scrollToCursorRef = useRef(null)
  scrollToCursorRef.current = () => {
    if (engineRef.current) { engineRef.current.scrollToCursor(); return }
    try { apiRef.current?.scrollToCursor?.() } catch {}
  }
  const barStartTick = (bar) => barStart(getOrder(), bar, loopOnRef.current ? apiRef.current?.playbackRange : null)

  // Refy do użycia w handlerze klawiszy (bez stale closures)
  const readyRef = useRef(false)
  const bpmRef = useRef(null)
  const masterVolumeRef = useRef(loadVolume(MASTER_VOLUME_STORAGE_KEY, MASTER_VOLUME_MAX))
  const loopOnRef = useRef(false)
  const loopStartRef = useRef(1)
  const loopEndRef = useRef(1)
  const totalBarsRef = useRef(0)
  const soloTrackRef = useRef(false)
  const backingTrackRef = useRef(false)
  const selectedTrackIndexRef = useRef(null)

  // Odliczanie przed startem pętli
  const countInOnRef = useRef(false)
  const countInTimerRef = useRef(null)
  const countInSourcesRef = useRef([])
  const requestPlayPauseRef = useRef(null)
  const startCountInRef = useRef(null)
  const cancelCountInRef = useRef(null)
  // Refy na funkcje — aktualizowane przy każdym renderze
  const applyBpmRef = useRef(null)
  const toggleSoloRef = useRef(null)
  const toggleBackingRef = useRef(null)
  const toggleDuetRef = useRef(null)
  const toggleCountInRef = useRef(null)
  const getAudioCtxRef = useRef(null)
  const toggleLoopRef = useRef(null)
  const clearLoopRef = useRef(null)
  const applyLoopRangeRef = useRef(null)
  const seekToBarRef = useRef(null)

  // Otwarte okna — przy nich klawisze należą do okna, nie do playera
  const showShortcutsRef = useRef(false)
  const showRiffsRef = useRef(false)
  const showSavedLoopsRef = useRef(false)
  const showMoreRef = useRef(false)

  // Gest myszy na tabulaturze: { bar, beat, moved } od mousedown do mouseup
  const dragRef = useRef(null)
  // Takt ostatniego kliku/dragu — od niego Shift+klik zaznacza zakres (gdy pętla off)
  const selectAnchorRef = useRef(null)
  const handleTabClickRef = useRef(null)
  const setLoopRangeRef = useRef(null)
  const repaintLoopRangeRef = useRef(null)

  // Aktualnie grany takt (1-indexed) — używany do pętli "od bieżącego taktu"
  const currentBarRef = useRef(0)

  // Metrum pierwszego taktu — akcent na "raz" przy odliczaniu przed pętlą
  const timeSigNumeratorRef = useRef(4)

  // Tempo, w którym utwór faktycznie gra (uwzględnia zmiany tempa w utworze
  // i nasz suwak BPM) — do przeliczania ticków na sekundy przy metronomie.
  const modifiedTempoRef = useRef(null)

  // Ścieżki (tracki) pliku GP
  const scoreRef = useRef(null)
  const midiLoadedRef = useRef(false)   // załadowanie MIDI cofa pozycję na początek…
  const pendingBarRef = useRef(null)     // …więc skok z linku powtarzamy po nim
  const loadedSongRef = useRef(null)   // songId wczytanego tabu (przy zmianie utworu `ready` jest przez chwilę stary)

  // ── Sekcje / nawigacja z sidebara ───────────────────────────────────────────
  const { setSections, registerSeek, clearPlayer } = usePlayer()

  // ── Śledzenie sesji ────────────────────────────────────────────────────────
  const { user } = useAuth()
  const sessionIdRef = useRef(null)         // id aktywnej sesji backendu
  const playingRef = useRef(false)          // czy aktualnie gra
  const sessionStartedRef = useRef(false)   // czy sesja została już wystartowana
  const lastTickRef = useRef(-1)            // poprzedni tick — wykrywa skok wstecz

  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [currentTime, setCurrentTime] = useState(0)
  const [endTime, setEndTime] = useState(0)
  const [masterVolume, setMasterVolume] = useState(() => loadVolume(MASTER_VOLUME_STORAGE_KEY, MASTER_VOLUME_MAX))
  const [bpm, setBpm] = useState(null)
  const [bpmInput, setBpmInput] = useState('')
  const [metronomeOn, setMetronomeOn] = useState(loadMetroOnPref)
  const [metronomeVolume, setMetronomeVolume] = useState(() => loadVolume(METRO_VOLUME_STORAGE_KEY, METRO_VOLUME_MAX))

  // Modal skrótów
  const [showShortcuts, setShowShortcuts] = useState(false)

  // Menu „Więcej” w dolnym pasku
  const [showMore, setShowMore] = useState(false)
  showMoreRef.current = showMore

  // Modal analizy riffów
  const [showRiffs, setShowRiffs] = useState(false)

  // Loop — zakres taktów (1-indexed)
  const [totalBars, setTotalBars] = useState(0)
  const [loopStart, setLoopStart] = useState(1)
  const [loopEnd, setLoopEnd] = useState(1)
  const [loopOn, setLoopOn] = useState(false)

  // Zapisane pętle
  const [savedLoops, setSavedLoops] = useState([])
  const [showSavedLoops, setShowSavedLoops] = useState(false)
  const [saveLoopName, setSaveLoopName] = useState('')
  const [savingLoop, setSavingLoop] = useState(false)
  const [saveLoopError, setSaveLoopError] = useState('')

  // Notatki do taktów: { takt: tekst }; noteBar = takt w edycji (null = panel zamknięty)
  const [barNotes, setBarNotes] = useState({})
  const [noteBar, setNoteBar] = useState(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const [noteError, setNoteError] = useState('')
  const barNotesRef = useRef({})
  const noteBarRef = useRef(null)
  const openNoteEditorRef = useRef(null)
  const repaintBarNotesRef = useRef(null)

  // Ścieżki pliku GP
  const [tracks, setTracks] = useState([])
  const [selectedTrackIndex, setSelectedTrackIndex] = useState(null) // null = wszystkie
  const [soloTrack, setSoloTrack] = useState(loadSoloPref) // słychać tylko wybraną ścieżkę
  // Podkład — wybrana ścieżka wyciszona, gra reszta. Przy sprzecznych zapisach solo wygrywa.
  const [backingTrack, setBackingTrack] = useState(() => loadBackingPref() && !loadSoloPref())

  // Kolorowanie taktów wg tego, jak dawno były ćwiczone
  const [barHeatOn, setBarHeatOn] = useState(loadBarHeatPref)
  // Takty zagrane w TEJ sesji (takt → liczba przejść) — jeszcze nie ma ich
  // w `stats` z backendu, a mają się doliczać do intensywności od razu.
  // Ta sama mapa idzie potem na backend jako podsumowanie sesji.
  const liveBarsRef = useRef(new Map())
  const [liveBarsTick, setLiveBarsTick] = useState(0)

  // Odliczanie przed pętlą
  const [countInOn, setCountInOn] = useState(loadCountInPref)
  const [countingIn, setCountingIn] = useState(false)

  // AUTO-REC — przy każdym Play take wideo do dziennika (AutoTakeRecorder)
  const [autoTakeOn, setAutoTakeOn] = useState(loadAutoTakePref)
  const [autoTakeRecording, setAutoTakeRecording] = useState(false)   // trwa take (kropka na REC)
  const autoTakePanelHidden = useAutoTakePanelHidden()
  // Przebieg pozycji w tabie w trakcie take'a: null = nie nagrywamy.
  // { points: [[epoch_ms, tick, playing, speed]], minBar, maxBar, loopAlways, loopStart, loopEnd }
  const takeTimelineRef = useRef(null)

  useEffect(() => { metronomeOnRef.current = metronomeOn; saveMetroOnPref(metronomeOn) }, [metronomeOn])
  useEffect(() => { metronomeVolumeRef.current = metronomeVolume; saveVolume(METRO_VOLUME_STORAGE_KEY, metronomeVolume) }, [metronomeVolume])
  useEffect(() => { readyRef.current = ready }, [ready])
  useEffect(() => { bpmRef.current = bpm }, [bpm])
  useEffect(() => { masterVolumeRef.current = masterVolume; saveVolume(MASTER_VOLUME_STORAGE_KEY, masterVolume) }, [masterVolume])

  // ── Backing track z YT ───────────────────────────────────────────────────
  // Głośność master idzie do filmu, a syntezator milknie (metronom to nasz Web Audio,
  // więc gra dalej). Wyłączenie backingu oddaje głośność syntezatorowi.
  const backingUrl = backing?.audioUrl || null
  useEffect(() => {
    if (!backingUrl) return
    const b = createBackingAudio()
    b.setSource(backingUrl)
    backingAudioRef.current = b
    if (import.meta.env.DEV) window.__guitarBacking = b  // podgląd dryfu z konsoli
    const at = apiRef.current
    if (at) followBackingRef.current(at.tickPosition, playingRef.current)
    return () => { b.destroy(); if (backingAudioRef.current === b) backingAudioRef.current = null }
  }, [backingUrl])
  useEffect(() => {
    backingAudioRef.current?.setVolume(masterVolume)
    if (apiRef.current) apiRef.current.masterVolume = backingUrl ? 0 : masterVolume
  }, [masterVolume, backingUrl])
  // ── Duet z take'iem kolegi (coop, D) ─────────────────────────────────────
  // Jego WAV gra pod tabem i goni kursor tak jak backing YT (utils/duetAudio.js mapuje
  // tick → czas w jego nagraniu z jego tab_timeline). Syntezator gra dalej — PODKŁAD
  // wycisza moją ścieżkę, jeśli chcę słyszeć tylko kolegę + resztę zespołu.
  const [peerTakes, setPeerTakes] = useState([])
  const [duetUid, setDuetUid] = useState(null)
  const [duetVolume, setDuetVolume] = useState(() => loadVolume(DUET_VOLUME_STORAGE_KEY, 2))
  const duetUidRef = useRef(null)
  const duetLastRef = useRef(null)
  const duetAudioRef = useRef(null)
  const duetMapRef = useRef(null)
  const duetVolumeRef = useRef(duetVolume)
  useEffect(() => { duetUidRef.current = duetUid; if (duetUid) duetLastRef.current = duetUid }, [duetUid])
  const { version: coopVersion, configured: coopOn } = useCoop()
  useEffect(() => { setPeerTakes([]); setDuetUid(null); duetLastRef.current = null }, [songId, user])
  useEffect(() => {   // także po syncu (nowe nagranie) i po wejściu z linku — bez wyłączania duetu
    if (!songId || !user) return
    let alive = true
    getCoopSongPeerTakes(songId).then(({ data }) => { if (alive) setPeerTakes(data.takes || []) }).catch(() => {})
    return () => { alive = false }
  }, [songId, user, coopVersion, preset?.key])
  const duetTake = duetUid ? peerTakes.find(t => t.uid === duetUid) ?? null : null
  useEffect(() => {
    if (!duetTake) return
    const d = createBackingAudio()
    d.setSource(duetTake.audio_url)
    d.setVolume(duetVolumeRef.current)
    duetAudioRef.current = d
    duetMapRef.current = makeTakeMapper(duetTake)
    if (import.meta.env.DEV) window.__guitarDuet = d
    const at = apiRef.current
    if (at) followBackingRef.current(at.tickPosition, playingRef.current)
    return () => {
      d.destroy()
      if (duetAudioRef.current === d) { duetAudioRef.current = null; duetMapRef.current = null }
    }
  }, [duetTake?.uid]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    duetVolumeRef.current = duetVolume
    duetAudioRef.current?.setVolume(duetVolume)
    saveVolume(DUET_VOLUME_STORAGE_KEY, duetVolume)
  }, [duetVolume])
  const toggleDuet = () => {
    if (!peerTakes.length) return
    if (duetUidRef.current) { setDuetUid(null); return }
    const last = peerTakes.find(t => t.uid === duetLastRef.current)
    setDuetUid((last ?? peerTakes[0]).uid)
  }
  toggleDuetRef.current = toggleDuet

  // ── Edycja tabu (E) ────────────────────────────────────────────────────
  // Zmiana modelu = roundtrip GP7 i renderScore; scoreLoaded rozpoznaje to po
  // editReloadRef i nie resetuje pętli, tempa ani wyboru ścieżki.
  const editReloadRef = useRef(false)
  const editor = useTabEditor({
    engineRef, apiRef, scoreRef, containerRef, songId,
    reload: (score) => {
      const at = apiRef.current
      if (!at) return
      editReloadRef.current = true
      const idx = selectedTrackIndexRef.current
      at.renderScore(score, idx != null && score.tracks[idx] ? [idx] : score.tracks.map((_, i) => i))
    },
    getStartCursor: () => ({
      track: selectedTrackIndexRef.current ?? 0,
      bar: Math.max(0, (currentBarRef.current || 1) - 1),
    }),
    onSaved: (song) => onTabSaved?.(song),
  })
  const editorRef = useRef(editor)
  editorRef.current = editor

  const followBackingRef = useRef(() => {})
  followBackingRef.current = (tick, isPlaying) => {
    const at = apiRef.current
    const d = duetAudioRef.current
    if (d && at) d.followTarget(duetMapRef.current?.(tick, modifiedTempoRef.current) ?? null, isPlaying)
    const b = backingAudioRef.current
    if (!b || !at) return
    b.follow({
      tickCache: at.tickCache,
      syncPoints: backingRef.current?.syncPoints,
      tick,
      playing: isPlaying,
      tempo: modifiedTempoRef.current,
    })
  }
  useEffect(() => { loopOnRef.current = loopOn }, [loopOn])
  useEffect(() => { loopStartRef.current = loopStart }, [loopStart])
  useEffect(() => { loopEndRef.current = loopEnd }, [loopEnd])
  useEffect(() => { totalBarsRef.current = totalBars }, [totalBars])
  useEffect(() => { soloTrackRef.current = soloTrack }, [soloTrack])
  useEffect(() => { backingTrackRef.current = backingTrack }, [backingTrack])
  useEffect(() => { countInOnRef.current = countInOn }, [countInOn])
  useEffect(() => { onCountInChange?.(countInOn) }, [countInOn]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { selectedTrackIndexRef.current = selectedTrackIndex }, [selectedTrackIndex])
  useEffect(() => { showShortcutsRef.current = showShortcuts }, [showShortcuts])
  useEffect(() => { showRiffsRef.current = showRiffs }, [showRiffs])
  useEffect(() => { showSavedLoopsRef.current = showSavedLoops }, [showSavedLoops])
  useEffect(() => { noteBarRef.current = noteBar }, [noteBar])

  // ── Kolorowanie taktów na tabulaturze ─────────────────────────────────────
  // Warstwa jest przeliczana z boundsLookup po każdym renderze alphaTab, więc
  // handler musi widzieć świeże `stats` / `barHeatOn` — stąd refy.
  const barHeatOnRef = useRef(barHeatOn)
  const statsRef = useRef(stats)
  useEffect(() => { barHeatOnRef.current = barHeatOn }, [barHeatOn])
  useEffect(() => { statsRef.current = stats }, [stats])

  // Ślady kolegi (coop): ten sam utwór u niego = ten sam plik tabu (sha256).
  // heatPeer = null → moje ślady, inaczej nazwa kolegi. Nie zapamiętujemy —
  // po zmianie utworu wracamy do swoich.
  const [peerHeats, setPeerHeats] = useState([])
  const [heatPeer, setHeatPeer] = useState(null)
  const heatPeerDataRef = useRef(null)
  useEffect(() => {
    setPeerHeats([])
    setHeatPeer(null)
    if (!songId || !user) return
    let alive = true
    getCoopSongHeat(songId)
      .then(({ data }) => { if (alive) setPeerHeats(data.peers || []) })
      .catch(() => {})
    return () => { alive = false }
  }, [songId, user])
  heatPeerDataRef.current = heatPeer ? peerHeats.find(p => p.peer === heatPeer) ?? null : null

  const repaintBarHeat = () => {
    const at = apiRef.current
    const container = containerRef.current
    if (!at || !container) return
    if (!barHeatOnRef.current) {
      clearBarHeat(container)
      return
    }
    // `boundsLookup` przeniósł się na api w nowszych alphaTabach, ale w 1.8
    // wciąż siedzi na rendererze — bierzemy to, co jest.
    const lookup = at.boundsLookup ?? at.renderer?.boundsLookup
    // Kreskowanie nieruszonych dopiero, gdy cokolwiek już grane — w świeżym
    // utworze cały tab w paski to szum, a nie informacja
    const peer = heatPeerDataRef.current
    if (peer) {
      const plays = peer.bar_plays || {}
      paintBarHeat(container, lookup, makeIntensityAt({ measure_heat: plays }, null), Object.keys(plays).length > 0)
      return
    }
    const heat = statsRef.current?.measure_heat
    const anyPlayed = (heat && Object.keys(heat).length > 0) || liveBarsRef.current.size > 0
    paintBarHeat(container, lookup, makeIntensityAt(statsRef.current, liveBarsRef.current), anyPlayed)
  }
  const repaintBarHeatRef = useRef(repaintBarHeat)
  repaintBarHeatRef.current = repaintBarHeat

  // Przemaluj gdy zmienią się dane albo przełącznik (render alphaTab woła to sam)
  useEffect(() => {
    repaintBarHeat()
  }, [barHeatOn, stats, liveBarsTick, heatPeer, peerHeats])

  const toggleBarHeat = () => {
    setBarHeatOn(prev => {
      const next = !prev
      barHeatOnRef.current = next
      saveBarHeatPref(next)
      return next
    })
  }
  const toggleBarHeatRef = useRef(toggleBarHeat)
  toggleBarHeatRef.current = toggleBarHeat

  const toggleAutoTake = () => {
    setAutoTakeOn(prev => {
      const next = !prev
      saveAutoTakePref(next)
      return next
    })
  }
  const toggleAutoTakeRef = useRef(toggleAutoTake)
  toggleAutoTakeRef.current = toggleAutoTake
  const autoTakeOnRef = useRef(autoTakeOn)
  autoTakeOnRef.current = autoTakeOn

  // ── Przebieg taba dla take'a (pod wideo w dzienniku) ──────────────────────
  // Punkty co takt + przy każdym skoku (zawinięcie pętli, przewinięcie) + pauza/start
  // + zmiana tempa. Dziennik interpoluje między nimi (utils/takeTimeline.js).
  const pushTimelinePoint = (tick, playingFlag) => {
    const tl = takeTimelineRef.current
    const at = apiRef.current
    if (!tl || !at) return
    const t = tick ?? (lastTickRef.current >= 0 ? lastTickRef.current : at.tickPosition) ?? 0
    tl.points.push([Date.now(), Math.round(t), playingFlag ? 1 : 0, Math.round((at.playbackSpeed || 1) * 10000) / 10000])
  }
  const pushTimelinePointRef = useRef(pushTimelinePoint)
  pushTimelinePointRef.current = pushTimelinePoint

  const beginTakeTimeline = () => {
    takeTimelineRef.current = {
      points: [], minBar: null, maxBar: null,
      loopAlways: loopOnRef.current, loopStart: loopStartRef.current, loopEnd: loopEndRef.current,
    }
    pushTimelinePoint(apiRef.current?.tickPosition, playingRef.current)
  }

  const endTakeTimeline = () => {
    const tl = takeTimelineRef.current
    if (!tl) return null
    pushTimelinePoint(undefined, playingRef.current)
    takeTimelineRef.current = null
    // Pętla przez cały take na tym samym zakresie → fragment = pętla
    const loopKept = tl.loopAlways && loopOnRef.current
      && tl.loopStart === loopStartRef.current && tl.loopEnd === loopEndRef.current
    const [ms, me] = loopKept ? [tl.loopStart, tl.loopEnd] : [tl.minBar, tl.maxBar]
    return {
      tab_timeline: tl.points,
      measure_start: ms ?? null,
      measure_end: me ?? null,
      loop: loopKept,
      bpm: bpmRef.current ? Math.round(bpmRef.current) : null,
      track_index: selectedTrackIndexRef.current,
      // Co grał tab — domyślny miks przy eksporcie nagrania z dźwiękiem tabu
      tab_mix: selectedTrackIndexRef.current == null ? 'all'
        : soloTrackRef.current ? 'solo' : backingTrackRef.current ? 'backing' : 'all',
      // Coop: pod take'iem grał take kolegi → eksport duetu wie, z czym zestawić
      duet_with: duetUidRef.current || '',
    }
  }

  // Pokrycie utworu i pierwszy takt, którego jeszcze nie poznałeś
  const progressInfo = useMemo(
    () => songProgress(stats, liveBarsRef.current, totalBars),
    [stats, liveBarsTick, totalBars], // eslint-disable-line react-hooks/exhaustive-deps
  )

  // ── Zastój na pętli ───────────────────────────────────────────────────────
  // Sekundy grania per zakres ("start-end") w tej sesji — powrót do tej samej
  // pętli liczy dalej, nie od zera. Próg per zakres, bo "jeszcze 5 min"
  // i "nie przypominaj" dotyczą tego jednego fragmentu.
  const loopTimeRef = useRef(new Map())
  const stuckLimitRef = useRef(new Map())
  const [loopSecs, setLoopSecs] = useState(0)
  const [stuckLimit, setStuckLimit] = useState(STUCK_MINUTES * 60)
  const loopKey = `${loopStart}-${loopEnd}`

  useEffect(() => {
    loopTimeRef.current = new Map()
    stuckLimitRef.current = new Map()
  }, [songId])

  useEffect(() => {
    setLoopSecs(loopTimeRef.current.get(loopKey) ?? 0)
    setStuckLimit(stuckLimitRef.current.get(loopKey) ?? STUCK_MINUTES * 60)
    if (!loopOn) return
    const id = setInterval(() => {
      // Odliczanie między okrążeniami to też granie tej pętli
      if (!playingRef.current && !countInTimerRef.current) return
      const next = (loopTimeRef.current.get(loopKey) ?? 0) + 1
      loopTimeRef.current.set(loopKey, next)
      setLoopSecs(next)
    }, 1000)
    return () => clearInterval(id)
  }, [loopOn, loopKey, songId])

  const stuckShown = loopOn && loopSecs >= stuckLimit

  const snoozeStuck = (limit) => {
    stuckLimitRef.current.set(loopKey, limit)
    setStuckLimit(limit)
  }

  // ── Zakończenie sesji (fire-and-forget) ───────────────────────────────────
  const buildSessionPayload = () => {
    const loopEvents = barCountsToEvents(liveBarsRef.current)
    // Wyczyść, żeby po odświeżeniu statystyk te same przejścia nie doliczyły
    // się drugi raz (backend zwróci je już w measure_heat).
    liveBarsRef.current = new Map()
    return {
      ended_at: new Date().toISOString(),
      bpm_percent: originalBpmRef.current && bpmRef.current
        ? Math.round((bpmRef.current / originalBpmRef.current) * 100)
        : null,
      total_bars: totalBarsRef.current || null,
      loop_events: loopEvents,
    }
  }

  const endCurrentSession = () => {
    if (!sessionIdRef.current) return
    const id = sessionIdRef.current
    sessionIdRef.current = null
    sessionStartedRef.current = false

    endSession(id, buildSessionPayload())
      .then(() => { onStatsChange?.() })
      .catch(() => {})
  }

  // Wystartuj sesję ćwiczeń (idempotentne) — wywoływane gdy użytkownik
  // zaczyna odtwarzanie LUB włącza metronom. Liczy wall-clock od tego momentu.
  const startSessionIfNeeded = () => {
    if (sessionStartedRef.current) return
    if (!user || !songId) return
    sessionStartedRef.current = true
    startSession(songId)
      .then(({ data }) => { sessionIdRef.current = data.id })
      .catch(() => { sessionStartedRef.current = false })
  }
  const startSessionIfNeededRef = useRef(startSessionIfNeeded)
  startSessionIfNeededRef.current = startSessionIfNeeded

  // beforeunload: axios nie dotrze do serwera — używamy fetch z keepalive
  useEffect(() => {
    const handler = () => {
      if (!sessionIdRef.current) return
      const id = sessionIdRef.current
      sessionIdRef.current = null
      sessionStartedRef.current = false

      const token = localStorage.getItem('access')
      fetch(`/api/practice/sessions/${id}/`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(buildSessionPayload()),
        keepalive: true,
      }).catch(() => {})
    }

    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy AudioContext – tworzone przy pierwszym kliknięciu metronomu
  const getAudioCtx = () => {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new (window.AudioContext || window.webkitAudioContext)()
    }
    return audioCtxRef.current
  }
  getAudioCtxRef.current = getAudioCtx

  useEffect(() => {
    if (!fileUrl || !containerRef.current) return
    let destroyed = false
    let removeMouseListeners = null

    const initAlphaTab = async () => {
      try {
        setLoading(true)
        setError('')
        setReady(false)
        // Uwaga: wartości wyświetlane w dolnym pasku (bpm, totalBars) NIE są tu
        // zerowane — dzięki temu pasek zostaje widoczny ze starymi danymi aż
        // nowy utwór się załaduje, zamiast znikać i wskakiwać (płynne przejście).
        // scoreLoaded nadpisze je danymi nowego utworu.
        setLoopOn(false)
        setLoopStart(1)
        setLoopEnd(1)
        barPositionsRef.current = []
        originalBpmRef.current = null
        sessionIdRef.current = null
        sessionStartedRef.current = false
        lastTickRef.current = -1
        playingRef.current = false
        currentBarRef.current = 0
        setTracks([])
        setSelectedTrackIndex(null)
        selectedTrackIndexRef.current = null
        scoreRef.current = null
        loadedSongRef.current = null
        setEngineScore(null)
        midiLoadedRef.current = false
        pendingBarRef.current = null
        setShowRiffs(false)
        setShowMore(false)
        liveBarsRef.current = new Map()

        const { AlphaTabApi } = await import('@coderline/alphatab')
        if (destroyed) return

        if (apiRef.current) {
          try { apiRef.current.destroy() } catch {}
          apiRef.current = null
        }
        containerRef.current.innerHTML = ''

        // Element, który faktycznie się przewija (sidebar + main). alphaTab
        // domyślnie scrolluje 'html,body', ale u nas overflow jest na .app-main,
        // więc scrollToCursor() bez tego nie ruszałby widoku.
        const scrollEl = containerRef.current.closest('.app-main') || 'html,body'

        const at = new AlphaTabApi(containerRef.current, {
          // includeNoteBounds: pozycje nut dla edytora tabu (zaznaczenie, klik w strunę)
          core: { useWorkers: true, includeNoteBounds: true },
          player: {
            enablePlayer: true,
            enableCursor: true,
            // Klik/drag obsługujemy sami (patrz "Mysz na tabulaturze") — wbudowana
            // interakcja alphaTab kasuje playbackRange przy każdym kliku, czyli pętlę.
            enableUserInteraction: false,
            soundFont: 'https://cdn.jsdelivr.net/npm/@coderline/alphatab@latest/dist/soundfont/sonivox.sf2',
            scrollElement: scrollEl,
            scrollOffsetY: -80, // trochę luzu nad taktem, żeby nie był przy samej krawędzi
          },
          display: { layoutMode: 0, staveProfile: 1 },
        })

        at.metronomeVolume = 0
        at.masterVolume = backingRef.current ? 0 : masterVolumeRef.current
        at.midiEventsPlayedFilter = [ALPHATAB_METRONOME_EVENT_TYPE]

        at.midiEventsPlayed.on((e) => {
          if (destroyed || !metronomeOnRef.current) return
          const ctx = getAudioCtxRef.current()
          for (const event of e.events) {
            if (event.type !== ALPHATAB_METRONOME_EVENT_TYPE) continue
            const isAccent = event.metronomeNumerator === 0
            // alphaTab potrafi zgłosić klik, zanim ten takt naprawdę zabrzmi — przy
            // tempie innym niż oryginalne nawet o ~150 ms, przez co po zawinięciu
            // pętli kliki przyspieszają do tempa oryginalnego. Różnica ticków między
            // zdarzeniem a pozycją odtwarzania mówi, o ile klik dosunąć.
            // Metronom przywrócony z zapisu → AudioContext może jeszcze nie istnieć
            const delay = clickDelayFromTicks(event.tick - at.tickPosition, modifiedTempoRef.current)
            playClick(ctx, isAccent, metronomeVolumeRef.current, ctx.currentTime + delay)
          }
        })

        apiRef.current = at
        if (import.meta.env.DEV) window.__alphaTab = at  // podgląd z konsoli

        at.playerStateChanged.on((e) => {
          if (destroyed) return
          const isPlaying = e.state === 1
          setPlaying(isPlaying)
          playingRef.current = isPlaying

          // Auto-start sesji przy pierwszym Play
          if (isPlaying) startSessionIfNeededRef.current()
          if (takeTimelineRef.current) pushTimelinePointRef.current(at.tickPosition, isPlaying)
          followBackingRef.current(at.tickPosition, isPlaying)
          engineRef.current?.setPosition(at.tickPosition, isPlaying, modifiedTempoRef.current)
        })

        at.playerPositionChanged.on((e) => {
          if (destroyed) return
          setCurrentTime(e.currentTime)
          setEndTime(e.endTime)
          if (e.modifiedTempo > 0) modifiedTempoRef.current = e.modifiedTempo
          followBackingRef.current(e.currentTick, playingRef.current)
          engineRef.current?.setPosition(e.currentTick, playingRef.current, modifiedTempoRef.current)

          // Aktualnie grany takt + zliczanie przejść przez takt.
          // Kolorowanie mierzy, ile razy takt faktycznie przeleciał pod
          // kursorem — zwykłe granie liczy się tak samo jak pętle.
          const tick = e.currentTick
          if (tick != null) {
            const bar = barAt(getOrder(), tick) ?? currentBarRef.current
            // Skok wstecz to zawinięcie pętli albo przewinięcie — bez tego
            // pętla na jednym takcie nie zliczyłaby się ani razu (numer taktu
            // się nie zmienia). Doliczamy od razu, żeby kolor reagował na
            // bieżąco, nie dopiero po przeładowaniu statystyk z backendu.
            const jumpedBack = tick < lastTickRef.current
            if (playingRef.current && (bar !== currentBarRef.current || jumpedBack)) {
              liveBarsRef.current.set(bar, (liveBarsRef.current.get(bar) ?? 0) + 1)
              setLiveBarsTick(t => t + 1)
            }
            // Take wideo: przebieg pozycji (skok = punkt przed i po, żeby nie interpolować przez niego)
            const tl = takeTimelineRef.current
            if (tl && playingRef.current) {
              if (jumpedBack && lastTickRef.current >= 0) {
                pushTimelinePointRef.current(lastTickRef.current, true)
                pushTimelinePointRef.current(tick, true)
              } else if (bar !== currentBarRef.current) {
                pushTimelinePointRef.current(tick, true)
              }
              tl.minBar = tl.minBar == null ? bar : Math.min(tl.minBar, bar)
              tl.maxBar = tl.maxBar == null ? bar : Math.max(tl.maxBar, bar)
              if (!loopOnRef.current) tl.loopAlways = false
            }
            currentBarRef.current = bar
            lastTickRef.current = tick
          }
        })

        // Pętla z odliczaniem: alphaTab nie zapętla sam (isLooping=false), tylko
        // zatrzymuje się na końcu zakresu i cofa na start. Tu klikamy takt
        // i puszczamy kolejne okrążenie.
        at.playerFinished.on(() => {
          if (destroyed) return
          if (!loopOnRef.current || !countInOnRef.current) return
          // Gdyby alphaTab jednak sam zapętlał (isLooping), muzyka leci dalej —
          // odliczanie nałożyłoby się na nią zamiast ją poprzedzić.
          if (at.isLooping) return
          startCountInRef.current?.(loopStartRef.current, true)
        })

        // boundsLookup jest kompletny dopiero po postRenderFinished — zaznaczenie
        // edytora liczone wcześniej trafiało w stary układ
        at.postRenderFinished?.on(() => {
          if (!destroyed) editorRef.current?.repaint()
        })

        at.renderFinished.on(() => {
          if (destroyed) return
          setLoading(false)
          // Nowy układ systemów → nowe bounds, warstwy muszą się przeliczyć
          repaintBarHeatRef.current()
          repaintLoopRangeRef.current()
          repaintBarNotesRef.current?.()
          editorRef.current?.repaint()
        })

        // Syntezator dostaje kanały dopiero gdy player jest gotowy — solo/mute
        // ustawione wcześniej mogłoby przepaść, więc dokładamy je tutaj.
        at.playerReady.on(() => {
          if (destroyed) return
          applyMixToApi(at, scoreRef.current, soloTrackRef.current, backingTrackRef.current, selectedTrackIndexRef.current)
        })

        at.midiLoaded.on(() => {
          if (destroyed) return
          midiLoadedRef.current = true
          const bar = pendingBarRef.current
          pendingBarRef.current = null
          if (bar == null || playingRef.current) return
          if (loopOnRef.current) applyLoopRangeRef.current?.(loopStartRef.current, loopEndRef.current)
          seekToBarRef.current?.(bar)
          scrollToLinkedBarRef.current?.(bar)
        })

        at.scoreLoaded.on((score) => {
          if (destroyed) return
          // Model podmieniony przez edytor tabu: przelicz takty, ale nie ruszaj
          // tempa, pętli ani wyboru ścieżki (renderScore dostał już ścieżki)
          const editReload = editReloadRef.current
          editReloadRef.current = false
          if (!editReload) {
            const tempo = score?.tempo ?? 120
            originalBpmRef.current = tempo
            // Zapamiętane tempo z poprzedniego razu (o ile było) zamiast oryginału
            const savedBpm = loadSavedBpm(songId)
            const startBpm = savedBpm ?? tempo
            setBpm(startBpm)
            setBpmInput(String(startBpm))
            at.playbackSpeed = startBpm / tempo
          }

          // Wyciągnij pozycje taktów
          const bars = []
          if (score?.masterBars) {
            for (let i = 0; i < score.masterBars.length; i++) {
              const mb = score.masterBars[i]
              bars.push({ index: i, start: mb.start, end: mb.start + mb.calculateDuration() })
            }
          }
          // Numerator z pierwszego taktu — dla akcentu przy odliczaniu
          timeSigNumeratorRef.current = score?.masterBars?.[0]?.timeSignatureNumerator || 4
          const prevCount = barPositionsRef.current.length
          barPositionsRef.current = bars

          // Wyciągnij markery sekcji (Intro / Zwrotka / Refren…) dla sidebara
          const sectionList = []
          if (score?.masterBars) {
            for (let i = 0; i < score.masterBars.length; i++) {
              const sec = score.masterBars[i].section
              const label = sec?.text || sec?.marker
              if (label) sectionList.push({ bar: i + 1, label })
            }
          }
          setSections?.(sectionList)
          setEngineScore(score)
          const count = bars.length
          setTotalBars(count)
          if (editReload) {
            scoreRef.current = score
            // zakres „cały utwór” rośnie/maleje razem z utworem, inny tylko się mieści
            setLoopStart(v => Math.min(v, count))
            setLoopEnd(v => (v === prevCount ? count : Math.min(Math.max(v, 1), count)))
            if (score?.tracks?.length > 1) setTracks([...score.tracks])
            applyMixToApi(at, score, soloTrackRef.current, backingTrackRef.current, selectedTrackIndexRef.current)
            return
          }
          setLoopStart(1)
          setLoopEnd(count)

          // Zapisz ścieżki; przy wielu ścieżkach renderuj zapamiętaną lub pierwszą
          scoreRef.current = score
          let activeTrackIdx = null
          if (score?.tracks?.length > 1) {
            setTracks([...score.tracks])
            const saved = songId != null ? loadSavedTrackIndex(songId) : null
            if (saved && saved.value === null) {
              setSelectedTrackIndex(null)
              at.renderTracks(score.tracks)
            } else {
              const idx = saved && saved.value >= 0 && saved.value < score.tracks.length
                ? saved.value
                : 0
              activeTrackIdx = idx
              setSelectedTrackIndex(idx)
              at.renderTracks([score.tracks[idx]])
            }
          } else {
            setTracks(score?.tracks ? [...score.tracks] : [])
            setSelectedTrackIndex(null)
          }
          selectedTrackIndexRef.current = activeTrackIdx
          applyMixToApi(at, score, soloTrackRef.current, backingTrackRef.current, activeTrackIdx)

          loadedSongRef.current = songId
          setReady(true)
        })

        at.error.on((e) => {
          if (!destroyed) {
            setError(`AlphaTab error: ${e.message ?? e}`)
            setLoading(false)
          }
        })

        // ── Mysz na tabulaturze ─────────────────────────────────────────────
        // Słuchamy zdarzeń DOM zamiast at.beatMouseDown.on(), bo tylko one
        // niosą oryginalny MouseEvent (shiftKey, detail = licznik kliknięć).
        //   klik            → seek do klikniętego beatu, pętla zostaje
        //   klik poza pętlą → pętla off + seek
        //   przeciągnięcie  → zakres pętli (na żywo, jeśli pętla gra)
        //   Shift+klik      → pętla off: zakres od ostatniego kliku/dragu;
        //                     pętla on: dosuń bliższą krawędź zakresu do taktu
        //   dwuklik         → zakres = ten jeden takt
        //
        // Zakres dłuższy niż ekran: przeciągnięcie przy górnej/dolnej krawędzi
        // przewija widok samo (patrz dragAutoScroll), a Shift+klik po zwykłym
        // kliku przy wyłączonej pętli zaznacza od klikniętego taktu — klik,
        // przewiń kółkiem, Shift+klik.
        const el = containerRef.current
        const scroller = el.closest('.app-main') || document.scrollingElement
        selectAnchorRef.current = null // kotwica z poprzedniego utworu nie ma sensu

        const dragToBar = (d, bar) => {
          // Ruch w obrębie taktu, w którym kliknięto, to jeszcze nie drag
          if (!d.moved && bar === d.bar) return
          d.moved = true
          setLoopRangeRef.current(Math.min(d.bar, bar), Math.max(d.bar, bar))
        }

        // Przewijanie przy krawędzi w trakcie dragu. Kursor stoi, więc alphaTab
        // nie śle beatMouseMove — takt pod kursorem liczymy sami z boundsLookup
        // (te same współrzędne co alphaTab: względem kontenera).
        const EDGE = 70        // px od krawędzi, gdzie zaczyna się przewijanie
        const MAX_SPEED = 22   // px na klatkę przy samej krawędzi / poza nią
        const dragAutoScroll = () => {
          const d = dragRef.current
          if (destroyed || !d) return
          const view = scroller.getBoundingClientRect()
          const top = Math.max(view.top, 0)
          const bottom = Math.min(view.bottom, window.innerHeight)
          let dy = 0
          if (d.y < top + EDGE) dy = -MAX_SPEED * Math.min(1, (top + EDGE - d.y) / EDGE)
          else if (d.y > bottom - EDGE) dy = MAX_SPEED * Math.min(1, (d.y - bottom + EDGE) / EDGE)
          if (dy) {
            const before = scroller.scrollTop
            scroller.scrollTop += dy
            if (scroller.scrollTop !== before) {
              const rect = el.getBoundingClientRect()
              // Kursor nad paskiem narzędzi / poza oknem → bierzemy skraj widoku
              const y = Math.min(Math.max(d.y, top + 1), bottom - 1)
              const lookup = apiRef.current?.renderer?.boundsLookup
              const beat = engineRef.current
                ? engineRef.current.beatAt(d.x, y)
                : lookup?.getBeatAtPos(d.x - rect.left, y - rect.top)
              if (beat) dragToBar(d, beat.voice.bar.index + 1)
            }
          }
          d.raf = requestAnimationFrame(dragAutoScroll)
        }
        const onDocMove = (e) => {
          const d = dragRef.current
          if (!d) return
          d.x = e.clientX
          d.y = e.clientY
        }
        const endDrag = () => {
          const d = dragRef.current
          if (d?.raf) cancelAnimationFrame(d.raf)
          document.removeEventListener('mousemove', onDocMove)
          document.removeEventListener('mouseup', onDocUp)
          dragRef.current = null
        }
        // Puszczenie myszy poza tabulaturą (np. nad paskiem przy przewijaniu) —
        // alphaTab wtedy nie śle beatMouseUp, a drag nie może wisieć dalej.
        // Kolejność: beatMouseUp na kontenerze leci przed tym (bąbelkowanie).
        const onDocUp = () => endDrag()

        const onBeatDown = (e) => {
          const beat = e.detail
          if (destroyed || !beat) return
          const oe = e.originalEvent
          // Klik w karteczkę notatki to edycja, nie seek/drag
          if (oe?.target?.closest?.(`.${BAR_NOTE_CLASS}`)) return
          // Tryb edycji tabu: klik zaznacza nutę, bez seeka i pętli
          if (editorRef.current?.handleBeatDown(beat, oe, e.string)) return
          endDrag()
          dragRef.current = {
            bar: beat.voice.bar.index + 1, beat, moved: false,
            x: oe?.clientX ?? 0, y: oe?.clientY ?? 0, raf: null,
          }
          document.addEventListener('mousemove', onDocMove)
          document.addEventListener('mouseup', onDocUp)
          dragRef.current.raf = requestAnimationFrame(dragAutoScroll)
        }
        const onBeatMove = (e) => {
          const beat = e.detail
          const d = dragRef.current
          if (destroyed || !beat || !d) return
          dragToBar(d, beat.voice.bar.index + 1)
        }
        const onBeatUp = (e) => {
          const d = dragRef.current
          if (destroyed || !d) return
          endDrag()
          if (!d.moved) handleTabClickRef.current(d.bar, d.beat, e.originalEvent)
          // Koniec dragu to nowy punkt zaczepienia dla Shift+klika
          else selectAnchorRef.current = d.bar
        }
        el.addEventListener('alphaTab.beatMouseDown', onBeatDown)
        el.addEventListener('alphaTab.beatMouseMove', onBeatMove)
        el.addEventListener('alphaTab.beatMouseUp', onBeatUp)
        removeMouseListeners = () => {
          endDrag()
          el.removeEventListener('alphaTab.beatMouseDown', onBeatDown)
          el.removeEventListener('alphaTab.beatMouseMove', onBeatMove)
          el.removeEventListener('alphaTab.beatMouseUp', onBeatUp)
        }

        at.load(fileUrl)
      } catch (e) {
        if (!destroyed) {
          setError(`Failed to initialize player: ${e.message}`)
          setLoading(false)
        }
      }
    }

    initAlphaTab()

    return () => {
      destroyed = true
      removeMouseListeners?.()
      endCurrentSession()
      cancelCountInRef.current?.()
      if (apiRef.current) {
        try { apiRef.current.destroy() } catch {}
        apiRef.current = null
      }
    }
  }, [fileUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Nawigacja do sekcji (z sidebara) ─────────────────────────────────────
  // Klik w sekcję: przewiń na początek jej taktu i zagraj od tego miejsca.
  // Czyta wyłącznie refy, więc rejestrujemy raz; czyścimy kontekst przy odmontowaniu.
  useEffect(() => {
    registerSeek?.((bar) => {
      const api = apiRef.current
      if (!api) return
      const startTick = barStartTick(bar)
      if (startTick == null) return
      api.tickPosition = startTick
      if (!playingRef.current) api.playPause()
      // Przewiń widok do taktu po tym, jak kursor zdąży się przesunąć na nową
      // pozycję (tickPosition aktualizuje kursor asynchronicznie).
      requestAnimationFrame(() => { scrollToCursorRef.current() })
    })
    return () => { clearPlayer?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Keyboard shortcuts ───────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      // Otwarte okno (potwierdzenie, dodawanie tabu…) — klawisze należą do niego
      if (document.querySelector('.modal')) return

      // Tryb edycji tabu przejmuje klawiaturę (też Ctrl+Z/Y/S), poza polami tekstowymi
      const ae = document.activeElement
      const inField = ae?.tagName === 'INPUT' || ae?.tagName === 'TEXTAREA' || ae?.tagName === 'SELECT' || ae?.isContentEditable
      if (!inField && editorRef.current?.editing && editorRef.current.handleKey(e)) {
        e.stopPropagation()  // PlayerPage słucha na window (V, Y) — w edycji nie
        return
      }

      // Skróty z modyfikatorem należą do przeglądarki (Ctrl+S, Ctrl+R, Cmd+L…)
      if (e.ctrlKey || e.metaKey || e.altKey) return

      const el = document.activeElement
      const tag = el?.tagName
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable

      const key = e.key

      // Escape = wyjście z tego, co akurat przeszkadza: pole → panel → odliczanie
      if (key === 'Escape') {
        if (typing) { el.blur(); return }
        if (showMoreRef.current) { setShowMore(false); return }
        if (showShortcutsRef.current) { setShowShortcuts(false); return }
        if (showRiffsRef.current) { setShowRiffs(false); return }
        if (showSavedLoopsRef.current) { setShowSavedLoops(false); return }
        if (noteBarRef.current != null) { setNoteBar(null); return }
        cancelCountInRef.current?.()
        return
      }

      // Wpisywanie w pole ma pierwszeństwo przed skrótami
      if (typing) return

      // ? otwiera/zamyka ściągawkę niezależnie od stanu gotowości
      if (key === '?') { setShowShortcuts(prev => !prev); return }

      // Przy otwartym oknie klawisze sterują oknem, nie playerem pod spodem
      if (showShortcutsRef.current || showRiffsRef.current) return

      if (!readyRef.current) return

      // Przytrzymanie klawisza powtarza tylko tam, gdzie to ma sens (tempo,
      // zakres pętli, przewijanie). Przełączniki inaczej migotałyby w kółko.
      if (e.repeat && !REPEATABLE_KEYS.has(key)) return

      switch (key) {
        // ── Odtwarzanie ──────────────────────────────────────────────
        case ' ':
          e.preventDefault()
          requestPlayPauseRef.current?.()
          break

        case 's':
        case 'S':
          cancelCountInRef.current?.()
          apiRef.current?.stop()
          break

        // ── Przewijanie po taktach ───────────────────────────────────
        case 'ArrowLeft':
          e.preventDefault()
          seekToBarRef.current?.(currentBarRef.current - (e.shiftKey ? 4 : 1))
          break

        case 'ArrowRight':
          e.preventDefault()
          seekToBarRef.current?.(currentBarRef.current + (e.shiftKey ? 4 : 1))
          break

        // Początek pętli, a gdy jej nie ma — początek utworu
        case 'Home':
          e.preventDefault()
          seekToBarRef.current?.(loopOnRef.current ? loopStartRef.current : 1)
          break

        // ── BPM ──────────────────────────────────────────────────────
        case '=':
        case '+':
          e.preventDefault()
          applyBpmRef.current((bpmRef.current ?? 120) + (e.shiftKey ? 1 : 5))
          break

        case '-':
        case '_':
          e.preventDefault()
          applyBpmRef.current((bpmRef.current ?? 120) - (e.shiftKey ? 1 : 5))
          break

        case 'r':
        case 'R':
          if (originalBpmRef.current) applyBpmRef.current(originalBpmRef.current)
          break

        // ── Głośność ─────────────────────────────────────────────────
        case 'ArrowUp':
          if (!e.shiftKey) {
            e.preventDefault()
            const newVol = posToVol(Math.min(1, volToPos(masterVolumeRef.current) + 0.05))
            setMasterVolume(newVol)
          }
          break

        case 'ArrowDown':
          if (!e.shiftKey) {
            e.preventDefault()
            const newVol = posToVol(Math.max(0, volToPos(masterVolumeRef.current) - 0.05))
            setMasterVolume(newVol)
          }
          break

        // ── Metronom ─────────────────────────────────────────────────
        case 'm':
        case 'M': {
          const next = !metronomeOnRef.current
          if (next) {
            getAudioCtxRef.current()
            startSessionIfNeededRef.current()
          }
          setMetronomeOn(next)
          metronomeOnRef.current = next
          break
        }

        // ── Odliczanie przed startem (1·2·3·4) ───────────────────────
        case 'c':
        case 'C':
          toggleCountInRef.current()
          break

        // ── Ścieżka — solo ───────────────────────────────────────────
        case 't':
        case 'T':
          toggleSoloRef.current()
          break

        // ── Ścieżka — podkład (wycisz wybraną, gra reszta) ───────────
        case 'b':
        case 'B':
          toggleBackingRef.current()
          break
        case 'd':
        case 'D':
          toggleDuetRef.current?.()
          break

        // ── Ślady ćwiczeń na tabulaturze ─────────────────────────────
        case 'h':
        case 'H':
          toggleBarHeatRef.current()
          break

        // ── Pętla — toggle / clear ────────────────────────────────────
        // ── Notatka do taktu ─────────────────────────────────────────
        case 'e':
        case 'E':
          e.preventDefault()
          toggleEditRef.current?.()
          break

        case 'n':
        case 'N':
          // preventDefault — inaczej „n” wpadłoby do świeżo otwartego pola
          e.preventDefault()
          openNoteEditorRef.current?.()
          break

        // ── Menu „Więcej” ────────────────────────────────────────────
        case 'g':
        case 'G':
          toggleOwnEngine()
          break

        case 'w':
        case 'W':
          setShowMore(prev => !prev)
          break

        case 'l':
        case 'L':
          toggleLoopRef.current()
          break

        case 'x':
        case 'X':
          clearLoopRef.current()
          break

        // ── AUTO-REC (take wideo do dziennika przy każdym Play) ──────
        case 'k':
        case 'K':
          toggleAutoTakeRef.current()
          break

        // Ukryj/pokaż podgląd kamery AUTO-REC (nagrywanie działa dalej)
        case 'p':
        case 'P':
          if (autoTakeOnRef.current) togglePreviewHidden()
          break

        // Schowaj/pokaż całe okienko AUTO-REC (nagrywanie działa dalej)
        case 'o':
        case 'O':
          if (autoTakeOnRef.current) toggleAutoTakePanel()
          break

        // ── Pętla — sterowanie zakresem ───────────────────────────────
        // [ / ] → loopStart ±1
        case '[':
          if (totalBarsRef.current > 0)
            setLoopStart(prev => Math.max(1, prev - 1))
          break

        case ']':
          if (totalBarsRef.current > 0)
            setLoopStart(prev => Math.min(loopEndRef.current, prev + 1))
          break

        // Shift+[ = { / Shift+] = } → loopEnd ±1
        case '{':
          if (totalBarsRef.current > 0)
            setLoopEnd(prev => Math.max(loopStartRef.current, prev - 1))
          break

        case '}':
          if (totalBarsRef.current > 0)
            setLoopEnd(prev => Math.min(totalBarsRef.current, prev + 1))
          break

        default:
          break
      }
    }

    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Klik myszą zostawiał fokus na przycisku, więc kolejna Spacja aktywowała
  // ten przycisk zamiast Play/Pause. Po kliknięciu myszą zdejmujemy fokus;
  // klik wywołany z klawiatury ma detail === 0, więc nawigacja Tab-em działa.
  // Dotyczy też suwaków/checkboxów (inaczej uchodzą za „pisanie” i połykają
  // Spację) i całej strony poza oknami modalnymi. Select zdejmujemy po wyborze.
  useEffect(() => {
    const inModal = (el) => el.closest('.modal, .player-youtube-modal')
    const onClick = (e) => {
      if (e.detail === 0) return
      const el = e.target.closest?.('button, input[type=range], input[type=checkbox], input[type=radio]')
      if (el && !inModal(el)) el.blur()
    }
    const onChange = (e) => {
      if (e.target.tagName === 'SELECT' && !inModal(e.target)) e.target.blur()
    }
    // Suwak puszczony poza sobą nie dostaje clicka — łapiemy samo puszczenie
    const onPointerUp = () => {
      setTimeout(() => {
        const a = document.activeElement
        if (a?.matches?.('input[type=range]') && !inModal(a)) a.blur()
      }, 0)
    }
    document.addEventListener('click', onClick)
    document.addEventListener('change', onChange)
    document.addEventListener('pointerup', onPointerUp)
    return () => {
      document.removeEventListener('click', onClick)
      document.removeEventListener('change', onChange)
      document.removeEventListener('pointerup', onPointerUp)
    }
  }, [])

  // ── Skok do taktu ────────────────────────────────────────────────────────
  // Przesuwa kursor i widok, nie zmieniając stanu odtwarzania — gra dalej gra,
  // pauza zostaje pauzą (inaczej niż nawigacja po sekcjach z sidebara).
  const seekToBar = (bar) => {
    const api = apiRef.current
    const bars = barPositionsRef.current
    if (!api || !bars.length) return
    const target = Math.max(1, Math.min(bars.length, bar))
    const tick = barStartTick(target)
    if (tick == null) return
    api.tickPosition = tick
    currentBarRef.current = target
    requestAnimationFrame(() => { scrollToCursorRef.current() })
  }
  seekToBarRef.current = seekToBar

  // ── BPM ──────────────────────────────────────────────────────────────────
  // save = false: tempo z linku (wyzwanie, duet) nie nadpisuje zapamiętanego dla utworu
  const applyBpm = (newBpm, save = true) => {
    const clamped = Math.max(BPM_MIN, Math.min(BPM_MAX, newBpm))
    setBpm(clamped)
    setBpmInput(String(clamped))
    if (apiRef.current && originalBpmRef.current) {
      apiRef.current.playbackSpeed = clamped / originalBpmRef.current
      if (takeTimelineRef.current) pushTimelinePoint(undefined, playingRef.current)
    }
    if (save) saveBpm(songId, clamped)
    return clamped
  }
  applyBpmRef.current = applyBpm

  const handleBpmSlider = (e) => applyBpm(parseInt(e.target.value, 10))
  const handleBpmInput = (e) => setBpmInput(e.target.value)
  const handleBpmCommit = () => {
    const parsed = parseInt(bpmInput, 10)
    if (!isNaN(parsed)) applyBpm(parsed)
    else setBpmInput(String(bpm))
  }
  const handleBpmKey = (e) => {
    // Enter zatwierdza i oddaje fokus — inaczej skróty byłyby dalej martwe
    if (e.key === 'Enter') { handleBpmCommit(); e.currentTarget.blur() }
    if (e.key === 'ArrowUp') applyBpm((bpm ?? 120) + 1)
    if (e.key === 'ArrowDown') applyBpm((bpm ?? 120) - 1)
  }
  const stepBpm = (delta) => applyBpm((bpm ?? 120) + delta)
  const resetBpm = () => { if (originalBpmRef.current) applyBpm(originalBpmRef.current) }

  // ── Track selection ───────────────────────────────────────────────────────
  const handleTrackChange = (e) => {
    const at = apiRef.current
    const score = scoreRef.current
    // Fokus na <select> blokuje skróty (i Spacja rozwijałaby listę) — oddaj go
    e.target.blur()
    if (!at || !score) return
    const val = e.target.value
    if (val === 'all') {
      setSelectedTrackIndex(null)
      selectedTrackIndexRef.current = null
      at.renderTracks(score.tracks)
      if (songId != null) saveTrackIndex(songId, null)
    } else {
      const idx = parseInt(val, 10)
      setSelectedTrackIndex(idx)
      selectedTrackIndexRef.current = idx
      at.renderTracks([score.tracks[idx]])
      if (songId != null) saveTrackIndex(songId, idx)
    }
    // Solo / podkład idą za wyborem ścieżki
    applyMixToApi(at, score, soloTrackRef.current, backingTrackRef.current, selectedTrackIndexRef.current)
  }

  // Słychać tylko wybraną ścieżkę (alphaTab solo na kanale MIDI).
  const toggleSolo = () => {
    if (selectedTrackIndexRef.current == null) return
    const next = !soloTrackRef.current
    setSoloTrack(next)
    soloTrackRef.current = next
    saveSoloPref(next)
    if (next && backingYt?.on) backingYt.toggle()  // solo / podkład / backing YT: albo-albo
    if (next && backingTrackRef.current) {
      // Solo i podkład się wykluczają
      setBackingTrack(false)
      backingTrackRef.current = false
      saveBackingPref(false)
    }
    applyMixToApi(apiRef.current, scoreRef.current, soloTrackRef.current, backingTrackRef.current, selectedTrackIndexRef.current)
  }
  toggleSoloRef.current = toggleSolo

  // Podkład: wybrana ścieżka wyciszona, gra reszta zespołu — Ty grasz ją sam.
  // Działa z metronomem jak zwykłe odtwarzanie (kliknięcia z eventów MIDI).
  const toggleBacking = () => {
    if (selectedTrackIndexRef.current == null) return
    const next = !backingTrackRef.current
    setBackingTrack(next)
    backingTrackRef.current = next
    saveBackingPref(next)
    if (next && backingYt?.on) backingYt.toggle()
    if (next && soloTrackRef.current) {
      setSoloTrack(false)
      soloTrackRef.current = false
      saveSoloPref(false)
    }
    applyMixToApi(apiRef.current, scoreRef.current, soloTrackRef.current, backingTrackRef.current, selectedTrackIndexRef.current)
  }
  toggleBackingRef.current = toggleBacking

  // Backing YT włączony (przycisk, Y albo zapamiętany) gasi solo i podkład
  const backingYtOn = !!backingYt?.on
  useEffect(() => {
    if (!backingYtOn || (!soloTrackRef.current && !backingTrackRef.current)) return
    setSoloTrack(false)
    soloTrackRef.current = false
    saveSoloPref(false)
    setBackingTrack(false)
    backingTrackRef.current = false
    saveBackingPref(false)
    applyMixToApi(apiRef.current, scoreRef.current, false, false, selectedTrackIndexRef.current)
  }, [backingYtOn])

  // ── Volume ────────────────────────────────────────────────────────────────
  const handleVolume = (e) => {
    const v = posToVol(parseFloat(e.target.value))
    setMasterVolume(v)
  }

  // ── Metronome ─────────────────────────────────────────────────────────────
  const toggleMetronome = () => {
    const next = !metronomeOn
    // Inicjalizuj AudioContext przy pierwszym włączeniu (wymaga gestu użytkownika)
    if (next) {
      getAudioCtx()
      // Włączenie metronomu też liczy się jako ćwiczenie — wystartuj sesję
      startSessionIfNeededRef.current()
    }
    setMetronomeOn(next)
    metronomeOnRef.current = next
  }

  const handleMetronomeVolume = (e) => {
    const v = parseFloat(e.target.value)
    setMetronomeVolume(v)
    metronomeVolumeRef.current = v
  }

  // ── Odliczanie przed startem odtwarzania ─────────────────────────────────
  // Zamiast od razu grać, klikamy jeden takt metronomem (akcent na "raz")
  // i dopiero wtedy startujemy odtwarzanie — niezależnie od tego, czy pętla
  // jest włączona.
  // Zaplanowane, a jeszcze niezagrane kliki odliczania — wyciszamy
  const stopCountInClicks = () => {
    for (const src of countInSourcesRef.current) {
      try { src.stop() } catch {}
    }
    countInSourcesRef.current = []
  }

  const cancelCountIn = () => {
    if (countInTimerRef.current) {
      clearTimeout(countInTimerRef.current)
      countInTimerRef.current = null
    }
    stopCountInClicks()
    setCountingIn(false)
  }
  cancelCountInRef.current = cancelCountIn

  const requestPlayPause = () => {
    const at = apiRef.current
    if (!at || !readyRef.current) return
    // Klik w trakcie odliczania = anuluj (nie startuj)
    if (countInTimerRef.current) {
      cancelCountIn()
      return
    }
    if (!playingRef.current && countInOnRef.current) {
      startCountIn(barAtTick(at.tickPosition))
    } else {
      at.playPause()
    }
  }
  requestPlayPauseRef.current = requestPlayPause

  // Numer taktu (1-indexed) dla pozycji w tickach.
  const barAtTick = (tick) => {
    const bars = barPositionsRef.current
    if (tick == null || !bars.length) return currentBarRef.current || 1
    return barAt(getOrder(), tick) ?? 1
  }

  // Tempo obowiązujące na początku danego taktu. Utwory miewają zmiany tempa
  // (automatyzacje), więc bazowe bpm utworu to za mało — odliczanie w złym
  // tempie brzmi tak, jakby muzyka po nim wchodziła za szybko albo za wolno.
  const scoreTempoAtBar = (bar) => {
    let tempo = originalBpmRef.current ?? 120
    const mbs = scoreRef.current?.masterBars
    if (!mbs?.length) return tempo
    const last = Math.min(Math.max(bar, 1), mbs.length)
    for (let i = 0; i < last; i++) {
      const mb = mbs[i]
      const autos = mb?.tempoAutomations ?? (mb?.tempoAutomation ? [mb.tempoAutomation] : [])
      for (const a of autos) {
        // W takcie startowym liczy się tylko zmiana na jego początku
        if (i === last - 1 && (a?.ratioPosition ?? 0) > 0) continue
        if (typeof a?.value === 'number' && a.value > 0) tempo = a.value
      }
    }
    return tempo
  }

  // Siatka odliczania dla taktu: ile klików i co ile sekund.
  // `speed` — mnożnik tempa; domyślnie tempo ćwiczenia z suwaka BPM.
  const countInGrid = (bar, speed) => {
    const mb = scoreRef.current?.masterBars?.[bar - 1]
    const num = mb?.timeSignatureNumerator || timeSigNumeratorRef.current || 4
    const den = mb?.timeSignatureDenominator || 4
    // Tempo w MIDI zawsze dotyczy ćwierćnuty; playbackSpeed to nasze bpm/oryginalne
    speed ??= apiRef.current?.playbackSpeed
      || ((bpmRef.current && originalBpmRef.current) ? bpmRef.current / originalBpmRef.current : 1)
    const quarter = 60 / (scoreTempoAtBar(bar) * speed)
    let beats = num
    let beatQuarters = 4 / den
    // Metra złożone (6/8, 9/8, 12/8) liczy się grupami po trzy ósemki
    if (den === 8 && num > 3 && num % 3 === 0) {
      beats = num / 3
      beatQuarters = 1.5
    }
    return { beats, period: quarter * beatQuarters }
  }

  // Jeden takt klików, po nim start odtwarzania. Wspólne dla Play
  // i każdego kolejnego okrążenia pętli (playerFinished).
  // `bar` — takt, od którego ruszy muzyka: stąd tempo i metrum odliczania.
  // `fromLoopEnd` — restart pętli (nie pierwsze Play), patrz stop() niżej.
  const startCountIn = (bar, fromLoopEnd = false) => {
    // Dwa odliczania naraz to podwójne kliki nie w rytm — stare anulujemy
    if (countInTimerRef.current) {
      clearTimeout(countInTimerRef.current)
      countInTimerRef.current = null
    }
    stopCountInClicks()
    const ctx = getAudioCtxRef.current()
    const { beats, period } = countInGrid(bar || currentBarRef.current || 1)
    const t0 = ctx.currentTime + 0.1
    for (let i = 0; i < beats; i++) {
      countInSourcesRef.current.push(
        ...playCountInClick(ctx, i === 0, metronomeVolumeRef.current, t0 + i * period))
    }
    setCountingIn(true)
    startSessionIfNeededRef.current()
    countInTimerRef.current = setTimeout(() => {
      countInTimerRef.current = null
      countInSourcesRef.current = []
      setCountingIn(false)
      const at = apiRef.current
      if (!at) return
      // Przy restarcie pętli samo play() nie wystarcza: po kilku okrążeniach
      // synth alphaTab się rozjeżdża — zdarzenia MIDI zaczynają wyprzedzać dźwięk
      // (metronom przyspiesza), a w końcu odtwarzanie staje na amen. Dodatkowy
      // stop() (zeruje bufory i cofa na początek zakresu) to kasuje — sprawdzone
      // pomiarem: bez niego rozjazd w 3. okrążeniu, z nim 4+ równe.
      // Przy pierwszym Play nie wolno go wołać, bo skoczyłby z pozycji kursora.
      if (fromLoopEnd) at.stop()
      at.play()
    }, Math.max(0, (t0 - ctx.currentTime + beats * period) * 1000))
  }
  startCountInRef.current = startCountIn

  const toggleCountIn = () => {
    const next = !countInOnRef.current
    setCountInOn(next)
    countInOnRef.current = next
    saveCountInPref(next)
    // Z odliczaniem pętlę obsługujemy sami (patrz playerFinished)
    if (apiRef.current && loopOnRef.current) apiRef.current.isLooping = !next
  }
  toggleCountInRef.current = toggleCountIn

  // Odliczanie dla wideo z YouTube (PlayerPage). Film leci w oryginalnym
  // tempie utworu razy jego własna prędkość, więc suwak BPM tu nie gra roli;
  // metrum i tempo z 1. taktu, bo pozycji filmu nie da się przełożyć na takt.
  // Osobne źródła i timer — nie gryzie się z odliczaniem tabulatury.
  // Zwraca funkcję anulującą.
  const runVideoCountIn = (rate, onDone) => {
    const ctx = getAudioCtx()
    const { beats, period } = countInGrid(1, rate || 1)
    const t0 = ctx.currentTime + 0.1
    const sources = []
    for (let i = 0; i < beats; i++) {
      sources.push(...playCountInClick(ctx, i === 0, metronomeVolumeRef.current, t0 + i * period))
    }
    const timer = setTimeout(onDone, Math.max(0, (t0 - ctx.currentTime + beats * period) * 1000))
    return () => {
      clearTimeout(timer)
      for (const src of sources) {
        try { src.stop() } catch {}
      }
    }
  }
  if (countInApiRef) {
    countInApiRef.current = {
      isOn: () => countInOnRef.current,
      toggle: toggleCountIn,
      run: runVideoCountIn,
    }
  }

  // ── Loop ──────────────────────────────────────────────────────────────────
  const clampBar = (val, min, max) => Math.max(min, Math.min(max, val))

  const handleLoopStartChange = (e) => {
    const v = parseInt(e.target.value, 10)
    if (isNaN(v)) return
    const clamped = clampBar(v, 1, totalBars)
    setLoopStart(clamped)
    if (clamped > loopEnd) setLoopEnd(clamped)
  }

  const handleLoopEndChange = (e) => {
    const v = parseInt(e.target.value, 10)
    if (isNaN(v)) return
    const clamped = clampBar(v, 1, totalBars)
    setLoopEnd(clamped)
    if (clamped < loopStart) setLoopStart(clamped)
  }

  const applyLoopRange = (start, end) => {
    const at = apiRef.current
    if (!at) return
    const bars = barPositionsRef.current
    if (!bars.length) return
    // null = zakres, którego alphaTab nigdy nie gra po kolei (np. volta) → sam takt początkowy
    const { startTick, endTick } = rangeTicks(getOrder(), start, end)
      ?? rangeTicks(getOrder(), start, start) ?? { startTick: 0, endTick: bars[bars.length - 1].end }
    // Ustawienie playbackRange przeskakuje na jego początek — przy zmianie
    // zakresu w trakcie grania (drag, [ ] { }) zostajemy tam, gdzie byliśmy,
    // o ile to wciąż w środku pętli.
    const prevTick = at.tickPosition
    at.playbackRange = { startTick, endTick }
    if (prevTick >= startTick && prevTick < endTick) at.tickPosition = prevTick
    // Z odliczaniem alphaTab ma się zatrzymać na końcu zakresu — zapętlamy sami
    at.isLooping = !countInOnRef.current
  }
  applyLoopRangeRef.current = applyLoopRange

  // Zakres zmieniony gdy pętla gra (drag, Shift+klik, [ ] { }, pola) → od razu
  // do alphaTab. toggleLoop wcześniej ustawił to samo, powtórka jest neutralna.
  useEffect(() => {
    if (loopOn && ready) applyLoopRange(loopStart, loopEnd)
  }, [loopOn, loopStart, loopEnd, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const setLoopRange = (start, end) => {
    setLoopStart(start)
    setLoopEnd(end)
    loopStartRef.current = start
    loopEndRef.current = end
  }
  setLoopRangeRef.current = setLoopRange

  // Klik na tabulaturze (bez przeciągnięcia) — patrz komentarz przy listenerach
  // Wejście/wyjście z trybu edycji (przycisk EDYCJA, skrót E)
  const toggleEdit = () => {
    if (!canEdit) return
    const track = scoreRef.current?.tracks[selectedTrackIndexRef.current ?? 0]
    if (!editorRef.current.editing && !canEditStaff(track?.staves[0])) return
    if (editorRef.current.editing) editorRef.current.stop()
    else {
      cancelCountInRef.current?.()
      setShowSavedLoops(false)
      setNoteBar(null)
      editorRef.current.start()
    }
  }
  const toggleEditRef = useRef(null)
  toggleEditRef.current = toggleEdit

  const handleTabClick = (bar, beat, ev) => {
    const at = apiRef.current
    if (!at) return
    const start = loopStartRef.current
    const end = loopEndRef.current

    if (ev?.shiftKey) {
      // Pętla wyłączona i był wcześniej klik → zaznacz od tamtego taktu do tego,
      // jak przy zaznaczaniu tekstu. Działa przez przewijanie, więc zakres może
      // być dłuższy niż ekran. Kotwica zostaje — kolejny Shift+klik poprawia koniec.
      const anchor = selectAnchorRef.current
      if (!loopOnRef.current && anchor != null) {
        setLoopRange(Math.min(anchor, bar), Math.max(anchor, bar))
        return
      }
      // Pętla gra → dosuń bliższą krawędź
      if (bar < start) setLoopRange(bar, end)
      else if (bar > end) setLoopRange(start, bar)
      else if (bar - start < end - bar) setLoopRange(bar, end)
      else setLoopRange(start, bar)
      return
    }
    selectAnchorRef.current = bar
    if (ev?.detail >= 2) {
      setLoopRange(bar, bar)
      return
    }

    // Klik poza grającą pętlą = "chcę gdzie indziej" → pętla off, zakres zostaje
    if (loopOnRef.current && (bar < start || bar > end)) {
      at.isLooping = false
      at.playbackRange = null
      setLoopOn(false)
      loopOnRef.current = false
    }
    // getBeatStart zna tylko pierwsze przejście; w pętli za repetycją przesuwamy na to, które gra
    const barTick = barStartTick(bar)
    const beatTick = at.tickCache?.getBeatStart(beat)
    const tick = beatTick != null && barTick != null ? beatTick + barTick - barStart(getOrder(), bar) : barTick
    if (tick == null) return
    at.tickPosition = tick
    currentBarRef.current = bar
  }
  handleTabClickRef.current = handleTabClick

  // Zakres pętli narysowany na tabulaturze (własna warstwa, patrz barHeatOverlay)
  const repaintLoopRange = () => {
    const at = apiRef.current
    const container = containerRef.current
    if (!at || !container) return
    const lookup = at.boundsLookup ?? at.renderer?.boundsLookup
    const start = loopStartRef.current
    const end = loopEndRef.current
    // Domyślny zakres (cały utwór) bez włączonej pętli to nie zaznaczenie — nie rysuj
    const wholeSong = start === 1 && end === totalBarsRef.current
    if (wholeSong && !loopOnRef.current) paintLoopRange(container, lookup, null, null, false)
    else paintLoopRange(container, lookup, start, end, loopOnRef.current)
  }
  repaintLoopRangeRef.current = repaintLoopRange
  useEffect(() => {
    if (ready) repaintLoopRange()
  }, [loopStart, loopEnd, loopOn, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleLoop = () => {
    if (!apiRef.current) return
    if (!loopOnRef.current) {
      let start = loopStartRef.current
      let end = loopEndRef.current
      // Jeśli gra i aktualnie grany takt jest poza wybranym zakresem,
      // zapętl bieżący takt zamiast wcześniej klikniętego.
      const curr = currentBarRef.current
      if (playingRef.current && curr > 0 && (curr < start || curr > end)) {
        start = curr
        end = curr
        setLoopStart(curr)
        setLoopEnd(curr)
        loopStartRef.current = curr
        loopEndRef.current = curr
      }
      applyLoopRange(start, end)
      setLoopOn(true)
    } else {
      apiRef.current.isLooping = false
      apiRef.current.playbackRange = null
      setLoopOn(false)
    }
  }
  toggleLoopRef.current = toggleLoop

  // Skok do taktu spoza pętli = wyłącz pętlę (jak klik na tabie), zakres zostaje.
  // Gdy gra — gra dalej od nowego miejsca; w trakcie odliczania między
  // okrążeniami odliczanie rusza od nowa, już od nowego taktu.
  const leaveLoopTo = (bar) => {
    const at = apiRef.current
    if (!at) return
    const wasCounting = !!countInTimerRef.current
    if (wasCounting) cancelCountIn()
    if (loopOnRef.current && (bar < loopStartRef.current || bar > loopEndRef.current)) {
      at.isLooping = false
      at.playbackRange = null
      setLoopOn(false)
      loopOnRef.current = false
    }
    seekToBar(bar)
    selectAnchorRef.current = bar
    if (wasCounting) requestPlayPause()
  }

  const clearLoop = () => {
    setLoopOn(false)
    setLoopStart(1)
    setLoopEnd(totalBarsRef.current)
    if (apiRef.current) {
      apiRef.current.isLooping = false
      apiRef.current.playbackRange = null
    }
  }
  clearLoopRef.current = clearLoop

  // ── Zapisane pętle ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!user || !songId) return
    getSavedLoops(songId)
      .then(({ data }) => setSavedLoops(data))
      .catch(() => {})
  }, [user, songId])

  const handleSaveLoop = async () => {
    const name = saveLoopName.trim()
    if (!name || savingLoop) return
    setSavingLoop(true)
    setSaveLoopError('')
    try {
      const { data } = await createSavedLoop(songId, {
        name,
        measure_start: loopStartRef.current,
        measure_end: loopEndRef.current,
      })
      setSavedLoops(prev => [...prev, data].sort((a, b) =>
        a.measure_start !== b.measure_start
          ? a.measure_start - b.measure_start
          : a.name.localeCompare(b.name)
      ))
      setSaveLoopName('')
    } catch (err) {
      const msg = err?.response?.data?.detail
        || Object.values(err?.response?.data || {}).flat().join(' ')
        || 'Błąd zapisu'
      setSaveLoopError(msg)
    }
    setSavingLoop(false)
  }

  const handleDeleteSavedLoop = async (id) => {
    try {
      await deleteSavedLoop(id)
      setSavedLoops(prev => prev.filter(l => l.id !== id))
    } catch {}
  }

  const handleLoadSavedLoop = (loop) => {
    setLoopStart(loop.measure_start)
    setLoopEnd(loop.measure_end)
    loopStartRef.current = loop.measure_start
    loopEndRef.current = loop.measure_end
    applyLoopRangeRef.current?.(loop.measure_start, loop.measure_end)
    setLoopOn(true)
    loopOnRef.current = true
  }

  // ── Notatki do taktów ─────────────────────────────────────────────────────
  useEffect(() => {
    setBarNotes({})
    setNoteBar(null)
    if (!user || !songId) return
    getBarNotes(songId)
      .then(({ data }) => setBarNotes(Object.fromEntries(data.map(n => [n.measure, n.text]))))
      .catch(() => {})
  }, [user, songId])

  const repaintBarNotes = () => {
    const at = apiRef.current
    const container = containerRef.current
    if (!at || !container) return
    const lookup = at.boundsLookup ?? at.renderer?.boundsLookup
    paintBarNotes(container, lookup, barNotesRef.current, (bar) => openNoteEditorRef.current?.(bar))
  }
  repaintBarNotesRef.current = repaintBarNotes
  useEffect(() => {
    barNotesRef.current = barNotes
    if (ready) repaintBarNotes()
  }, [barNotes, ready])

  // Bez argumentu: takt pod kursorem (grany albo ostatnio kliknięty)
  const openNoteEditor = (bar) => {
    if (!user || !readyRef.current) return
    const target = bar ?? (currentBarRef.current || 1)
    setShowSavedLoops(false)
    setNoteBar(target)
    setNoteDraft(barNotesRef.current[target] ?? '')
    setNoteError('')
  }
  openNoteEditorRef.current = openNoteEditor

  const handleSaveNote = async (text) => {
    const bar = noteBar
    if (bar == null || noteSaving) return
    const clean = text.trim()
    setNoteSaving(true)
    setNoteError('')
    try {
      await saveBarNote(songId, bar, clean)
      setBarNotes(prev => {
        const next = { ...prev }
        if (clean) next[bar] = clean
        else delete next[bar]
        return next
      })
      setNoteBar(null)
    } catch (err) {
      const msg = err?.response?.data?.detail
        || Object.values(err?.response?.data || {}).flat().join(' ')
        || 'Błąd zapisu'
      setNoteError(msg)
    }
    setNoteSaving(false)
  }

  // Klik w notatkę na liście → skok do taktu + jej edycja
  const jumpToNote = (bar) => {
    const api = apiRef.current
    const tick = barStartTick(bar)
    if (api && tick != null) {
      api.tickPosition = tick
      currentBarRef.current = bar
      requestAnimationFrame(() => { scrollToCursorRef.current() })
    }
    openNoteEditor(bar)
  }

  // ── Analiza riffów ───────────────────────────────────────────────────────
  // Klik w zakres taktów w modalu → pętla na ten riff + przewinięcie widoku.
  const handleRiffRangeSelect = (start, end) => {
    setLoopStart(start)
    setLoopEnd(end)
    loopStartRef.current = start
    loopEndRef.current = end
    applyLoopRange(start, end)
    setLoopOn(true)
    loopOnRef.current = true
    setShowRiffs(false)

    const api = apiRef.current
    const tick = barStartTick(start)
    if (api && tick != null) {
      api.tickPosition = tick
      requestAnimationFrame(() => { scrollToCursorRef.current() })
    }
  }

  // ── Własny silnik tabów ───────────────────────────────────────────────────
  const engineTracks = useMemo(() => {
    if (!engineScore) return null
    return selectedTrackIndex == null ? engineScore.tracks : [engineScore.tracks[selectedTrackIndex]].filter(Boolean)
  }, [engineScore, selectedTrackIndex])
  const engineOn = ownEngine && ready && canRender(engineTracks)
  // Ukryty alphaTab nie może przewijać widoku za swoim (niewidocznym) kursorem
  useEffect(() => {
    const at = apiRef.current
    if (!at) return
    const none = () => {}
    at.customScrollHandler = engineOn
      ? { forceScrollTo: none, onBeatCursorUpdating: none, [Symbol.dispose]: none } : undefined
  }, [engineOn, engineScore])
  // Przełączenie widoku w trakcie edycji: zaznaczenie musi się pojawić w drugim silniku
  useEffect(() => { editorRef.current?.repaint() }, [engineOn])
  // Ta sama reguła co w repaintBarHeat, tylko jako dane
  const engineHeat = useMemo(() => {
    if (!engineOn || !barHeatOn) return null
    const peer = heatPeer ? peerHeats.find(p => p.peer === heatPeer) : null
    const plays = peer ? peer.bar_plays || {} : stats?.measure_heat || {}
    const liveBars = peer ? null : liveBarsRef.current
    return {
      at: makeIntensityAt({ measure_heat: plays }, liveBars),
      markCold: Object.keys(plays).length > 0 || !!liveBars?.size,
    }
  }, [engineOn, barHeatOn, stats, liveBarsTick, heatPeer, peerHeats]) // eslint-disable-line react-hooks/exhaustive-deps
  const wholeSongRange = loopStart === 1 && loopEnd === totalBars
  // Te same zdarzenia, które śle alphaTab — klik, drag i Shift+klik obsługuje jeden kod
  const sendEnginePointer = (type, beat, originalEvent, string) => {
    if (type === 'Move' && !dragRef.current) return
    const ev = new CustomEvent(`alphaTab.beatMouse${type}`, { detail: beat })
    ev.originalEvent = originalEvent
    ev.string = string
    containerRef.current?.dispatchEvent(ev)
  }

  // ── Wejście z linku (utils/playerLink.js): pętla, tempo, duet ─────────────
  // Raz na wejście (preset.key), dopiero gdy wczytany jest TEN utwór — scoreLoaded
  // zeruje pętlę i przywraca zapamiętane tempo, więc wcześniej wszystko by przepadło.
  // Tuż po wczytaniu kursor stoi jeszcze na początku (pozycja wraca z workera, render
  // dochodzi partiami), więc widok przewijamy dopiero, gdy takt jest narysowany.
  const scrollToLinkedBarRef = useRef(null)
  scrollToLinkedBarRef.current = (bar, tries = 0) => {
    setTimeout(() => {
      const at = apiRef.current
      if (!at || playingRef.current || currentBarRef.current !== bar) return
      const drawn = engineRef.current || (at.boundsLookup ?? at.renderer?.boundsLookup)?.findMasterBarByIndex?.(bar - 1)
      if (drawn) { scrollToCursorRef.current() }
      else if (tries < 12) scrollToLinkedBarRef.current?.(bar, tries + 1)
    }, 400)
  }
  const appliedPresetRef = useRef(null)
  useEffect(() => {
    if (!preset || !ready || appliedPresetRef.current === preset.key) return
    if (preset.songId !== songId || loadedSongRef.current !== songId) return
    appliedPresetRef.current = preset.key
    cancelCountIn()
    if (preset.bpm) applyBpm(preset.bpm, false)
    // Takt spoza utworu (stary link, inna wersja tabu) — otwieramy normalnie
    const bars = barPositionsRef.current.length
    const from = preset.from <= bars ? preset.from : null
    const target = from ?? (preset.bar <= bars ? preset.bar : null)
    if (!target) return
    if (!midiLoadedRef.current) pendingBarRef.current = target
    if (from) {
      const to = Math.max(from, Math.min(preset.to, bars))
      setLoopRange(from, to)
      applyLoopRange(from, to)
      setLoopOn(true)
      loopOnRef.current = true
      selectAnchorRef.current = from
    }
    seekToBar(target)
    if (midiLoadedRef.current) scrollToLinkedBarRef.current(target)
  }, [preset, ready, songId]) // eslint-disable-line react-hooks/exhaustive-deps
  const appliedDuetRef = useRef(null)
  useEffect(() => {
    if (!preset?.duet || preset.songId !== songId || appliedDuetRef.current === preset.key) return
    if (!peerTakes.some(t => t.uid === preset.duet)) return
    appliedDuetRef.current = preset.key
    setDuetUid(preset.duet)
  }, [preset, peerTakes, songId])

  // ─────────────────────────────────────────────────────────────────────────
  const progress = endTime > 0 ? (currentTime / endTime) * 100 : 0
  const isOriginalBpm = bpm === originalBpmRef.current
  const loopValid = loopStart <= loopEnd

  return (
    <>
    {showShortcuts && <KeyboardShortcutsModal onClose={() => setShowShortcuts(false)} />}

    {editor.editing && <TabEditPanel editor={editor} onClose={toggleEdit} />}

    {showRiffs && scoreRef.current && (
      <RiffsModal
        score={scoreRef.current}
        initialTrackIndex={selectedTrackIndex ?? 0}
        onClose={() => setShowRiffs(false)}
        onSelectRange={handleRiffRangeSelect}
      />
    )}

    {/* Saved loops panel — pojawia się nad panelem pętli */}
    {ready && totalBars > 0 && user && showSavedLoops && (
      <div className="at-saved-loops-panel">
        <div className="at-saved-loops-header">
          <span>Zapisane pętle</span>
          <button className="at-saved-loops-close" onClick={() => setShowSavedLoops(false)}><IconClose /></button>
        </div>

        <div className="at-save-loop-form">
          <input
            className="at-save-loop-name-input"
            type="text"
            placeholder={`Nazwa dla taktów ${loopStart}–${loopEnd}…`}
            value={saveLoopName}
            onChange={e => { setSaveLoopName(e.target.value); setSaveLoopError('') }}
            onKeyDown={e => e.key === 'Enter' && handleSaveLoop()}
            maxLength={60}
          />
          <button
            className="at-save-loop-btn"
            onClick={handleSaveLoop}
            disabled={!saveLoopName.trim() || savingLoop}
            title={`Zapisz takt ${loopStart}–${loopEnd}`}
          >{savingLoop ? '…' : 'Zapisz'}</button>
        </div>
        {saveLoopError && <p className="at-save-loop-error">{saveLoopError}</p>}

        {savedLoops.length === 0 ? (
          <p className="at-no-saved-loops">Brak zapisanych pętli</p>
        ) : (
          <ul className="at-saved-loops-list">
            {savedLoops.map(loop => (
              <li key={loop.id} className="at-saved-loop-item">
                <button
                  className="at-saved-loop-load"
                  onClick={() => handleLoadSavedLoop(loop)}
                  title={`Wczytaj takty ${loop.measure_start}–${loop.measure_end}`}
                >
                  <span className="at-saved-loop-name">{loop.name}</span>
                  <span className="at-saved-loop-range">{loop.measure_start}–{loop.measure_end}</span>
                </button>
                <button
                  className="at-saved-loop-delete"
                  onClick={() => handleDeleteSavedLoop(loop.id)}
                  title="Usuń pętlę"
                ><IconClose /></button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )}

    {/* Notatka do taktu — edycja + lista notatek utworu */}
    {ready && user && noteBar != null && (
      <div className="at-saved-loops-panel at-notes-panel">
        <div className="at-saved-loops-header">
          <span>Notatka · takt {noteBar}</span>
          <button className="at-saved-loops-close" onClick={() => setNoteBar(null)} title="Zamknij (Esc)"><IconClose /></button>
        </div>

        <div className="at-save-loop-form">
          <input
            key={noteBar}
            autoFocus
            className="at-save-loop-name-input"
            type="text"
            placeholder="np. uważaj na zmianę chwytu…"
            value={noteDraft}
            onChange={e => { setNoteDraft(e.target.value); setNoteError('') }}
            onKeyDown={e => e.key === 'Enter' && handleSaveNote(noteDraft)}
            maxLength={200}
          />
          <button
            className="at-save-loop-btn"
            onClick={() => handleSaveNote(noteDraft)}
            disabled={noteSaving || (!noteDraft.trim() && !barNotes[noteBar])}
            title={noteDraft.trim() ? 'Zapisz notatkę (Enter)' : 'Pusta notatka = usunięcie'}
          >{noteSaving ? '…' : 'Zapisz'}</button>
          {barNotes[noteBar] && (
            <button
              className="at-saved-loop-delete at-note-delete"
              onClick={() => handleSaveNote('')}
              disabled={noteSaving}
              title="Usuń notatkę"
            ><IconTrash /></button>
          )}
        </div>
        {noteError && <p className="at-save-loop-error">{noteError}</p>}

        {Object.keys(barNotes).length === 0 ? (
          <p className="at-no-saved-loops">Brak notatek w tym utworze</p>
        ) : (
          <ul className="at-saved-loops-list">
            {Object.entries(barNotes)
              .map(([bar, text]) => [Number(bar), text])
              .sort((a, b) => a[0] - b[0])
              .map(([bar, text]) => (
                <li key={bar} className={`at-saved-loop-item ${bar === noteBar ? 'at-note-item--active' : ''}`}>
                  <button
                    className="at-saved-loop-load"
                    onClick={() => jumpToNote(bar)}
                    title={`Skocz do taktu ${bar}: ${text}`}
                  >
                    <span className="at-saved-loop-range at-note-bar">{bar}</span>
                    <span className="at-saved-loop-name">{text}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>
    )}

    {/* Zastój na pętli — przypomnienie, że reszta utworu czeka */}
    {ready && stuckShown && (() => {
      const next = loopEnd < totalBars ? loopEnd + 1 : null
      const fresh = progressInfo?.nextNewBar
      const showFresh = fresh != null && (fresh < loopStart || fresh > loopEnd) && fresh !== next
      return (
        <div className="at-saved-loops-panel at-stuck-panel" role="status">
          <div className="at-saved-loops-header">
            <span>Takty {loopStart}–{loopEnd} · {Math.floor(loopSecs / 60)} min</span>
            <button
              className="at-saved-loops-close"
              onClick={() => snoozeStuck(Infinity)}
              title="Nie przypominaj o tym zakresie w tej sesji"
            ><IconClose /></button>
          </div>
          <p className="at-stuck-text">
            Szlifujesz ten fragment już dłuższą chwilę. Wystarczy, że jest „dość dobrze” —
            wrócisz do niego później, a reszta utworu czeka
            {fresh != null ? <> (nowe od taktu <b>{fresh}</b>)</> : null}.
          </p>
          <div className="at-stuck-actions">
            {next != null && (
              <button
                className="at-save-loop-btn"
                onClick={() => leaveLoopTo(next)}
                title={`Wyłącz pętlę i graj dalej od taktu ${next}`}
              >Graj dalej od t. {next}</button>
            )}
            {showFresh && (
              <button
                className="at-save-loop-btn"
                onClick={() => leaveLoopTo(fresh)}
                title={`Pierwszy takt zagrany mniej niż ${LEARNED_PLAYS}× — wyłącz pętlę i skocz tam`}
              >Do nowych: t. {fresh}</button>
            )}
            <button
              className="at-stuck-snooze"
              onClick={() => snoozeStuck(loopSecs + STUCK_SNOOZE_MINUTES * 60)}
              title={`Przypomnij znowu za ${STUCK_SNOOZE_MINUTES} min`}
            >Jeszcze {STUCK_SNOOZE_MINUTES} min</button>
          </div>
        </div>
      )
    })()}

    {/* Dolny pasek — tempo, pętla i ścieżka w jednym.
        Bramkowany na totalBars (nie na ready), żeby przy zmianie utworu został
        widoczny ze starymi danymi i tylko przygasł, zamiast znikać. */}
    {totalBars > 0 && (
      <div className={`at-bottom-bar ${ready ? '' : 'at-bottom-bar--loading'}`}>

        {/* Rząd 1: granie i dźwięk, rząd 2: tempo, pętla, REC, „Więcej” */}
        <div className="at-bb-row">

        {/* Transport — play, stop, głośność, metronom */}
        <div className="at-transport at-bb-group">
          <button
            className={`at-btn ${playing ? 'at-btn-pause' : 'at-btn-play'} ${countingIn ? 'at-btn--countin' : ''}`}
            onClick={requestPlayPause}
            disabled={!ready}
            title={countingIn ? 'Odliczanie… (klik = anuluj)' : playing ? 'Pauza (Spacja)' : 'Graj (Spacja)'}
          >{playing ? <IconPause /> : <IconPlay />}</button>

          <button
            className="at-btn"
            onClick={() => { cancelCountIn(); apiRef.current?.stop() }}
            disabled={!ready}
            title="Stop (S)"
          ><IconStop /></button>

          <label className="at-control-label" title="Głośność ścieżek, do 200% (↑/↓)">
            <span>Vol {Math.round(masterVolume * 100)}%</span>
            <input type="range" min="0" max="1" step="0.01" value={volToPos(masterVolume)} onChange={handleVolume} />
          </label>

          <div className="at-metronome-group">
            <button
              className={`at-btn at-btn-metro ${metronomeOn ? 'at-btn-metro--on' : ''}`}
              onClick={toggleMetronome}
              disabled={!ready}
              title={metronomeOn ? 'Metronom ON — klika w trakcie odtwarzania (M)' : 'Metronom OFF (M)'}
            ><IconDrum /></button>
          </div>

          {/* Co słychać: solo / podkład (tylko przy kilku ścieżkach) i backing z YT */}
          {(tracks.length > 1 || backingYt) && (
            <div className="at-track-mix">
              {tracks.length > 1 && (<>
              <button
                className={`at-track-solo ${soloTrack && selectedTrackIndex != null ? 'at-track-solo--on' : ''}`}
                onClick={toggleSolo}
                disabled={selectedTrackIndex == null}
                title={selectedTrackIndex == null
                  ? 'Wybierz pojedynczą ścieżkę, żeby ją wyciszyć solo (T)'
                  : soloTrack
                    ? 'Wyłącz solo — słychać wszystkie ścieżki (T)'
                    : 'Solo — słychać tylko wybraną ścieżkę (T)'}
              >SOLO</button>

              <button
                className={`at-track-solo ${backingTrack && selectedTrackIndex != null ? 'at-track-solo--on' : ''}`}
                onClick={toggleBacking}
                disabled={selectedTrackIndex == null}
                title={selectedTrackIndex == null
                  ? 'Wybierz pojedynczą ścieżkę, żeby zrobić z reszty podkład (B)'
                  : backingTrack
                    ? 'Wyłącz podkład — słychać wszystkie ścieżki (B)'
                    : 'Podkład — wycisz wybraną ścieżkę, gra reszta zespołu; działa też z metronomem (B)'}
              >PODKŁAD</button>
              </>)}

              {backingYt && (
                <button
                  className={`at-track-solo ${backingYt.on ? 'at-track-solo--on' : ''}`}
                  onClick={backingYt.toggle}
                  title={backingYt.error
                    ? `Backing YT: ${backingYt.error}`
                    : backingYt.loading
                      ? 'Pobieram audio filmu…'
                      : backingYt.on
                        ? 'Wyłącz backing z YouTube — wraca syntezator (Y)'
                        : 'Backing z YouTube zamiast syntezatora; pętle, BPM i metronom działają jak zwykle (Y)'}
                >BACKING YT{backingYt.error ? ' !' : backingYt.loading ? '…' : ''}</button>
              )}
            </div>
          )}
        </div>

        {/* Duet z take'iem kolegi (coop) */}
        {peerTakes.length > 0 && (
          <div className="at-duet at-bb-group">
            <button
              className={`at-track-solo ${duetUid ? 'at-track-solo--on' : ''}`}
              onClick={toggleDuet}
              title={duetUid
                ? 'Wyłącz duet — nagranie kolegi przestaje grać (D)'
                : 'Duet — pod tabem gra nagranie kolegi z tego utworu, idzie za kursorem jak podkład; take z AUTO-REC zapamięta, z czym był (D)'}
            >DUET</button>
          </div>
        )}
        </div>

        <div className="at-bb-row">
        {/* BPM */}
        <div className="at-bpm-panel at-bb-group">
          <span className="at-bpm-panel-label">BPM</span>
          <button className="at-bpm-step" onClick={() => stepBpm(-5)} disabled={(bpm ?? 0) <= BPM_MIN} title="-5 BPM (-)">−</button>
          <div className="at-bpm-field">
            <input
              className="at-bpm-input" type="number" min={BPM_MIN} max={BPM_MAX}
              value={bpmInput} onChange={handleBpmInput} onBlur={handleBpmCommit}
              onKeyDown={handleBpmKey} title="Tempo (BPM)"
            />
          </div>
          <button className="at-bpm-step" onClick={() => stepBpm(+5)} disabled={(bpm ?? 0) >= BPM_MAX} title="+5 BPM (+)">+</button>
          {ready && !isOriginalBpm && (
            <button className="at-bpm-reset" onClick={resetBpm} title={`Reset do ${originalBpmRef.current} BPM`}><IconReset /></button>
          )}
        </div>

        {/* Pętla */}
        {totalBars > 0 && (
          <div className="at-loop-row at-bb-group">
            <div className="at-loop-range-inputs">
              <span className="at-loop-range-hint">t.</span>
              <input
                className="at-loop-bar-input"
                type="number"
                min={1}
                max={totalBars}
                value={loopStart}
                onChange={handleLoopStartChange}
                onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
                title="Pierwszy takt pętli"
              />
              <span className="at-loop-dash">–</span>
              <input
                className="at-loop-bar-input"
                type="number"
                min={1}
                max={totalBars}
                value={loopEnd}
                onChange={handleLoopEndChange}
                onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
                title="Ostatni takt pętli"
              />
              <span className="at-loop-range-hint">/ {totalBars}</span>
            </div>

            <button
              className={`at-loop-toggle ${loopOn ? 'at-loop-toggle--on' : ''}`}
              onClick={toggleLoop}
              disabled={!loopValid}
              title={loopOn ? 'Wyłącz pętlę (L)' : `Zapętl takty ${loopStart}–${loopEnd} (L)`}
            >
              <IconLoop />
            </button>

            {loopOn && loopSecs >= 60 && (
              <span
                className={`at-loop-time ${loopSecs >= stuckLimit * 0.75 ? 'at-loop-time--warn' : ''}`}
                title={`Czas grania tego zakresu w tej sesji (przypomnienie po ${STUCK_MINUTES} min)`}
              >{formatMinSec(loopSecs)}</span>
            )}

            <button
              className={`at-loop-toggle at-loop-countin ${countInOn ? 'at-loop-toggle--on' : ''}`}
              onClick={toggleCountIn}
              title={countInOn
                ? 'Odliczanie włączone — jeden takt metronomu przed każdym startem (C)'
                : 'Włącz krótkie odliczanie (jeden takt metronomu) przed startem odtwarzania (C)'}
            >1·2·3·4</button>
          </div>
        )}

        <div className="at-bb-group">
          <div className="at-autotake-group">
            <button
              className={`at-track-solo at-autotake-btn ${autoTakeOn ? 'at-track-solo--on' : ''} ${autoTakeOn && autoTakeRecording ? 'is-recording' : ''}`}
              onClick={toggleAutoTake}
              title={autoTakeOn
                ? `AUTO-REC ON${autoTakeRecording ? ' — nagrywa' : ''} — każde Play nagrywa take wideo do dziennika; klik = wyłącz kamerę (K)`
                : 'AUTO-REC — automatycznie nagrywaj wideo (kamera + dźwięk z wtyczki) do dziennika przy każdym Play (K)'}
            ><span className="at-autotake-dot" />REC</button>
          </div>
        </div>

        <PlayerMoreMenu
          open={showMore}
          onOpenChange={setShowMore}
          dot={autoTakeOn && autoTakePanelHidden}
          groups={[
            { title: 'Fragment', items: [
              user && { label: 'Zapisane pętle', on: showSavedLoops, badge: savedLoops.length,
                onClick: () => { setNoteBar(null); setShowSavedLoops(prev => !prev) } },
              user && { label: 'Notatka do taktu', keys: 'N', on: noteBar != null, badge: Object.keys(barNotes).length,
                title: 'Notatka do bieżącego taktu — klik w notatkę na tabie też ją edytuje',
                onClick: () => (noteBar != null ? setNoteBar(null) : openNoteEditor()) },
              { label: 'Wyczyść pętlę', keys: 'X', onClick: clearLoop },
              coopOn && onChallenge && {
                label: loopOn ? `Rzuć wyzwanie: ${barsLabel(loopStart, loopEnd)}` : 'Rzuć wyzwanie',
                disabled: !loopOn,
                title: loopOn ? 'Wyzwanie dla obu: ten fragment w obecnym tempie' : 'Najpierw zapętl fragment, który ma być wyzwaniem',
                onClick: () => onChallenge({ from: loopStart, to: loopEnd, bpm: Math.round(bpm) }) },
            ] },
            { title: 'Tab', items: [
              canEdit && { label: 'Edytuj tab', keys: 'E', on: editor.editing,
                disabled: !ready || !canEditStaff(engineScore?.tracks[selectedTrackIndex ?? 0]?.staves[0]),
                title: 'Klik w nutę, cyfry wpisują próg, strzałki przesuwają', onClick: toggleEdit },
              { label: 'Nowy wygląd tabu', badge: 'test', keys: 'G', on: ownEngine,
                title: 'Własny silnik rysowania (eksperyment) — też w dzienniku i nagraniach kolegi', onClick: toggleOwnEngine },
              { label: 'Riffy', disabled: !ready, title: 'Powtórzenia i warianty', onClick: () => setShowRiffs(true) },
              { label: 'Skróty klawiszowe', keys: '?', onClick: () => setShowShortcuts(true) },
            ] },
            { title: 'Nagrywanie', items: [
              { label: autoTakePanelHidden ? 'Pokaż okienko REC' : 'Schowaj okienko REC', keys: 'O', disabled: !autoTakeOn,
                title: autoTakeOn ? 'Nagrywanie działa dalej' : 'Najpierw włącz REC (K)', onClick: toggleAutoTakePanel },
            ] },
            ...(moreItems?.length ? [{ title: 'Utwór', items: moreItems }] : []),
          ]}
        >
          <label className="at-more-control">
            <span>Tempo</span>
            <input type="range" min={BPM_MIN} max={BPM_MAX} step="1"
              value={bpm ?? originalBpmRef.current ?? 120} onChange={handleBpmSlider} title="Tempo (−/+)" />
            <output>{bpm != null ? Math.round(bpm) : '–'}</output>
          </label>
          <label className="at-more-control">
            <span>Metronom</span>
            <input type="range" min="0" max={METRO_VOLUME_MAX} step="0.05"
              value={metronomeVolume} onChange={handleMetronomeVolume} title="Głośność metronomu" />
            <output>{Math.round(metronomeVolume * 100)}%</output>
          </label>
          {peerTakes.length > 0 && (
            <label className="at-more-control">
              <span>Duet z</span>
              <select value={duetUid || ''} onChange={e => setDuetUid(e.target.value || null)}
                title="Które nagranie kolegi gra pod tabem">
                <option value="">— wyłączony —</option>
                {peerTakes.map(t => <option key={t.uid} value={t.uid}>{takeLabel(t)}</option>)}
              </select>
            </label>
          )}
          {duetUid && (
            <label className="at-more-control">
              <span>Głośność kolegi</span>
              <input type="range" min="0" max="2" step="0.05" value={duetVolume}
                onChange={e => setDuetVolume(Number(e.target.value))} title="Dźwięk tylko w zakresie, który zagrał" />
              <output>{Math.round(duetVolume * 100)}%</output>
            </label>
          )}
        </PlayerMoreMenu>
        </div>
      </div>
    )}

    {preset?.ch && preset.songId === songId && user && (
      <ChallengeStrip uid={preset.ch} songId={songId} recOn={autoTakeOn} recording={autoTakeRecording}
        onRecOn={() => { if (!autoTakeOnRef.current) toggleAutoTake() }} />
    )}

    <div className="at-wrap">
      <div className="at-controls">
        {/* Wybór ścieżki (solo/podkład są w dolnym pasku przy transporcie) */}
        {ready && tracks.length > 1 && (
          <div className="at-track-select">
            <label className="at-track-select-label" htmlFor="at-track-select-input">Ścieżka:</label>
            <select
              id="at-track-select-input"
              className="at-track-select-dropdown"
              value={selectedTrackIndex ?? 'all'}
              onChange={handleTrackChange}
            >
              <option value="all">Wszystkie ({tracks.length})</option>
              {tracks.map((track, i) => (
                <option key={i} value={i}>
                  {track.name || `Ścieżka ${i + 1}`}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Ślady ćwiczeń — kolor taktów na tabulaturze */}
        {ready && user && (
          <div className="at-heat">
            <button
              className={`at-heat-toggle ${barHeatOn ? 'at-heat-toggle--on' : ''}`}
              onClick={toggleBarHeat}
              title={barHeatOn
                ? 'Ukryj ślady ćwiczeń na tabulaturze (H)'
                : 'Pokoloruj takty wg tego, ile razem razy je przerabiałeś (H)'}
            >ŚLADY</button>

            {barHeatOn && peerHeats.length > 0 && (
              <span className="at-heat-source" title="Czyje ślady pokazać — kolega ćwiczy ten sam plik tabu (coop)">
                <button
                  className={`at-heat-source-btn ${!heatPeer ? 'at-heat-source-btn--on' : ''}`}
                  onClick={() => setHeatPeer(null)}
                >moje</button>
                {peerHeats.map(p => (
                  <button
                    key={p.peer}
                    className={`at-heat-source-btn ${heatPeer === p.peer ? 'at-heat-source-btn--on' : ''}`}
                    onClick={() => setHeatPeer(p.peer)}
                    title={`Ślady: ${p.peer}${p.last_practiced ? ` (ostatnio ${new Date(p.last_practiced).toLocaleDateString('pl-PL')})` : ''}`}
                  >{p.peer}</button>
                ))}
              </span>
            )}

            {barHeatOn && (
              <span className="at-heat-legend" title="Czerwone — ćwiczone rzadko, zielone — najwięcej powtórzeń">
                <span className="at-heat-legend-label">rzadko</span>
                <span
                  className="at-heat-legend-gradient"
                  style={{ background: RAMP_GRADIENT_CSS }}
                />
                <span className="at-heat-legend-label">często</span>
              </span>
            )}

            {!heatPeer && progressInfo && progressInfo.played > 0 && (
              <button
                className="at-progress-chip"
                onClick={() => progressInfo.nextNewBar != null && leaveLoopTo(progressInfo.nextNewBar)}
                disabled={progressInfo.nextNewBar == null}
                title={progressInfo.nextNewBar != null
                  ? `Zagrane ${progressInfo.played} z ${totalBars} taktów. Takt ${progressInfo.nextNewBar} to pierwszy zagrany mniej niż ${LEARNED_PLAYS}× — klik, żeby tam skoczyć`
                  : `Każdy takt zagrany co najmniej ${LEARNED_PLAYS}×`}
              >
                <span className="at-progress-chip-value">{Math.round(progressInfo.coverage)}%</span>
                <span className="at-progress-chip-label">utworu</span>
                {progressInfo.nextNewBar != null
                  ? <span className="at-progress-chip-next">nowe od t. {progressInfo.nextNewBar} →</span>
                  : <span className="at-progress-chip-next">cały przerobiony</span>}
              </button>
            )}
          </div>
        )}

        {/* Progress */}
        <div className="at-progress-bar">
          <div className="at-progress-fill" style={{ width: `${progress}%` }} />
        </div>

        {/* Nagrywanie */}
        <RecordingPanel
          songId={songId}
          user={user}
          bpmPercent={originalBpmRef.current && bpm
            ? Math.round((bpm / originalBpmRef.current) * 100)
            : null}
          onStartPlayback={() => { if (!playingRef.current) apiRef.current?.playPause() }}
          onStopPlayback={() => { if (playingRef.current) apiRef.current?.pause() }}
          disabled={!ready}
        />

        {/* Analiza riffów */}
        <button
          className="at-btn at-btn-riffs"
          onClick={() => setShowRiffs(true)}
          disabled={!ready}
          title="Analiza riffów — powtórzenia i warianty"
        ><IconMusicNote /> Riffy</button>

        {/* Skróty klawiszowe */}
        <button
          className="at-btn at-btn-shortcuts"
          onClick={() => setShowShortcuts(true)}
          title="Skróty klawiszowe (?)"
        >?</button>
      </div>

      {/* Score */}
      <div className={`at-score-wrapper ${engineOn ? 'at-score-wrapper--own' : ''}`}>
        {loading && !error && (
          <div className="at-overlay">
            <div className="at-spinner" />
            <span>Wczytuję tab…</span>
          </div>
        )}
        {error && <div className="at-overlay at-error"><span><IconWarning /> {error}</span></div>}
        {engineOn && (
          <TabView
            ref={engineRef}
            score={engineScore}
            tracks={engineTracks}
            heat={engineHeat}
            loop={wholeSongRange && !loopOn ? null : { start: loopStart, end: loopEnd, on: loopOn }}
            notes={barNotes}
            onNote={(bar) => openNoteEditorRef.current?.(bar)}
            getOrder={getOrder}
            getPosition={() => ({ tick: apiRef.current?.tickPosition ?? 0, playing: playingRef.current, tempo: modifiedTempoRef.current })}
            onPointer={sendEnginePointer}
            edit={editor.editing ? editor.cursor : null}
          />
        )}
        <div ref={containerRef} className={`at-surface ${loading ? 'is-loading' : ''}`} />
      </div>
    </div>

    {autoTakeOn && user && (
      <AutoTakeRecorder
        active={playing || countingIn}
        songId={songId}
        songTitle={songTitle}
        beginTimeline={beginTakeTimeline}
        endTimeline={endTakeTimeline}
        onClose={toggleAutoTake}
        onRecordingChange={setAutoTakeRecording}
      />
    )}
    </>
  )
}
