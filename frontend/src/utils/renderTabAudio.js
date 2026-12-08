// Dźwięk tabu pod nagraniem, offline: syntezator alphaTab gra to samo, co grał tab podczas
// take'a (tab_timeline), w tym samym tempie i w tych samych miejscach — do eksportu MP4.
//
// alphaTab eksportuje audio zawsze w oryginalnym tempie (AudioExportOptions nie ma prędkości),
// a MIDI generuje synchronicznie przy wywołaniu exportAudio. Dlatego na czas tego wywołania
// mnożymy tempo partytury przez prędkość odcinka (to samo robi suwak BPM) i od razu przywracamy.

const SOUNDFONT = 'https://cdn.jsdelivr.net/npm/@coderline/alphatab@latest/dist/soundfont/sonivox.sf2'
const SR = 44100
const CHUNK_MS = 500

/**
 * Ciągłe odcinki gry z timeline: [{ startEpoch, startTick, endTick, speed, points }].
 * Nowy odcinek przy skoku wstecz (okrążenie pętli), pauzie i zmianie tempa.
 * `points` = punkty [epoch, tick] odcinka (start, zmiany taktu, koniec) — do ustawienia w czasie.
 */
export function playRuns(points) {
  const runs = []
  let cur = null
  for (let i = 0; i + 1 < (points?.length || 0); i++) {
    const [e0, t0, playing, speed] = points[i]
    const [e1, t1] = points[i + 1]
    if (!playing || t1 < t0 || e1 <= e0 || t1 === t0) {
      if (cur) { runs.push(cur); cur = null }
      continue
    }
    if (cur && cur.endTick === t0 && Math.abs(cur.speed - (speed || 1)) < 1e-4) {
      cur.endTick = t1
      cur.points.push([e1, t1])
    } else {
      if (cur) runs.push(cur)
      cur = { startEpoch: e0, startTick: t0, endTick: t1, speed: speed || 1, points: [[e0, t0], [e1, t1]] }
    }
  }
  if (cur) runs.push(cur)
  return runs
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }

/**
 * Gdzie (epoch ms) zaczyna się wyrenderowany odcinek. Punkt startu (Play / skok) jest zapisany
 * zanim dźwięk naprawdę ruszy (bufor alphaTab, ~0,2 s), punkty zmian taktu idą równo z dźwiękiem —
 * mediana z (czas punktu − czas jego ticka w renderze) zbija takie odstające punkty.
 * marks = [[sampleFrame, tick], ...] z eksportera (koniec każdego kawałka).
 */
function runAnchor(run, marks, sr) {
  const tickToMs = (tick) => {
    let prev = [0, run.startTick]
    for (const m of marks) {
      if (m[1] >= tick) {
        const f = m[1] === prev[1] ? 0 : (tick - prev[1]) / (m[1] - prev[1])
        return (prev[0] + f * (m[0] - prev[0])) / sr * 1000
      }
      prev = m
    }
    return null
  }
  const offs = run.points.map(([e, tick]) => {
    const ms = tickToMs(tick)
    return ms == null ? null : e - ms
  }).filter(v => v != null)
  return offs.length ? median(offs) : run.startEpoch
}

// Głośności ścieżek tabu jak SOLO / PODKŁAD w playerze
function trackVolumes(score, mode, trackIndex) {
  const vol = new Map()
  score.tracks.forEach((_, i) => {
    let v = 1
    if (trackIndex != null && score.tracks[trackIndex]) {
      if (mode === 'solo') v = i === trackIndex ? 1 : 0
      else if (mode === 'backing') v = i === trackIndex ? 0 : 1
    }
    vol.set(i, v)
  })
  return vol
}

