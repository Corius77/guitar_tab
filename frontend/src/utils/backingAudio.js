// Backing track z YT jako dźwięk zamiast syntezatora. Tab (alphaTab) steruje wszystkim —
// pętle, BPM, metronom, odliczanie — a audio filmu goni jego kursor:
//   tick → czas w filmie z sync pointów (FlatSyncPoint[], takt + powtórka → ms filmu),
//   prędkość = ms filmu na odcinku / ms tabu na tym odcinku przy bieżącym tempie,
//   dryf < HARD_MS korygowany prędkością, większy (pętla, klik, skok) → seek.
const QUARTER = 960            // ticki na ćwierćnutę w MIDI alphaTaba
const HARD_MS = 120            // powyżej: przeskok zamiast doganiania
const SOFT_GAIN = 1 / 2000     // ile prędkości za każdą ms dryfu (10 ms → +0,5%)
const SOFT_MAX = 0.04

/** Długość taktu w ms wg tempa zapisanego w tabie (ze zmianami w środku taktu). */
function nominalMs(m) {
  const ch = m.tempoChanges?.length ? m.tempoChanges : [{ tick: m.start, tempo: 120 }]
  let ms = 0
  for (let i = 0; i < ch.length; i++) {
    const from = i === 0 ? m.start : ch[i].tick
    const to = ch[i + 1]?.tick ?? m.end
    ms += Math.max(0, to - from) / QUARTER * 60000 / ch[i].tempo
  }
  return ms
}

const JUMP_RATIO = 0.1   // takt dłuższy/krótszy o tyle od reszty filmu = przeskok, nie zmiana tempa

/** Odcinki tabu w kolejności grania (z powtórkami) z czasami w filmie. */
export function buildSegments(tickCache, syncPoints) {
  const byKey = new Map()
  for (const p of syncPoints || []) {
    if ((p.barPosition ?? 0) !== 0) continue
    byKey.set(`${p.barIndex}:${p.barOccurence ?? 0}`, p.millisecondOffset)
  }
  const seen = new Map()
  const segs = []
  for (const m of tickCache?.masterBars || []) {
    const idx = m.masterBar.index
    const occ = seen.get(idx) ?? 0
    seen.set(idx, occ + 1)
    segs.push({ start: m.start, end: m.end, nominal: nominalMs(m), ms: byKey.get(`${idx}:${occ}`) })
  }
  // Koniec odcinka = start następnego. Gdy film ma takty, których nie ma w tabie (albo odwrotnie),
  // następny punkt leży daleko i cały przeskok wchodził w jeden takt — audio grało tam nawet 4× szybciej.
  // Taki takt gra więc w zwykłym tempie filmu, a przeskok robi seek na granicy taktu.
  const ratios = []
  segs.forEach((s, i) => {
    const next = segs[i + 1]?.ms
    if (s.ms != null && next != null) ratios.push((next - s.ms) / s.nominal)
  })
  const typical = ratios.length ? ratios.sort((a, b) => a - b)[ratios.length >> 1] : 1
  segs.forEach((s, i) => {
    if (s.ms == null) return
    const next = segs[i + 1]?.ms
    const ratio = next == null ? null : (next - s.ms) / s.nominal
    const jump = ratio == null || Math.abs(ratio / typical - 1) > JUMP_RATIO
    s.msEnd = jump ? s.ms + typical * s.nominal : next
  })
  return segs.filter(s => s.ms != null && s.msEnd != null && s.msEnd > s.ms)
}

