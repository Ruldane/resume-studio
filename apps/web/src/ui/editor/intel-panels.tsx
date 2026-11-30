'use client';

import type { DocumentReview, ReviewDimension, ReviewFinding } from '@resume-studio/domain';
import { AlertOctagon, AlertTriangle, ArrowRight, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ClaimChip } from './review-tray';
import {
  LEDGER_LABEL,
  LEDGER_STATUSES,
  type LedgerEntryView,
  type LedgerResponse,
  type LedgerStatus,
} from './review-types';
import { useEditor } from './store';

const SEV_ICON = { blocker: AlertOctagon, warning: AlertTriangle, info: Info } as const;
const SEV_CLASS = { blocker: 'text-danger', warning: 'text-warning', info: 'text-muted' } as const;
const SEV_LABEL = { blocker: 'Blocking', warning: 'Warning', info: 'Note' } as const;

type Loaded<T> =
  | { state: 'loading' }
  | { state: 'unavailable' }
  | { state: 'error'; message: string }
  | { state: 'ready'; data: T };

/** GET with quiet handling of 404 (route not deployed yet). Refetches after each saved revision. */
function useServerData<T>(path: string): Loaded<T> {
  const savedTick = useEditor((s) => s.savedTick);
  const [res, setRes] = useState<Loaded<T>>({ state: 'loading' });
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const data = await api<T>(path, { signal });
        setRes({ state: 'ready', data });
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
        if (e instanceof ApiError && e.status === 404) setRes({ state: 'unavailable' });
        else setRes({ state: 'error', message: e instanceof ApiError ? e.message : 'Could not load this.' });
      }
    },
    [path],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedTick refetches after each saved revision
  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    return () => ctl.abort();
  }, [load, savedTick]);
  return res;
}

function Unavailable({ what }: { what: string }) {
  return (
    <Note title={`${what} is not available yet`}>
      This server does not provide it yet. Nothing is wrong with your document.
    </Note>
  );
}

/* ───────────────────────────── Ledger ───────────────────────────── */

const STATUS_CLASS: Record<LedgerStatus, string> = {
  retained: 'stamp-success',
  rephrased: 'stamp-muted',
  moved: 'stamp-muted',
  added: 'stamp-accent',
  omitted_justified: 'stamp-copper',
  omitted_needs_review: 'stamp-danger',
  condensed_lost_detail: 'stamp-warning',
};

const SHOWN = 40;

function EntryRow({ e, candidateId }: { e: LedgerEntryView; candidateId: string }) {
  return (
    <li className="space-y-1 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`stamp ${STATUS_CLASS[e.status]}`}>{LEDGER_LABEL[e.status]}</span>
        {e.critical && <span className="stamp stamp-copper">Critical for a requirement</span>}
        <ClaimChip candidateId={candidateId} claimId={e.claimId} />
      </div>
      {(e.fromSection || e.toSection) && e.fromSection !== e.toSection && (
        <p className="numeral text-xs text-muted">
          {e.fromSection ?? 'none'} <ArrowRight size={11} className="inline" aria-label="to" />{' '}
          {e.toSection ?? 'removed'}
        </p>
      )}
      <p className="text-muted [overflow-wrap:anywhere]">{e.note}</p>
      {e.justification && (
        <p className="border-l-2 border-copper pl-2">
          <span className="eyebrow !mb-0 mr-1">Reason</span>
          {e.justification}
        </p>
      )}
      {(e.lostTerms.length > 0 || e.lostNumbers.length > 0) && (
        <p className="text-warning">
          <span className="eyebrow !mb-0 mr-1">Detail lost</span>
          {[...e.lostTerms, ...e.lostNumbers].join(', ')}
        </p>
      )}
    </li>
  );
}

