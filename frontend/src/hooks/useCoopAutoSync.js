import { useEffect } from 'react'
import { useAuth } from '../context/AuthContext'
import { getCoopStatus, runCoopSync } from '../api/coop'

const EVERY_MS = 5 * 60 * 1000

// Coop: sync z relayem przy starcie apki i co 5 min (w tle, backend robi to w wątku).
// Bez relaya w .env nic nie robi — jedno zapytanie o status i koniec.
export function useCoopAutoSync() {
  const { user } = useAuth()
  useEffect(() => {
    if (!user) return
    let timer = null
    let alive = true
    getCoopStatus()
      .then(({ data }) => {
        if (!alive || !data.configured) return
        runCoopSync().catch(() => {})
        timer = setInterval(() => {
          if (document.visibilityState === 'visible') runCoopSync().catch(() => {})
        }, EVERY_MS)
      })
      .catch(() => {})
    return () => { alive = false; if (timer) clearInterval(timer) }
  }, [user])
}
