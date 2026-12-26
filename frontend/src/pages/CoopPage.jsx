import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { getCoopOverview, importPeerSong, runCoopSync } from '../api/coop'
import { useLibrary } from '../context/LibraryContext'
import CoopTakes from '../components/coop/CoopTakes'
import CoopChallenges from '../components/coop/CoopChallenges'
import './CoopPage.css'

function ago(iso) {
  if (!iso) return 'nigdy'
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 90) return 'przed chwilą'
  if (s < 3600) return `${Math.round(s / 60)} min temu`
  if (s < 86400) return `${Math.round(s / 3600)} h temu`
  return new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
}

function fmtMin(m) {
  if (!m) return '0 min'
  const h = Math.floor(m / 60)
  return h ? `${h} h ${m % 60} min` : `${m} min`
}

const sum = (a) => a.reduce((x, y) => x + y, 0)

// Minuty z 14 dni: dwa paski na dzień (ja / kolega), wspólna skala
function MinutesChart({ days, me, peer }) {
  const max = Math.max(30, ...me.minutes, ...peer.minutes)
  return (
    <div className="coop-chart" role="img" aria-label={`Minuty ćwiczeń z 14 dni: ${me.name} i ${peer.name}`}>
      {days.map((d, i) => {
        const label = new Date(d).toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric' })
        return (
          <div key={d} className="coop-chart-day" title={`${label}: ${me.name} ${me.minutes[i]} min · ${peer.name} ${peer.minutes[i]} min`}>
            <div className="coop-chart-bars">
              <span className="coop-bar coop-bar--me" style={{ height: `${(me.minutes[i] / max) * 100}%` }} />
              <span className="coop-bar coop-bar--peer" style={{ height: `${(peer.minutes[i] / max) * 100}%` }} />
            </div>
            <span className="coop-chart-label">{new Date(d).getDate()}</span>
          </div>
        )
      })}
    </div>
  )
}