export function LedgerPanel({ documentId, candidateId }: { documentId: string; candidateId: string }) {
  const res = useServerData<LedgerResponse>(`/documents/${documentId}/ledger`);
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState<LedgerStatus | 'all'>('all');

  if (res.state === 'loading') return <div className="h-24 skeleton" />;
  if (res.state === 'unavailable') return <Unavailable what="The omission ledger" />;
  if (res.state === 'error') return <InlineError>{res.message}</InlineError>;
  const { ledger } = res.data;
  if (!ledger) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted">
          The omission ledger compares a tailored resume with the document it was forked from. This document
          has no base to compare against, so there is nothing to report.
        </p>
      </div>
    );
  }
  const entries = ledger.entries.filter((e) => filter === 'all' || e.status === filter);
  const visible = all ? entries : entries.slice(0, SHOWN);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Every relevant fact in the base document, and what happened to it here. Counts are context, not a
        quality score.
      </p>

      {ledger.blockers.length > 0 ? (
        <section aria-label="Blockers" className="border-l-2 border-danger bg-danger/5 p-3">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-danger">
            <ShieldAlert size={15} aria-hidden /> {ledger.blockers.length} blocker
            {ledger.blockers.length === 1 ? '' : 's'}
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            Support for a critical requirement was removed without other coverage. Restore it, or change the
            strategy explicitly. A justification cannot waive this.
          </p>
          <ul className="mt-2 space-y-2 text-sm">
            {ledger.blockers.map((b) => (
              <li key={`${b.claimId}-${b.code}`} className="flex flex-wrap items-start gap-x-2 gap-y-1">
                <ClaimChip candidateId={candidateId} claimId={b.claimId} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{b.message}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 size={16} aria-hidden /> No blockers: every critical requirement keeps support.
        </p>
      )}

      {ledger.warnings.length > 0 && (
        <section aria-label="Specificity warnings" className="space-y-1.5">
          <h3 className="eyebrow">Specificity lost ({ledger.warnings.length})</h3>
          <ul className="space-y-1.5">
            {ledger.warnings.map((w) => (
              <li
                key={`${w.claimId}-${w.code}`}
                className="flex gap-2 rounded-sm border hairline p-2 text-sm"
              >
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0 flex-1">
                  {w.message}
                  <span className="ml-2 inline-block">
                    <ClaimChip candidateId={candidateId} claimId={w.claimId} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Counts by status">
        <h3 className="eyebrow">By status</h3>
        <dl className="mt-1 grid grid-cols-2 gap-1.5">
          {LEDGER_STATUSES.map((s) => (
            <div key={s} className="sheet flex items-center justify-between gap-2 px-2 py-1.5">
              <dt className="text-xs">{LEDGER_LABEL[s]}</dt>
              <dd className={`numeral text-base ${ledger.counts[s] ? '' : 'text-muted'}`}>
                {ledger.counts[s] ?? 0}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-label="Entries">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="eyebrow !mb-0">Facts ({entries.length})</h3>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            Show
            <select
              className="field !min-h-8 !w-auto !py-0 text-xs"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as LedgerStatus | 'all');
                setAll(false);
              }}
            >
              <option value="all">All</option>
              {LEDGER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LEDGER_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {entries.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nothing with this status.</p>
        ) : (
          <ul className="mt-1 divide-y divide-line border-y hairline">
            {visible.map((e) => (
              <EntryRow key={e.claimId} e={e} candidateId={candidateId} />
            ))}
          </ul>
        )}
        {entries.length > SHOWN && (
          <button type="button" className="btn btn-ghost btn-sm mt-2" onClick={() => setAll((a) => !a)}>
            {all ? 'Show fewer' : `Show all ${entries.length}`}
          </button>
        )}
      </section>
    </div>
  );
}

/* ───────────────────────────── Review ───────────────────────────── */

const DIM_LABEL: Record<ReviewDimension, string> = {
  parse: 'Parsing',
  english: 'English',
  completeness: 'Completeness',
  factual: 'Factual grounding',
  keywords: 'Keywords',
  hr: 'HR review (model)',
  technical: 'Technical review (model)',
};
const DIM_ORDER: ReviewDimension[] = [
  'factual',
  'completeness',
  'parse',
  'english',
  'keywords',
  'hr',
  'technical',
];
const SEV_RANK = { blocker: 0, warning: 1, info: 2 } as const;

function FindingItem({ f }: { f: ReviewFinding }) {
  const select = useEditor((s) => s.select);
  const Icon = SEV_ICON[f.severity];
  const target = f.blockId ?? f.entryId ?? f.sectionId ?? null;
  return (
    <li className="flex gap-2 rounded-sm border hairline p-2 text-sm">
      <Icon
        size={15}
        className={`mt-0.5 shrink-0 ${SEV_CLASS[f.severity]}`}
        aria-label={SEV_LABEL[f.severity]}
      />
      <span className="min-w-0 flex-1">
        <span className="[overflow-wrap:anywhere]">{f.message}</span>
        {f.suggestion && <span className="mt-1 block text-muted">Suggestion: {f.suggestion}</span>}
      </span>
      {target && (
        <button
          type="button"
          className="btn btn-ghost btn-sm !px-1.5 text-accent"
          onClick={() => select(target)}
        >
          Locate <ArrowRight size={13} aria-hidden />
        </button>
      )}
    </li>
  );
}

function TermList({ label, terms, tone }: { label: string; terms: string[]; tone: 'warning' | 'muted' }) {
  if (terms.length === 0) return null;
  return (
    <div>
      <p className="eyebrow">
        {label} <span className="numeral">({terms.length})</span>
      </p>
      <ul className="mt-1 flex flex-wrap gap-1.5">
        {terms.map((t) => (
          <li
            key={t}
            className={`stamp !normal-case ${tone === 'warning' ? 'stamp-warning' : 'stamp-muted'}`}
          >
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ReviewPanel({
  documentId,
  applicationId,
}: {
  documentId: string;
  applicationId: string | null;
}) {
  const qs = applicationId ? `?applicationId=${encodeURIComponent(applicationId)}` : '';
  const res = useServerData<DocumentReview>(`/documents/${documentId}/review${qs}`);

  if (res.state === 'loading') return <div className="h-24 skeleton" />;
  if (res.state === 'unavailable') return <Unavailable what="Document review" />;
  if (res.state === 'error') return <InlineError>{res.message}</InlineError>;
  const r = res.data;

  const model = r.modelReviews.flatMap((m) => m.findings.map((f) => ({ ...f, dimension: m.dimension })));
  const all = [...r.findings, ...model];
  const groups = DIM_ORDER.map((d) => ({
    d,
    items: all.filter((f) => f.dimension === d).sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]),
  })).filter((g) => g.items.length > 0);
  const counts = { blocker: 0, warning: 0, info: 0 };
  for (const f of all) counts[f.severity]++;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Findings, measured facts and honest limits for revision <span className="numeral">{r.revision}</span>.
        There is no overall score and no prediction of how an employer system will treat this file.
      </p>

      <dl className="grid grid-cols-3 gap-2 text-center">
        {(['blocker', 'warning', 'info'] as const).map((s) => (
          <div key={s} className="sheet py-2">
            <dt className="eyebrow">{SEV_LABEL[s]}</dt>
            <dd className={`numeral text-xl ${counts[s] ? SEV_CLASS[s] : 'text-muted'}`}>{counts[s]}</dd>
          </div>
        ))}
      </dl>

      {groups.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 size={16} aria-hidden /> No findings.
        </p>
      ) : (
        groups.map((g) => (
          <section key={g.d} aria-label={DIM_LABEL[g.d]} className="space-y-1.5">
            <h3 className="eyebrow">
              {DIM_LABEL[g.d]} <span className="numeral">({g.items.length})</span>
            </h3>
            <ul className="space-y-1.5">
              {g.items.map((f) => (
                <FindingItem key={`${g.d}-${f.id}`} f={f} />
              ))}
            </ul>
          </section>
        ))
      )}

      {r.parse && (
        <section aria-label="Parsing facts" className="space-y-2">
          <h3 className="eyebrow">Measured on the rendered PDF</h3>
          <dl className="grid grid-cols-2 gap-1.5">
            <div className="sheet px-2 py-1.5">
              <dt className="text-xs text-muted">Pages</dt>
              <dd className="numeral text-base">{r.parse.pages}</dd>
            </div>
            <div className="sheet px-2 py-1.5">
              <dt className="text-xs text-muted">Text recovered</dt>
              <dd className="numeral text-base">{Math.round(r.parse.recall * 1000) / 10}%</dd>
            </div>
          </dl>
          {r.parse.failures.length > 0 && (
            <div>
              <p className="eyebrow">Text not recovered</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm [overflow-wrap:anywhere]">
                {r.parse.failures.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          )}
          {r.parse.orderWarnings.length > 0 && (
            <div>
              <p className="eyebrow">Reading-order warnings</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm [overflow-wrap:anywhere]">
                {r.parse.orderWarnings.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-muted">
            These are measurements of this file&apos;s text layer, not a compatibility claim for any employer
            system.
          </p>
        </section>
      )}

      {r.keywords ? (
        <section aria-label="Keyword coverage" className="space-y-2">
          <h3 className="eyebrow">Job terms you can support</h3>
          <p className="text-sm">
            <span className="numeral text-lg">{r.keywords.presentTerms}</span> of{' '}
            <span className="numeral text-lg">{r.keywords.supportedTerms}</span> supported terms present
          </p>
          <TermList label="Supported but missing" terms={r.keywords.missingSupported} tone="warning" />
          <TermList label="No evidence on file" terms={r.keywords.unsupported} tone="muted" />
          {r.keywords.unsupported.length > 0 && (
            <p className="text-xs text-muted">
              Do not add the terms without evidence. Add the supporting fact to the candidate first, or leave
              them out.
            </p>
          )}
        </section>
      ) : (
        applicationId === null && (
          <p className="text-xs text-muted">
            Keyword coverage appears for resumes that belong to an application.
          </p>
        )
      )}

      {r.notes.length > 0 && (
        <section aria-label="Limits of this review" className="space-y-1.5">
          <h3 className="eyebrow">Limits</h3>
          <ul className="space-y-1.5">
            {r.notes.map((n) => (
              <li key={n}>
                <Note>{n}</Note>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
