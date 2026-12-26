// Edycja tabu w playerze: operacje na modelu alphaTaba + kursor + warstwa zaznaczenia.
//
// Po każdej zmianie robimy roundtrip: Gp7Exporter → ScoreLoader → renderScore. Model po
// wstawieniu/usunięciu beatu czy taktu ma nieaktualne indeksy, linki prev/next i czasy
// odtwarzania — świeży import liczy je od zera, więc nie musimy łatać tego ręcznie.
// Ten sam zapis bajtów służy za snapshot do cofania i za plik wysyłany na serwer.
//
// Kursor to współrzędne, nie referencje (po roundtripie obiekty są nowe):
//   { track, staff, bar (0-based, masterBar), voice, beat, string (1 = najniższa) }

export const DURATIONS = [1, 2, 4, 8, 16, 32, 64]   // cała … 1/64
export const DURATION_LABEL = { 1: '1', 2: '1/2', 4: '1/4', 8: '1/8', 16: '1/16', 32: '1/32', 64: '1/64' }

let alphaTabMod = null
export async function loadAlphaTab() {
  if (!alphaTabMod) alphaTabMod = await import('@coderline/alphatab')
  return alphaTabMod
}
const AT = () => {
  if (!alphaTabMod) throw new Error('alphaTab nie załadowany')
  return alphaTabMod
}

// ── Model ↔ bajty ─────────────────────────────────────────────────────────

export function scoreToBytes(score, settings) {
  return new (AT().exporter.Gp7Exporter)().export(score, settings)
}

export function bytesToScore(bytes, settings) {
  return AT().importer.ScoreLoader.loadScoreFromBytes(bytes, settings)
}

// ── Kursor ────────────────────────────────────────────────────────────────

export function staffOf(score, cur) {
  return score?.tracks?.[cur.track]?.staves?.[cur.staff] ?? null
}

export function stringCount(score, cur) {
  return staffOf(score, cur)?.tuning?.length || 6
}

export function voiceAt(score, cur, bar = cur.bar) {
  const b = staffOf(score, cur)?.bars?.[bar]
  if (!b) return null
  return b.voices[cur.voice] ?? b.voices[0] ?? null
}

export function beatAt(score, cur) {
  return voiceAt(score, cur)?.beats?.[cur.beat] ?? null
}

export function noteAt(score, cur) {
  return beatAt(score, cur)?.notes?.find(n => n.string === cur.string) ?? null
}

/** Kursor z obiektu beatu (klik na tabie). */
export function cursorFromBeat(beat, string) {
  const voice = beat.voice
  const bar = voice.bar
  const staff = bar.staff
  return {
    track: staff.track.index,
    staff: staff.index,
    bar: bar.index,
    voice: voice.index,
    beat: voice.beats.indexOf(beat),
    string: string ?? (beat.notes[0]?.string ?? 1),
  }
}

/** Kursor dopasowany do modelu (po usunięciu beatu/taktu indeksy mogą wyjść poza zakres). */
export function clampCursor(score, cur) {
  const staff = staffOf(score, cur)
  if (!staff) return null
  const c = { ...cur }
  c.bar = Math.max(0, Math.min(c.bar, staff.bars.length - 1))
  const v = voiceAt(score, c)
  if (!v) return null
  c.voice = v.index
  c.beat = Math.max(0, Math.min(c.beat, v.beats.length - 1))
  c.string = Math.max(1, Math.min(c.string, stringCount(score, c)))
  return c
}

export function moveBeat(score, cur, dir) {
  const v = voiceAt(score, cur)
  if (!v) return cur
  const i = cur.beat + dir
  if (i >= 0 && i < v.beats.length) return { ...cur, beat: i }
  const bars = staffOf(score, cur).bars.length
  const nb = cur.bar + dir
  if (nb < 0 || nb >= bars) return cur
  const nv = voiceAt(score, cur, nb)
  if (!nv?.beats?.length) return cur
  return { ...cur, bar: nb, voice: nv.index, beat: dir > 0 ? 0 : nv.beats.length - 1 }
}

export function moveBar(score, cur, dir) {
  const bars = staffOf(score, cur)?.bars?.length ?? 0
  const nb = Math.max(0, Math.min(bars - 1, cur.bar + dir))
  if (nb === cur.bar) return cur
  const nv = voiceAt(score, cur, nb)
  return { ...cur, bar: nb, voice: nv?.index ?? 0, beat: 0 }
}

export function moveString(score, cur, dir) {
  const n = stringCount(score, cur)
  return { ...cur, string: Math.max(1, Math.min(n, cur.string + dir)) }
}

// ── Operacje (mutują score; wołający robi roundtrip) ─────────────────────────

