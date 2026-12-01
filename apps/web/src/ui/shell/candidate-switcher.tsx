'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Check, ChevronsUpDown, Plus, UserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { switchDestination } from './candidate-sync';

export interface CandidateOption {
  id: string;
  name: string;
  headline: string;
}

export function setCandidateCookie(id: string) {
  // Non-sensitive preference: which candidate the desk shows. Server re-checks access on every request.
  // biome-ignore lint/suspicious/noDocumentCookie: simple, same-site preference cookie
  document.cookie = `rs_candidate=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax`;
}

export function CandidateSwitcher({
  candidates,
  currentId,
  viewedId = null,
}: {
  candidates: CandidateOption[];
  currentId: string | null;
  /** Set when the open page belongs to one candidate: choosing another candidate then leaves that page. */
  viewedId?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const current = candidates.find((c) => c.id === currentId);

  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button
          type="button"
          className="btn btn-ghost btn-sm gap-2 max-w-[240px] min-w-0 shrink px-2"
          aria-label={current ? `Candidate: ${current.name}. Switch candidate.` : 'Choose a candidate'}
        >
          <UserRound size={16} className="text-accent shrink-0" aria-hidden />
          <span className="truncate">{current?.name ?? 'No candidate'}</span>
          <ChevronsUpDown size={14} className="text-muted shrink-0" aria-hidden />
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="start"
          sideOffset={6}
          className="z-50 min-w-[280px] sheet p-1 shadow-[var(--shadow-lift)] rise"
        >
          <Dropdown.Label className="eyebrow px-2 pt-2 pb-1.5">Candidate identity</Dropdown.Label>
          {candidates.map((c) => (
            <Dropdown.Item
              key={c.id}
              onSelect={() => {
                setCandidateCookie(c.id);
                const to = switchDestination({ pathname, viewedId, newId: c.id });
                if (to) router.push(to);
                else router.refresh();
              }}
              className="flex items-start gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent-soft cursor-pointer"
            >
              <Check
                size={15}
                className={`mt-0.5 shrink-0 ${c.id === currentId ? 'text-accent' : 'opacity-0'}`}
                aria-hidden
              />
              <span className="min-w-0">
                <span className="block font-semibold truncate">{c.name}</span>
                {c.headline && <span className="block text-xs text-muted truncate">{c.headline}</span>}
              </span>
            </Dropdown.Item>
          ))}
          <Dropdown.Separator className="rule my-1" />
          <Dropdown.Item asChild>
            <Link
              href="/candidates?new=1"
              className="flex items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent-soft"
            >
              <Plus size={15} aria-hidden /> New candidate
            </Link>
          </Dropdown.Item>
          <p className="px-2 pb-2 pt-1 text-[11px] text-muted">Each candidate's records stay separate.</p>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
