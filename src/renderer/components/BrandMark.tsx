/**
 * Original restrained geometric drafting/gear SVG mark for Blueprint.
 */
export function BrandMark({
  size = 20,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {/* Drafting frame */}
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="3"
        fill="#171c23"
        stroke="#2e3744"
        strokeWidth="1.2"
      />
      {/* Corner registration ticks */}
      <path
        d="M5 7V5H7M17 5H19V7M5 17V19H7M17 19H19V17"
        stroke="#4da3e8"
        strokeOpacity="0.45"
        strokeWidth="1"
        strokeLinecap="square"
      />
      {/* Orthogonal drafting axes */}
      <line x1="4" y1="12" x2="20" y2="12" stroke="#4da3e8" strokeOpacity="0.28" strokeWidth="0.9" />
      <line x1="12" y1="4" x2="12" y2="20" stroke="#4da3e8" strokeOpacity="0.28" strokeWidth="0.9" />
      {/* Simplified 8-tooth geometric gear profile */}
      <path
        d="M10.9 5.5H13.1L13.5 7.1C14.1 7.25 14.65 7.5 15.15 7.85L16.55 7.05L18.1 8.6L17.3 10C17.65 10.5 17.9 11.05 18.05 11.65L19.6 12.05V14.25L18.05 14.65C17.9 15.25 17.65 15.8 17.3 16.3L18.1 17.7L16.55 19.25L15.15 18.45C14.65 18.8 14.1 19.05 13.5 19.2L13.1 20.75H10.9L10.5 19.2C9.9 19.05 9.35 18.8 8.85 18.45L7.45 19.25L5.9 17.7L6.7 16.3C6.35 15.8 6.1 15.25 5.95 14.65L4.4 14.25V12.05L5.95 11.65C6.1 11.05 6.35 10.5 6.7 10L5.9 8.6L7.45 7.05L8.85 7.85C9.35 7.5 9.9 7.25 10.5 7.1L10.9 5.5Z"
        transform="translate(0 -1.12)"
        stroke="#4da3e8"
        strokeWidth="1.25"
        strokeLinejoin="round"
        fill="#4da3e8"
        fillOpacity="0.1"
      />
      {/* Pitch circle & bore */}
      <circle cx="12" cy="12" r="4.1" stroke="#8fc8f8" strokeWidth="1" strokeDasharray="1.8 1.4" />
      <circle cx="12" cy="12" r="2" fill="#171c23" stroke="#8fc8f8" strokeWidth="1.25" />
    </svg>
  )
}
