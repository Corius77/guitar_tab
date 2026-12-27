// Takty w kolejności grania. alphaTab liczy ticki z rozwiniętymi repetycjami, a masterBar.start
// ich nie zna — za pierwszą repetycją numer taktu i tick rozjeżdżały się o powtórzone takty
// (pętla, skoki, ślady i zakres nagrania łapały wtedy nie te takty).

/** [{ bar (1-indexed), start, end }]; fallback = pozycje bez powtórek, zanim alphaTab wygeneruje MIDI. */
export function playOrder(tickCache, score, fallback) {
  const mbs = tickCache?.masterBars
  if (!mbs?.length || score?.masterBars?.[mbs[0].masterBar.index] !== mbs[0].masterBar) {
    return fallback.map((b, i) => ({ bar: i + 1, start: b.start, end: b.end }))
  }
  return mbs.map(m => ({ bar: m.masterBar.index + 1, start: m.start, end: m.end }))
}

export function barAt(order, tick) {
  for (let i = order.length - 1; i >= 0; i--) if (tick >= order[i].start) return order[i].bar
  return order[0]?.bar ?? null
}

/** Początek taktu: przejście wewnątrz `range` (grająca pętla), a jak go nie ma — pierwsze. */
export function barStart(order, bar, range) {
  const all = order.filter(o => o.bar === bar)
  const inside = range && all.find(o => o.start >= range.startTick && o.start < range.endTick)
  return (inside || all[0])?.start ?? null
}

/** Najkrótszy ciągły przebieg od taktu a do b (przy repetycjach bywa ich kilka). */
export function rangeTicks(order, a, b) {
  let best = null
  let from = null
  for (const o of order) {
    if (o.bar === a) from = o.start
    if (o.bar === b && from != null && (!best || o.end - from < best.endTick - best.startTick)) {
      best = { startTick: from, endTick: o.end }
    }
  }
  return best
}