/** Próg na strunie kursora: zmienia istniejącą nutę albo dokłada nową (pauza → dźwięk). */
export function setFret(score, cur, fret) {
  const beat = beatAt(score, cur)
  if (!beat) return false
  const max = 30
  fret = Math.max(0, Math.min(max, fret))
  const existing = beat.notes.find(n => n.string === cur.string)
  if (existing) {
    existing.fret = fret
    return true
  }
  const note = new (AT().model.Note)()
  note.string = cur.string
  note.fret = fret
  beat.isEmpty = false
  beat.addNote(note)
  return true
}

/** Usuwa nutę ze struny kursora. Beat bez nut staje się pauzą. */
export function deleteNote(score, cur) {
  const beat = beatAt(score, cur)
  const note = beat?.notes?.find(n => n.string === cur.string)
  if (!note) return false
  beat.removeNote(note)
  return true
}

/** Cały beat → pauza (bez nut). */
export function makeRest(score, cur) {
  const beat = beatAt(score, cur)
  if (!beat || !beat.notes.length) return false
  for (const n of [...beat.notes]) beat.removeNote(n)
  return true
}

function newRestBeat(duration, dots = 0) {
  const b = new (AT().model.Beat)()
  b.isEmpty = false
  b.duration = duration
  b.dots = dots
  return b
}

/** Nowa pauza o tej samej długości za kursorem. Zwraca kursor na nią. */
export function insertBeatAfter(score, cur) {
  const v = voiceAt(score, cur)
  const beat = beatAt(score, cur)
  if (!v || !beat) return null
  const nb = newRestBeat(beat.duration, beat.dots)
  nb.voice = v
  v.beats.splice(cur.beat + 1, 0, nb)
  return { ...cur, beat: cur.beat + 1 }
}

/** Usuwa beat. Ostatni beat w takcie zamienia się w pauzę (takt nie może być pusty). */
export function deleteBeat(score, cur) {
  const v = voiceAt(score, cur)
  if (!v?.beats?.length) return null
  if (v.beats.length === 1) {
    makeRest(score, cur)
    return { ...cur }
  }
  v.beats.splice(cur.beat, 1)
  return { ...cur, beat: Math.min(cur.beat, v.beats.length - 1) }
}

/** dir -1 = krótsza (ćwierćnuta → ósemka), +1 = dłuższa. */
export function changeDuration(score, cur, dir) {
  const beat = beatAt(score, cur)
  if (!beat) return false
  const i = DURATIONS.indexOf(beat.duration)
  const j = (i < 0 ? 2 : i) - dir
  if (j < 0 || j >= DURATIONS.length) return false
  beat.duration = DURATIONS[j]
  return true
}

export function toggleDot(score, cur) {
  const beat = beatAt(score, cur)
  if (!beat) return false
  beat.dots = beat.dots ? 0 : 1
  return true
}

/** Nowy pusty takt za taktem kursora — we wszystkich ścieżkach (takty są wspólne). */
export function insertBarAfter(score, cur) {
  const { model } = AT()
  const at = cur.bar + 1
  const ref = score.masterBars[cur.bar]
  const mb = new model.MasterBar()
  mb.timeSignatureNumerator = ref.timeSignatureNumerator
  mb.timeSignatureDenominator = ref.timeSignatureDenominator
  mb.timeSignatureCommon = ref.timeSignatureCommon
  mb.score = score
  score.masterBars.splice(at, 0, mb)
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      const prev = staff.bars[cur.bar]
      const bar = new model.Bar()
      bar.staff = staff
      if (prev) {
        bar.clef = prev.clef
        bar.clefOttava = prev.clefOttava
        // alphaTab 1.8: tonacja siedzi na Bar (setter na MasterBar sięga do score.tracks)
        bar.keySignature = prev.keySignature
        bar.keySignatureType = prev.keySignatureType
      }
      const voice = new model.Voice()
      bar.addVoice(voice)
      // pauza na cały takt: w 4/4 cała nuta, w innym metrum ćwierćnuty × licznik
      const num = mb.timeSignatureNumerator
      const den = mb.timeSignatureDenominator
      if (num === den) voice.addBeat(newRestBeat(1))
      else for (let k = 0; k < num; k++) voice.addBeat(newRestBeat(den))
      staff.bars.splice(at, 0, bar)
    }
  }
  relink(score)
  const nv = voiceAt(score, { ...cur, bar: at })
  return { ...cur, bar: at, voice: nv?.index ?? 0, beat: 0 }
}

/** Usuwa takt kursora we wszystkich ścieżkach. Ostatniego taktu utworu nie usuwamy. */
export function deleteBar(score, cur) {
  if (score.masterBars.length <= 1) return null
  score.masterBars.splice(cur.bar, 1)
  for (const track of score.tracks) {
    for (const staff of track.staves) staff.bars.splice(cur.bar, 1)
  }
  relink(score)
  return clampCursor(score, { ...cur, beat: 0 })
}

