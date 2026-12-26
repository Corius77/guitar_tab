import { IconClose } from './icons'

// Pasek trybu edycji tabu — stan zaznaczenia, akcje, zapis. Logika w hooks/useTabEditor.js.
// onMouseDown preventDefault: przyciski nie zabierają fokusu, więc klawiatura dalej edytuje.
export default function TabEditPanel({ editor, onClose }) {
  const { info, actions, dirty, saving, message, undoCount, redoCount, barsChanged } = editor
  const B = ({ onClick, title, children, disabled, danger }) => (
    <button
      className={`at-edit-btn${danger ? ' at-edit-btn--danger' : ''}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={title}
      disabled={disabled}
    >{children}</button>
  )

  return (
    <div className="at-edit-panel" role="toolbar" aria-label="Edycja tabu">
      <div className="at-edit-header">
        <span className="at-edit-title">Edycja tabu{dirty ? ' •' : ''}</span>
        {info && (
          <span className="at-edit-info">
            takt {info.bar} · beat {info.beat}/{info.beats} · struna {info.string} ·{' '}
            {info.rest ? 'pauza' : info.fret != null ? `próg ${info.fret}` : '—'} · {info.duration}{info.dotted ? '.' : ''}
          </span>
        )}
        <button className="at-edit-close" onMouseDown={(e) => e.preventDefault()} onClick={onClose}
          title="Zakończ edycję (E / Esc)"><IconClose /></button>
      </div>

      <div className="at-edit-row">
        <B onClick={actions.shorter} title="Krótsza wartość (−)">♪ −</B>
        <B onClick={actions.longer} title="Dłuższa wartość (+)">♩ +</B>
        <B onClick={actions.dot} title="Kropka przy nucie (.)">·</B>
        <B onClick={actions.rest} title="Zamień beat w pauzę (R)">pauza</B>
        <span className="at-edit-sep" />
        <B onClick={actions.insertBeat} title="Wstaw pauzę za zaznaczonym beatem (Insert / I)">+ beat</B>
        <B onClick={actions.deleteBeat} title="Usuń zaznaczony beat (Shift+Del)">− beat</B>
        <B onClick={actions.insertBar} title="Wstaw pusty takt za tym taktem (wszystkie ścieżki)">+ takt</B>
        <B onClick={actions.deleteBar} title="Usuń ten takt (wszystkie ścieżki)" danger>− takt</B>
      </div>

      <div className="at-edit-row">
        <B onClick={actions.undo} disabled={!undoCount} title="Cofnij (Ctrl+Z)">↶ cofnij</B>
        <B onClick={actions.redo} disabled={!redoCount} title="Ponów (Ctrl+Y)">↷ ponów</B>
        <span className="at-edit-sep" />
        <B onClick={actions.discard} disabled={!dirty || saving} title="Odrzuć wszystkie niezapisane zmiany i wyjdź" danger>odrzuć</B>
        <button
          className="at-edit-btn at-edit-btn--save"
          onMouseDown={(e) => e.preventDefault()}
          onClick={actions.save}
          disabled={!dirty || saving}
          title="Zapisz tab na serwerze jako .gp — poprzednia wersja trafia do kopii zapasowej (Ctrl+S)"
        >{saving ? 'zapisuję…' : 'zapisz'}</button>
      </div>

      {barsChanged && (
        <div className="at-edit-warn">
          Zmieniła się liczba taktów — statystyki, notatki i zapisane pętle są przypięte do numerów taktów, więc po zapisie mogą się przesunąć.
        </div>
      )}
      {message && <div className={`at-edit-msg${message.error ? ' at-edit-msg--err' : ''}`}>{message.text}</div>}
      <div className="at-edit-help">
        0–9 próg (dwie cyfry szybko = 10–30) · ←/→ beat · Ctrl+←/→ takt · ↑/↓ struna · Del nuta · Spacja gra
      </div>
    </div>
  )
}
