// Własny silnik tabów (eksperyment): model alphaTaba → gotowe współrzędne. Czysta funkcja, bez DOM.
// Wczytanie pliku i dźwięk zostają w alphaTab; stąd wychodzi tylko rysunek (TabView.jsx).
//
// Poziomo: takt dzieli się na „chwile” (slices) — różne momenty startu beatów we wszystkich ścieżkach.
// Szerokość chwili rośnie wolniej niż jej długość, a potem system jest rozciągany do pełnej szerokości.
// Pionowo: nad strunami są pasma (lanes) na efekty i każde zajmuje miejsce tylko tam, gdzie jest użyte.

import { clefOf, keyGlyphs, spellBar } from './notation'

const GAP = 14                   // odstęp między strunami
const NOTE_GAP = 9               // odstęp linii na pięciolinii
const Q = 960                    // ticki na ćwierćnutę
const PAD_X = 14
const LANE = 14
const BEND_H = 22
const RHYTHM_H = 36
const RHYTHM_UP_H = 30           // laseczki w górę, gdy w takcie grają dwa głosy
const CHAR_W = 7.6

const LANES = ['chord', 'text', 'pick', 'tech', 'harm', 'vib', 'ring', 'pm']
const HARM = { 1: 'N.H.', 2: 'A.H.', 3: 'P.H.', 4: 'T.H.', 5: 'S.H.', 6: 'Fdbk' }

// Perkusja: wiersz od góry i czy to talerz (×), wg numeru MIDI
const DRUM_ROW = (m) => {
  if ([49, 52, 55, 57, 51, 53, 59].includes(m)) return [0, true]
  if ([42, 44, 46].includes(m)) return [1, true]
  if ([48, 50].includes(m)) return [2, false]
  if ([37, 38, 39, 40].includes(m)) return [3, m === 37]
  if ([41, 43, 45, 47].includes(m)) return [4, false]
  if ([35, 36].includes(m)) return [5, false]
  return [2, true]
}

const stavesOf = (tracks) => tracks.flatMap(t => t.staves.map((s, i) => {
  const kind = s.isPercussion ? 'drums' : s.isStringed ? 'tab' : 'notes'
  return {
    track: t, staff: s, first: i === 0, kind,
    n: kind === 'drums' ? 6 : kind === 'tab' ? s.tuning.length : 5,
    gap: kind === 'notes' ? NOTE_GAP : GAP,
  }
}))

/** Czy jest co rysować. */
export const canRender = (tracks) => !!tracks?.length && stavesOf(tracks).length > 0

export function bendLabel(v) {
  const whole = Math.floor(v / 4)
  const part = ['', '¼', '½', '¾'][Math.round(v) % 4]
  return v === 4 ? 'full' : `${whole || ''}${part}` || '0'
}

function noteText(n) {
  if (n.isDead) return '×'
  const t = String(n.fret)
  if (n.isTieDestination || n.isGhost) return `(${t})`
  return n.isHarmonic ? `<${t}>` : t
}

export const sectionTitle = (mb) => mb.section?.text || mb.section?.marker || ''

/** Głosy, w których coś gra (indeksy); cichy takt = sam pierwszy. Głos z samych pauz tylko by przeszkadzał. */
function activeVoices(bar) {
  const on = bar.voices.map((v, i) => i).filter(i => bar.voices[i].beats.some(b => b.notes.length > 0))
  return on.length ? on : [0]
}
const realBeats = (bar) => activeVoices(bar).flatMap(vi => (bar.voices[vi]?.beats ?? []).map(b => ({ b, vi })))

