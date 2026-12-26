// Auto-sync backing tracka: renderujemy cały tab offline (tempo 100%) i zbieramy czas startu
// każdego taktu w tym dźwięku (w kolejności grania, z powtórkami). Backend dopasowuje to
// do audio filmu (chroma + DTW) i oddaje FlatSyncPoint[] dla alphaTab.
import { syncBackingVideo } from '../api/songs'

const SOUNDFONT = 'https://cdn.jsdelivr.net/npm/@coderline/alphatab@latest/dist/soundfont/sonivox.sf2'
const SR = 44100
const OUT_SR = 22050
const CHUNK_MS = 1000

function encodeWavMono16(samples, sampleRate) {
  const n = samples.length
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE')
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([buf], { type: 'audio/wav' })
}

/** Cały tab → mono WAV 22,05 kHz + czasy startu taktów (ms w tym WAV-ie). */
export async function renderTabForSync({ fileUrl, onProgress }) {
  const alphaTab = await import('@coderline/alphatab')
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
      api.playerReady.on(() => { player = true; done() })
      api.error.on((e) => reject(new Error(e?.message || 'alphaTab: błąd')))
      api.load(fileUrl)
    })
    const opts = new alphaTab.synth.AudioExportOptions()
    opts.sampleRate = SR
    opts.useSyncPoints = false
    opts.masterVolume = 1
    opts.metronomeVolume = 0
    const exporter = await api.exportAudio(opts)
    const parts = []
    const marks = [[0, 0]]   // [klatka, tick]
    let frames = 0
    const lastTick = Math.max(1, ...api.tickCache.masterBars.map(m => m.end))
    try {
      for (;;) {
        const chunk = await exporter.render(CHUNK_MS)
        if (!chunk) break
        parts.push(chunk.samples)
        frames += chunk.samples.length / 2
        marks.push([frames, chunk.currentTick])
        onProgress?.(Math.min(1, chunk.currentTick / lastTick))
      }
    } finally {
      exporter.destroy()
    }
    const tickToMs = (tick) => {
      for (let i = 1; i < marks.length; i++) {
        if (marks[i][1] >= tick) {
          const [f0, t0] = marks[i - 1]
          const [f1, t1] = marks[i]
          const f = t1 === t0 ? 0 : (tick - t0) / (t1 - t0)
          return (f0 + f * (f1 - f0)) / SR * 1000
        }
      }
      return frames / SR * 1000
    }
    const seen = new Map()
    const bars = api.tickCache.masterBars.map((m) => {
      const barIndex = m.masterBar.index
      const barOccurence = seen.get(barIndex) ?? 0
      seen.set(barIndex, barOccurence + 1)
      return { barIndex, barOccurence, tabMs: Math.round(tickToMs(m.start)) }
    })
    // stereo 44,1 → mono 22,05 (średnia 4 próbek)
    const mono = new Float32Array(Math.floor(frames / 2))
    let k = 0
    let carry = 0
    let have = 0
    for (const s of parts) {
      for (let i = 0; i < s.length; i += 2) {
        carry += (s[i] + s[i + 1]) / 2
        if (++have === 2) { if (k < mono.length) mono[k++] = carry / 2; carry = 0; have = 0 }
      }
    }
    return { wav: encodeWavMono16(mono, OUT_SR), bars }
  } finally {
    try { api.destroy() } catch { /* już zniszczony */ }
    host.remove()
  }
}

/** Pełny przebieg: render tabu → backend (pobranie filmu + dopasowanie). Zwraca zaktualizowany SongVideo. */
export async function autoSyncBacking({ fileUrl, videoId, onStage, onProgress }) {
  onStage?.('Renderuję tab…')
  const { wav, bars } = await renderTabForSync({ fileUrl, onProgress })
  onStage?.('Pobieram film i dopasowuję…')
  const { data } = await syncBackingVideo(videoId, wav, bars)
  return data
}
