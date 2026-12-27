import { barsLabel } from './playerLink'

// Tekst i miejsce docelowe jednej nowości z coop/news/ (lista na /coop i ekran „Dziś”).
export function newsText(n) {
  const d = n.data || {}
  const song = d.song_title || 'nagranie bez utworu'
  const where = [song, barsLabel(d.measure_start, d.measure_end)].filter(Boolean).join(', ')
  const bpm = d.bpm ? ` · ${d.bpm} BPM` : ''
  switch (n.kind) {
    case 'take': return { lead: d.duet ? 'nagranie w duecie' : 'nowe nagranie', body: where + bpm }
    case 'comment': return { lead: d.mine ? 'komentarz do Twojego nagrania' : 'komentarz', body: `„${d.text}” — ${song}` }
    case 'challenge': return { lead: 'nowe wyzwanie', body: where + bpm }
    case 'result': return { lead: 'zaliczone wyzwanie', body: `${where} · ${d.bpm} BPM (cel ${d.target_bpm})` }
    default: return { lead: n.kind, body: where }
  }
}

export function newsLink(n) {
  if (n.kind === 'take') return `/coop?tab=takes&take=${n.ref}`
  if (n.kind === 'comment') return `/coop?tab=takes&take=${n.data.take_uid}${n.data.t != null ? `&t=${n.data.t}` : ''}`
  return `/coop?tab=challenges&ch=${n.ref}`
}

export function ago(iso) {
  if (!iso) return 'nigdy'
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 90) return 'przed chwilą'
  if (s < 3600) return `${Math.round(s / 60)} min temu`
  if (s < 86400) return `${Math.round(s / 3600)} h temu`
  return new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
}

export function fmtMin(m) {
  if (!m) return '0 min'
  const h = Math.floor(m / 60)
  return h ? `${h} h ${m % 60} min` : `${m} min`
}
