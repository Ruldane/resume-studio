import { GitBranch, Globe, Link2 } from 'lucide-react';

/** Two-letter initials for the avatar; never an image, never a guess about the person. */
export function initialsOf(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => /[\p{L}\p{N}]/u.test(p));
  if (parts.length === 0) return '?';
  const first = Array.from(parts[0]!)[0] ?? '?';
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1]!)[0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}

export function Avatar({ name, size = 56 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center border border-line-strong bg-accent-soft font-display font-semibold text-accent"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        borderRadius: 'var(--radius-md)',
      }}
    >
      {initialsOf(name)}
    </span>
  );
}

const KIND = {
  github: { label: 'GitHub', Icon: GitBranch },
  linkedin: { label: 'LinkedIn', Icon: Link2 },
  portfolio: { label: 'Portfolio', Icon: Globe },
  website: { label: 'Website', Icon: Globe },
  other: { label: 'Link', Icon: Link2 },
} as const;

export interface ProfileLinkItem {
  kind: keyof typeof KIND;
  label: string;
  url: string;
}

/** Outbound links: icon plus visible text, so they never depend on recognising a logo. */
export function LinkChips({ links, className = '' }: { links: ProfileLinkItem[]; className?: string }) {
  const safe = links.filter((l) => /^https?:\/\//i.test(l.url));
  if (safe.length === 0) return null;
  return (
    <ul className={`flex flex-wrap gap-2 ${className}`} aria-label="Links">
      {safe.map((l, i) => {
        const k = KIND[l.kind] ?? KIND.other;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: links may repeat a URL; position is stable in a read-only list
          <li key={`${l.url}-${i}`}>
            <a
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 border border-line px-2 py-1 text-xs font-semibold hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              style={{ borderRadius: 'var(--radius-sm)' }}
            >
              <k.Icon size={13} aria-hidden />
              {l.label || k.label}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
