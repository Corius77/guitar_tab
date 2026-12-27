import { useEffect, useRef } from 'react'
import './PlayerMoreMenu.css'

// „Więcej” w dolnym pasku playera: rzadsze rzeczy, każda z nazwą i klawiszem.
// groups: [{ title, items: [{ label, keys, on, disabled, badge, swatch, onClick, title }] }]; puste pozycje (null) odpadają.
// children = regulacje (suwaki, wybór take'a) — klik w nie nie zamyka menu.
export default function PlayerMoreMenu({ open, onOpenChange, dot, groups, children }) {
  const rootRef = useRef(null)
  const onChangeRef = useRef(onOpenChange)
  onChangeRef.current = onOpenChange

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) onChangeRef.current(false) }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])

  return (
    <div className="at-more at-bb-group" ref={rootRef}>
      <button
        className={`at-track-solo at-more-btn ${open ? 'at-track-solo--on' : ''}`}
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        title="Więcej: ścieżka, ślady, edycja, notatki, zapisane pętle, głośności, wideo, statystyki (W)"
      >WIĘCEJ{dot && <span className="at-more-dot" />}</button>

      {open && (
        <div className="at-more-panel">
          {children && <div className="at-more-controls">{children}</div>}
          <div className="at-more-groups">
            {groups.map(g => ({ ...g, items: g.items.filter(Boolean) })).filter(g => g.items.length).map(g => (
              <div key={g.title} className="at-more-group">
                <div className="at-more-title">{g.title}</div>
                {g.items.map(it => (
                  <button
                    key={it.label}
                    className={`at-more-item ${it.on ? 'at-more-item--on' : ''}`}
                    disabled={it.disabled}
                    title={it.title}
                    onClick={() => { onOpenChange(false); it.onClick() }}
                  >
                    <span className="at-more-label">{it.label}</span>
                    {it.swatch && <span className="at-more-swatch" style={{ background: it.swatch }} />}
                    {!!it.badge && <span className="at-more-badge">{it.badge}</span>}
                    {it.keys && <kbd>{it.keys}</kbd>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
