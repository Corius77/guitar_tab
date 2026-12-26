// Duet (coop): WAV z take'a kolegi gra pod tabem i idzie za kursorem.
// Jego tab_timeline ([epoch_ms, tick, playing, speed]) mówi, kiedy przechodził przez dany tick,
// a audio_started_at — który to moment w WAV-ie. Prędkość = jego ms na tick / moje ms na tick.
const QUARTER = 960

/** Odcinki ciągłego grania: { k0, k1, t0, t1 } (tick rośnie, czas rośnie). */
function playingSegments(points) {
  const segs = []
  for (let i = 0; i < (points?.length ?? 0) - 1; i++) {
    const [t0, k0, playing] = points[i]
    const [t1, k1] = points[i + 1]
    if (playing && k1 > k0 && t1 > t0) segs.push({ k0, k1, t0, t1 })
  }
  return segs
}

/**
 * take = { tab_timeline, audio_started_at } → (tick, tempo) => { targetS, base } | null.
 * Przy pętli kolega przechodzi przez ten sam tick wiele razy — trzymamy się odcinka,
 * na którym byliśmy (ciągłość), a po skoku bierzemy pierwsze przejście.
 */
export function makeTakeMapper(take) {
  const segs = playingSegments(take?.tab_timeline)
  const a0 = take?.audio_started_at
  if (!segs.length || a0 == null) return null
  let last = -1
  const covers = (s, tick) => tick >= s.k0 && tick < s.k1
  const find = (tick) => {
    if (last >= 0) {
      for (const i of [last, last + 1]) if (segs[i] && covers(segs[i], tick)) return (last = i)
    }
    const i = segs.findIndex(s => covers(s, tick))
    last = i
    return i
  }
  return (tick, tempo) => {
    if (tick == null) return null
    const i = find(tick)
    if (i < 0) return null
    const s = segs[i]
    const msPerTick = (s.t1 - s.t0) / (s.k1 - s.k0)
    const epoch = s.t0 + (tick - s.k0) * msPerTick
    const myMsPerTick = 60000 / (Math.max(1, tempo || 120) * QUARTER)
    return { targetS: (epoch - a0) / 1000, base: msPerTick / myMsPerTick }
  }
}

/** Zakres taktów, który kolega zagrał (do podpowiedzi w wyborze). */
export function takeLabel(t) {
  const frag = t.measure_start != null
    ? `t. ${t.measure_start}${t.measure_end !== t.measure_start ? `–${t.measure_end}` : ''}` : ''
  const when = t.recorded_at ? new Date(t.recorded_at).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' }) : ''
  return [t.peer, frag, t.bpm ? `${t.bpm} BPM` : '', when].filter(Boolean).join(' · ')
}