/** Naturalne wymiary taktu: chwile, stałe marginesy, znaki na początku i końcu. */
function measure(mb, prev, staves, firstOfAll) {
  const len = mb.calculateDuration()
  const at = new Map([[0, { t: 0, min: 0, grace: 0 }]])
  for (const st of staves) {
    const bar = st.staff.bars[mb.index]
    if (!bar) continue
    for (const { b } of realBeats(bar)) {
      if (b.graceType) continue
      const s = at.get(b.displayStart) ?? { t: b.displayStart, min: 0, grace: 0 }
      const chars = st.kind !== 'tab' ? 1 : Math.max(0, ...b.notes.map(n => noteText(n).length))
      s.min = Math.max(s.min, st.kind === 'notes' ? 26 : chars * CHAR_W + 9)
      let g = 0
      for (let p = b.previousBeat; p?.graceType; p = p.previousBeat) g++
      s.grace = Math.max(s.grace, g)
      at.set(b.displayStart, s)
    }
  }
  const slices = [...at.values()].filter(s => s.t < len || s.t === 0).sort((a, b) => a.t - b.t)
  slices.forEach((s, i) => {
    const dur = Math.max(1, (slices[i + 1]?.t ?? len) - s.t)
    s.w = Math.max(s.min, 46 * (dur / Q) ** 0.55)
    s.gw = s.grace * 15
  })
  const showTs = !prev || prev.timeSignatureNumerator !== mb.timeSignatureNumerator
    || prev.timeSignatureDenominator !== mb.timeSignatureDenominator
  // Zmiana tonacji w środku utworu (na początku systemu klucz i znaki dokłada layoutScore)
  const keyW = prev ? Math.max(0, ...staves.filter(s => s.kind === 'notes').map(s => {
    const b = s.staff.bars[mb.index]
    return b?.keySignature !== s.staff.bars[mb.index - 1]?.keySignature ? keyGlyphs(b).length * 8 + 4 : 0
  })) : 0
  const left = 15 + keyW + (mb.isRepeatStart ? 12 : 0) + (showTs ? 24 : 0) + (firstOfAll ? 4 : 0)
  const right = mb.repeatCount > 0 ? 14 : 4
  return {
    mb, index: mb.index, len, slices, showTs, keyW,
    left, right, fixed: left + right + slices.reduce((a, s) => a + s.gw, 0),
    flex: slices.reduce((a, s) => a + s.w, 0),
  }
}

/** Beaty jednego głosu → grupy belek (w obrębie miary; pauza i ćwierćnuta przerywają). */
function beamGroups(items, mb) {
  const compound = mb.timeSignatureDenominator === 8 && mb.timeSignatureNumerator % 3 === 0
  const unit = compound ? Q * 1.5 : Math.max(Q, Q * 4 / mb.timeSignatureDenominator)
  const groups = []
  let cur = null
  for (const it of items) {
    const beamable = it.dur >= 8 && !it.rest
    const key = Math.floor(it.t / unit)
    if (!beamable) { cur = null; continue }
    if (cur && cur.key === key) cur.items.push(it)
    else groups.push(cur = { key, items: [it] })
  }
  return groups
}

/**
 * @param score  model alphaTaba
 * @param tracks ścieżki do narysowania (jedna pod drugą)
 * @param width  szerokość w px
 * @param notes  { takt: tekst } — takty z notatką dostają miejsce nad sobą
 * @param from,to zakres taktów (1-indexed) — podgląd fragmentu pod nagraniem
 */
