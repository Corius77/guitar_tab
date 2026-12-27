// Znak apki: Flying V. Ta sama gitara co w public/logo.svg (favicon: na ciemnym kafelku i bez kluczy, bo ma 16 px).
export default function Logo({ size = 26 }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <g transform="translate(15.6 16.4) rotate(45) scale(.86)">
        <path d="M0-6.5L-3.4-4.6-11.2 13.2-5.6 15.6 0 5.4Z" fill="#d17a45" />
        <path d="M0-6.5L3.4-4.6 11.2 13.2 5.6 15.6 0 5.4Z" fill="#a3552e" />
        <path d="M0 .6V-7" stroke="#17130d" strokeWidth="5.3" />
        <path d="M-3.9-18.6H3.9M-3.3-21.2H3.3" stroke="#e7ddc9" strokeWidth="1.3" strokeLinecap="round" />
        <path d="M-1.75.2V-16.4L-2.5-18 0-24.4 2.5-18 1.75-16.4V.2Z" fill="#e7ddc9" />
        <path d="M-2.9 3.1H2.9" stroke="#17130d" strokeWidth="1.5" strokeLinecap="round" />
      </g>
    </svg>
  )
}
