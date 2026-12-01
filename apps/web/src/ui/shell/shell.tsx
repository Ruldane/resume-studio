'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { enabledNav, navActive, resolveNav } from '@/lib/nav';
import { BrandMark, Wordmark } from '@/ui/brand';
import { ThemeToggle } from '@/ui/theme';
import { type CandidateOption, CandidateSwitcher } from './candidate-switcher';
import { CommandPalette } from './command-palette';
import { MobileNav } from './mobile-nav';
import { UserMenu } from './user-menu';

export interface Crumb {
  label: string;
  href?: string;
}

const CrumbCtx = createContext<(c: Crumb[]) => void>(() => {});

/** Pages call this to place their breadcrumb in the top bar. */
export function Crumbs({ items }: { items: Crumb[] }) {
  const set = useContext(CrumbCtx);
  const key = JSON.stringify(items);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by serialized items
  useEffect(() => {
    set(items);
    return () => set([]);
  }, [key, set]);
  return null;
}

const ShellCtx = createContext<{
  /** The active candidate (cookie) as the server resolved it. */
  currentCandidateId: string | null;
  /** The candidate of the page being viewed, when the page belongs to one. */
  viewedCandidateId: string | null;
  setViewedCandidate: (id: string | null) => void;
  candidates: CandidateOption[];
}>({
  currentCandidateId: null,
  viewedCandidateId: null,
  setViewedCandidate: () => {},
  candidates: [],
});
export const useShell = () => useContext(ShellCtx);

export function Shell({
  children,
  user,
  candidates,
  currentCandidateId,
}: {
  children: ReactNode;
  user: { name: string; isDemo: boolean; role: string };
  candidates: CandidateOption[];
  currentCandidateId: string | null;
}) {
  const pathname = usePathname();
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [viewedCandidateId, setViewedCandidate] = useState<string | null>(null);
  // What the bar shows: the candidate of the open page, else the active one.
  const shownCandidateId = viewedCandidateId ?? currentCandidateId;
  const nav = resolveNav(enabledNav(), shownCandidateId);

  return (
    <ShellCtx.Provider value={{ currentCandidateId, viewedCandidateId, setViewedCandidate, candidates }}>
      <CrumbCtx.Provider value={setCrumbs}>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 btn btn-primary"
        >
          Skip to content
        </a>
        <div className="grid min-h-dvh grid-rows-[56px_1fr] sm:grid-cols-[72px_minmax(0,1fr)] print:block">
          {/* ── top bar ── */}
          <header className="print:hidden! sm:col-span-2 flex items-center gap-3 border-b hairline bg-surface/80 backdrop-blur-[2px] px-3 sm:px-4 sticky top-0 z-30">
            <Link
              href="/desk"
              className="flex items-center gap-2 text-ink shrink-0"
              aria-label="resume/studio — Desk"
            >
              <BrandMark size={24} />
              <Wordmark className="hidden md:inline" />
            </Link>
            <div className="hidden sm:block h-6 w-px bg-line mx-1" aria-hidden />
            <CandidateSwitcher
              candidates={candidates}
              currentId={shownCandidateId}
              viewedId={viewedCandidateId}
            />
            {crumbs.length > 0 && (
              <nav aria-label="Breadcrumb" className="hidden lg:flex items-center gap-2 text-sm min-w-0">
                {crumbs.map((c, i) => (
                  <span key={`${c.label}-${i}`} className="flex items-center gap-2 min-w-0">
                    <span className="text-line-strong" aria-hidden>
                      /
                    </span>
                    {c.href && i < crumbs.length - 1 ? (
                      <Link href={c.href} className="text-muted hover:text-ink truncate">
                        {c.label}
                      </Link>
                    ) : (
                      <span
                        className="text-ink font-semibold truncate"
                        aria-current={i === crumbs.length - 1 ? 'page' : undefined}
                      >
                        {c.label}
                      </span>
                    )}
                  </span>
                ))}
              </nav>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              {user.isDemo && (
                <span
                  className="stamp stamp-copper hidden sm:inline-flex"
                  title="All data in this workspace is synthetic"
                >
                  Demo · synthetic
                </span>
              )}
              <CommandPalette candidates={candidates} currentCandidateId={shownCandidateId} />
              <ThemeToggle />
              <UserMenu name={user.name} isDemo={user.isDemo} />
            </div>
          </header>

          {/* ── app rail ── */}
          <nav
            aria-label="Primary"
            className="hidden sm:flex print:hidden! sticky top-14 z-20 h-[calc(100dvh-56px)] min-h-0 flex-col items-center gap-1 self-start overflow-y-auto overflow-x-hidden overscroll-contain border-r hairline bg-canvas py-3 [scrollbar-width:thin]"
          >
            {nav.map((item) => {
              const active = navActive(item.href, pathname);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`group relative flex w-[60px] shrink-0 flex-col items-center gap-1 rounded-sm py-2 transition-colors ${
                    active ? 'text-ink' : 'text-muted hover:text-ink'
                  } ${item.href === '/settings' ? 'mt-auto' : ''}`}
                >
                  {active && (
                    <span className="absolute left-[-6px] top-2 bottom-2 w-[2px] bg-accent" aria-hidden />
                  )}
                  <Icon size={19} strokeWidth={active ? 2 : 1.6} aria-hidden />
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em]">{item.short}</span>
                  <span className="sr-only">{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <main id="main" className="min-w-0 pb-[68px] sm:pb-0">
            {children}
          </main>
        </div>
        <MobileNav currentCandidateId={shownCandidateId} />
      </CrumbCtx.Provider>
    </ShellCtx.Provider>
  );
}
