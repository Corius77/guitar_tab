import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { getCoopOverview, importPeerSong } from '../api/coop'
import { useCoop } from '../context/CoopContext'
import { useFeedback } from '../components/ui/Feedback'
import { ago, fmtMin } from '../utils/coopNews'
import CoopNews from '../components/coop/CoopNews'
import { useLibrary } from '../context/LibraryContext'
import CoopTakes from '../components/coop/CoopTakes'
import CoopChallenges from '../components/coop/CoopChallenges'
import './CoopPage.css'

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

function NoPeerYet() {
  return (
    <div className="coop-empty">
      Od kolegi jeszcze nic nie przyszło. U niego trzeba:
      <ol className="coop-steps">
        <li>zainstalować apkę (<code>setup.bat</code>) i uruchomić ją przez <code>start.bat</code>,</li>
        <li>wpisać w <code>backend/.env</code> ten sam <code>COOP_RELAY_URL</code> co u Ciebie i jego własny <code>COOP_TOKEN</code>,</li>
        <li>wejść na tę stronę i kliknąć „Synchronizuj”.</li>
      </ol>
    </div>
  )
}

export default function CoopPage() {
  const { status: st, version, sync } = useCoop()
  const { toast } = useFeedback()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(null)
  const navigate = useNavigate()
  const { prependSong } = useLibrary()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'news'
  const setTab = (t) => setParams(t === 'news' ? {} : { tab: t }, { replace: true })
  const challengeFrom = (take) => setParams({
    tab: 'challenges', song: take.local_song_id, from: take.measure_start,
    to: take.measure_end ?? take.measure_start, bpm: take.bpm,
  })

  const load = useCallback(() => {
    getCoopOverview()
      .then(({ data }) => { setData(data); setError('') })
      .catch(() => setError('Nie udało się wczytać danych coop.'))
  }, [])
  useEffect(() => { load() }, [load, version])

  // s = { id: peer-song, title, artist } — z listy utworów kolegi albo z karty nagrania
  const onImport = (s) => {
    setImporting(s.id)
    return importPeerSong(s.id)
      .then(({ data: r }) => {
        if (!r.existing && prependSong) prependSong({ id: r.song_id, title: s.title, artist: s.artist })
        toast(`„${s.title}” jest w Twojej bibliotece`)
        return r.song_id
      })
      .catch(err => { toast(err.response?.data?.detail || 'Nie udało się dodać utworu.', 'error'); return null })
      .finally(() => setImporting(null))
  }

  if (!data || !st) return <div className="coop-page">{error ? <p className="coop-error">{error}</p> : <div className="spinner" />}</div>

  return (
    <div className="coop-page">
      <header className="coop-header">
        <div>
          <h1>Coop</h1>
          <p className="coop-sub">
            {st.configured
              ? <>Jako <strong>{st.me || '?'}</strong> · ostatni sync {ago(st.last_ok_at)}{st.pending ? ` · do wysłania: ${st.pending}` : ''}</>
              : <>Relay nieskonfigurowany — dopisz <code>COOP_RELAY_URL</code> i <code>COOP_TOKEN</code> do <code>backend/.env</code> (instrukcja w <code>relay/README.md</code>).</>}
          </p>
        </div>
        {st.configured && (
          <button className="coop-btn" onClick={sync} disabled={st.running}
            title="Dzieje się też samo: przy starcie apki i co 5 minut">
            {st.running ? 'Synchronizuję…' : 'Synchronizuj'}
          </button>
        )}
      </header>

      {st.last_error && <p className="coop-error">{st.last_error}</p>}
      {st.notes?.map(n => <p key={n} className="coop-note">{n}</p>)}
      {error && <p className="coop-error">{error}</p>}

      <nav className="coop-tabs">
        {[['news', 'Nowości'], ['takes', 'Nagrania'], ['challenges', 'Wyzwania'], ['progress', 'Postępy']].map(([k, label]) => (
          <button key={k} className={`coop-tab ${tab === k ? 'coop-tab--on' : ''}`} onClick={() => setTab(k)}>
            {label}{k === 'news' && st.unseen > 0 && ` (${st.unseen})`}
          </button>
        ))}
      </nav>

      {tab === 'news' && <CoopNews empty={data.peers.length === 0 && st.configured
        ? <NoPeerYet /> : <p className="coop-empty">Nic nowego. Pojawią się tu nagrania, komentarze i wyzwania od kolegi.</p>} />}
      {tab === 'takes' && <CoopTakes onChallenge={challengeFrom} onImport={onImport} importing={importing}
        focusUid={params.get('take')} focusT={params.get('t')} />}
      {tab === 'challenges' && <CoopChallenges params={params} />}

      {tab === 'progress' && st.configured && data.peers.length === 0 && <NoPeerYet />}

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
            <PeerSongs peer={peer} importing={importing}
              onImport={song => onImport(song).then(id => id && navigate(`/player/${id}`))} />
          </section>
        )
      })}
    </div>
  )
}
