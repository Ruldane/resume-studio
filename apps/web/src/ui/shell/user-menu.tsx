'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { LogOut, Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';

export function UserMenu({ name, isDemo }: { name: string; isDemo: boolean }) {
  const router = useRouter();
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm font-mono text-[11px] border hairline"
          aria-label={`${initials} · Account: ${name}`}
        >
          {initials}
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={6}
          className="z-50 min-w-[220px] sheet p-1 shadow-[var(--shadow-lift)] rise"
        >
          <div className="px-2 py-2">
            <p className="text-sm font-semibold">{name}</p>
            <p className="text-xs text-muted">
              {isDemo ? 'Demo workspace · synthetic data' : 'Private workspace'}
            </p>
          </div>
          <Dropdown.Separator className="rule my-1" />
          <Dropdown.Item asChild>
            <Link
              href="/settings"
              className="flex items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent-soft"
            >
              <Settings size={15} aria-hidden /> Settings
            </Link>
          </Dropdown.Item>
          <Dropdown.Item
            onSelect={async () => {
              await api('/auth/logout', { body: {} });
              router.replace('/login');
              router.refresh();
            }}
            className="flex items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent-soft cursor-pointer"
          >
            <LogOut size={15} aria-hidden /> Sign out
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
