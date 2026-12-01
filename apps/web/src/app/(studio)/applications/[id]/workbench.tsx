'use client';

import {
  ArrowRightLeft,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleOff,
  LoaderCircle,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { AdvisorPanel } from '@/ui/advisor/advisor-panel';
import { PaperTabs } from '@/ui/copilot/common';
import { LetterPanel } from '@/ui/copilot/letter-panel';
import { PacketPanel } from '@/ui/copilot/packet-panel';
import { QuestionsPanel } from '@/ui/copilot/questions-panel';
import { ResumePanel } from '@/ui/copilot/resume-panel';
import { InlineError, Note } from '@/ui/feedback';
import { InterviewPanel } from '@/ui/interview/interview-panel';
import { JuryPanel } from '@/ui/jury/jury-panel';
import { ProofProjectButton } from '@/ui/proof/proof-projects';
import { ClaimSourceSpan } from './claim-source-hook';
import {
  ACTION_LABEL,
  GRADE_LABEL,
  GRADE_MEANING,
  GRADE_STAMP,
  type Grade,
  type MatchView,
  PRIORITY_LABEL,
  type Priority,
  type ReqView,
  STATUSES,
  VERIFICATION_LABEL,
} from './labels';
import { TailorPanel } from './tailor-panel';

const GRADE_ICON: Record<Grade, typeof CircleCheck> = {
  direct: CircleCheck,
  transferable: ArrowRightLeft,
  partial: CircleDashed,
  unknown: CircleHelp,
  missing: CircleOff,
  conflicting: TriangleAlert,
};

export interface WorkbenchProps {
  canWrite: boolean;
  application: { id: string; status: string; revision: number };
  candidate: { id: string; name: string; isDemo: boolean };
  profileTitle: string | null;
  job: {
    id: string;
    title: string;
    company: string;
    location: string | null;
    text: string;
    sourceUrl: string | null;
    fetchedAt: string;
    inputKind: string;
    textHash: string;
    facts: { salary: string | null; workMode: string | null; workAuthorization: string | null };
  };
  research: { id: string; excerpt: string; sourceType: string; url: string; pageTitle: string | null }[];
  requirements: ReqView[];
  matches: Record<string, MatchView | null>;
  ran: boolean;
  stale: boolean;
  alignment: {
    display: string;
    numerator: number;
    denominator: number;
    explanation: string;
    assessed: { count: number; total: number };
    unknown: number;
    conflicting: number;
    lowerBound: string;
    missingMustHaves: string[];
  };
  coverage: { display: string; explanation: string; source: string | null } | null;
  /** Offer overview card, rendered between the header and the tabs. */
  overview?: ReactNode;
}

export function GradeStamp({ grade }: { grade: Grade | null }) {
  if (!grade) {
    return <span className="stamp stamp-muted">Not matched</span>;
  }
  const Icon = GRADE_ICON[grade];
  return (
    <span className={`stamp ${GRADE_STAMP[grade]}`}>
      <Icon size={11} aria-hidden /> {GRADE_LABEL[grade]}
    </span>
  );
}

/** Splits the posting into plain and requirement-highlighted segments (earlier span wins on overlap). */
function segments(text: string, reqs: ReqView[]) {
  const spans = reqs
    .filter(
      (r) =>
        r.spanStart !== null && r.spanEnd !== null && r.spanEnd > r.spanStart && r.spanEnd <= text.length,
    )
    .map((r) => ({ id: r.id, start: r.spanStart as number, end: r.spanEnd as number, priority: r.priority }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { text: string; req?: { id: string; priority: Priority } }[] = [];
  let pos = 0;
  for (const s of spans) {
    if (s.start < pos) continue;
    if (s.start > pos) out.push({ text: text.slice(pos, s.start) });
    out.push({ text: text.slice(s.start, s.end), req: { id: s.id, priority: s.priority } });
    pos = s.end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos) });
  return out;
}

const MARK: Record<Priority, string> = {
  must: 'bg-[color-mix(in_oklab,var(--accent)_20%,transparent)] border-b-2 border-accent',
  preferred: 'bg-[color-mix(in_oklab,var(--copper)_16%,transparent)] border-b border-copper',
  other: 'bg-[color-mix(in_oklab,var(--ink)_7%,transparent)] border-b border-line-strong',
};

const TABS = [
  { id: 'brief', label: 'Brief' },
  { id: 'resume', label: 'Resume' },
  { id: 'letter', label: 'Letter' },
  { id: 'questions', label: 'Questions' },
  { id: 'packet', label: 'Packet' },
  { id: 'interview', label: 'Interview' },
  { id: 'advisor', label: 'Advisor' },
  { id: 'jury', label: 'Jury' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export function Workbench(p: WorkbenchProps) {
  const router = useRouter();
  const [tab, setTab] = useState<TabId>('brief');
  // Deep links such as /applications/<id>#letter open the matching tab.
  useEffect(() => {
    const h = window.location.hash.slice(1);
    const found = TABS.find((t) => t.id === h);
    if (found) setTab(found.id);
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inspectorRef = useRef<HTMLElement>(null);

  const selected = p.requirements.find((r) => r.id === selectedId) ?? null;
  const parts = useMemo(() => segments(p.job.text, p.requirements), [p.job.text, p.requirements]);

  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>) => {
      setBusy(key);
      setError(null);
      try {
        await fn();
        router.refresh();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Something went wrong.');
      } finally {
        setBusy(null);
      }
    },
    [router],
  );

  const select = useCallback((id: string, fromList: boolean) => {
    setSelectedId(id);
    // Keep the two ends of the thread in view: the highlighted line in the posting, and the inspector.
    requestAnimationFrame(() => {
      if (fromList)
        document.getElementById(`span-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      else if (window.matchMedia('(max-width: 1023px)').matches) {
        inspectorRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    });
  }, []);

  useEffect(() => {
    if (selectedId && !p.requirements.some((r) => r.id === selectedId)) setSelectedId(null);
  }, [p.requirements, selectedId]);

  const grouped = (['must', 'preferred', 'other'] as const).map((pr) => ({
    priority: pr,
    items: p.requirements.filter((r) => r.priority === pr),
  }));

  return (
    <>
      <header className="border-b hairline pb-6">
        <p className="eyebrow">
          Case file · {p.candidate.name}
          {p.candidate.isDemo && ' · synthetic'}
          {p.profileTitle && ` · lens: ${p.profileTitle}`}
        </p>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[34px] font-semibold leading-[1.05] sm:text-[44px]">
              {p.job.title || 'Untitled role'}
            </h1>
            <p className="mt-2 text-lg text-muted font-display italic">
              {p.job.company ? (
                <Link
                  href={`/companies/${encodeURIComponent(p.job.company)}?candidateId=${p.candidate.id}`}
                  className="underline decoration-line-strong underline-offset-4 hover:text-ink"
                  title="What was sent to this employer"
                >
                  {p.job.company}
                </Link>
              ) : null}
              {p.job.company && p.job.location ? ' · ' : ''}
              {p.job.location}
              {!p.job.company && !p.job.location && 'Employer and location not stated'}
            </p>
          </div>
          <StatusControl app={p.application} canWrite={p.canWrite} onError={setError} />
        </div>
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {p.job.facts.salary && <Fact label="Salary stated">{p.job.facts.salary}</Fact>}
          {p.job.facts.workMode && <Fact label="Work mode">{p.job.facts.workMode}</Fact>}
          <Fact label="Snapshot">
            {p.job.inputKind === 'url' ? 'Imported page text' : 'Pasted text'} ·{' '}
            <time dateTime={p.job.fetchedAt}>
              {new Date(p.job.fetchedAt).toLocaleDateString('en-GB', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </time>{' '}
            · <span className="font-mono text-xs">{p.job.textHash.slice(0, 8)}</span>
          </Fact>
        </dl>
        {p.job.facts.workAuthorization && (
          <div className="mt-4 max-w-[70ch]">
            <Note tone="warning" title="Work authorization and sponsorship">
              The posting says: &ldquo;{p.job.facts.workAuthorization}&rdquo; Resume Studio never answers this
              for the candidate; it must be confirmed by them for any application answer.
            </Note>
          </div>
        )}
      </header>

      {p.overview}

      <PaperTabs
        tabs={TABS}
        active={tab}
        idPrefix="app"
        onChange={(id) => {
          setTab(id);
          window.history.replaceState(null, '', `#${id}`);
        }}
      >
        {tab === 'resume' && <ResumePanel applicationId={p.application.id} />}
        {tab === 'letter' && <LetterPanel applicationId={p.application.id} canWrite={p.canWrite} />}
        {tab === 'questions' && <QuestionsPanel applicationId={p.application.id} canWrite={p.canWrite} />}
        {tab === 'packet' && <PacketPanel applicationId={p.application.id} canWrite={p.canWrite} />}
        {tab === 'interview' && <InterviewPanel applicationId={p.application.id} canWrite={p.canWrite} />}
        {tab === 'jury' && <JuryPanel applicationId={p.application.id} canWrite={p.canWrite} />}
        {tab === 'advisor' && (
          <AdvisorPanel
            applicationId={p.application.id}
            candidateName={p.candidate.name}
            canWrite={p.canWrite}
            onNavigate={(id) => {
              const found = TABS.find((t) => t.id === id);
              if (!found) return;
              setTab(found.id);
              window.history.replaceState(null, '', `#${found.id}`);
            }}
          />
        )}
        {tab === 'brief' && (
          <>
            {p.canWrite && <TailorPanel applicationId={p.application.id} ran={p.ran} />}

            <div className="mt-8 grid gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
              {/* Requirements */}
              <section aria-labelledby="req-h" className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 id="req-h" className="text-[24px] font-semibold">
                    Requirements
                  </h2>
                  {p.canWrite && (
                    <button
                      type="button"
                      className="btn btn-accent"
                      disabled={busy !== null || p.requirements.length === 0}
                      onClick={() =>
                        run('match', () => api(`/applications/${p.application.id}/matches`, { body: {} }))
                      }
                    >
                      {busy === 'match' ? (
                        <LoaderCircle size={16} className="animate-spin" aria-hidden />
                      ) : (
                        <Play size={16} aria-hidden />
                      )}
                      {p.ran ? 'Re-run matching' : 'Match against evidence'}
                    </button>
                  )}
                </div>
                {error && (
                  <div className="mt-3">
                    <InlineError>{error}</InlineError>
                  </div>
                )}
                {p.stale && (
                  <div className="mt-3">
                    <Note tone="warning" title="Evidence or requirements changed">
                      The stored grades are out of date. Re-run matching to refresh them.
                    </Note>
                  </div>
                )}

                <AlignmentPanel p={p} />

                {p.requirements.length === 0 ? (
                  <p className="mt-6 text-sm text-muted">
                    No requirements were found automatically. Add them below, or paste a posting with a clear
                    requirements section.
                  </p>
                ) : (
                  <div className="mt-6 space-y-7">
                    {grouped
                      .filter((g) => g.items.length)
                      .map((g) => (
                        <div key={g.priority}>
                          <h3 className="eyebrow">
                            {PRIORITY_LABEL[g.priority]} <span className="numeral">({g.items.length})</span>
                          </h3>
                          <ul className="mt-2 divide-y divide-line border-y hairline">
                            {g.items.map((r) => {
                              const m = p.matches[r.id];
                              const active = r.id === selectedId;
                              return (
                                <li key={r.id}>
                                  <button
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => select(r.id, true)}
                                    className={`flex w-full items-start justify-between gap-3 px-2 py-2.5 text-left transition-colors hover:bg-accent-soft/50 focus-visible:outline-2 focus-visible:outline-accent ${
                                      active ? 'bg-accent-soft/60' : ''
                                    }`}
                                  >
                                    <span className="min-w-0">
                                      <span className="block font-semibold leading-snug">{r.canonical}</span>
                                      <span className="mt-0.5 block text-sm text-muted [overflow-wrap:anywhere]">
                                        {r.phrase}
                                      </span>
                                    </span>
                                    <span className="shrink-0 pt-0.5">
                                      <GradeStamp grade={m?.grade ?? null} />
                                    </span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))}
                  </div>
                )}

                {p.canWrite && <AddRequirement jobId={p.job.id} busy={busy} run={run} />}
              </section>

              {/* Source-thread inspector */}
              <aside
                ref={inspectorRef}
                aria-labelledby="insp-h"
                className="min-w-0 scroll-mt-4 lg:sticky lg:top-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start"
              >
                <div className="sheet p-4 sm:p-5">
                  <p className="eyebrow">Source thread</p>
                  <h2 id="insp-h" className="mt-1 text-[22px] font-semibold">
                    Inspector
                  </h2>
                  {!selected ? (
                    <p className="mt-3 text-sm text-muted">
                      Select a requirement, or a highlighted line in the posting, to follow it from the job
                      text to the evidence that supports it.
                    </p>
                  ) : (
                    <Inspector
                      key={selected.id}
                      jobId={p.job.id}
                      req={selected}
                      match={p.matches[selected.id] ?? null}
                      text={p.job.text}
                      canWrite={p.canWrite}
                      busy={busy}
                      run={run}
                    />
                  )}
                  {selected &&
                    p.canWrite &&
                    p.matches[selected.id] &&
                    p.matches[selected.id]?.grade !== 'direct' && (
                      <div className="mt-5">
                        <ProofProjectButton
                          key={selected.id}
                          candidateId={p.candidate.id}
                          applicationId={p.application.id}
                          requirementId={selected.id}
                          skill={selected.canonical}
                        />
                      </div>
                    )}
                </div>
              </aside>

              {/* Job snapshot */}
              <section aria-labelledby="snap-h" className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 id="snap-h" className="text-[24px] font-semibold">
                    Posting snapshot
                  </h2>
                  <span className="eyebrow">Read-only text · untrusted</span>
                </div>
                <p className="mt-1 text-sm text-muted">
                  Highlights mark where each requirement was read from. Darker underline means must-have.
                </p>
                {p.job.sourceUrl && (
                  <p className="mt-1 break-all font-mono text-[11px] text-muted">Source: {p.job.sourceUrl}</p>
                )}
                <div className="sheet mt-4 max-h-[70vh] overflow-auto p-4 scroll-quiet">
                  <p className="whitespace-pre-wrap text-[14.5px] leading-[1.7] [overflow-wrap:anywhere]">
                    {parts.map((s, i) =>
                      s.req ? (
                        // biome-ignore lint/a11y/useSemanticElements: inline highlight inside running text cannot be a block button
                        <span
                          key={`${s.req.id}-${i}`}
                          id={`span-${s.req.id}`}
                          role="button"
                          tabIndex={0}
                          aria-pressed={s.req.id === selectedId}
                          aria-label={`Requirement: ${s.text}`}
                          onClick={() => select((s.req as { id: string }).id, false)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              select((s.req as { id: string }).id, false);
                            }
                          }}
                          className={`cursor-pointer rounded-[2px] px-0.5 focus-visible:outline-2 focus-visible:outline-accent ${MARK[s.req.priority]} ${
                            s.req.id === selectedId ? 'ring-2 ring-accent' : ''
                          }`}
                        >
                          {s.text}
                        </span>
                      ) : (
                        // biome-ignore lint/suspicious/noArrayIndexKey: positional text segments between highlights
                        <span key={`t-${i}`}>{s.text}</span>
                      ),
                    )}
                  </p>
                </div>

                <ResearchPanel p={p} run={run} busy={busy} />
              </section>
            </div>
          </>
        )}
      </PaperTabs>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function AlignmentPanel({ p }: { p: WorkbenchProps }) {
  const a = p.alignment;
  return (
    <div className="sheet mt-5 grid gap-4 p-4 sm:grid-cols-2">
      <div>
        <p className="eyebrow">Requirement alignment</p>
        <p className="mt-1 flex items-baseline gap-3">
          {/* Headline is the conservative bound (unknown counts as 0) so a few assessed items never look like 100%. */}
          <span className="numeral text-[40px] font-semibold leading-none">
            {p.ran ? a.lowerBound : 'N/A'}
          </span>
          <span className="text-sm text-muted">
            {p.ran
              ? `conservative · ${a.assessed.count} of ${a.assessed.total} requirements assessed`
              : 'Run matching to assess'}
          </span>
        </p>
        {p.ran && (
          <p className="mt-2 text-sm text-muted">
            <span className="numeral">{a.display}</span> on the assessed requirements only; {a.unknown}{' '}
            unknown, {a.conflicting} conflicting. Answering the open questions refines this. It is not a
            hiring or ATS prediction.
          </p>
        )}
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted underline-offset-2 hover:underline">
            How this is counted
          </summary>
          <p className="mt-1 text-muted">{a.explanation}</p>
        </details>
      </div>
      <div>
        <p className="eyebrow">Supported keyword coverage</p>
        <p className="mt-1 flex items-baseline gap-3">
          <span className="numeral text-[40px] font-semibold leading-none">
            {p.coverage?.display ?? 'N/A'}
          </span>
        </p>
        <p className="mt-2 text-sm text-muted">
          {p.coverage
            ? `Compared with ${p.coverage.source ?? 'a resume document'}.`
            : 'Needs a matched application and a resume document for this candidate.'}
        </p>
        {p.coverage && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-muted underline-offset-2 hover:underline">
              How this is counted
            </summary>
            <p className="mt-1 text-muted">{p.coverage.explanation}</p>
          </details>
        )}
      </div>
      <p className="text-xs text-muted sm:col-span-2">
        Diagnostics of evidence and wording only. They are not a prediction of hiring outcomes or of how any
        employer system will treat a document.
      </p>
    </div>
  );
}

function StatusControl({
  app,
  canWrite,
  onError,
}: {
  app: { id: string; status: string; revision: number };
  canWrite: boolean;
  onError: (m: string | null) => void;
}) {
  const router = useRouter();
  const id = useId();
  const [busy, setBusy] = useState(false);
  return (
    <div className="min-w-[180px]">
      <label className="label" htmlFor={id}>
        Status
      </label>
      <div className="flex items-center gap-2">
        <select
          id={id}
          className="field"
          value={app.status}
          disabled={!canWrite || busy}
          onChange={async (e) => {
            setBusy(true);
            onError(null);
            try {
              await api(`/applications/${app.id}`, {
                method: 'PATCH',
                body: { status: e.target.value, revision: app.revision },
              });
              router.refresh();
            } catch (err) {
              onError(err instanceof ApiError ? err.message : 'Could not update the status.');
            } finally {
              setBusy(false);
            }
          }}
        >
          {STATUSES.filter((s) => s !== 'applied' || app.status === 'applied').map((s) => (
            <option key={s} value={s}>
              {s[0]?.toUpperCase()}
              {s.slice(1)}
            </option>
          ))}
        </select>
        {busy && <LoaderCircle size={16} className="animate-spin text-muted" aria-label="Saving" />}
      </div>
    </div>
  );
}

function Inspector({
  jobId,
  req,
  match,
  text,
  canWrite,
  busy,
  run,
}: {
  jobId: string;
  req: ReqView;
  match: MatchView | null;
  text: string;
  canWrite: boolean;
  busy: string | null;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const hasSpan = req.spanStart !== null && req.spanEnd !== null;
  const ctxStart = hasSpan ? Math.max(0, (req.spanStart as number) - 150) : 0;
  const ctxEnd = hasSpan ? Math.min(text.length, (req.spanEnd as number) + 150) : 0;
  const [editing, setEditing] = useState(false);
  const [phrase, setPhrase] = useState(req.phrase);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pid = useId();

  return (
    <ol className="thread mt-4 space-y-6">
      <li className="thread-node" data-active="true">
        <p className="eyebrow">1 · In the posting</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className="font-semibold">{req.canonical}</span>
          <span className="stamp stamp-muted">{PRIORITY_LABEL[req.priority]}</span>
          <span className="stamp stamp-muted">weight {req.weight}</span>
        </div>
        {hasSpan ? (
          <blockquote className="mt-2 border-l-2 border-accent pl-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
            {ctxStart > 0 && '… '}
            {text.slice(ctxStart, req.spanStart as number)}
            <mark className="rounded-[2px] bg-[color-mix(in_oklab,var(--accent)_25%,transparent)] px-0.5 text-ink">
              {text.slice(req.spanStart as number, req.spanEnd as number)}
            </mark>
            {text.slice(req.spanEnd as number, ctxEnd)}
            {ctxEnd < text.length && ' …'}
          </blockquote>
        ) : (
          <p className="mt-2 text-sm text-muted">
            This requirement was written by you; it has no exact line in the posting.
          </p>
        )}
        <p className="mt-2 text-xs text-muted">
          Priority basis: {req.priorityEvidence || 'not recorded'}
          {req.overrideReason ? ` · override: ${req.overrideReason}` : ''}
        </p>
      </li>

      <li className="thread-node" data-active={!!match && match.evidence.length > 0}>
        <p className="eyebrow">2 · Candidate evidence</p>
        {!match ? (
          <p className="mt-1 text-sm text-muted">
            Not matched yet. Run matching to look for evidence from this candidate.
          </p>
        ) : match.evidence.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No claim in this candidate&apos;s evidence mentions it.</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {match.evidence.map((e) => (
              <li key={e.claimId} className="rounded-[var(--radius-sm)] border border-line bg-surface p-3">
                {e.claim ? (
                  <>
                    <p className="text-sm font-semibold [overflow-wrap:anywhere]">{e.claim.valueText}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                      {e.claim.entityLabel && <span>{e.claim.entityLabel}</span>}
                      <span className="stamp stamp-muted">{e.claim.assertionStatus}</span>
                      <span className="stamp stamp-muted">
                        {VERIFICATION_LABEL[e.claim.verification] ?? e.claim.verification}
                      </span>
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-muted">This claim is no longer available.</p>
                )}
                <p className="mt-2 text-xs text-muted">Why it matched: {e.why}</p>
                <ClaimSourceSpan claimId={e.claimId} />
              </li>
            ))}
          </ul>
        )}
      </li>

      <li className="thread-node" data-active={!!match}>
        <p className="eyebrow">3 · Grade and next step</p>
        {!match ? (
          <p className="mt-1 text-sm text-muted">Nothing graded yet.</p>
        ) : (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <GradeStamp grade={match.grade} />
              <span className="stamp stamp-muted">keyword: {match.keywordState}</span>
            </div>
            <p className="text-xs text-muted">{GRADE_MEANING[match.grade]}</p>
            <p className="text-sm">{match.rationale}</p>
            {match.action && (
              <p className="text-sm">
                <span className="font-semibold">{ACTION_LABEL[match.action] ?? match.action}</span>
                {match.placement && <span className="text-muted"> · place under {match.placement}</span>}
              </p>
            )}
            {match.question && (
              <div className="border-l-2 border-copper pl-3 text-sm">
                <p className="eyebrow !text-copper">Question for the candidate</p>
                <p className="mt-0.5">{match.question}</p>
              </div>
            )}
          </div>
        )}
      </li>

      {canWrite && (
        <li className="!pl-0">
          <div className="rounded-[var(--radius-sm)] border border-dashed border-line-strong p-3">
            <p className="eyebrow">Edit requirement</p>
            <div className="mt-2 grid gap-3">
              <div>
                <label className="label" htmlFor={`${pid}-prio`}>
                  Priority
                </label>
                <select
                  id={`${pid}-prio`}
                  className="field"
                  value={req.priority}
                  disabled={busy !== null}
                  onChange={(e) =>
                    run('prio', () =>
                      api(`/jobs/${jobId}/requirements/${req.id}`, {
                        method: 'PATCH',
                        body: { priority: e.target.value, overrideReason: 'Changed by you' },
                      }),
                    )
                  }
                >
                  {(['must', 'preferred', 'other'] as const).map((pr) => (
                    <option key={pr} value={pr}>
                      {PRIORITY_LABEL[pr]}
                    </option>
                  ))}
                </select>
              </div>
              {editing ? (
                <div>
                  <label className="label" htmlFor={`${pid}-phrase`}>
                    Wording
                  </label>
                  <input
                    id={`${pid}-phrase`}
                    className="field"
                    value={phrase}
                    maxLength={500}
                    onChange={(e) => setPhrase(e.target.value)}
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy !== null || !phrase.trim()}
                      onClick={() =>
                        run('phrase', async () => {
                          await api(`/jobs/${jobId}/requirements/${req.id}`, {
                            method: 'PATCH',
                            body: { phrase },
                          });
                          setEditing(false);
                        })
                      }
                    >
                      Save wording
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                      Cancel
                    </button>
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    Editing the wording detaches it from the highlighted line and clears its grade until you
                    re-run matching.
                  </p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(true)}>
                    Edit wording
                  </button>
                  {confirmDelete ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy !== null}
                        onClick={() =>
                          run('delete', () =>
                            api(`/jobs/${jobId}/requirements/${req.id}`, { method: 'DELETE' }),
                          )
                        }
                      >
                        <Trash2 size={14} aria-hidden /> Confirm delete
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setConfirmDelete(false)}
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setConfirmDelete(true)}
                    >
                      <Trash2 size={14} aria-hidden /> Delete
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </li>
      )}
    </ol>
  );
}

function AddRequirement({
  jobId,
  busy,
  run,
}: {
  jobId: string;
  busy: string | null;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const id = useId();
  const [phrase, setPhrase] = useState('');
  const [priority, setPriority] = useState<Priority>('must');
  return (
    <form
      className="mt-8 grid gap-3 border-t hairline pt-5 sm:grid-cols-[minmax(0,1fr)_160px_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (!phrase.trim()) return;
        void run('add', async () => {
          await api(`/jobs/${jobId}/requirements`, { body: { phrase: phrase.trim(), priority } });
          setPhrase('');
        });
      }}
    >
      <div>
        <label className="label" htmlFor={`${id}-p`}>
          Add a requirement
        </label>
        <input
          id={`${id}-p`}
          className="field"
          value={phrase}
          maxLength={500}
          onChange={(e) => setPhrase(e.target.value)}
          placeholder="e.g. Experience with vector databases"
        />
      </div>
      <div>
        <label className="label" htmlFor={`${id}-pr`}>
          Priority
        </label>
        <select
          id={`${id}-pr`}
          className="field"
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority)}
        >
          {(['must', 'preferred', 'other'] as const).map((pr) => (
            <option key={pr} value={pr}>
              {PRIORITY_LABEL[pr]}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="btn btn-outline" disabled={busy !== null || !phrase.trim()}>
        <Plus size={16} aria-hidden /> Add
      </button>
    </form>
  );
}

function ResearchPanel({
  p,
  run,
  busy,
}: {
  p: WorkbenchProps;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
  busy: string | null;
}) {
  const id = useId();
  const [note, setNote] = useState('');
  return (
    <div className="mt-10">
      <h2 className="text-[24px] font-semibold">Company notes</h2>
      <p className="mt-1 text-sm text-muted">
        Taken from this posting only, plus any note you add. Nothing else is crawled or looked up.
      </p>
      {p.research.length === 0 ? (
        <p className="mt-3 text-sm text-muted">The posting has no company section.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {p.research.map((r) => (
            <li key={r.id} className="sheet p-3">
              <p className="eyebrow">
                {r.sourceType === 'employer_stated' ? 'Stated by the employer' : 'Added by you'}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{r.excerpt}</p>
            </li>
          ))}
        </ul>
      )}
      {p.canWrite && (
        <form
          className="mt-4 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!note.trim()) return;
            void run('note', async () => {
              await api(`/jobs/${p.job.id}/company-notes`, { body: { note: note.trim() } });
              setNote('');
            });
          }}
        >
          <label className="label" htmlFor={id}>
            Add a note about the company
          </label>
          <textarea
            id={id}
            className="field"
            rows={3}
            maxLength={4000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div>
            <button type="submit" className="btn btn-outline" disabled={busy !== null || !note.trim()}>
              Save note
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
