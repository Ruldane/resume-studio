'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { MoreHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { enabledNav, navActive, resolveNav } from '@/lib/nav';

/** Below 640px: compact bottom navigation (Desk, Jobs/Candidates, Docs, More). */
export function MobileNav({ currentCandidateId = null }: { currentCandidateId?: string | null }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const nav = resolveNav(enabledNav(), currentCandidateId);
  const primary = nav.filter((n) => ['/desk', '/applications', '/documents'].includes(n.href)).slice(0, 3);
  const rest = nav.filter((n) => !primary.includes(n));
  const isActive = (href: string) => navActive(href, pathname);

  return (
    <nav
      aria-label="Primary"
      className="sm:hidden print:hidden! fixed bottom-0 inset-x-0 z-30 grid grid-cols-4 border-t hairline bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      {primary.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? 'page' : undefined}
            className={`flex flex-col items-center gap-0.5 py-2.5 min-h-[56px] ${isActive(item.href) ? 'text-accent' : 'text-muted'}`}
          >
            <Icon size={20} aria-hidden />
            <span className="text-[11px] font-semibold">{item.label}</span>
          </Link>
        );
      })}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <button type="button" className="flex flex-col items-center gap-0.5 py-2.5 min-h-[56px] text-muted">
            <MoreHorizontal size={20} aria-hidden />
            <span className="text-[11px] font-semibold">More</span>
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
          <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 sheet rounded-b-none p-4 pb-8 rise">
            <div className="flex items-center justify-between mb-3">
              <Dialog.Title className="font-display text-xl font-semibold">More</Dialog.Title>
              <Dialog.Close className="btn btn-ghost btn-icon" aria-label="Close">
                <X size={18} aria-hidden />
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">Other areas of the studio</Dialog.Description>
            <ul className="divide-y divide-line">
              {rest.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setOpen(false)}
                      className="flex items-center gap-3 py-3.5 text-base"
                    >
                      <Icon size={19} className="text-muted" aria-hidden /> {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </nav>
  );
}
