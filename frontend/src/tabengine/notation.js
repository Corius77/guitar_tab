// Pięciolinia dla ścieżek bez strun (klawisze itp.): wysokość MIDI → miejsce na linii i znak.
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11]          // C D E F G A B
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]         // F C G D A E B
const SHARPS = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]]
const FLATS = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]]

// Clef alphaTaba: 1 = C3 (alt), 2 = C4 (tenor), 3 = F4 (bas), 4 = G2 (wiolin). bottom = stopień dolnej linii.
const CLEFS = {
  1: { bottom: 31, shift: -1, glyph: '𝄡' },
  2: { bottom: 29, shift: 1, glyph: '𝄡' },
  3: { bottom: 25, shift: -2, glyph: '𝄢' },
  4: { bottom: 37, shift: 0, glyph: '𝄞' },
}
export const clefOf = (bar) => CLEFS[bar?.clef] ?? CLEFS[4]

function keyAccidentals(ks) {
  const acc = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < Math.abs(ks); i++) acc[ks > 0 ? SHARP_ORDER[i] : SHARP_ORDER[6 - i]] = Math.sign(ks)
  return acc
}

function spell(midi, ks, keyAcc) {
  const pc = ((midi % 12) + 12) % 12
  let hit = LETTER_PC.findIndex((p, l) => (p + keyAcc[l] + 12) % 12 === pc)
  let acc = hit >= 0 ? keyAcc[hit] : 0
  if (hit < 0) [hit, acc] = (ks < 0 ? FLATS : SHARPS)[pc]
  return { step: Math.floor((midi - acc) / 12) * 7 + hit, letter: hit, acc }
}

/** Mapa nuta → { step, acc: '♯'|'♭'|'♮'|'' } dla taktu; znaki obowiązują do kreski taktowej. */
export function spellBar(bar) {
  const ks = bar.keySignature ?? 0
  const keyAcc = keyAccidentals(ks)
  const active = new Map()
  const out = new Map()
  const beats = bar.voices.flatMap(v => v.beats).sort((a, b) => a.displayStart - b.displayStart)
  for (const beat of beats) {
    for (const n of beat.notes) {
      const { step, letter, acc } = spell(n.displayValue, ks, keyAcc)
      const now = active.get(step) ?? keyAcc[letter]
      const show = acc !== now && !n.isTieDestination
      if (show) active.set(step, acc)
      out.set(n, { step, acc: show ? { 1: '♯', '-1': '♭', 0: '♮' }[acc] : '' })
    }
  }
  return out
}

/** Znaki przykluczowe: [{ glyph, pos }], pos = pół-odstępy nad dolną linią. */
export function keyGlyphs(bar) {
  const ks = bar?.keySignature ?? 0
  const pos = ks > 0 ? [8, 5, 9, 6, 3, 7, 4] : [4, 7, 3, 6, 2, 5, 1]
  const { shift } = clefOf(bar)
  return pos.slice(0, Math.abs(ks)).map(p => ({ glyph: ks > 0 ? '♯' : '♭', pos: p + shift }))
}
