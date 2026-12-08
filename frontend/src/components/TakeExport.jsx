import { useState } from 'react'
import { renderTake } from '../api/practice'
import { renderTabAudio } from '../utils/renderTabAudio'
import { fileLink, takeBaseName } from '../utils/downloadName'
import './TakeExport.css'

// Eksport nagrania do MP4: obraz + wybrana ścieżka wtyczki + dźwięk tabu tak jak w playerze
// (całość / SOLO wybranej ścieżki / PODKŁAD bez niej). Tab renderuje przeglądarka offline
// (utils/renderTabAudio) wg przebiegu take'a, backend miksuje i skleja z obrazem.

const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* prywatne okno */ } },
}
const GAIN_KEY = 'guitarTab.exportGains'

function loadGains() {
  try {
    const g = JSON.parse(store.get(GAIN_KEY) || '{}')
    return { plugin: Number.isFinite(g.plugin) ? g.plugin : 1, tab: Number.isFinite(g.tab) ? g.tab : 0.6 }
  } catch { return { plugin: 1, tab: 0.6 } }
}

export default function TakeExport({ take, onUpdated }) {
  const tracks = take.tracks || []
  const hasTab = !!(take.song_file_url && take.tab_timeline?.length && take.media_started_at != null)
  const trackIdx = take.track_index
  const defaultMix = trackIdx == null ? 'all' : (take.tab_mix || 'backing')

  const [open, setOpen] = useState(false)
  const [plugin, setPlugin] = useState(() => String(tracks.find(t => t.is_main)?.id ?? ''))
  const [mix, setMix] = useState(hasTab ? defaultMix : 'none')
  const [gains, setGains] = useState(loadGains)
  const [phase, setPhase] = useState('')        // '' | 'tab' | 'mux'
  const [progress, setProgress] = useState(0)
  const [err, setErr] = useState('')

  if (take.status !== 'ready' || !take.video_url) return null

  const setGain = (k, v) => setGains(g => { const n = { ...g, [k]: v }; store.set(GAIN_KEY, JSON.stringify(n)); return n })
  const hasPlugin = !!take.audio_url
  const busy = phase !== ''
  const exp = take.render_url ? fileLink(take.render_url, takeBaseName(take), 'eksport', 'mp4') : null

  const run = async () => {
    setErr('')
    try {
      const fd = new FormData()
      fd.append('track', hasPlugin ? plugin : 'none')
      fd.append('plugin_gain', String(gains.plugin))
      fd.append('tab_gain', String(gains.tab))
      if (mix !== 'none') {
        setPhase('tab'); setProgress(0)
        const wav = await renderTabAudio({
          fileUrl: take.song_file_url, timeline: take.tab_timeline, t0: take.media_started_at,
          durationMs: (take.duration_seconds || 0) * 1000, mode: mix, trackIndex: trackIdx,
          onProgress: setProgress,
        })
        fd.append('tab_audio', new File([wav], 'tab.wav', { type: 'audio/wav' }))
      }
      setPhase('mux')
      const { data } = await renderTake(take.id, fd)
      onUpdated?.(data)
    } catch (e) {
      setErr(e.response?.data?.detail || e.message || 'nie wyszło')
    } finally {
      setPhase('')
    }
  }

  const pluginOptions = tracks.length
    ? tracks.map(t => <option key={t.id} value={String(t.id)}>{t.label}{t.is_main ? ' ★' : ''}</option>)
    : [<option key="main" value="">wtyczka</option>]

  return (
    <div className="tx">
      <button className="jr-btn small ghost" onClick={() => setOpen(o => !o)} disabled={busy}
        title="Wyrenderuj MP4 z wybraną ścieżką wtyczki i dźwiękiem tabu (solo / podkład)">
        Eksport MP4 {open ? '▴' : '▾'}
      </button>
      {take.render_url && !open && (
        <a className="tx-link" href={exp.href} download={exp.name} title={`Ostatni eksport\n${exp.name}`}>ostatni eksport ↓</a>
      )}
      {open && (
        <div className="tx-panel">
          <label className="tx-row">
            <span>Wtyczka</span>
            <select value={hasPlugin ? plugin : 'none'} onChange={e => setPlugin(e.target.value)} disabled={busy || !hasPlugin}>
              {hasPlugin && pluginOptions}
              <option value="none">bez wtyczki</option>
            </select>
            <input type="range" min={0} max={1.5} step={0.05} value={gains.plugin} disabled={busy || plugin === 'none' || !hasPlugin}
              onChange={e => setGain('plugin', Number(e.target.value))} />
            <span className="tx-val">{Math.round(gains.plugin * 100)}%</span>
          </label>
          <label className="tx-row">
            <span>Tab</span>
            <select value={mix} onChange={e => setMix(e.target.value)} disabled={busy || !hasTab}
              title={hasTab ? 'Jak w playerze: SOLO = tylko ścieżka z nagrania, PODKŁAD = wszystko poza nią'
                : 'To nagranie nie ma przebiegu tabu (nagrane z dziennika, nie z AUTO-REC)'}>
              <option value="none">bez tabu</option>
              {hasTab && <option value="all">cały tab</option>}
              {hasTab && trackIdx != null && <option value="backing">podkład (bez ścieżki #{trackIdx + 1})</option>}
              {hasTab && trackIdx != null && <option value="solo">solo ścieżki #{trackIdx + 1}</option>}
            </select>
            <input type="range" min={0} max={1.5} step={0.05} value={gains.tab} disabled={busy || mix === 'none'}
              onChange={e => setGain('tab', Number(e.target.value))} />
            <span className="tx-val">{Math.round(gains.tab * 100)}%</span>
          </label>
          <div className="tx-actions">
            <button className="jr-btn small" onClick={run}
              disabled={busy || ((plugin === 'none' || !hasPlugin) && mix === 'none')}>
              {phase === 'tab' ? `Renderuję tab… ${Math.round(progress * 100)}%`
                : phase === 'mux' ? 'Sklejam…' : 'Renderuj'}
            </button>
            {take.render_url && !busy && (
              <a className="tx-link" href={exp.href} download={exp.name} title={exp.name}>Pobierz MP4 ↓</a>
            )}
          </div>
          {err && <div className="jr-take-err bad">Eksport: {err}</div>}
        </div>
      )}
    </div>
  )
}
