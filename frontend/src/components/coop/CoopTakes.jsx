import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { addComment, deleteComment, getCoopFeed } from '../../api/coop'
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

function TakeItem({ take, partner, onChanged, onChallenge }) {
  const [playing, setPlaying] = useState(false)
  const [video, setVideo] = useState(null)
  const canSync = take.song_file_url && take.tab_timeline?.length && take.media_started_at != null
  const frag = take.measure_start != null
    ? `t. ${take.measure_start}${take.measure_end !== take.measure_start ? `–${take.measure_end}` : ''}` : ''

  return (
    <article className="coop-take">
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
        <p className="coop-muted">Tab pod wideo pojawi się, gdy dodasz ten utwór do biblioteki (zakładka Postępy).</p>
      )}

      <div className="coop-take-actions">
        {take.local_song_id && <Link to={`/player/${take.local_song_id}`} className="coop-btn">Otwórz utwór</Link>}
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

export default function CoopTakes({ onChallenge, onStatus }) {
  const [takes, setTakes] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    getCoopFeed()
      .then(({ data }) => { setTakes(data.takes); onStatus?.(data.status); setError('') })
      .catch(() => setError('Nie udało się wczytać nagrań.'))
  }, [onStatus])

  useEffect(() => { load() }, [load])
  // Komentarze kolegi dochodzą z syncem (co 5 min) — odświeżaj listę co 30 s
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load() }, 30000)
    return () => clearInterval(t)
  }, [load])

  if (error) return <p className="coop-error">{error}</p>
  if (!takes) return <div className="spinner" />
  if (!takes.length) {
    return <p className="coop-empty">Nic jeszcze nie udostępniono. W dzienniku przy każdym take&apos;u jest „Udostępnij koledze”.</p>
  }
  return (
    <div className="coop-takes">
      {takes.map(t => (
        <TakeItem key={t.uid} take={t} partner={t.duet_with ? takes.find(x => x.uid === t.duet_with) : null}
          onChanged={load} onChallenge={onChallenge} />
      ))}
    </div>
  )
}
