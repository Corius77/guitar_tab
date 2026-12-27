import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import '../UploadModal.css'
import './Feedback.css'

// Zamiast window.confirm / prompt / alert:
//   confirm({ title, text, ok, danger }) → Promise<bool>
//   form({ title, ok, fields: [{ name, label, value, placeholder, required, type }] }) → Promise<{…} | null>
//   toast(tekst, 'ok' | 'error')
// Okno ma klasę .modal — po niej skróty playera poznają, że mają milczeć.
const FeedbackContext = createContext(null)
export const useFeedback = () => useContext(FeedbackContext)

function Dialog({ spec, onDone }) {
  const [values, setValues] = useState(() => Object.fromEntries((spec.fields || []).map(f => [f.name, f.value || ''])))
  const cancel = spec.fields ? null : false
  const boxRef = useRef(null)

  useEffect(() => {
    const before = document.activeElement
    boxRef.current?.querySelector('input, .ui-dialog-ok')?.focus()
    // capture: Esc zamyka to okno, a nie coś pod spodem
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onDone(cancel)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before?.matches?.('input, textarea')) before.focus()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e) => {
    e.preventDefault()
    onDone(spec.fields ? values : true)
  }

  return (
    <div className="modal-backdrop ui-backdrop" onMouseDown={e => e.target === e.currentTarget && onDone(cancel)}>
      <div className="modal ui-dialog" role="dialog" aria-modal="true" aria-label={spec.title} ref={boxRef}>
        <div className="modal-header"><h2>{spec.title}</h2></div>
        <form className="modal-body" onSubmit={submit}>
          {spec.text && <p className="ui-dialog-text">{spec.text}</p>}
          {spec.fields?.map(f => (
            <label key={f.name}>{f.label}
              <input type={f.type || 'text'} value={values[f.name]} required={f.required} placeholder={f.placeholder}
                onChange={e => setValues(v => ({ ...v, [f.name]: e.target.value }))} />
            </label>
          ))}
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={() => onDone(cancel)}>Anuluj</button>
            <button type="submit" className={`btn ui-dialog-ok ${spec.danger ? 'btn-danger' : 'btn-primary'}`}>{spec.ok || 'OK'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function FeedbackProvider({ children }) {
  const [dialog, setDialog] = useState(null)     // { spec, resolve, id }
  const [toasts, setToasts] = useState([])
  const idRef = useRef(0)

  const open = useCallback((spec) => new Promise(resolve => {
    setDialog({ spec, resolve, id: ++idRef.current })
  }), [])
  const toast = useCallback((text, kind = 'ok') => {
    const id = ++idRef.current
    setToasts(t => [...t, { id, text, kind }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), kind === 'error' ? 6000 : 2800)
  }, [])
  const api = useMemo(() => ({ confirm: open, form: open, toast }), [open, toast])

  return (
    <FeedbackContext.Provider value={api}>
      {children}
      {dialog && (
        <Dialog key={dialog.id} spec={dialog.spec} onDone={(v) => { setDialog(null); dialog.resolve(v) }} />
      )}
      <div className="ui-toasts" role="status">
        {toasts.map(t => <div key={t.id} className={`ui-toast ui-toast--${t.kind}`}>{t.text}</div>)}
      </div>
    </FeedbackContext.Provider>
  )
}
