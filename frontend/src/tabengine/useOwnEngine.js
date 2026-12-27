import { useEffect, useState } from 'react'

// Który silnik rysuje tab: własny czy alphaTab. Jeden wybór dla playera, dziennika i nagrań kolegi.
const KEY = 'guitarTab.tabEngine'
const EVENT = 'guitarTab:tabEngine'
const read = () => { try { return localStorage.getItem(KEY) === 'own' } catch { return false } }

export function toggleOwnEngine() {
  try { localStorage.setItem(KEY, read() ? 'alphatab' : 'own') } catch { /* prywatne okno */ }
  window.dispatchEvent(new Event(EVENT))
}

export function useOwnEngine() {
  const [on, setOn] = useState(read)
  useEffect(() => {
    const f = () => setOn(read())
    window.addEventListener(EVENT, f)
    return () => window.removeEventListener(EVENT, f)
  }, [])
  return on
}
