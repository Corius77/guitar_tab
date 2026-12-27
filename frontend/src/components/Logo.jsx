// Znak apki: kostka do gitary, a na niej linie tabu z jedną nutą. Ta sama grafika co public/logo.svg (favicon).
export default function Logo({ size = 26 }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 30.5C12.2 30.5 2.5 14.8 2.5 8.6 2.5 4 8.8 1.8 16 1.8S29.5 4 29.5 8.6C29.5 14.8 19.8 30.5 16 30.5Z" fill="#b86a3e" />
      <path d="M7 9h18M8.8 14.5h14.4M11.8 20h8.4" stroke="#17130d" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="18.6" cy="14.5" r="3.4" fill="#e7ddc9" stroke="#b86a3e" strokeWidth="1.4" />
    </svg>
  )
}
