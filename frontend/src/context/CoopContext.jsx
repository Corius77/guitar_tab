import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from './AuthContext'
import { getCoopStatus, markCoopNewsSeen, runCoopSync } from '../api/coop'

// Wspólny stan coop dla całej apki: status, licznik nowości, synchronizacja.
// Sync z relayem leci przy starcie i co 5 min (backend robi to w wątku); póki trwa,
// pytamy o status co 2 s. `version` rośnie po każdym skończonym syncu — kto pokazuje
// dane od kolegi, dorzuca go do zależności i sam się odświeża.
// Bez relaya w .env: jedno zapytanie o status i koniec.
const EVERY_MS = 5 * 60 * 1000
const CoopContext = createContext(null)
export const useCoop = () => useContext(CoopContext)

export function CoopProvider({ children }) {
  const { user } = useAuth()
  const [status, setStatus] = useState(null)
  const [version, setVersion] = useState(0)
  const configured = !!status?.configured
  const running = !!status?.running

  const sync = useCallback(() => runCoopSync().then(({ data }) => setStatus(data)).catch(() => {}), [])
  const refresh = useCallback(() => getCoopStatus().then(({ data }) => setStatus(data)).catch(() => {}), [])
  // ids = lista albo null (wszystkie)
  const markSeen = useCallback((ids) => markCoopNewsSeen(ids).then(({ data }) => setStatus(data)).catch(() => {}), [])

  useEffect(() => { setStatus(null); if (user) refresh() }, [user, refresh])

  useEffect(() => {
    if (!configured) return
    sync()
    const t = setInterval(() => { if (document.visibilityState === 'visible') sync() }, EVERY_MS)
    return () => clearInterval(t)
  }, [configured, sync])

  const wasRunning = useRef(false)
  useEffect(() => {
    if (!running) {
      if (wasRunning.current) setVersion(v => v + 1)
      wasRunning.current = false
      return
    }
    wasRunning.current = true
    const t = setInterval(refresh, 2000)
    return () => clearInterval(t)
  }, [running, refresh])

  const value = useMemo(() => ({
    status, configured, running, unseen: configured ? status?.unseen || 0 : 0, version, sync, refresh, markSeen,
  }), [status, configured, running, version, sync, refresh, markSeen])
  return <CoopContext.Provider value={value}>{children}</CoopContext.Provider>
}
