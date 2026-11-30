'use client';

import { CircleCheck, CircleDashed, CircleHelp, ShieldAlert, TriangleAlert } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';

/** Message of an API error, plus any host findings it carries (policy_blocked responses). */
export function errorText(e: unknown, fallback = 'Something went wrong.'): string {
  return e instanceof ApiError ? e.message : fallback;
}

/** Loads JSON from the API and exposes a reload; keeps the previous value while reloading. */
export function useApiData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(errorText(e, 'Could not load this section.'));
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export type StampTone = 'accent' | 'copper' | 'muted' | 'danger' | 'success' | 'warning';

const STATE_STAMP: Record<
  string,
  { label: string; tone: StampTone; icon: 'ok' | 'wait' | 'warn' | 'block' }
> = {
  approved: { label: 'Approved', tone: 'success', icon: 'ok' },
  ready: { label: 'Ready', tone: 'accent', icon: 'ok' },
  draft: { label: 'Draft', tone: 'muted', icon: 'wait' },
  unapproved: { label: 'Not approved', tone: 'warning', icon: 'wait' },
  changed: { label: 'Edited after approval', tone: 'warning', icon: 'warn' },
  stale: { label: 'Stale', tone: 'warning', icon: 'warn' },
  inconsistent: { label: 'Inconsistent', tone: 'danger', icon: 'block' },
  needs_confirmation: { label: 'Needs confirmation', tone: 'copper', icon: 'wait' },
  invalid: { label: 'Over limit or invalid', tone: 'danger', icon: 'block' },
  unanswered: { label: 'Unanswered', tone: 'muted', icon: 'wait' },
  missing: { label: 'Missing', tone: 'danger', icon: 'block' },
  skipped: { label: 'Left out', tone: 'muted', icon: 'wait' },
};

/** Status as an inked stamp: icon plus text, never colour alone. */
export function StateStamp({ state }: { state: string }) {
  const s = STATE_STAMP[state] ?? { label: state, tone: 'muted' as const, icon: 'wait' as const };
  const Icon =
    s.icon === 'ok'
      ? CircleCheck
      : s.icon === 'warn'
        ? TriangleAlert
        : s.icon === 'block'
          ? ShieldAlert
          : s.tone === 'copper'
            ? CircleHelp
            : CircleDashed;
  return (
    <span className={`stamp stamp-${s.tone}`}>
      <Icon size={11} aria-hidden /> {s.label}
    </span>
  );
}

/** A small neutral chip for question facts (type, limit, sensitivity). */
export function Chip({ children, tone = 'muted' }: { children: ReactNode; tone?: StampTone }) {
  return <span className={`stamp stamp-${tone}`}>{children}</span>;
}

export interface Finding {
  code: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  subject?: string;
  excerpt?: string;
}

/** Deterministic findings: severity as text and icon, subject named, offending excerpt quoted. */
export function FindingList({ findings, label }: { findings: Finding[]; label: string }) {
  if (findings.length === 0) return null;
  return (
    <ul aria-label={label} className="mt-3 space-y-2">
      {findings.map((f) => (
        <li
          key={`${f.code}|${f.subject}|${f.excerpt ?? ''}|${f.message.slice(0, 24)}`}
          className={`border-l-2 pl-3 text-sm ${f.severity === 'blocker' ? 'border-danger' : 'border-warning'}`}
        >
          <span className="eyebrow">
            {f.severity === 'blocker' ? 'Blocks the packet' : 'Check'}
            {f.subject ? ` · ${f.subject}` : ''}
          </span>
          <p className="mt-0.5">{f.message}</p>
          {f.excerpt && (
            <p className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">
              &ldquo;{f.excerpt}&rdquo;
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────────── paper tabs ─────────────────────────────

export interface TabSpec<Id extends string = string> {
  id: Id;
  label: string;
  hint?: string;
}

/** WAI-ARIA tabs with arrow/Home/End navigation. Only the active panel is mounted. */
export function PaperTabs<Id extends string>({
  tabs,
  active,
  onChange,
  idPrefix,
  children,
}: {
  tabs: readonly TabSpec<Id>[];
  active: Id;
  onChange: (id: Id) => void;
  idPrefix: string;
  children: ReactNode;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  function onKey(e: KeyboardEvent, i: number) {
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    refs.current[next]?.focus();
  }
  return (
    <div className="mt-6">
      <div
        role="tablist"
        aria-label="Application workspace"
        className="-mx-1 flex gap-1 overflow-x-auto border-b hairline px-1 scroll-quiet"
      >
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${t.id}`}
            aria-selected={t.id === active}
            aria-controls={`${idPrefix}-panel-${t.id}`}
            tabIndex={t.id === active ? 0 : -1}
            className="paper-tab min-h-[44px] shrink-0 focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${idPrefix}-panel-${active}`}
        aria-labelledby={`${idPrefix}-tab-${active}`}
        tabIndex={-1}
        className="pt-6"
      >
        {children}
      </div>
    </div>
  );
}