// score.tempo to getter z pierwszej automatyki tempa (bez niej: 120) — skalujemy automatyki,
// a gdy pierwszy takt żadnej nie ma, na chwilę dokładamy własną.
function withTempoScaled(alphaTab, score, factor, fn) {
  const first = score.masterBars[0]
  let added = null
  if (first && first.tempoAutomations.length === 0) {
    added = alphaTab.model.Automation.buildTempoAutomation(false, 0, score.tempo, 2, false)
    first.tempoAutomations.push(added)
  }
  const saved = score.masterBars.map(mb => mb.tempoAutomations.map(a => a.value))
  score.masterBars.forEach(mb => mb.tempoAutomations.forEach(a => { a.value *= factor }))
  try {
    return fn()
  } finally {
    score.masterBars.forEach((mb, i) => mb.tempoAutomations.forEach((a, j) => { a.value = saved[i][j] }))
    if (added) first.tempoAutomations.splice(first.tempoAutomations.indexOf(added), 1)
  }
}

function encodeWavStereo16(interleaved, sampleRate) {
  const n = interleaved.length
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE')
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, interleaved[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([buf], { type: 'audio/wav' })
}

/**
 * Renderuje dźwięk tabu dla take'a jako WAV zaczynający się w t=0 klipu.
 * mode: 'all' | 'solo' | 'backing' (względem trackIndex). onProgress(0..1).
 */
export async function renderTabAudio({ fileUrl, timeline, t0, durationMs, mode, trackIndex, onProgress, onRunPlaced }) {
  const runs = playRuns(timeline).filter(r => r.startEpoch - t0 < durationMs)
  if (!runs.length) throw new Error('w nagraniu tab nie grał')

  const alphaTab = await import('@coderline/alphatab')
  // alphaTab potrzebuje elementu — niewidoczny, jeden takt (renderowanie nas nie obchodzi)
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:200px;overflow:hidden;'
  document.body.appendChild(host)
  const api = new alphaTab.AlphaTabApi(host, {
    core: { useWorkers: true },
    player: { enablePlayer: true, enableCursor: false, enableUserInteraction: false, soundFont: SOUNDFONT },
    display: { startBar: 1, barCount: 1 },
  })
  try {
    api.metronomeVolume = 0
    await new Promise((resolve, reject) => {
      let score = false
      let player = false
      const done = () => { if (score && player) resolve() }
      api.scoreLoaded.on(() => { score = true; done() })
      api.playerReady.on(() => { player = true; done() })   // soundfont wczytany
      api.error.on((e) => reject(new Error(e?.message || 'alphaTab: błąd')))
      api.load(fileUrl)
    })
    const score = api.score
    const total = Math.ceil(durationMs / 1000 * SR) * 2
    const out = new Float32Array(total)
    const volumes = trackVolumes(score, mode, trackIndex)

    for (let k = 0; k < runs.length; k++) {
      const run = runs[k]
      const opts = new alphaTab.synth.AudioExportOptions()
      opts.sampleRate = SR
      opts.useSyncPoints = false
      opts.masterVolume = 1
      opts.metronomeVolume = 0
      const range = new alphaTab.synth.PlaybackRange()
      range.startTick = run.startTick
      range.endTick = run.endTick
      opts.playbackRange = range
      opts.trackVolume = volumes
      // MIDI powstaje synchronicznie w exportAudio — tempo przywracamy zaraz po wywołaniu
      const exporter = await withTempoScaled(alphaTab, score, run.speed, () => api.exportAudio(opts))
      const parts = []
      const marks = []          // [klatka na końcu kawałka, tick] — mapa tick → czas w renderze
      let frames = 0
      try {
        for (;;) {
          const chunk = await exporter.render(CHUNK_MS)
          if (!chunk) break
          parts.push(chunk.samples)
          frames += chunk.samples.length / 2
          marks.push([frames, chunk.currentTick])
          if (frames / SR * 1000 > durationMs) break
        }
      } finally {
        exporter.destroy()
      }
      const anchor = runAnchor(run, marks, SR)
      onRunPlaced?.({ run, anchor, renderedMs: frames / SR * 1000 })
      let pos = Math.round((anchor - t0) / 1000 * SR) * 2
      for (const s of parts) {
        for (let i = 0; i < s.length; i++) {
          const j = pos + i
          if (j >= 0 && j < total) out[j] += s[i]
        }
        pos += s.length
      }
      onProgress?.((k + 1) / runs.length)
    }
    return encodeWavStereo16(out, SR)
  } finally {
    try { api.destroy() } catch { /* już zniszczony */ }
    host.remove()
  }
}
