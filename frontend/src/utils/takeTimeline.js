// Przebieg taba w take'u: [[epoch_ms, tick, playing 0/1, speed], ...] zapisany
// przez AlphaTabPlayer (punkt co takt, przy skokach, pauzie/starcie i zmianie tempa).
// Tu: z czasu w nagraniu → pozycja w tabie.

// Indeks ostatniego punktu z czasem ≤ t (−1, gdy t przed pierwszym)
function lastIndexAt(points, t) {
  let lo = 0
  let hi = points.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (points[mid][0] <= t) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans
}

/**
 * Stan taba w chwili `epochMs`: { tick, playing, speed, segment }.
 * `segment` (indeks punktu) zmienia się przy każdym skoku/pauzie — do wykrywania
 * nieciągłości przy synchronizacji syntezatora.
 */
export function tabStateAt(points, epochMs) {
  if (!points?.length) return null
  let i = lastIndexAt(points, epochMs)
  if (i < 0) {
    const [, tick, , speed] = points[0]
    return { tick, playing: false, speed, segment: 0 }
  }
  // Przy skoku jest kilka punktów z tym samym czasem — bierzemy ostatni
  const [t0, tick0, playing, speed] = points[i]
  const next = points[i + 1]
  if (!playing || !next) return { tick: tick0, playing: !!playing && !!next, speed, segment: i }
  const [t1, tick1] = next
  // Nieciągłość (skok wstecz) między punktami — bez interpolacji
  if (tick1 < tick0 || t1 <= t0) return { tick: tick0, playing: true, speed, segment: i }
  const f = (epochMs - t0) / (t1 - t0)
  return { tick: tick0 + f * (tick1 - tick0), playing: true, speed, segment: i }
}

// Czy między punktami i a i+1 pozycja płynie ciągle (bez skoku i pauzy)
export function isContinuous(points, i, j) {
  if (i === j) return true
  const a = Math.min(i, j)
  const b = Math.max(i, j)
  for (let k = a; k < b; k++) {
    if (!points[k][2] || points[k + 1][1] < points[k][1]) return false
  }
  return true
}

/** Etykieta fragmentu: "t. 12–16 · pętla" */
export function fragmentLabel(take) {
  if (take.measure_start == null) return 'fragment nieznany'
  const range = take.measure_start === take.measure_end
    ? `t. ${take.measure_start}`
    : `t. ${take.measure_start}–${take.measure_end}`
  return take.loop ? `${range} · pętla` : range
}

/**
 * Take'i dnia → [{ key, songId, title, artist, fragments: [{ key, start, end, loop, takes }] }].
 * Wszystko od najnowszego: utwory i fragmenty wg ostatniego nagrania, podejścia od
 * najnowszego (numer podejścia liczy się chronologicznie — patrz attemptNumber).
 * Take'i bez utworu → grupa "Inne nagrania", też na miejscu swojego ostatniego nagrania.
 */
export function groupTakes(takes) {
  // Malejąco: grupy i fragmenty powstają w kolejności swojego najnowszego take'a
  const sorted = [...takes].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  const songs = new Map()
  for (const t of sorted) {
    const sk = t.song ?? 'other'
    if (!songs.has(sk)) {
      songs.set(sk, {
        key: String(sk), songId: t.song ?? null,
        title: t.song ? t.song_title : 'Inne nagrania', artist: t.song ? t.song_artist : '',
        fragments: new Map(),
      })
    }
    const g = songs.get(sk)
    const fk = t.song ? `${t.measure_start ?? '?'}-${t.measure_end ?? '?'}-${t.loop ? 'l' : 'p'}` : 'all'
    if (!g.fragments.has(fk)) {
      g.fragments.set(fk, { key: fk, start: t.measure_start, end: t.measure_end, loop: t.loop, takes: [] })
    }
    g.fragments.get(fk).takes.push(t)
  }
  return [...songs.values()].map(g => ({ ...g, fragments: [...g.fragments.values()] }))
}

// Podejścia są od najnowszego, a numer liczy się od pierwszego (#1 = pierwsze podejście)
export const attemptNumber = (frag, i) => frag.takes.length - i
