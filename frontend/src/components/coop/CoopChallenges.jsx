import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { createChallenge, getChallenges, setChallengeClosed } from '../../api/coop'

const EMPTY = { song_id: '', measure_start: '', measure_end: '', target_bpm: '', due: '', note: '' }

function NewChallenge({ songs, preset, onCreated }) {
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (preset) setForm({ ...EMPTY, ...preset })
  }, [preset])

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setErr('')
    try {
      await createChallenge({ ...form, measure_end: form.measure_end || form.measure_start })
      setForm(EMPTY)
      onCreated()
    } catch (e2) {
      setErr(e2.response?.data?.detail || 'Nie udało się dodać wyzwania.')
    } finally { setBusy(false) }
  }

  if (!songs.length) return <p className="coop-empty">Najpierw dodaj utwór z plikiem tabu.</p>
  return (
    <form className="coop-chal-form" onSubmit={submit}>
      <select value={form.song_id} onChange={set('song_id')} required>
        <option value="">Utwór…</option>
        {songs.map(s => <option key={s.id} value={s.id}>{s.title} — {s.artist}</option>)}
      </select>
      <label>takty
        <input type="number" min="1" value={form.measure_start} onChange={set('measure_start')} required placeholder="od" />
        –
        <input type="number" min="1" value={form.measure_end} onChange={set('measure_end')} placeholder="do" />
      </label>
      <label>BPM <input type="number" min="20" max="400" value={form.target_bpm} onChange={set('target_bpm')} required /></label>
      <label>do <input type="date" value={form.due} onChange={set('due')} /></label>
      <input className="coop-chal-note" value={form.note} onChange={set('note')} maxLength={300} placeholder="notatka (opcjonalnie)" />
      <button type="submit" className="coop-btn coop-btn--accent" disabled={busy}>Rzuć wyzwanie</button>
      {err && <span className="coop-error-inline">{err}</span>}
    </form>
  )
}

function ChallengeCard({ ch, onChanged }) {
  const frag = `t. ${ch.measure_start}${ch.measure_end !== ch.measure_start ? `–${ch.measure_end}` : ''}`
  return (
    <li className={`coop-chal ${ch.closed ? 'coop-chal--closed' : ''}`}>
      <div className="coop-chal-main">
        <span className="coop-chal-title">
          {ch.song_title} <span className="coop-take-chip">{frag}</span> <span className="coop-take-chip">{ch.target_bpm} BPM</span>
        </span>
        <span className="coop-muted">
          od {ch.author}{ch.due ? ` · do ${new Date(ch.due).toLocaleDateString('pl-PL')}` : ''}
          {ch.overdue && <b className="coop-chal-overdue"> · po terminie</b>}
          {ch.closed && ' · zamknięte'}
        </span>
        {ch.note && <span className="coop-chal-note-text">{ch.note}</span>}
      </div>
      <div className="coop-chal-results">
        {ch.results.map(r => (
          <span key={r.player} className={`coop-chal-res ${r.done ? 'coop-chal-res--done' : ''}`}
            title={r.done ? `Zaliczone ${new Date(r.done_at).toLocaleString('pl-PL')} take'iem w ${r.bpm} BPM` : 'Jeszcze nie'}>
            <i className={`coop-dot ${r.mine ? 'coop-dot--me' : 'coop-dot--peer'}`} />
            {r.player} {r.done ? `✓ ${r.bpm}` : '—'}
          </span>
        ))}
      </div>
      <div className="coop-chal-actions">
        {ch.local_song_id && <Link className="coop-btn" to={`/player/${ch.local_song_id}`}>Graj</Link>}
        {ch.mine && (
          <button className="coop-btn" onClick={async () => { await setChallengeClosed(ch.uid, !ch.closed); onChanged() }}>
            {ch.closed ? 'Otwórz' : 'Zamknij'}
          </button>
        )}
      </div>
    </li>
  )
}

export default function CoopChallenges({ preset }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    getChallenges()
      .then(({ data }) => { setData(data); setError('') })
      .catch(() => setError('Nie udało się wczytać wyzwań.'))
  }, [])
  useEffect(() => { load() }, [load])

  if (error) return <p className="coop-error">{error}</p>
  if (!data) return <div className="spinner" />
  return (
    <div>
      <p className="coop-sub coop-chal-help">
        Fragment do zagrania w danym tempie. Zaliczenie liczy się samo: take z AUTO-REC na tym utworze, który obejmuje
        cały fragment i ma co najmniej tyle BPM. Wyzwanie obowiązuje was obu.
      </p>
      <NewChallenge songs={data.songs} preset={preset} onCreated={load} />
      {data.challenges.length === 0
        ? <p className="coop-empty">Brak wyzwań.</p>
        : <ul className="coop-chals">{data.challenges.map(ch => <ChallengeCard key={ch.uid} ch={ch} onChanged={load} />)}</ul>}
    </div>
  )
}
