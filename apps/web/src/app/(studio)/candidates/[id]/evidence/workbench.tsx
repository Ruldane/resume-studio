'use client';

import {
  Check,
  ChevronDown,
  Flag,
  Link2,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Scale,
  Search,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';
import { ImportDialog } from './import-dialog';
import {
  type ClaimItem,
  PREDICATE_LABEL,
  SOURCE_KIND_LABEL,
  type SourceItem,
  type SupportItem,
  VERIFICATION_LABEL,
} from './types';

const STATUS_STAMP: Record<string, { cls: string; label: string }> = {
  proposed: { cls: 'stamp-copper', label: 'Proposed' },
  confirmed: { cls: 'stamp-accent', label: 'Confirmed' },
  disputed: { cls: 'stamp-warning', label: 'Disputed' },
  rejected: { cls: 'stamp-muted', label: 'Rejected' },
  superseded: { cls: 'stamp-muted', label: 'Superseded' },
};

interface SnapshotData {
  snapshot: { id: string; text: string };
  source: { id: string; title: string };
}

export function EvidenceWorkbench({
  candidateId,
  canWrite,
  claims,
  sources,
  initialClaimId,
}: {
  candidateId: string;
  canWrite: boolean;
  claims: ClaimItem[];
  sources: SourceItem[];
  /** From  (review-tray claim chips): select, scroll to and highlight this fact. */
  initialClaimId?: string | null;
}) {
  const router = useRouter();
  const [importOpen, setImportOpen] = useState(false);
  const [q, setQ] = useState('');
  const [predicate, setPredicate] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [results, setResults] = useState<ClaimItem[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const linkedId = initialClaimId && claims.some((c) => c.id === initialClaimId) ? initialClaimId : null;
  const [selectedId, setSelectedId] = useState<string | null>(linkedId);
  const [flashId, setFlashId] = useState<string | null>(linkedId);
  const [, startTransition] = useTransition();
  const inspectorRef = useRef<HTMLElement>(null);
  const searchId = useId();

  useEffect(() => {
    if (!linkedId) return;
    const raf = requestAnimationFrame(() =>
      document.getElementById(`claim-${linkedId}`)?.scrollIntoView({ block: 'center' }),
    );
    const t = setTimeout(() => setFlashId(null), 4000);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [linkedId]);

  const refresh = useCallback(() => startTransition(() => router.refresh()), [router]);

  // Server-side full-text search (Postgres tsvector) whenever a query or source filter is active.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `claims` re-runs the search after a router refresh
  useEffect(() => {
    if (!q.trim() && !sourceId) {
      setResults(null);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (sourceId) params.set('sourceId', sourceId);
        const r = await api<{ items: ClaimItem[] }>(`/candidates/${candidateId}/claims?${params}`, {
          signal: ctl.signal,
        });
        setResults(r.items);
        setSearchError(null);
      } catch (e) {
        if ((e as Error).name !== 'AbortError')
          setSearchError(e instanceof ApiError ? e.message : 'Search failed.');
      }
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, sourceId, candidateId, claims]);

  const visible = useMemo(() => {
    const base = results ?? claims;
    return base.filter(
      (c) => c.assertionStatus !== 'superseded' && (!predicate || c.predicate === predicate),
    );
  }, [results, claims, predicate]);

  const byId = useMemo(() => new Map(claims.map((c) => [c.id, c])), [claims]);
  const selected = selectedId
    ? (byId.get(selectedId) ?? visible.find((c) => c.id === selectedId) ?? null)
    : null;

  const groups = useMemo(() => {
    const conflicts = visible.filter((c) => c.conflictWith.length > 0 && c.assertionStatus !== 'rejected');
    const inConflict = new Set(conflicts.map((c) => c.id));
    const rest = visible.filter((c) => !inConflict.has(c.id));
    return [
      {
        key: 'conflict',
        title: 'Conflicts to resolve',
        hint: 'Sources disagree. Choose which version to keep.',
        items: conflicts,
        open: true,
      },
      {
        key: 'proposed',
        title: 'Needs review',
        hint: 'Proposed from your sources. Nothing here is used until you confirm it.',
        items: rest.filter((c) => c.assertionStatus === 'proposed'),
        open: true,
      },
      {
        key: 'confirmed',
        title: 'Confirmed',
        hint: 'Facts you approved. These can be used in documents.',
        items: rest.filter((c) => c.assertionStatus === 'confirmed'),
        open: true,
      },
      {
        key: 'disputed',
        title: 'Disputed',
        hint: 'Marked as uncertain. Not used until reopened or confirmed.',
        items: rest.filter((c) => c.assertionStatus === 'disputed'),
        open: true,
      },
      {
        key: 'rejected',
        title: 'Rejected',
        hint: 'Will not be re-proposed by later imports.',
        items: rest.filter((c) => c.assertionStatus === 'rejected'),
        open: false,
      },
    ];
  }, [visible]);

  const predicates = useMemo(() => [...new Set(claims.map((c) => c.predicate))].sort(), [claims]);

  function select(id: string) {
    setSelectedId(id);
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
      requestAnimationFrame(() =>
        inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      );
    }
  }

  return (
    <div>
      <div className="mt-8 flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <label className="label" htmlFor={searchId}>
            Search facts
          </label>
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <input
              id={searchId}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Skill, employer, degree, metric…"
              className="field !pl-9"
            />
          </div>
        </div>
        <div>
          <label className="label" htmlFor={`${searchId}-p`}>
            Kind
          </label>
          <select
            id={`${searchId}-p`}
            className="field"
            value={predicate}
            onChange={(e) => setPredicate(e.target.value)}
          >
            <option value="">All kinds</option>
            {predicates.map((p) => (
              <option key={p} value={p}>
                {PREDICATE_LABEL[p] ?? p}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${searchId}-s`}>
            Source
          </label>
          <select
            id={`${searchId}-s`}
            className="field"
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
          >
            <option value="">All sources</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </div>
        {canWrite && (
          <button type="button" className="btn btn-primary" onClick={() => setImportOpen(true)}>
            <Plus size={16} aria-hidden /> Import source
          </button>
        )}
      </div>
      {searchError && (
        <div className="mt-3">
          <InlineError>{searchError}</InlineError>
        </div>
      )}

      <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
        <div className="min-w-0">
          {claims.length === 0 ? (
            <EmptyState
              eyebrow="Evidence vault"
              title="No sources yet"
              action={
                canWrite ? (
                  <button type="button" className="btn btn-primary" onClick={() => setImportOpen(true)}>
                    <Plus size={16} aria-hidden /> Import your first source
                  </button>
                ) : undefined
              }
            >
              Import a CV, LinkedIn text or a public repository. Facts are proposed from the exact lines they
              came from, and only the ones you confirm can be used in documents.
            </EmptyState>
          ) : (
            <div className="space-y-8">
              {groups.map((g) =>
                g.items.length === 0 && g.key !== 'proposed' ? null : (
                  <details
                    key={g.key}
                    open={g.open || g.items.some((c) => c.id === linkedId)}
                    className="group"
                  >
                    <summary className="flex cursor-pointer list-none items-baseline gap-3 border-b hairline pb-2 [&::-webkit-details-marker]:hidden">
                      <ChevronDown
                        size={15}
                        className="shrink-0 self-center transition-transform group-open:rotate-0 -rotate-90"
                        aria-hidden
                      />
                      <h2 className="shrink-0 whitespace-nowrap text-[19px] font-semibold">{g.title}</h2>
                      <span className="numeral text-sm text-muted">{g.items.length}</span>
                      <span className="hidden text-sm text-muted sm:inline">{g.hint}</span>
                    </summary>
                    {g.items.length === 0 ? (
                      <p className="py-4 text-sm text-muted">Nothing waiting for review.</p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {g.items.map((c) => (
                          <ClaimRow
                            key={c.id}
                            claim={c}
                            active={c.id === selectedId}
                            flash={c.id === flashId}
                            onSelect={() => select(c.id)}
                          />
                        ))}
                      </ul>
                    )}
                  </details>
                ),
              )}
              {visible.length === 0 && <p className="text-sm text-muted">No facts match these filters.</p>}
            </div>
          )}

          <SourceList sources={sources} />
        </div>

        <aside
          ref={inspectorRef}
          aria-label="Source thread"
          className="lg:sticky lg:top-20 lg:self-start scroll-mt-20"
        >
          {selected ? (
            <Inspector
              key={selected.id}
              candidateId={candidateId}
              claim={selected}
              claimsById={byId}
              canWrite={canWrite}
              onChanged={refresh}
              onSelect={select}
            />
          ) : (
            <div className="sheet p-5">
              <p className="eyebrow">Source thread</p>
              <p className="mt-2 text-sm text-muted">
                Select a fact to see the exact lines of the source it was read from. Every proposed fact is
                linked to its source text — nothing is inferred without a link.
              </p>
            </div>
          )}
        </aside>
      </div>

      <ImportDialog
        candidateId={candidateId}
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={refresh}
      />
    </div>
  );
}

function ClaimRow({
  claim,
  active,
  flash,
  onSelect,
}: {
  claim: ClaimItem;
  active: boolean;
  flash?: boolean;
  onSelect: () => void;
}) {
  const stamp = STATUS_STAMP[claim.assertionStatus]!;
  const src = claim.supports[0];
  const sourceTitles = [...new Set(claim.supports.map((x) => x.sourceTitle).filter(Boolean))] as string[];
  const merged = (claim.twinIds?.length ?? 0) > 0;
  return (
    <li
      id={`claim-${claim.id}`}
      data-flash={flash ? 'true' : undefined}
      className="scroll-mt-24 data-[flash=true]:bg-copper-soft data-[flash=true]:shadow-[inset_3px_0_0_var(--copper)]"
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        data-active={active}
        className="block w-full px-3 py-3 text-left transition-colors hover:bg-accent-soft/50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] data-[active=true]:bg-accent-soft/70"
      >
        <span className="flex flex-wrap items-center gap-2">
          <span className={`stamp ${stamp.cls}`}>{stamp.label}</span>
          <span className="eyebrow">{PREDICATE_LABEL[claim.predicate] ?? claim.predicate}</span>
          {claim.conflictWith.length > 0 && (
            <span className="stamp stamp-danger">
              <Scale size={11} aria-hidden /> Conflict
            </span>
          )}
          {merged && (
            <span className="stamp stamp-muted">
              <Link2 size={11} aria-hidden /> Merged · {sourceTitles.length || 2} sources
            </span>
          )}
        </span>
        <span className="mt-1 block text-[15px] font-semibold leading-snug">{claim.valueText}</span>
        {claim.entityLabel && claim.entityLabel !== claim.valueText && (
          <span className="block text-sm text-muted">{claim.entityLabel}</span>
        )}
        <span className="mt-1 block text-xs text-muted">
          {VERIFICATION_LABEL[claim.verification] ?? claim.verification}
          {merged && sourceTitles.length > 1
            ? ` · ${sourceTitles.join(' + ')}`
            : src?.sourceTitle && ` · ${src.sourceTitle}`}
          {src?.lineStart ? ` · line ${src.lineStart}` : ''}
        </span>
      </button>
    </li>
  );
}

function SourceList({ sources }: { sources: SourceItem[] }) {
  if (sources.length === 0) return null;
  return (
    <section aria-labelledby="sources-h" className="mt-14">
      <h2 id="sources-h" className="text-[19px] font-semibold border-b hairline pb-2">
        Sources
      </h2>
      <ul className="divide-y divide-line">
        {sources.map((s) => (
          <li key={s.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
            <span className="font-semibold">{s.title}</span>
            <span className="eyebrow">{SOURCE_KIND_LABEL[s.kind] ?? s.kind}</span>
            <span className="text-sm text-muted">
              <span className="numeral">{s.claimCount}</span> facts ·{' '}
              <span className="numeral">{s.proposedCount}</span> to review
            </span>
            {s.url && (
              <a
                href={s.url}
                className="text-sm text-accent underline underline-offset-2"
                target="_blank"
                rel="noreferrer noopener"
              >
                {s.url.replace(/^https?:\/\//, '')}
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const WINDOW = 600;

function Inspector({
  candidateId,
  claim,
  claimsById,
  canWrite,
  onChanged,
  onSelect,
}: {
  candidateId: string;
  claim: ClaimItem;
  claimsById: Map<string, ClaimItem>;
  canWrite: boolean;
  onChanged: () => void;
  onSelect: (id: string) => void;
}) {
  const [supportIdx, setSupportIdx] = useState(0);
  const support = claim.supports[supportIdx];
  const [snap, setSnap] = useState<SnapshotData | null>(null);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [wide, setWide] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsResolve, setNeedsResolve] = useState(false);
  const markRef = useRef<HTMLElement>(null);
  const editId = useId();

  useEffect(() => {
    setSnap(null);
    setSnapError(null);
    if (!support?.sourceId || !support.snapshotId) return;
    const ctl = new AbortController();
    api<SnapshotData>(
      `/candidates/${candidateId}/sources/${support.sourceId}?snapshot=${support.snapshotId}`,
      { signal: ctl.signal },
    )
      .then(setSnap)
      .catch((e) => {
        if ((e as Error).name !== 'AbortError')
          setSnapError(e instanceof ApiError ? e.message : 'The source text could not be loaded.');
      });
    return () => ctl.abort();
  }, [candidateId, support?.sourceId, support?.snapshotId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll the highlight into view when the passage or context changes
  useEffect(() => {
    markRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [snap, supportIdx, wide]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict') setNeedsResolve(true);
      setError(e instanceof ApiError ? e.message : 'That change could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  const decide = (decision: 'confirm' | 'reject' | 'dispute' | 'reopen') =>
    run(() => api(`/claims/${claim.id}/decision`, { body: { decision, revision: claim.revision } }));

  const stamp = STATUS_STAMP[claim.assertionStatus]!;
  const conflicts = claim.conflictWith.map((id) => claimsById.get(id)).filter(Boolean) as ClaimItem[];

  return (
    <div className="sheet">
      <div className="border-b hairline px-5 py-4">
        <p className="eyebrow">{PREDICATE_LABEL[claim.predicate] ?? claim.predicate}</p>
        <h2 className="mt-1 text-[20px] font-semibold leading-snug">{claim.valueText}</h2>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className={`stamp ${stamp.cls}`}>{stamp.label}</span>
          <span>{VERIFICATION_LABEL[claim.verification] ?? claim.verification}</span>
        </p>
        {Array.isArray((claim.value as { needsConfirmation?: string[] }).needsConfirmation) && (
          <div className="mt-3">
            <Note tone="warning" title="Observed, not attributed">
              This was seen in the repository. Confirm yourself what you personally did:{' '}
              {(claim.value as { needsConfirmation: string[] }).needsConfirmation.join(', ')}.
            </Note>
          </div>
        )}
      </div>

      <div className="px-5 py-4">
        <h3 className="eyebrow">Where this came from</h3>
        {claim.supports.length === 0 && <p className="mt-2 text-sm text-muted">No source link.</p>}
        {claim.supports.length > 1 && (
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Sources supporting this fact">
            {claim.supports.map((s, i) => (
              <li key={s.spanId ?? 'attested'}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  aria-pressed={i === supportIdx}
                  onClick={() => setSupportIdx(i)}
                >
                  {s.sourceTitle ?? 'Candidate statement'}
                </button>
              </li>
            ))}
          </ul>
        )}
        {support && support.spanId === null && (
          <p className="mt-2 text-sm text-muted">Written by the candidate; there is no document behind it.</p>
        )}
        {support?.spanId && (
          <div className="thread mt-3">
            <p className="thread-node text-sm font-semibold" data-active="true">
              {support.sourceTitle}
              <span className="ml-2 font-normal text-muted">
                {support.path ? `${support.path} · ` : ''}
                {support.lineStart ? `line ${support.lineStart}` : ''}
              </span>
            </p>
            {snapError && <InlineError>{snapError}</InlineError>}
            {!snap && !snapError && <p className="mt-2 text-sm text-muted">Loading source…</p>}
            {snap && support.startOffset !== null && support.endOffset !== null && (
              <SpanView text={snap.snapshot.text} support={support} wide={wide} markRef={markRef} />
            )}
            <button
              type="button"
              className="mt-2 text-xs text-accent underline underline-offset-2"
              onClick={() => setWide((w) => !w)}
            >
              {wide ? 'Show less context' : 'Show more context'}
            </button>
          </div>
        )}
      </div>

      {conflicts.length > 0 && (
        <div className="border-t hairline px-5 py-4">
          <h3 className="eyebrow flex items-center gap-1.5">
            <Scale size={13} aria-hidden /> Conflicts with
          </h3>
          <ul className="mt-2 space-y-2">
            {conflicts.map((o) => (
              <li key={o.id} className="text-sm">
                <button
                  type="button"
                  className="text-left underline underline-offset-2 hover:text-accent"
                  onClick={() => onSelect(o.id)}
                >
                  {o.valueText}
                </button>
                <span className="text-muted"> · {o.supports[0]?.sourceTitle ?? 'Candidate statement'}</span>
              </li>
            ))}
          </ul>
          {canWrite && (
            <button
              type="button"
              className="btn btn-accent btn-sm mt-3"
              disabled={busy}
              onClick={() => run(() => api(`/claims/${claim.id}/resolve`, { body: {} }))}
            >
              Keep this version and supersede the others
            </button>
          )}
        </div>
      )}

      {canWrite && (
        <div className="border-t hairline px-5 py-4">
          {editing ? (
            <form
              className="space-y-3"
              action={(f) =>
                run(async () => {
                  await api(`/claims/${claim.id}`, {
                    method: 'PATCH',
                    body: { revision: claim.revision, valueText: f.get('valueText') },
                  });
                  setEditing(false);
                })
              }
            >
              <label className="label" htmlFor={editId}>
                Wording (becomes your own statement)
              </label>
              <textarea
                id={editId}
                name="valueText"
                defaultValue={claim.valueText}
                rows={3}
                maxLength={2000}
                required
                className="field resize-y"
              />
              <div className="flex gap-2">
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  {busy && <LoaderCircle size={14} className="animate-spin" aria-hidden />} Save wording
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              {claim.assertionStatus !== 'confirmed' && claim.assertionStatus !== 'superseded' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => decide('confirm')}
                >
                  <Check size={15} aria-hidden /> Confirm
                </button>
              )}
              {claim.assertionStatus !== 'disputed' &&
                claim.assertionStatus !== 'rejected' &&
                claim.assertionStatus !== 'superseded' && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={busy}
                    onClick={() => decide('dispute')}
                  >
                    <Flag size={15} aria-hidden /> Dispute
                  </button>
                )}
              {claim.assertionStatus !== 'rejected' && claim.assertionStatus !== 'superseded' && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => decide('reject')}
                >
                  <X size={15} aria-hidden /> Reject
                </button>
              )}
              {(claim.assertionStatus === 'rejected' ||
                claim.assertionStatus === 'disputed' ||
                claim.assertionStatus === 'confirmed') && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => decide('reopen')}
                >
                  <RotateCcw size={15} aria-hidden /> Reopen
                </button>
              )}
              {claim.assertionStatus !== 'superseded' && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => setEditing(true)}
                >
                  <Pencil size={15} aria-hidden /> Edit wording
                </button>
              )}
            </div>
          )}
          <div aria-live="polite" className="mt-3">
            {error && <InlineError>{error}</InlineError>}
            {needsResolve && conflicts.length === 0 && (
              <p className="text-sm text-muted">Reload the page to see the conflicting fact.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SpanView({
  text,
  support,
  wide,
  markRef,
}: {
  text: string;
  support: SupportItem;
  wide: boolean;
  markRef: React.RefObject<HTMLElement | null>;
}) {
  const start = support.startOffset!;
  const end = support.endOffset!;
  const w = wide ? WINDOW * 6 : WINDOW;
  const from = Math.max(0, start - w);
  const to = Math.min(text.length, end + w);
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard-reachable (WCAG 2.1.1)
      tabIndex={0}
      aria-label="Source text with the supporting passage highlighted"
      className="mt-2 max-h-[360px] overflow-auto border hairline bg-canvas p-3 scroll-quiet"
    >
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-ink">
        {from > 0 && '… '}
        {text.slice(from, start)}
        <mark
          ref={markRef}
          className="rounded-[2px] bg-accent-soft px-0.5 text-ink underline decoration-accent decoration-2 underline-offset-2"
        >
          {text.slice(start, end)}
        </mark>
        {text.slice(end, to)}
        {to < text.length && ' …'}
      </pre>
    </section>
  );
}
