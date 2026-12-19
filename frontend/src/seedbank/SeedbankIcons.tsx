export function PlayIcon() {
  return (
    <svg className="mkGlyph mkPlayGlyph" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 2.8L13.2 8 4.5 13.2V2.8Z" fill="currentColor" />
    </svg>
  );
}

export function StopIcon() {
  return (
    <svg className="mkGlyph" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.4" fill="currentColor" />
    </svg>
  );
}

export function StarIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg className="mkGlyph mkStarGlyph" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 1.7l1.95 3.95 4.35.63-3.15 3.07.74 4.34L8 11.64l-3.89 2.05.74-4.34L1.7 6.28l4.35-.63L8 1.7Z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function VerifiedIcon() {
  return (
    <svg className="mkGlyph mkVerifiedGlyph" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 1.6l1.8 1.3 2.2-.2.9 2 1.7 1.4-.7 2.1.7 2.1-1.7 1.4-.9 2-2.2-.2L8 14.8l-1.8-1.3-2.2.2-.9-2-1.7-1.4.7-2.1-.7-2.1 1.7-1.4.9-2 2.2.2L8 1.6Z"
        fill="rgba(137, 223, 191, 0.2)"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M5.4 8.1l1.7 1.7 3.5-3.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
