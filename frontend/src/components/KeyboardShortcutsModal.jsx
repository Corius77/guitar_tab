import { useEffect } from 'react'
import { IconPlay, IconMusicNote, IconVolume, IconDrum, IconVideo, IconLoop, IconClose, IconEdit } from './icons'
import './KeyboardShortcutsModal.css'

const SHORTCUTS = [
  {
    id: 'playback',
    group: 'Odtwarzanie',
    icon: <IconPlay />,
    items: [
      { keys: ['Space'], label: 'Graj / pauza' },
      { keys: ['S'], label: 'Stop' },
      { keys: ['←'], label: 'Takt wstecz' },
      { keys: ['→'], label: 'Takt naprzód' },
      { keys: ['Shift', '←→'], label: 'Skok o 4 takty' },
      { keys: ['Home'], label: 'Początek pętli / utworu' },
      { keys: ['G'], label: 'Nowy wygląd tabu (własny silnik, test) / alphaTab' },
      { keys: ['W'], label: 'Menu „Więcej” w dolnym pasku' },
    ],
  },
  {
    id: 'tempo',
    group: 'Tempo',
    icon: <IconMusicNote />,
    items: [
      { keys: ['='], label: 'BPM +5' },
      { keys: ['+'], label: 'BPM +1' },
      { keys: ['-'], label: 'BPM −5' },
      { keys: ['_'], label: 'BPM −1' },
      { keys: ['R'], label: 'Reset tempa' },
    ],
  },
  {
    id: 'volume',
    group: 'Głośność',
    icon: <IconVolume />,
    items: [
      { keys: ['↑'], label: 'Głośność +5%' },
      { keys: ['↓'], label: 'Głośność −5%' },
      { keys: ['T'], label: 'Solo — tylko wybrana ścieżka' },
      { keys: ['B'], label: 'Podkład — wycisz wybraną ścieżkę' },
      { keys: ['H'], label: 'Ślady ćwiczeń — kolor taktów' },
    ],
  },
  {
    id: 'metronome',
    group: 'Metronom',
    icon: <IconDrum />,
    items: [
      { keys: ['M'], label: 'Włącz / wyłącz' },
      { keys: ['C'], label: 'Odliczanie 1·2·3·4 przed startem' },
    ],
  },
  {
    id: 'video',
    group: 'Wideo',
    icon: <IconVideo />,
    items: [
      { keys: ['V'], label: 'Pokaż / ukryj wideo' },
      { keys: ['Y'], label: 'Backing track z YouTube zamiast syntezatora' },
      { keys: ['K'], label: 'AUTO-REC — nagrywaj take do dziennika przy każdym Play' },
      { keys: ['P'], label: 'Ukryj / pokaż podgląd kamery (nagrywanie działa dalej)' },
      { keys: ['O'], label: 'Schowaj / pokaż okienko AUTO-REC (nagrywanie działa dalej)' },
    ],
  },
  {
    id: 'loop',
    group: 'Pętla',
    icon: <IconLoop />,
    items: [
      { keys: ['L'], label: 'Włącz / wyłącz pętlę' },
      { keys: ['X'], label: 'Wyczyść pętlę' },
      { keys: ['['], label: 'Takt startowy −1' },
      { keys: [']'], label: 'Takt startowy +1' },
      { keys: ['{'], label: 'Takt końcowy −1' },
      { keys: ['}'], label: 'Takt końcowy +1' },
      { keys: ['klik'], label: 'Skok w to miejsce (pętla zostaje)' },
      { keys: ['drag'], label: 'Zaznacz zakres pętli (przy krawędzi ekranu przewija)' },
      { keys: ['Shift', 'klik'], label: 'Pętla off: zakres od ostatniego kliku · pętla on: dosuń krawędź' },
      { keys: ['2× klik'], label: 'Pętla na jednym takcie' },
    ],
  },
  {
    id: 'notes',
    group: 'Notatki',
    icon: <IconEdit />,
    items: [
      { keys: ['N'], label: 'Notatka do bieżącego taktu' },
      { keys: ['D'], label: 'Duet — pod tabem gra nagranie kolegi (coop)' },
      { keys: ['E'], label: 'Edycja tabu: klik w nutę, 0–9 próg, ←/→ beat, ↑/↓ struna, Del, Ctrl+Z/Y, Ctrl+S' },
      { keys: ['Enter'], label: 'Zapisz (pusta = usuń)' },
      { keys: ['klik'], label: 'Klik w notatkę na tabie — edycja' },
    ],
  },
]

function Key({ label }) {
  return <kbd className="ks-key">{label}</kbd>
}

export default function KeyboardShortcutsModal({ onClose }) {
  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div className="ks-backdrop" onClick={onClose}>
      <div className="ks-panel" onClick={(e) => e.stopPropagation()}>

        <div className="ks-header">
          <span className="ks-title">Skróty klawiszowe</span>
          <button className="ks-close" onClick={onClose} title="Zamknij (Esc)"><IconClose /></button>
        </div>

        <div className="ks-grid">
          {SHORTCUTS.map(({ id, group, icon, items }) => (
            <div key={id} className="ks-section">
              <div className="ks-section-header">
                <span className="ks-section-icon">{icon}</span>
                <span className="ks-section-title">{group}</span>
              </div>
              <ul className="ks-list">
                {items.map(({ keys, label }, i) => (
                  <li key={i} className="ks-item">
                    <span className="ks-label">{label}</span>
                    <span className="ks-keys">
                      {keys.map((k, ki) => <Key key={ki} label={k} />)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="ks-footer">
          <Key label="Esc" /> wychodzi z pola / zamyka okno &nbsp;·&nbsp; <Key label="?" /> otwiera to okno
        </div>

      </div>
    </div>
  )
}
