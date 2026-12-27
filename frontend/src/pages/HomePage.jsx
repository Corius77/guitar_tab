import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getSongs } from '../api/songs'
import { getJournal, getSongStats } from '../api/practice'
import { getChallenges, getCoopOverview } from '../api/coop'
import { useLibrary } from '../context/LibraryContext'
import { useAuth } from '../context/AuthContext'
import { useCoop } from '../context/CoopContext'
import CoopNews from '../components/coop/CoopNews'
import { songProgress } from '../utils/practiceHeat'
import { barsLabel, playerLink } from '../utils/playerLink'
import { fmtMin } from '../utils/coopNews'
import Logo from '../components/Logo'
import { IconPlay, IconPlus } from '../components/icons'
import './CoopPage.css'
import './HomePage.css'

// „Dziś”: na czym skończyłem, ile dziś zagrałem, co nowego u kolegi.
// Każdy kafelek ładuje się sam — błąd jednego nie rusza pozostałych.

function Continue({ song, loggedIn }) {
  const [stats, setStats] = useState(null)
  useEffect(() => {
    setStats(null)
    if (!loggedIn) return
    let live = true
    getSongStats(song.id).then(({ data }) => live && setStats(data)).catch(() => {})
    return () => { live = false }
  }, [song.id, loggedIn])
  const p = songProgress(stats, null, stats?.total_bars)
  const next = p?.played ? p.nextNewBar : null

  return (
    <section className="td-card td-continue">
      <span className="td-label">Kontynuuj</span>
      <h2>{song.title}</h2>
      <span className="td-artist">{song.artist}</span>
      {p?.played > 0 && (
        <div className="td-progress" title={`Zagrane ${p.played} z ${stats.total_bars} taktów`}>
          <span className="td-progress-bar"><i style={{ width: `${p.coverage}%` }} /></span>
          <span>{Math.round(p.coverage)}% utworu</span>
        </div>
      )}
      <div className="td-actions">
        <Link className="btn btn-primary" to={playerLink(song.id)}><IconPlay /> Graj</Link>
        {next > 1 && (
          <Link className="btn btn-ghost" to={playerLink(song.id, { bar: next })}
            title="Pierwszy takt, którego jeszcze dobrze nie znasz">Nowy materiał: od t. {next}</Link>
        )}
      </div>
    </section>
  )
}

function Today({ coopOn, version }) {
  const [journal, setJournal] = useState(null)
  const [coop, setCoop] = useState(null)
  useEffect(() => { getJournal().then(({ data }) => setJournal(data)).catch(() => {}) }, [])
  useEffect(() => {
    if (coopOn) getCoopOverview().then(({ data }) => setCoop(data)).catch(() => {})
  }, [coopOn, version])
  if (!journal) return null
  const minutes = journal.days.find(d => d.date === journal.today)?.minutes || 0
  const streak = journal.streak_days

  return (
    <section className="td-card">
      <span className="td-label">Dziś</span>
      <span className="td-big">{fmtMin(minutes)}</span>
      {streak > 0 && <span className="td-line">{streak} {streak === 1 ? 'dzień' : 'dni'} z rzędu{minutes ? '' : ' — zagraj dziś, żeby nie przerwać'}</span>}
      {coop?.peers.map(p => (
        <span key={p.name} className="td-line"><i className="coop-dot coop-dot--peer" /> {p.name}: {fmtMin(p.minutes[p.minutes.length - 1])}</span>
      ))}
      <Link className="td-more" to="/journal">Dziennik</Link>
    </section>
  )
}

function FromPeer({ version }) {
  const [challenges, setChallenges] = useState([])
  useEffect(() => {
    getChallenges()
      .then(({ data }) => setChallenges(data.challenges.filter(c => !c.closed && !c.results.find(r => r.mine)?.done)))
      .catch(() => {})
  }, [version])

  return (
    <section className="td-wide">
      <div className="td-head"><h3>Od kolegi</h3><Link className="td-more" to="/coop">Wszystko</Link></div>
      <CoopNews onlyUnseen limit={3} empty={<p className="coop-empty">Nic nowego.</p>} />
      {challenges.length > 0 && (
        <>
          <h3>Wyzwania do zrobienia</h3>
          <ul className="coop-news">
            {challenges.slice(0, 4).map(c => (
              <li key={c.uid} className="coop-news-item">
                <span className="coop-news-main">
                  <span className="coop-news-lead"><b>{c.song_title}</b> · {barsLabel(c.measure_start, c.measure_end)}</span>
                  <span className="coop-news-body">{c.my_best_bpm ? `${c.my_best_bpm} / ` : 'cel '}{c.target_bpm} BPM{c.overdue ? ' · po terminie' : ''}</span>
                </span>
                {c.local_song_id
                  ? <Link className="coop-btn" to={playerLink(c.local_song_id, {
                      from: c.measure_start, to: c.measure_end, bpm: c.target_bpm, ch: c.uid })}>Ćwicz</Link>
                  : <span className="coop-muted">nie masz tego utworu</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export default function HomePage() {
  const { songs: library, setShowUpload } = useLibrary()
  const { user } = useAuth()
  const { configured, version } = useCoop()
  // Osobno od panelu bocznego: tam lista zależy od wyszukiwania i sortowania
  const [songs, setSongs] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    getSongs({ ordering: '-recent_at' })
      .then(({ data }) => { setSongs(data.results); setFailed(false) })
      .catch(() => setFailed(true))
  }, [library.length])

  if (failed) return <div className="home-today"><p className="coop-error">Nie udało się wczytać utworów. Sprawdź, czy backend działa.</p></div>
  if (!songs) return <div className="welcome"><div className="spinner" /></div>

  if (!songs.length) {
    return (
      <div className="welcome">
        <div className="welcome-inner">
          <span className="welcome-icon"><Logo height={130} worn /></span>
          <h1>Witaj{user ? `, ${user.username}` : ''}</h1>
          <p className="welcome-sub">Dodaj plik Guitar Pro, a od razu zagrasz go z tabem.</p>
          {user
            ? <button className="btn btn-primary" onClick={() => setShowUpload(true)}><IconPlus /> Dodaj pierwszą tabulaturę</button>
            : <Link className="btn btn-primary" to="/login">Zaloguj się</Link>}
          {configured && <Link className="td-more" to="/coop?tab=progress">Albo weź utwór od kolegi</Link>}
        </div>
      </div>
    )
  }

  return (
    <div className="home-today">
      <h1>Dziś</h1>
      <div className="td-grid">
        <Continue song={songs[0]} loggedIn={!!user} />
        {user && <Today coopOn={configured} version={version} />}
      </div>
      {user && configured && <FromPeer version={version} />}
      {songs.length > 1 && (
        <section className="td-wide">
          <h3>Ostatnio grane</h3>
          <div className="td-recent">
            {songs.slice(1, 7).map(s => (
              <Link key={s.id} to={playerLink(s.id)} className="welcome-recent-item">
                <span className="wr-title">{s.title}</span>
                <span className="wr-artist">{s.artist}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
