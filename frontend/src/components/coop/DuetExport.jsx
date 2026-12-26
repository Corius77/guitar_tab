import { useState } from 'react'
import { renderDuet } from '../../api/coop'
import { fileLink } from '../../utils/downloadName'

// Eksport duetu: oba take'i obok siebie, dźwięki zmiksowane, wyrównane po pozycji w tabie.
// payload = { take_id } albo { uid }, plus with_uid (take, pod który grał).
export default function DuetExport({ payload, label = 'Eksport duetu' }) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [err, setErr] = useState('')

  const run = async () => {
    setBusy(true); setErr(''); setResult(null)
    try {
      const { data } = await renderDuet(payload)
      setResult(data)
    } catch (e) {
      setErr(e.response?.data?.detail || 'Nie udało się skleić duetu.')
    } finally { setBusy(false) }
  }

  return (
    <span className="coop-duet-export">
      <button className="coop-btn" onClick={run} disabled={busy}
        title="MP4: oba nagrania obok siebie, dźwięki zmiksowane, wyrównane po pozycji w tabie (ten sam BPM)">
        {busy ? 'Sklejam…' : label}
      </button>
      {result && (() => {
        const link = fileLink(result.url, result.name.replace(/\.mp4$/, ''), '', 'mp4')
        return (
          <>
            <a href={link.href} target="_blank" rel="noreferrer">otwórz</a>
            <a href={link.href} download={link.name}>pobierz</a>
          </>
        )
      })()}
      {err && <span className="coop-error-inline">{err}</span>}
    </span>
  )
}