function PeerSongs({ peer, onImport, importing }) {
  if (!peer.songs.length) return <p className="coop-empty">{peer.name} jeszcze nic nie ćwiczył (albo nie zsynchronizował).</p>
  return (
    <ul className="coop-songs">
      {peer.songs.map(s => (
        <li key={s.id} className="coop-song">
          <div className="coop-song-main">
            <span className="coop-song-title">{s.title}</span>
            <span className="coop-song-artist">{s.artist}</span>
          </div>
          <div className="coop-song-stats">
            {s.coverage != null && <span title="Ile taktów zagrał choć raz">{Math.round(s.coverage)}% utworu</span>}
            <span>{fmtMin(Math.round(s.total_seconds / 60))}</span>
            {s.best_bpm_percent != null && <span title="Najwyższe tempo sesji">{Math.round(s.best_bpm_percent)}% tempa</span>}
            <span className="coop-muted">{ago(s.last_practiced)}</span>
          </div>
          <div className="coop-song-action">
            {s.local_song_id ? (
              <Link to={`/player/${s.local_song_id}`} className="coop-btn" title="Masz ten sam plik — na tabie włącz ŚLADY i wybierz kolegę">Otwórz</Link>
            ) : s.file_status === 'done' ? (
              <button className="coop-btn coop-btn--accent" onClick={() => onImport(s)} disabled={importing === s.id}>
                {importing === s.id ? 'Dodaję…' : 'Dodaj do biblioteki'}
              </button>
            ) : s.file_status === 'expired' ? (
              <span className="coop-muted" title={s.file_error}>tab wygasł na relayu</span>
            ) : (
              <span className="coop-muted">tab w drodze…</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

export default function CoopPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(null)
  const navigate = useNavigate()
  const { prependSong } = useLibrary()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'progress'
  const setTab = (t) => setParams(t === 'progress' ? {} : { tab: t }, { replace: true })
  const [preset, setPreset] = useState(null)
  const onStatus = useCallback((st) => setData(d => d && { ...d, status: st }), [])
  const challengeFrom = (take) => {
    setPreset({ song_id: String(take.local_song_id), measure_start: String(take.measure_start),
      measure_end: String(take.measure_end ?? take.measure_start), target_bpm: String(take.bpm) })
    setTab('challenges')
  }

  const load = useCallback(() => {
    getCoopOverview()
      .then(({ data }) => { setData(data); setError('') })
      .catch(() => setError('Nie udało się wczytać danych coop.'))
  }, [])

  useEffect(() => { load() }, [load])

  // W trakcie synchronizacji odświeżaj co 2 s, potem przestań
  const running = data?.status?.running
  useEffect(() => {
    if (!running) return
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [running, load])

  const sync = () => {
    runCoopSync().then(({ data: st }) => setData(d => d && { ...d, status: st })).catch(() => {}).finally(load)
  }

  const onImport = (s) => {
    setImporting(s.id)
    importPeerSong(s.id)
      .then(({ data: r }) => {
        if (!r.existing && prependSong) prependSong({ id: r.song_id, title: s.title, artist: s.artist })
        navigate(`/player/${r.song_id}`)
      })
      .catch(err => setError(err.response?.data?.detail || 'Nie udało się dodać utworu.'))
      .finally(() => setImporting(null))
  }

  if (!data) return <div className="coop-page">{error ? <p className="coop-error">{error}</p> : <div className="spinner" />}</div>

  const st = data.status
  return (
    <div className="coop-page">
      <header className="coop-header">
        <div>
          <h1>Coop</h1>
          <p className="coop-sub">
            {st.configured
              ? <>Jako <strong>{st.me || '?'}</strong> · ostatni sync {ago(st.last_ok_at)}{st.pending ? ` · ${st.pending} w kolejce` : ''}</>
              : <>Relay nieskonfigurowany — dopisz <code>COOP_RELAY_URL</code> i <code>COOP_TOKEN</code> do <code>backend/.env</code> (instrukcja w <code>relay/README.md</code>).</>}
          </p>
        </div>
        {st.configured && (
          <button className="coop-btn" onClick={sync} disabled={st.running}>
            {st.running ? 'Synchronizuję…' : 'Synchronizuj'}
          </button>
        )}
      </header>

      {st.last_error && <p className="coop-error">{st.last_error}</p>}
      {st.notes?.map(n => <p key={n} className="coop-note">{n}</p>)}
      {error && <p className="coop-error">{error}</p>}

      <nav className="coop-tabs">
        {[['progress', 'Postępy'], ['takes', 'Nagrania'], ['challenges', 'Wyzwania']].map(([k, label]) => (
          <button key={k} className={`coop-tab ${tab === k ? 'coop-tab--on' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>

      {tab === 'takes' && <CoopTakes onChallenge={challengeFrom} onStatus={onStatus} />}
      {tab === 'challenges' && <CoopChallenges preset={preset} />}

      {tab === 'progress' && st.configured && data.peers.length === 0 && (
        <p className="coop-empty">Od kolegi jeszcze nic nie przyszło. Jego apka wyśle postępy przy swoim pierwszym syncu.</p>
      )}

      {tab === 'progress' && data.peers.map(peer => {
        const me = data.me
        const today = data.days.length - 1
        return (
          <section key={peer.name} className="coop-peer">
            <div className="coop-tiles">
              {[
                ['dziś', me.minutes[today], peer.minutes[today]],
                ['7 dni', sum(me.minutes.slice(-7)), sum(peer.minutes.slice(-7))],
                ['14 dni', sum(me.minutes), sum(peer.minutes)],
              ].map(([label, a, b]) => (
                <div key={label} className="coop-tile">
                  <span className="coop-tile-label">{label}</span>
                  <span className="coop-tile-row"><i className="coop-dot coop-dot--me" />{me.name} <b>{fmtMin(a)}</b></span>
                  <span className="coop-tile-row"><i className="coop-dot coop-dot--peer" />{peer.name} <b>{fmtMin(b)}</b></span>
                </div>
              ))}
            </div>
            <MinutesChart days={data.days} me={me} peer={peer} />
            <h2>Utwory: {peer.name}</h2>
            <PeerSongs peer={peer} onImport={onImport} importing={importing} />
          </section>
        )
      })}
    </div>
  )
}
