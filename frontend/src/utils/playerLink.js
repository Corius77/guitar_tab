// Link prosto do grania: utwór z ustawioną pętlą, tempem, duetem albo wyzwaniem.
// from/to = pętla na taktach (1-indexed), bar = sam skok do taktu, bpm = tempo (nie nadpisuje zapamiętanego),
// duet = uid take'a kolegi, ch = uid wyzwania (pasek z celem nad tabem).
export function playerLink(songId, { from, to, bar, bpm, duet, ch } = {}) {
  const p = new URLSearchParams()
  if (from) { p.set('from', from); p.set('to', to || from) }
  if (bar) p.set('bar', bar)
  if (bpm) p.set('bpm', bpm)
  if (duet) p.set('duet', duet)
  if (ch) p.set('ch', ch)
  const q = p.toString()
  return `/player/${songId}${q ? `?${q}` : ''}`
}

const num = (v) => {
  const n = Number(v)
  return v && Number.isInteger(n) && n > 0 ? n : null
}

/** Odczyt z URL-a; null = zwykłe otwarcie utworu. */
export function parsePlayerParams(search) {
  const p = new URLSearchParams(search)
  const from = num(p.get('from'))
  const out = { from, to: from ? num(p.get('to')) ?? from : null, bar: num(p.get('bar')), bpm: num(p.get('bpm')), duet: p.get('duet'), ch: p.get('ch') }
  return from || out.bar || out.bpm || out.duet || out.ch ? out : null
}

/** „t. 5–8” / „t. 5” / „” */
export function barsLabel(start, end) {
  if (start == null) return ''
  return `t. ${start}${end != null && end !== start ? `–${end}` : ''}`
}
