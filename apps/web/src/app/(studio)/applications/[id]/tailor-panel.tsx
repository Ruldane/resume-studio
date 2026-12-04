'use client';

import { FilePen, LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

const MODES = [
  {
    id: 'conservative',
    label: 'Conservative',
    hint: 'Minimal structural edits; keeps your wording where it already fits.',
  },
  {
    id: 'optimized',
    label: 'Optimized',
    hint: 'Positions existing content for this role without adding new claims.',
  },
  {
    id: 'comprehensive',
    label: 'Comprehensive',
    hint: 'Adds substantiated evidence from your sources. Keeps the most depth.',
  },
  {
    id: 'technical',
    label: 'Technical deep dive',
    hint: 'Foregrounds architecture, tooling and implementation detail you can back up.',
  },
  {
    id: 'executive',
    label: 'Executive',
    hint: 'Leads with scope, leadership and outcomes already recorded.',
  },
  { id: 'academic', label: 'Academic', hint: 'Research, publications and teaching; no page limit assumed.' },
] as const;

/**
 * A hard page limit: the draft is condensed until it fits, and approval is blocked while it does not. "No limit"
 * keeps every relevant detail whatever the length.
 */
const PAGES = [
  { id: 1, label: 'One page maximum' },
  { id: 2, label: 'Two pages maximum (default)' },
  { id: 3, label: 'Three pages maximum' },
  { id: 4, label: 'Four pages maximum' },
  { id: 8, label: 'No limit' },
] as const;

interface TailorResult {
  documentId: string;
  runId: string | null;
  reason?: 'no_provider';
}

/** "Tailor resume": forks the master into a draft for this application and, when a provider exists, starts a run. */
export function TailorPanel({ applicationId, ran }: { applicationId: string; ran: boolean }) {
  const router = useRouter();
  const uid = useId();
  const [mode, setMode] = useState<(typeof MODES)[number]['id']>('comprehensive');
  const [pagePreference, setPagePreference] = useState<(typeof PAGES)[number]['id']>(2);
  const [thorough, setThorough] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  async function tailor() {
    setBusy(true);
    setError(null);
    setUnavailable(false);
    try {
      const r = await api<TailorResult>(`/applications/${applicationId}/tailor`, {
        body: {
          mode,
          pagePreference,
          maxPages: pagePreference === 8 ? null : pagePreference,
          reviewDepth: thorough ? 'thorough' : 'standard',
        },
      });
      router.push(r.runId ? `/runs/${r.runId}` : `/documents/${r.documentId}?notice=${r.reason ?? 'forked'}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnavailable(true);
      else setError(e instanceof ApiError ? e.message : 'Could not start tailoring.');
      setBusy(false);
    }
  }

  const hint = MODES.find((m) => m.id === mode)?.hint;
  return (
    <section aria-labelledby={`${uid}-h`} className="mt-6 border-t hairline pt-5">
      <p className="eyebrow">Next step</p>
      <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
        Tailor the resume
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Forks the candidate&apos;s master resume into a draft for this role. Edits arrive as proposals you
        accept one by one; nothing is rewritten silently, and every omission is tracked.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={`${uid}-mode`} className="eyebrow block">
            Mode
          </label>
          <select
            id={`${uid}-mode`}
            className="field !w-auto"
            value={mode}
            aria-describedby={`${uid}-hint`}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-pages`} className="eyebrow block">
            Page limit
          </label>
          <select
            id={`${uid}-pages`}
            className="field !w-auto"
            value={pagePreference}
            onChange={(e) => setPagePreference(Number(e.target.value) as typeof pagePreference)}
          >
            {PAGES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={thorough} onChange={(e) => setThorough(e.target.checked)} />
          Thorough review (recruiter, technical and completeness passes)
        </label>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void tailor()}>
          {busy ? (
            <LoaderCircle size={16} className="animate-spin" aria-hidden />
          ) : (
            <FilePen size={16} aria-hidden />
          )}
          Tailor resume
        </button>
      </div>
      <p id={`${uid}-hint`} className="mt-2 max-w-[70ch] text-xs text-muted">
        {hint} A page preference is a target, never a reason to drop relevant content.
      </p>
      {!ran && (
        <div className="mt-3 max-w-[70ch]">
          <Note tone="info" title="Matching has not run yet">
            Tailoring works best after matching, so each proposed edit can point to the requirement it serves.
          </Note>
        </div>
      )}
      <div aria-live="polite" className="mt-3 max-w-[70ch]">
        {error && <InlineError>{error}</InlineError>}
        {unavailable && (
          <Note title="Tailoring is not available yet">
            This server does not provide the tailoring action yet. You can still fork and edit the resume from
            the candidate page.
          </Note>
        )}
      </div>
    </section>
  );
}
