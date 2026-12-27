// Tryb edycji tabu w playerze (skrót E). Logika operacji w utils/tabEdit.js — tu stan,
// cofanie, roundtrip modelu i obsługa klawiatury/myszy, wołane z AlphaTabPlayer.
import { useCallback, useEffect, useRef, useState } from 'react'
import * as TE from '../utils/tabEdit'
import { saveTabFile } from '../api/songs'

const DIGIT_WINDOW_MS = 800   // druga cyfra w tym czasie = próg dwucyfrowy (1, 2 → 12)
const MAX_UNDO = 200

export const canEditStaff = (staff) => !!staff?.isStringed && !staff.isPercussion

/**
 * apiRef / scoreRef / containerRef — z playera.
 * reload(score) — player podmienia model (renderScore) bez resetu pętli, tempa itd.
 * getStartCursor() — { track, bar } na start edycji (wybrana ścieżka, bieżący takt).
 * onSaved(song) — po zapisie na serwer (nowy URL pliku → player przeładuje tab).
 * engineRef — własny silnik (utils tabengine), gdy to on rysuje: zaznaczenie maluje sam.
 */
export function useTabEditor({ engineRef, apiRef, scoreRef, containerRef, songId, reload, getStartCursor, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [cursor, setCursor] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)   // { text, error? }
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [barsChanged, setBarsChanged] = useState(false)

  const s = useRef({ editing: false, cursor: null, bytes: null, undo: [], redo: [], digit: null, origBars: 0 })
  const st = s.current
  st.editing = editing
  st.cursor = cursor

  const flash = (text, error = false) => setMessage({ text, error, at: Date.now() })
  useEffect(() => {
    if (!message || message.error) return
    const t = setTimeout(() => setMessage(null), 2500)
    return () => clearTimeout(t)
  }, [message])

  const settings = () => apiRef.current?.settings

  // Na czas edycji widok „sam tab” (StaveProfile.Tab = 3): pozycje nut z boundsLookup
  // dotyczą wtedy cyfr w tabie, nie główek na pięciolinii, więc klik i ramka trafiają w strunę.
  const TAB_ONLY = 3
  const setTabOnly = (on) => {
    const at = apiRef.current
    if (!at) return
    const d = at.settings.display
    if (on) {
      if (st.prevProfile == null) st.prevProfile = d.staveProfile
      if (d.staveProfile === TAB_ONLY) return
      d.staveProfile = TAB_ONLY
    } else {
      if (st.prevProfile == null) return
      d.staveProfile = st.prevProfile
      st.prevProfile = null
    }
    at.updateSettings()
    at.render()
  }

  const repaint = useCallback(() => {
    const at = apiRef.current
    const score = scoreRef.current
    const cur = st.cursor
    if (engineRef?.current || !st.editing || !at || !score || !cur) { TE.clearEditCursor(containerRef.current); return }
    const beat = TE.beatAt(score, cur)
    const col = TE.paintEditCursor(containerRef.current, at.renderer?.boundsLookup, beat, cur.string)
    if (col && st.scrollNext) {
      st.scrollNext = false
      col.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    }
  }, [engineRef, apiRef, scoreRef, containerRef, st])

  const setCur = (cur, scroll = true) => {
    st.cursor = cur
    st.scrollNext = scroll
    setCursor(cur)
  }
  useEffect(() => { repaint() }, [cursor, editing, repaint])

  const loadBytes = (bytes) => {
    const score = TE.bytesToScore(bytes, settings())
    st.bytes = bytes
    reload(score)
    setBarsChanged(score.masterBars.length !== st.origBars)
    return score
  }

  /** Jedna zmiana: snapshot do cofania → operacja → roundtrip → nowy kursor. */
  const apply = (op, { merge = false } = {}) => {
    const score = scoreRef.current
    const cur = st.cursor
    if (!score || !cur) return
    let next
    try {
      next = op(score, cur)
    } catch (e) {
      console.error('edycja tabu', e)
      flash(`Nie udało się: ${e.message}`, true)
      // model mógł zostać nadgryziony — wracamy do ostatniego dobrego stanu
      loadBytes(st.bytes)
      return
    }
    if (next === false || next == null) return
    let bytes
    let fresh
    try {
      bytes = TE.scoreToBytes(score, settings())
      if (!merge) {
        st.undo.push(st.bytes)
        if (st.undo.length > MAX_UNDO) st.undo.shift()
      }
      st.redo = []
      fresh = loadBytes(bytes)
    } catch (e) {
      console.error('edycja tabu (zapis modelu)', e)
      flash(`Nie udało się: ${e.message}`, true)
      loadBytes(st.bytes)
      return
    }
    setUndoCount(st.undo.length)
    setRedoCount(0)
    setDirty(true)
    const nc = TE.clampCursor(fresh, next === true ? cur : next)
    if (nc) setCur(nc)
  }

  const undo = () => {
    if (!st.undo.length) return
    st.redo.push(st.bytes)
    const fresh = loadBytes(st.undo.pop())
    setUndoCount(st.undo.length)
    setRedoCount(st.redo.length)
    setDirty(true)
    const nc = TE.clampCursor(fresh, st.cursor)
    if (nc) setCur(nc)
  }
  const redo = () => {
    if (!st.redo.length) return
    st.undo.push(st.bytes)
    const fresh = loadBytes(st.redo.pop())
    setUndoCount(st.undo.length)
    setRedoCount(st.redo.length)
    setDirty(true)
    const nc = TE.clampCursor(fresh, st.cursor)
    if (nc) setCur(nc)
  }

  const start = async () => {
    const at = apiRef.current
    const score = scoreRef.current
    if (!at || !score) return
    await TE.loadAlphaTab()
    try { at.stop() } catch { /* nie gra */ }
    const { track = 0, bar = 0 } = getStartCursor() || {}
    st.bytes = TE.scoreToBytes(score, at.settings)
    st.orig = st.bytes
    st.origBars = score.masterBars.length
    st.undo = []
    st.redo = []
    setUndoCount(0)
    setRedoCount(0)
    setDirty(false)
    setBarsChanged(false)
    const cur = TE.clampCursor(score, { track, staff: 0, bar, voice: 0, beat: 0, string: 1 })
    const beat = cur && TE.beatAt(score, cur)
    if (cur && beat?.notes?.length) cur.string = beat.notes[0].string
    st.editing = true
    setEditing(true)
    setTabOnly(true)
    setCur(cur)
    flash('Edycja: kliknij nutę, cyfry = próg, strzałki = ruch, Del usuwa, Ctrl+S zapisuje')
  }

  const stop = () => {
    if (dirty) { flash('Masz niezapisane zmiany — Ctrl+S zapisuje, „Odrzuć” cofa wszystko', true); return false }
    st.editing = false
    setEditing(false)
    setCur(null)
    setMessage(null)
    TE.clearEditCursor(containerRef.current)
    setTabOnly(false)
    return true
  }

  const discard = () => {
    if (st.orig && st.bytes !== st.orig) loadBytes(st.orig)
    setDirty(false)
    st.editing = false
    setEditing(false)
    setCur(null)
    setMessage(null)
    TE.clearEditCursor(containerRef.current)
    setTabOnly(false)
  }

  const save = async () => {
    if (!st.bytes || saving) return
    setSaving(true)
    try {
      const blob = new Blob([st.bytes], { type: 'application/octet-stream' })
      const { data } = await saveTabFile(songId, blob)
      st.orig = st.bytes
      setDirty(false)
      flash(data.backup ? 'Zapisano (poprzednia wersja w kopii zapasowej)' : 'Zapisano')
      onSaved?.(data)
    } catch (e) {
      flash(`Zapis nie wyszedł: ${e?.response?.data?.detail || e.message}`, true)
    } finally {
      setSaving(false)
    }
  }

  // ── Mysz ───────────────────────────────────────────────────────────────
  /** Klik na beat w trybie edycji: zaznacz beat + strunę pod kursorem myszy. */
  const handleBeatDown = (beat, oe, engineString = null) => {
    if (!st.editing || !beat) return false
    // Klawisze i perkusja nie mają progów — nie ma czego edytować
    if (!canEditStaff(beat.voice.bar.staff)) { flash('Edytować można tylko ścieżki ze strunami', true); return true }
    const at = apiRef.current
    const el = containerRef.current
    let string = engineString
    if (string == null && !engineRef?.current && at && el && oe) {
      const rect = el.getBoundingClientRect()
      const lookup = at.renderer?.boundsLookup
      const n = beat.voice.bar.staff.tuning?.length || 6
      string = lookup ? TE.stringFromClick(lookup, beat, oe.clientX - rect.left, oe.clientY - rect.top, n) : null
    }
    const cur = TE.cursorFromBeat(beat, string ?? st.cursor?.string)
    st.digit = null
    setCur(cur, false)
    return true
  }

  // ── Klawiatura ─────────────────────────────────────────────────────────
  /** true = klawisz obsłużony (player go nie widzi). */
  const handleKey = (e) => {
    if (!st.editing) return false
    const key = e.key
    const ctrl = e.ctrlKey || e.metaKey
    const score = scoreRef.current
    const cur = st.cursor

    if (ctrl) {
      const k = key.toLowerCase()
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return true }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return true }
      if (k === 's') { e.preventDefault(); save(); return true }
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        e.preventDefault()
        if (score && cur) setCur(TE.moveBar(score, cur, key === 'ArrowRight' ? 1 : -1))
        return true
      }
      return false  // reszta Ctrl+… zostaje przeglądarce
    }
    if (e.altKey) return false
    // Przepuszczamy do playera: Play/Stop, wyjście z edycji, ściągawka
    if (key === ' ' || key === 's' || key === 'S' || key === 'e' || key === 'E' || key === '?') return false
    if (key === 'Escape') { stop(); return true }
    if (!score || !cur) return true

    if (/^[0-9]$/.test(key)) {
      e.preventDefault()
      if (e.repeat) return true
      const d = Number(key)
      const now = Date.now()
      const p = st.digit
      const same = p && now - p.at < DIGIT_WINDOW_MS && p.bar === cur.bar && p.beat === cur.beat && p.string === cur.string
      if (same && p.value * 10 + d <= 30) {
        const v = p.value * 10 + d
        st.digit = null
        apply((sc, c) => TE.setFret(sc, c, v), { merge: true })
      } else {
        st.digit = { value: d, at: now, bar: cur.bar, beat: cur.beat, string: cur.string }
        apply((sc, c) => TE.setFret(sc, c, d))
      }
      return true
    }
    st.digit = null

    switch (key) {
      case 'ArrowLeft': e.preventDefault(); setCur(TE.moveBeat(score, cur, -1)); return true
      case 'ArrowRight': e.preventDefault(); setCur(TE.moveBeat(score, cur, 1)); return true
      case 'ArrowUp': e.preventDefault(); setCur(TE.moveString(score, cur, 1)); return true
      case 'ArrowDown': e.preventDefault(); setCur(TE.moveString(score, cur, -1)); return true
      case 'Home': e.preventDefault(); setCur({ ...cur, beat: 0 }); return true
      case 'Delete':
      case 'Backspace':
        e.preventDefault()
        // Del: nuta na strunie; pauza → cały beat; Shift+Del: beat zawsze.
        // Del na pustej strunie beatu z nutami nic nie robi — łatwo o pomyłkę.
        if (e.shiftKey || !TE.beatAt(score, cur)?.notes?.length) apply(TE.deleteBeat)
        else if (TE.noteAt(score, cur)) apply(TE.deleteNote)
        return true
      case 'Insert':
      case 'i':
      case 'I':
        e.preventDefault(); apply(TE.insertBeatAfter); return true
      case '-':
      case '_':
        e.preventDefault(); apply((sc, c) => TE.changeDuration(sc, c, -1)); return true
      case '+':
      case '=':
        e.preventDefault(); apply((sc, c) => TE.changeDuration(sc, c, 1)); return true
      case '.':
        e.preventDefault(); apply(TE.toggleDot); return true
      case 'r':
      case 'R':
        e.preventDefault(); apply(TE.makeRest); return true
      default:
        return true   // w trybie edycji pozostałe skróty playera są wyłączone
    }
  }

  // akcje dla paska narzędzi
  const actions = {
    insertBeat: () => apply(TE.insertBeatAfter),
    deleteBeat: () => apply(TE.deleteBeat),
    shorter: () => apply((sc, c) => TE.changeDuration(sc, c, -1)),
    longer: () => apply((sc, c) => TE.changeDuration(sc, c, 1)),
    dot: () => apply(TE.toggleDot),
    rest: () => apply(TE.makeRest),
    insertBar: () => apply(TE.insertBarAfter),
    deleteBar: () => apply(TE.deleteBar),
    undo, redo, save, discard,
  }

  const score = scoreRef.current
  const beat = editing && cursor && score ? TE.beatAt(score, cursor) : null
  const note = editing && cursor && score ? TE.noteAt(score, cursor) : null
  const info = cursor && beat ? {
    bar: cursor.bar + 1,
    beat: cursor.beat + 1,
    beats: TE.voiceAt(score, cursor)?.beats?.length ?? 0,
    string: cursor.string,
    fret: note ? note.fret : null,
    duration: TE.DURATION_LABEL[beat.duration] ?? String(beat.duration),
    dotted: beat.dots > 0,
    rest: !beat.notes.length,
  } : null

  return {
    editing, cursor, dirty, saving, message, undoCount, redoCount, barsChanged, info,
    start, stop, discard, save, repaint, handleBeatDown, handleKey, actions,
  }
}
