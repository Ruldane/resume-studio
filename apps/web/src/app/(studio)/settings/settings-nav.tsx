'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ITEMS = [
  { href: '/settings/providers', label: 'AI providers' },
  { href: '/settings/ai-routing', label: 'AI routing' },
  { href: '/settings/integrations', label: 'Integrations' },
  { href: '/settings/budget', label: 'Budget' },
  { href: '/settings/account', label: 'Account' },
] as const;

/** Section switcher shared by the settings pages. */
export function SettingsNav() {
  const path = usePathname();
  return (
    <nav aria-label="Settings sections" className="mt-6">
      <ul className="flex flex-wrap gap-x-1 gap-y-1 border-b hairline">
        {ITEMS.map((i) => {
          const current = path === i.href;
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={current ? 'page' : undefined}
                className={`-mb-px block border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors ${
                  current ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
