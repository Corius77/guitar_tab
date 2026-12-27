import { useEffect, useRef, useState } from 'react'

/** „⋯” przy tytule utworu: rzadkie akcje. items: [{ label, Icon, onClick, danger, disabled }] (null odpada). */
export default function SongMenu({ items }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false) }
    // capture + stop: Esc zamyka tylko menu, nie rusza paneli playera
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div className="song-menu" ref={rootRef}>
      <button className={`song-btn song-btn--icon ${open ? 'on' : ''}`} onClick={() => setOpen(o => !o)}
        aria-expanded={open} aria-label="Więcej opcji utworu" title="Więcej opcji utworu">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" />
        </svg>
      </button>
      {open && (
        <div className="song-menu-panel">
          {items.filter(Boolean).map(({ label, Icon, onClick, danger, disabled }) => (
            <button key={label} className={danger ? 'danger' : ''} disabled={disabled}
              onClick={() => { setOpen(false); onClick() }}><Icon /> {label}</button>
          ))}
        </div>
      )}
    </div>
  )
}
