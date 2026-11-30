/** Companion mark: two offset document rectangles joined by one thin thread (SPEC §3.1). */
export function BrandMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <rect x="2.5" y="3.5" width="10" height="13" rx="1" stroke="currentColor" strokeWidth="1.4" />
      <rect
        x="11.5"
        y="7.5"
        width="10"
        height="13"
        rx="1"
        fill="var(--surface)"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path
        d="M7.5 9.5 C 10 9.5, 12 13, 16.5 13"
        stroke="var(--accent)"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <circle cx="7.5" cy="9.5" r="1.2" fill="var(--accent)" />
      <circle cx="16.5" cy="13" r="1.2" fill="var(--accent)" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={`font-display text-[19px] font-semibold tracking-[-0.015em] ${className ?? ''}`}>
      resume<span className="text-accent">/</span>studio
    </span>
  );
}