export function createBackingAudio() {
  const audio = new Audio()
  audio.preload = 'auto'
  audio.preservesPitch = true
  let ctx = null
  let gain = null
  let volume = 1
  let segs = []
  let cacheRef = null
  let pointsRef = null
  let wantPlaying = false
  let lastSeekAt = 0
  let sourceUrl = null
  let blobUrl = null
  const stats = { drifts: [], seeks: 0 }  // podgląd w devtools

  // Web Audio tylko dla głośności > 100% (master w playerze sięga 2×)
  const ensureGraph = () => {
    if (ctx) return
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)()
      const src = ctx.createMediaElementSource(audio)
      gain = ctx.createGain()
      gain.gain.value = volume
      src.connect(gain).connect(ctx.destination)
      audio.volume = 1  // od teraz głośność tylko w gain

    } catch { ctx = null; gain = null }
  }

  const segAt = (tick) => {
    let lo = 0
    let hi = segs.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (tick < segs[mid].start) hi = mid - 1
      else if (tick >= segs[mid].end) lo = mid + 1
      else return segs[mid]
    }
    return null
  }

  const pause = () => { if (!audio.paused) audio.pause() }

  return {
    audio,
    stats,
    // Cały plik jako blob: serwer /media w Django nie obsługuje Range, a bez tego
    // przeglądarka nie przewinie <audio> (currentTime wraca na 0). Kilka MB — bez znaczenia.
    async setSource(url) {
      if (url === sourceUrl) return
      sourceUrl = url
      pause()
      if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null }
      audio.removeAttribute('src')
      if (!url) return
      try {
        const blob = await fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.blob() })
        if (url !== sourceUrl) return  // w międzyczasie inne źródło
        blobUrl = URL.createObjectURL(blob)
        audio.src = blobUrl
      } catch (e) {
        console.error('backing audio', e)
      }
    },
    setVolume(v) {
      volume = v
      if (gain) gain.gain.value = v
      else audio.volume = Math.max(0, Math.min(1, v))
    },
    /** Wywoływane z playerPositionChanged / playerStateChanged. */
    follow({ tickCache, syncPoints, tick, playing, tempo }) {
      if (tickCache !== cacheRef || syncPoints !== pointsRef) {
        segs = buildSegments(tickCache, syncPoints)
        cacheRef = tickCache
        pointsRef = syncPoints
      }
      const seg = tick == null ? null : segAt(tick)
      if (!seg) { this.followTarget(null, playing); return }
      const frac = (tick - seg.start) / Math.max(1, seg.end - seg.start)
      const targetS = (seg.ms + frac * (seg.msEnd - seg.ms)) / 1000
      // ms tabu na tym odcinku przy tempie, które naprawdę gra (automatyki + suwak BPM)
      const tabMs = (seg.end - seg.start) / QUARTER * 60000 / Math.max(1, tempo || 120)
      this.followTarget({ targetS, base: (seg.msEnd - seg.ms) / Math.max(1, tabMs) }, playing)
    },
    /** Gonienie dowolnego celu: { targetS (czas w pliku), base (prędkość bez korekty) } albo null = cisza. */
    followTarget(target, playing) {
      wantPlaying = playing
      if (!playing || !target || !audio.src) { pause(); return }
      const { targetS, base } = target
      const driftMs = (targetS - audio.currentTime) * 1000
      if (!audio.paused) { stats.drifts.push(Math.round(driftMs)); if (stats.drifts.length > 400) stats.drifts.shift() }
      const now = performance.now()
      if (audio.paused || Math.abs(driftMs) > HARD_MS) {
        // przeskok — ale nie częściej niż co 300 ms, bo seek sam chwilę trwa
        if (now - lastSeekAt > 300 || audio.paused) {
          audio.currentTime = Math.max(0, targetS)
          lastSeekAt = now
          stats.seeks++
        }
        audio.playbackRate = clampRate(base)
      } else {
        const corr = Math.max(-SOFT_MAX, Math.min(SOFT_MAX, driftMs * SOFT_GAIN))
        audio.playbackRate = clampRate(base * (1 + corr))
      }
      if (audio.paused && wantPlaying) {
        ensureGraph()
        ctx?.resume?.()
        audio.play().catch(() => {})
      }
    },
    stop() { wantPlaying = false; pause() },
    /** Czy sync pointy pokrywają ten tick (inaczej film tu milczy). */
    covers(tick) { return !!segAt(tick) },
    destroy() {
      pause()
      sourceUrl = null
      audio.removeAttribute('src')
      if (blobUrl) URL.revokeObjectURL(blobUrl)
      try { ctx?.close() } catch { /* już zamknięty */ }
      ctx = null
      gain = null
    },
  }
}

// Przeglądarki obsługują ~0,0625–16×, ale poza 0,25–4× i tak brzmi to źle
function clampRate(r) {
  if (!Number.isFinite(r) || r <= 0) return 1
  return Math.max(0.25, Math.min(4, r))
}