export function layoutScore(score, tracks, width, { notes = {}, from = 1, to = Infinity } = {}) {
  const staves = stavesOf(tracks)
  const multi = staves.length > 1
  const mbs = score.masterBars.filter(mb => mb.index + 1 >= from && mb.index + 1 <= to)
  const inner = width - PAD_X * 2
  const measured = mbs.map((mb, i) => measure(mb, mbs[i - 1], staves, i === 0))

  // Łamanie na systemy
  const rows = []
  const notation = staves.filter(s => s.kind === 'notes')
  // Klucz i znaki przykluczowe na początku każdego systemu
  const headW = (m) => (notation.length ? 28 + Math.max(...notation.map(s => keyGlyphs(s.staff.bars[m.index]).length)) * 8 : 0)
  const startRow = (m) => { m.head = headW(m); m.left += m.head - m.keyW; m.fixed += m.head - m.keyW; m.keyW = 0 }
  for (const m of measured) {
    const row = rows[rows.length - 1]
    const need = m.fixed + m.flex
    // Sekcja zawsze zaczyna nową linijkę — jej nagłówek stoi na środku
    const title = sectionTitle(m.mb)
    if (row && !title && row.need + need <= inner) { row.bars.push(m); row.need += need }
    else { startRow(m); rows.push({ bars: [m], need: m.fixed + m.flex, title }) }
  }
  // Końcówka sekcji z jednym krótkim taktem: dobieramy mu takt z linijki wyżej
  // (nie na pięciolinii — tam pierwszy takt linijki ma doliczony klucz)
  if (!notation.length) rows.forEach((row, i) => {
    const prev = rows[i - 1]
    if (!prev || row.title || row.bars.length > 1 || prev.bars.length < 3) return
    const m = prev.bars[prev.bars.length - 1]
    const need = m.fixed + m.flex
    if (row.need + need > inner) return
    prev.bars.pop(); prev.need -= need
    row.bars.unshift(m); row.need += need
  })

  const barPos = []
  const noteAt = new Map()
  const beatPos = new Map()   // beat → { sys, stave, x } — zaznaczenie edytora
  const systems = []
  let y = 10

  rows.forEach((row, si) => {
    const fixed = row.bars.reduce((a, b) => a + b.fixed, 0)
    const flex = row.bars.reduce((a, b) => a + b.flex, 0)
    const fill = (inner - fixed) / flex
    // Ostatni, niepełny system (utworu albo sekcji) nie rozjeżdża się na całą szerokość
    const k = si === rows.length - 1 || rows[si + 1].title ? Math.min(fill, 1.6) : fill
    let x = PAD_X
    const sys = { index: si, y, bars: [], staves: [], arcs: [], slides: [] }

    for (const m of row.bars) {
      let cx = x + m.left
      const slices = m.slices.map(s => {
        cx += s.gw
        const out = { t: s.t, x: cx + 4 }
        cx += s.w * k
        return out
      })
      const w = cx + m.right - x
      const b = { index: m.index, mb: m.mb, x, w, sys: si, len: m.len, slices, showTs: m.showTs, head: m.head ?? 0, keyW: m.keyW, tsX: x + 12 + (m.head ?? 0) + m.keyW + (m.mb.isRepeatStart ? 12 : 0) + 7 }
      sys.bars.push(b)
      barPos[m.index] = b
      x += w
    }
    sys.right = x

    // Nagłówek systemu: sekcja/tempo, volta, notatki — tylko gdy występują
    const has = (f) => sys.bars.some(f)
    let top = 0
    if (row.title) {
      if (si > 0) top += 14
      sys.section = { label: row.title, x: PAD_X + inner / 2, x0: PAD_X, x1: PAD_X + inner, y: top + 24 }
      top += 40
    }
    if (has(b => b.mb.tempoAutomations?.length)) {
      top += row.title ? 8 : 22
      sys.tempoY = top - 7
    }
    if (has(b => notes[b.index + 1])) { sys.noteY = top; top += 21 }
    if (has(b => b.mb.alternateEndings)) { sys.voltaY = top + 3; top += 18 }
    sys.numY = top + 10
    top += 14

    for (const st of staves) {
      const s = { ...st, beats: [], runs: [], rhythm: [], bends: [] }
      let minY = 0
      let maxY = (st.n - 1) * st.gap
      const used = new Set()
      const runs = {}
      const mark = (lane, label, x0, x1, join, vi = 0) => {
        used.add(lane)
        const id = `${lane}:${vi}`
        const last = runs[id]
        if (join && last && last.open && last.label === label) { last.x1 = x1; last.n++; return }
        s.runs.push(runs[id] = { lane, label, x0, x1, n: 1, open: join })
      }
      for (const b of sys.bars) {
        const bar = st.staff.bars[b.index]
        if (!bar) continue
        const byVoice = new Map()
        const spelled = st.kind === 'notes' ? spellBar(bar) : null
        const clef = clefOf(bar)
        const voices = activeVoices(bar)
        for (const { b: beat, vi } of realBeats(bar)) {
          const grace = !!beat.graceType
          let host = beat
          let gi = 0
          while (host?.graceType) { host = host.nextBeat; gi++ }
          const slice = b.slices.find(z => z.t === (host?.voice.bar === bar ? host.displayStart : beat.displayStart)) ?? b.slices[0]
          const bx = slice.x - gi * 15
          const item = {
            beat, vi, x: bx, grace, t: beat.displayStart, dur: beat.duration, dots: beat.dots,
            rest: beat.isRest || beat.notes.length === 0, notes: [], bar: b.index,
            tuplet: beat.hasTuplet ? beat.tupletNumerator : 0,
            // przy dwóch głosach pauzy schodzą sobie z drogi
            restShift: voices.length > 1 ? (vi === voices[0] ? -1 : 1) : 0,
          }
          // pusty takt = jedna pauza na środku
          if (item.rest && bar.voices[vi].beats.length === 1) { item.fullBar = true; item.x = b.x + b.w / 2 }
          for (const n of beat.notes) {
            let ny
            let text
            let kind = ''
            const extra = {}
            if (spelled) {
              const sp = spelled.get(n)
              ny = maxLine(st) - (sp.step - clef.bottom) * st.gap / 2
              text = ''
              extra.acc = sp.acc
              extra.step = sp.step
              extra.hollow = beat.duration <= 2
              minY = Math.min(minY, ny)
              maxY = Math.max(maxY, ny)
            } else if (st.staff.isPercussion) {
              const midi = st.track.percussionArticulations?.[n.percussionArticulation]?.outputMidiNumber ?? n.percussionArticulation
              const [r, cym] = DRUM_ROW(midi)
              ny = r * GAP
              text = cym ? '×' : '●'
            } else {
              ny = (st.n - n.string) * GAP
              text = noteText(n)
              if (n.isDead) kind = 'dead'
              else if (n.isTieDestination || n.isGhost) kind = 'soft'
            }
            const no = { n, y: ny, text, kind, w: spelled ? 11 : text.length * CHAR_W * (grace ? 0.78 : 1), accent: n.accentuated, ...extra }
            item.notes.push(no)
            noteAt.set(n, { sys: si, stave: sys.staves.length, x: bx, y: ny, w: no.w })
            if (n.hasBend && n.bendPoints?.length) s.bends.push({ x: bx + no.w / 2, y: ny, type: n.bendType, pts: n.bendPoints.map(p => p.value) })
          }
          if (spelled) {
            // Sekunda w akordzie: co druga główka na prawo, znaki w schodkach
            item.notes.sort((a, b) => a.step - b.step)
            item.notes.forEach((no, i) => { const p = item.notes[i - 1]; if (p && no.step - p.step === 1 && !p.shift) no.shift = 10 })
            item.notes.filter(no => no.acc).forEach((no, i) => { no.accX = -13 - (i % 2) * 8 })
          }
          s.beats.push(item)
          beatPos.set(beat, { sys: si, stave: sys.staves.length, x: item.x })
          if (!grace && !item.fullBar) {
            if (!byVoice.has(vi)) byVoice.set(vi, [])
            byVoice.get(vi).push(item)
          }

          const end = bx + 14
          const any = (f) => beat.notes.some(f)
          const span = (lane, on, label) => { if (on) mark(lane, label, bx - 5, end, true, vi); else if (runs[`${lane}:${vi}`]) runs[`${lane}:${vi}`].open = false }
          span('pm', any(n => n.isPalmMute), 'P.M.')
          span('ring', any(n => n.isLetRing), 'let ring')
          span('vib', beat.vibrato || any(n => n.vibrato), '~')
          const h = beat.notes.find(n => n.harmonicType)
          if (h) mark('harm', HARM[h.harmonicType] ?? '', bx, end)
          const tech = [beat.tap || any(n => n.isLeftHandTapped) ? 'T' : '', beat.slap ? 'S' : '', beat.pop ? 'P' : '',
            beat.isTremolo ? 'trem.' : '', any(n => n.isTrill) ? 'tr' : '', any(n => n.isStaccato) ? '•' : '',
            beat.hasWhammyBar ? `w/bar ${beat.whammyBarPoints?.length ? bendLabelSigned(beat.whammyBarPoints) : ''}` : '',
            beat.brushType ? 'arp.' : ''].filter(Boolean).join(' ')
          if (tech) mark('tech', tech, bx, end)
          if (beat.pickStroke) mark('pick', beat.pickStroke === 1 ? 'V' : '⊓', bx, end)
          if (beat.text) mark('text', beat.text, bx, end)
          if (beat.hasChord && beat.chord?.name) mark('chord', beat.chord.name, bx, end)
        }
        // Rytm: jeden głos pod tabem; dwa — pierwszy laseczkami w górę nad strunami, drugi pod spodem
        voices.slice(0, 2).forEach((vi, i) => {
          const items = byVoice.get(vi)
          if (!items?.some(it => !it.rest)) return
          s.rhythm.push({ up: voices.length > 1 && i === 0, items, groups: beamGroups(items, b.mb) })
        })
      }
      if (multi && st.first) top += si === 0 ? 16 : 4
      s.nameY = top - 4
      s.lanes = {}
      for (const l of LANES) if (used.has(l)) { s.lanes[l] = top + LANE - 4; top += LANE }
      if (s.bends.length) { s.bendY = top + 6; top += BEND_H }
      if (s.rhythm.some(r => r.up)) { top += RHYTHM_UP_H; s.hasUp = true }
      s.y = top + 8 - minY
      s.high = s.y + minY                       // najwyższa / najniższa nuta (linie dodane)
      s.bottom = s.y + (st.n - 1) * st.gap
      s.low = s.y + maxY
      top = s.low + RHYTHM_H
      sys.staves.push(s)
    }
    sys.y0 = sys.staves[0].y
    sys.y1 = sys.staves[sys.staves.length - 1].bottom
    sys.heatY = top + 2
    sys.h = top + 12
    systems.push(sys)
    y += sys.h + 16
  })

  // Łuki i slajdy — dopiero gdy znamy położenie obu nut (także przez koniec systemu)
  const link = (list, a, b, extra) => {
    const p = noteAt.get(a)
    const q = noteAt.get(b)
    if (!p) return
    const push = (s, o) => systems[s][list].push({ stave: p.stave, y: p.y, y2: q?.y ?? p.y, ...o, ...extra })
    if (q && q.sys === p.sys) push(p.sys, { x0: p.x + p.w / 2, x1: q.x - q.w / 2 })
    else {
      push(p.sys, { x0: p.x + p.w / 2, x1: q ? systems[p.sys].right - 4 : p.x + p.w / 2 + 16, cut: true })
      if (q) systems[q.sys][list].push({ stave: q.stave, y: q.y, y2: q.y, x0: q.x - q.w / 2 - 14, x1: q.x - q.w / 2, cut: true, ...extra, label: '' })
    }
  }
  for (const n of noteAt.keys()) {
    const { staff } = n.beat.voice.bar
    if (staff.isPercussion) continue
    if (n.tieDestination && noteAt.has(n.tieDestination)) link('arcs', n, n.tieDestination, { label: '' })
    if (!staff.isStringed) continue   // na pięciolinii zostają same łuki przedłużeń
    if (n.hammerPullDestination) link('arcs', n, n.hammerPullDestination, { label: n.hammerPullDestination.fret >= n.fret ? 'H' : 'P' })
    if (n.slideOutType === 1 || n.slideOutType === 2) {
      const d = n.slideTarget
      link('slides', n, d, { dir: d && d.fret < n.fret ? -1 : 1 })
      if (n.slideOutType === 2 && d) link('arcs', n, d, { label: '' })
    } else if (n.slideOutType) {
      const p = noteAt.get(n)
      systems[p.sys].slides.push({ stave: p.stave, y: p.y, x0: p.x + p.w / 2, x1: p.x + p.w / 2 + 14, dir: n.slideOutType === 3 || n.slideOutType === 6 ? 1 : -1 })
    }
    if (n.slideInType) {
      const p = noteAt.get(n)
      systems[p.sys].slides.push({ stave: p.stave, y: p.y, x0: p.x - p.w / 2 - 13, x1: p.x - p.w / 2, dir: n.slideInType === 1 ? 1 : -1 })
    }
  }

  return { width, height: y + 6, systems, bars: barPos, staves, beatPos }
}

