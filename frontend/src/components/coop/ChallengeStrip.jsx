import { useCallback, useEffect, useState } from 'react'
import { getChallenges } from '../../api/coop'
import { barsLabel } from '../../utils/playerLink'
import { IconClose } from '../icons'

// Pasek nad tabem po wejściu z „Ćwicz”: cel wyzwania, moje najlepsze i czy REC jest włączony
// (bez nagrania wyzwanie się nie zaliczy). Po take'u sklejanie i zaliczenie trwają chwilę,
// więc przez 2 min po końcu nagrania sprawdzamy co 5 s.
export default function ChallengeStrip({ uid, songId, recOn, recording, onRecOn }) {
  const [ch, setCh] = useState(null)
  const [hidden, setHidden] = useState(false)
  const [watchUntil, setWatchUntil] = useState(0)

  const load = useCallback(() => getChallenges()
    .then(({ data }) => setCh(data.challenges.find(c => c.uid === uid && c.local_song_id === songId) || null))
    .catch(() => {}), [uid, songId])
  useEffect(() => { setHidden(false); setCh(null); load() }, [load])

  const [wasRec, setWasRec] = useState(false)
  useEffect(() => {
    if (recording) setWasRec(true)
    else if (wasRec) { setWasRec(false); setWatchUntil(Date.now() + 120000) }
  }, [recording, wasRec])
  useEffect(() => {
    if (!watchUntil) return
    const t = setInterval(() => {
      if (Date.now() > watchUntil) { clearInterval(t); return }
      load()
    }, 5000)
    return () => clearInterval(t)
  }, [watchUntil, load])

  if (!ch || hidden) return null
  const mine = ch.results.find(r => r.mine)
  return (
    <div className={`at-challenge ${mine?.done ? 'at-challenge--done' : ''}`} role="status">
      <strong>{mine?.done ? `Zaliczone w ${mine.bpm} BPM` : 'Wyzwanie'}</strong>
      <span>{barsLabel(ch.measure_start, ch.measure_end)}, cel {ch.target_bpm} BPM</span>
      {!mine?.done && <span className="at-challenge-muted">
        {ch.my_best_bpm ? `Twoje najlepsze: ${ch.my_best_bpm} BPM` : 'jeszcze bez podejścia'}
      </span>}
      {!mine?.done && !ch.closed && (recOn
        ? <span className="at-challenge-muted">Zagraj cały fragment — zaliczy się z nagrania</span>
        : <button className="at-track-solo" onClick={onRecOn}
            title="Zaliczenie liczy się z nagrania — włącza AUTO-REC (kamera, każde Play = take) (K)">WŁĄCZ REC</button>)}
      {ch.closed && <span className="at-challenge-muted">zamknięte</span>}
      <button className="at-challenge-close" onClick={() => setHidden(true)} title="Ukryj"><IconClose /></button>
    </div>
  )
}
