// Opisowe nazwy pobieranych plików („Utwór t12-16 2026-12-05 18-42-07 Amp.wav”).
// Atrybut `download` działa tylko same-origin, a backend zwraca absolutne URL-e z :8000 —
// dlatego href sprowadzamy do ścieżki (Vite proxy /media).

const pad = (n) => String(n).padStart(2, '0')

export const sameOrigin = (u) => {
  if (!u) return u
  try { return new URL(u, location.href).pathname } catch { return u }
}

export const safeName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim()

export function stamp(when) {
  const d = new Date(when)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

const extOf = (u, fallback) => {
  const m = /\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(u || '')
  return m ? m[1].toLowerCase() : fallback
}

// Rdzeń nazwy take'a: utwór (albo tytuł take'a), takty, data i godzina
export function takeBaseName(take) {
  const bars = take.measure_start != null
    ? ` t${take.measure_start}${take.measure_end != null && take.measure_end !== take.measure_start ? `-${take.measure_end}` : ''}`
    : ''
  const title = take.song_title
    ? `${take.song_title}${take.title ? ` (${take.title})` : ''}`
    : (take.title || 'nagranie')
  return safeName(`${title}${bars} ${stamp(take.created_at)}`)
}

// { href, name } gotowe do <a href download>; suffix np. „Amp”, „eksport”
export function fileLink(url, base, suffix = '', fallbackExt = 'bin') {
  const tail = suffix ? ` ${safeName(suffix)}` : ''
  return { href: sameOrigin(url), name: `${base}${tail}.${extOf(url, fallbackExt)}` }
}
