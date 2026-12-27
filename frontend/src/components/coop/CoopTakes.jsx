import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { addComment, deleteComment, getCoopFeed } from '../../api/coop'
import { useCoop } from '../../context/CoopContext'
import { barsLabel, playerLink } from '../../utils/playerLink'
import TakeTabSync from '../TakeTabSync'
import DuetExport from './DuetExport'

const fmtT = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`

function when(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function Comments({ take, video, onChanged }) {
  const [text, setText] = useState('')
  const [atTime, setAtTime] = useState(true)
  const [busy, setBusy] = useState(false)

  const send = async (e) => {
    e.preventDefault()
    if (!text.trim()) return
    setBusy(true)
    const t = atTime && video && video.currentTime > 0 ? video.currentTime : null
    try {
      await addComment({ take_uid: take.uid, text: text.trim(), t })
      setText('')
      onChanged()
    } finally { setBusy(false) }
  }

  const seek = (t) => {
    if (!video) return
    video.currentTime = t
    video.play().catch(() => {})
  }

  return (
    <div className="coop-comments">
      {take.comments.map(c => (
        <div key={c.uid} className={`coop-comment ${c.mine ? 'coop-comment--mine' : ''}`}>
          <span className="coop-comment-author">{c.author}</span>
          {c.t != null && (
            <button className="coop-comment-t" onClick={() => seek(c.t)} title="Przewiń wideo do tego miejsca">{fmtT(c.t)}</button>
          )}
          <span className="coop-comment-text">{c.text}</span>
          {c.mine && (
            <button className="coop-comment-del" title="Usuń komentarz (u kolegi też zniknie)"
              onClick={async () => { await deleteComment(c.uid); onChanged() }}>×</button>
          )}
        </div>
      ))}
      <form className="coop-comment-form" onSubmit={send}>
        <input value={text} onChange={e => setText(e.target.value)} maxLength={2000}
          placeholder={take.mine ? 'Dopisz coś do swojego nagrania…' : `Napisz do ${take.author}…`} />
        <label title="Przypnij komentarz do bieżącego miejsca w wideo">
          <input type="checkbox" checked={atTime} onChange={e => setAtTime(e.target.checked)} /> w tym miejscu
        </label>
        <button type="submit" className="coop-btn" disabled={busy || !text.trim()}>Wyślij</button>
      </form>
    </div>
  )
}

function TakeItem({ take, partner, onChanged, onChallenge, onImport, importing, focus, focusT }) {
  const [playing, setPlaying] = useState(false)
  const [video, setVideo] = useState(null)
  const rootRef = useRef(null)

  // Wejście z „Nowości”: przewiń do nagrania i mignij; komentarz z czasem ustawia wideo
  useEffect(() => {
    if (!focus) return
    rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (focusT != null) setPlaying(true)
  }, [focus, focusT])
  useEffect(() => {
    if (!focus || focusT == null || !video) return
    const seek = () => { video.currentTime = Number(focusT) || 0 }
    if (video.readyState >= 1) seek()
    else video.addEventListener('loadedmetadata', seek, { once: true })
    return () => video.removeEventListener('loadedmetadata', seek)
  }, [focus, focusT, video])

  const canSync = take.song_file_url && take.tab_timeline?.length && take.media_started_at != null
  const frag = barsLabel(take.measure_start, take.measure_end)

  return (
    <article className={`coop-take ${focus ? 'coop-found' : ''}`} ref={rootRef}>
      <header className="coop-take-head">
        <span className={`coop-dot ${take.mine ? 'coop-dot--me' : 'coop-dot--peer'}`} />
        <strong>{take.author}</strong>
        <span className="coop-take-song">
          {take.song_title || 'bez utworu'}{take.song_artist ? ` — ${take.song_artist}` : ''}
        </span>
        {frag && <span className="coop-take-chip">{frag}</span>}
        {take.bpm && <span className="coop-take-chip">{take.bpm} BPM</span>}
        {take.loop && <span className="coop-take-chip" title="Cały take na pętli">pętla</span>}
        {take.duet_with && (
          <span className="coop-take-chip coop-take-chip--duet" title="Nagrane w duecie — pod tabem grało to drugie nagranie">
            duet{partner ? ` z ${partner.author}` : ''}
          </span>
        )}
        <span className="coop-muted coop-take-when">{when(take.recorded_at)}</span>
      </header>
      {take.title && <p className="coop-take-title">{take.title}</p>}

      <div className="coop-take-media">
        {take.files_state !== 'done' ? (
          <div className="coop-take-pending">
            {take.files_state === 'expired' ? 'Pliki wygasły na relayu — poproś o ponowne wysłanie.' : 'Nagranie w drodze…'}
          </div>
        ) : take.video_url ? (
          playing || !take.thumbnail_url ? (
            <video ref={setVideo} src={take.video_url} controls autoPlay={playing} preload="metadata" />
          ) : (
            <button className="coop-take-thumb" onClick={() => setPlaying(true)} title="Odtwórz">
              <img src={take.thumbnail_url} alt="" />
              <span className="coop-take-play">▶</span>
            </button>
          )
        ) : take.audio_url ? (
          <audio ref={setVideo} src={take.audio_url} controls preload="metadata" />
        ) : null}
      </div>

      {canSync && video && <TakeTabSync take={take} video={video} />}
      {!take.mine && !take.local_song_id && take.song_title && (
        <div className="coop-take-actions">
          {take.peer_song_id
            ? <button className="coop-btn coop-btn--accent" disabled={importing === take.peer_song_id}
                onClick={() => onImport({ id: take.peer_song_id, title: take.song_title, artist: take.song_artist }).then(onChanged)}
                title="Po dodaniu zobaczysz tab pod wideo i zagrasz duet">Dodaj utwór do biblioteki</button>
            : <span className="coop-muted">Nie masz tego utworu, a tab kolegi jeszcze nie doszedł.</span>}
        </div>
      )}

      <div className="coop-take-actions">
        {take.can_duet && (
          <Link className="coop-btn coop-btn--accent"
            to={playerLink(take.local_song_id, { from: take.measure_start, to: take.measure_end, bpm: take.bpm, duet: take.uid })}
            title="Otwiera tab na tym fragmencie i w tym tempie, a pod spodem gra to nagranie">Zagraj duet</Link>
        )}
        {take.local_song_id && (
          <Link className="coop-btn"
            to={playerLink(take.local_song_id, { from: take.measure_start, to: take.measure_end })}>Otwórz tab</Link>
        )}
        {take.duet_with && partner && take.files_state === 'done' && partner.files_state === 'done' && (
          <DuetExport payload={{ uid: take.uid, with_uid: take.duet_with }} />
        )}
        {!take.mine && take.local_song_id && take.measure_start != null && take.bpm && (
          <button className="coop-btn" onClick={() => onChallenge(take)}
            title={`Wyzwanie dla obu: ${frag} w ${take.bpm} BPM`}>Wyzwanie: dogoń {take.bpm} BPM</button>
        )}
      </div>

      <Comments take={take} video={video} onChanged={onChanged} />
    </article>
  )
}

export default function CoopTakes({ onChallenge, onImport, importing, focusUid, focusT }) {
  const { version } = useCoop()
  const [takes, setTakes] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    getCoopFeed()
      .then(({ data }) => { setTakes(data.takes); setError('') })
      .catch(() => setError('Nie udało się wczytać nagrań.'))
  }, [])

  useEffect(() => { load() }, [load, version])

  if (error) return <p className="coop-error">{error}</p>
  if (!takes) return <div className="spinner" />
  if (!takes.length) {
    return (
      <p className="coop-empty">
        Nic jeszcze nie udostępniono. Wybierz nagranie w <Link to="/journal">dzienniku</Link> i kliknij przy nim „Udostępnij koledze”.
      </p>
    )
  }
  return (
    <div className="coop-takes">
      {focusUid && !takes.some(t => t.uid === focusUid) && <p className="coop-note">Tego nagrania już nie ma — kolega je cofnął.</p>}
      {takes.map(t => (
        <TakeItem key={t.uid} take={t} partner={t.duet_with ? takes.find(x => x.uid === t.duet_with) : null}
          onChanged={load} onChallenge={onChallenge} onImport={onImport} importing={importing}
          focus={t.uid === focusUid} focusT={t.uid === focusUid ? focusT : null} />
      ))}
    </div>
  )
}