const maxLine = (st) => (st.n - 1) * st.gap

function bendLabelSigned(points) {
  const v = points.reduce((a, p) => (Math.abs(p.value) > Math.abs(a) ? p.value : a), 0)
  return `${v < 0 ? '−' : ''}${bendLabel(Math.abs(v))}`
}

/** Pozycja kursora: takt (0-indexed) + ticki od jego początku → { x, sys }. */
export function xInBar(bar, rel) {
  const s = bar.slices
  let i = 0
  while (i + 1 < s.length && s[i + 1].t <= rel) i++
  const a = s[i]
  const t1 = s[i + 1]?.t ?? bar.len
  const x1 = s[i + 1]?.x ?? bar.x + bar.w
  return a.x + Math.max(0, Math.min(1, (rel - a.t) / Math.max(1, t1 - a.t))) * (x1 - a.x)
}

/** Beat najbliżej punktu (współrzędne layoutu) — do kliknięć i przeciągania. */
export function beatAtPoint(layout, px, py) {
  const { systems } = layout
  if (!systems.length) return null
  const sys = systems.find(s => py < s.y + s.h + 8) ?? systems[systems.length - 1]
  const bar = sys.bars.find(b => px < b.x + b.w) ?? sys.bars[sys.bars.length - 1]
  const ly = py - sys.y
  const st = sys.staves.find(s => ly < s.low + RHYTHM_H) ?? sys.staves[sys.staves.length - 1]
  let best = null
  let dist = Infinity
  for (const it of st.beats) {
    if (it.bar !== bar.index || it.grace) continue
    // przy dwóch głosach w tym samym miejscu decyduje nuta bliżej kursora
    const d = Math.abs(it.x - px) + Math.min(400, ...it.notes.map(n => Math.abs(st.y + n.y - ly))) / 100
    if (d < dist) { dist = d; best = it.beat }
  }
  return best ?? st.staff.bars[bar.index]?.voices[0]?.beats[0] ?? null
}

/** Struna (1 = najniższa) pod kursorem myszy; null na pięciolinii i perkusji. */
export function stringAtPoint(layout, beat, py) {
  const p = layout.beatPos.get(beat)
  const s = p && layout.systems[p.sys].staves[p.stave]
  if (s?.kind !== 'tab') return null
  const row = Math.round((py - layout.systems[p.sys].y - s.y) / s.gap)
  return s.n - Math.max(0, Math.min(s.n - 1, row))
}
