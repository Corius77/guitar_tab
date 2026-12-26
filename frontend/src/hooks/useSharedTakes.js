import { useEffect, useState } from 'react'
import { getSharedTakes, shareTake, unshareTake } from '../api/coop'

// Które moje take'i są udostępnione koledze (coop). Wspólny stan dla wszystkich kart
// w dzienniku: jedno zapytanie, zmiany rozgłaszane do subskrybentów.
let state = { configured: false, shared: {} }
let loaded = null
const subs = new Set()
const emit = () => subs.forEach(fn => fn(state))

function load() {
  if (!loaded) {
    loaded = getSharedTakes()
      .then(({ data }) => { state = { configured: !!data.configured, shared: data.shared || {} }; emit() })
      .catch(() => { loaded = null })
  }
  return loaded
}

export function useSharedTakes() {
  const [s, setS] = useState(state)
  useEffect(() => {
    subs.add(setS)
    load()
    return () => { subs.delete(setS) }
  }, [])
  return s
}

export async function toggleShare(takeId, share) {
  if (share) {
    const { data } = await shareTake(takeId)
    state = { ...state, shared: { ...state.shared, [takeId]: data.uid } }
  } else {
    await unshareTake(takeId)
    const shared = { ...state.shared }
    delete shared[takeId]
    state = { ...state, shared }
  }
  emit()
}