// Exporter idzie po tablicach, ale korzysta też z index/previous/next — po splice'ach
// trzeba je odświeżyć, zanim roundtrip przeliczy resztę.
function relink(score) {
  score.masterBars.forEach((mb, i) => {
    mb.index = i
    mb.previousMasterBar = score.masterBars[i - 1] ?? null
    mb.nextMasterBar = score.masterBars[i + 1] ?? null
  })
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      staff.bars.forEach((bar, i) => {
        bar.index = i
        bar.previousBar = staff.bars[i - 1] ?? null
        bar.nextBar = staff.bars[i + 1] ?? null
      })
    }
  }
}

// ── Warstwa zaznaczenia ─────────────────────────────────────────────────────

const EDIT_LAYER = 'at-edit-cursor'

/**
 * y środka linii struny (widok sam tab — edytor go włącza). Najpierw dopasowanie liniowe
 * do nut w tym takcie; bez nut na ≥2 strunach: linie równo rozłożone w wysokości beatu
 * (zmierzone: struna 1 = dół visualBounds, odstęp = h / (strun − 1)).
 */
function stringLineY(boundsLookup, beat, string) {
  const n = beat.voice.bar.staff.tuning?.length || 6
  const pts = new Map()
  for (const b of beat.voice.bar.voices.flatMap(v => v.beats)) {
    const bb = boundsLookup.findBeat(b)
    for (const nb of bb?.notes ?? []) {
      const s = nb.note?.string
      const r = nb.noteHeadBounds
      if (s == null || !r) continue
      if (!pts.has(s)) pts.set(s, [])
      pts.get(s).push(r.y + r.h / 2)
    }
  }
  const xs = [...pts.keys()]
  if (xs.length >= 2) {
    const ys = xs.map(s => pts.get(s).reduce((a, b) => a + b, 0) / pts.get(s).length)
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length
    const my = ys.reduce((a, b) => a + b, 0) / ys.length
    let num = 0
    let den = 0
    xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2 })
    if (den) return my + (num / den) * (string - mx)
  }
  const vb = boundsLookup.findBeat(beat)?.visualBounds
  if (!vb || n < 2) return null
  return vb.y + vb.h * (1 - (string - 1) / (n - 1))
}

/**
 * Rysuje zaznaczony beat (kolumna) i strunę (ramka). Zwraca element kolumny, żeby
 * dało się go przewinąć do widoku.
 */
export function paintEditCursor(container, boundsLookup, beat, string) {
  if (!container) return null
  let layer = container.querySelector(`:scope > .${EDIT_LAYER}`)
  if (!beat || !boundsLookup) { layer?.remove(); return null }
  if (!layer) {
    layer = document.createElement('div')
    layer.className = EDIT_LAYER
    container.insertBefore(layer, container.firstChild)
  }
  layer.innerHTML = ''
  const bb = boundsLookup.findBeat(beat)
  if (!bb) return null
  const col = document.createElement('div')
  col.className = 'at-edit-cursor-beat'
  const r = bb.visualBounds
  // cały system w pionie (nuty + tab), szerokość beatu
  const sys = bb.barBounds?.masterBarBounds?.visualBounds ?? r
  col.style.left = `${r.x - 2}px`
  col.style.top = `${sys.y}px`
  col.style.width = `${Math.max(14, r.w + 4)}px`
  col.style.height = `${sys.h}px`
  layer.appendChild(col)

  const note = bb.notes?.find(n => n.note?.string === string)
  let y = null
  let h = 14
  if (note?.noteHeadBounds) {
    y = note.noteHeadBounds.y + note.noteHeadBounds.h / 2
    h = Math.max(12, note.noteHeadBounds.h + 4)
  } else {
    y = stringLineY(boundsLookup, beat, string)
  }
  if (y != null) {
    const box = document.createElement('div')
    box.className = 'at-edit-cursor-note'
    box.style.left = `${r.x - 3}px`
    box.style.top = `${y - h / 2}px`
    box.style.width = `${Math.max(16, r.w + 6)}px`
    box.style.height = `${h}px`
    layer.appendChild(box)
  }
  return col
}

export function clearEditCursor(container) {
  container?.querySelector(`:scope > .${EDIT_LAYER}`)?.remove()
}

/** Struna z pozycji kliknięcia: nuta pod kursorem albo najbliższa linia z dopasowania. */
export function stringFromClick(boundsLookup, beat, x, y, nStrings) {
  try {
    const n = boundsLookup.getNoteAtPos(beat, x, y)
    if (n) return n.string
  } catch { /* starsze API */ }
  let best = null
  for (let s = 1; s <= nStrings; s++) {
    const ly = stringLineY(boundsLookup, beat, s)
    if (ly == null) return null
    const d = Math.abs(ly - y)
    if (!best || d < best.d) best = { s, d }
  }
  return best?.s ?? null
}
