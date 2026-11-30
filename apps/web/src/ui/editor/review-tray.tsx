'use client';

import {
  blockHash,
  type DocumentFinding,
  diffWords,
  findBlock,
  findEntry,
  findSection,
  type WordSegment,
} from '@resume-studio/documents';
import type { AnyDocument, ProposalOperation } from '@resume-studio/domain';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Info,
  LoaderCircle,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import {
  LEDGER_LABEL,
  LEDGER_STATUSES,
  type LedgerResponse,
  type LedgerView,
  type ProposalPreview,
  type ProposalRow,
} from './review-types';
import { useEditor } from './store';

/* ───────────────────────────── data ───────────────────────────── */

export interface ProposalsState {
  items: ProposalRow[] | null;
  error: string | null;
  reload: () => Promise<void>;
}

/** Loads the document's proposals; reloads after every saved revision so stale ones are noticed. */
export function useProposals(documentId: string): ProposalsState {
  const savedTick = useEditor((s) => s.savedTick);
  const [items, setItems] = useState<ProposalRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const r = await api<{ items: ProposalRow[] }>(`/documents/${documentId}/proposals`);
      setItems(r.items);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load proposed changes.');
    }
  }, [documentId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedTick re-checks proposals after each save
  useEffect(() => {
    void reload();
  }, [reload, savedTick]);
  return { items, error, reload };
}

/* ───────────────────────────── shared bits ───────────────────────────── */

/** A claim id as a link into the evidence index; opens in a new tab so the review context is kept. */
export function ClaimChip({ candidateId, claimId }: { candidateId: string; claimId: string }) {
  return (
    <Link
      href={`/candidates/${candidateId}/evidence?claim=${encodeURIComponent(claimId)}`}
      target="_blank"
      rel="noopener"
      className="stamp stamp-accent !normal-case hover:underline"
      aria-label={`Open supporting fact ${claimId.slice(0, 8)} in the evidence index (new tab)`}
    >
      <span className="numeral">{claimId.slice(0, 8)}</span>
      <ExternalLink size={10} aria-hidden />
    </Link>
  );
}

const SEV_ICON = { blocker: AlertOctagon, warning: AlertTriangle, info: Info } as const;
const SEV_CLASS = { blocker: 'text-danger', warning: 'text-warning', info: 'text-muted' } as const;

function Segments({ segs, keep }: { segs: WordSegment[]; keep: 'delete' | 'insert' }) {
  return (
    <>
      {segs.map((s, i) => {
        const key = `${i}-${s.op}`;
        if (s.op === 'equal') return <span key={key}>{s.text}</span>;
        if (s.op !== keep) return null;
        return keep === 'insert' ? (
          <ins key={key} className="bg-success/15 text-success no-underline">
            {s.text}
          </ins>
        ) : (
          <del key={key} className="bg-danger/10 text-danger">
            {s.text}
          </del>
        );
      })}
    </>
  );
}

function Snippet({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow">{label}</p>
      <p className="mt-0.5 whitespace-pre-wrap rounded-sm bg-canvas p-2 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
        {children}
      </p>
    </div>
  );
}

/* ───────────────────────────── operation → before/after ───────────────────────────── */

interface OpView {
  label: string;
  where: string;
  before: string | null;
  after: string | null;
  destructive: boolean;
  /** Set when the target changed (or vanished) since the proposal was made. */
  conflict: string | null;
}

function sectionLabel(doc: AnyDocument, id: string | undefined) {
  return id ? (findSection(doc, id)?.section.label ?? 'a section that no longer exists') : null;
}

function entryLabel(doc: AnyDocument, id: string | undefined) {
  const e = id ? findEntry(doc, id)?.entry : undefined;
  return e ? [e.title, e.organization].filter(Boolean).join(' · ') || 'Untitled entry' : null;
}

function whereOf(doc: AnyDocument, parts: { sectionId?: string; entryId?: string; area?: string }) {
  const bits = [
    parts.area === 'summary'
      ? 'Summary'
      : parts.area === 'headline'
        ? 'Headline'
        : parts.area === 'letter_body'
          ? 'Letter body'
          : null,
    sectionLabel(doc, parts.sectionId),
    entryLabel(doc, parts.entryId),
  ].filter(Boolean);
  return bits.join(' › ') || 'Document';
}

function describeOp(op: ProposalOperation, doc: AnyDocument): OpView {
  switch (op.op) {
    case 'replaceText':
    case 'removeBlock': {
      const ref = findBlock(doc, op.blockId);
      const gone = !ref;
      const edited = ref ? blockHash(ref.block) !== op.oldHash : false;
      const locked = ref?.effectiveLocked ?? false;
      return {
        label: op.op === 'replaceText' ? 'Rewrite text' : 'Remove text',
        where: ref
          ? whereOf(doc, {
              sectionId: ref.sectionId,
              entryId: ref.entryId,
              area: ref.container.area === 'entry' ? undefined : ref.container.area,
            })
          : 'Unknown location',
        before: ref?.block.text ?? null,
        after: op.op === 'replaceText' ? op.text : null,
        destructive: op.op === 'removeBlock',
        conflict: gone
          ? 'The target text no longer exists in this document.'
          : edited
            ? 'This text was edited after the proposal was made.'
            : locked
              ? 'This text is locked.'
              : null,
      };
    }
    case 'insertBlock': {
      const c = op.container;
      return {
        label: 'Add text',
        where: whereOf(doc, {
          area: c.area === 'entry' ? undefined : c.area,
          sectionId: c.area === 'entry' ? c.sectionId : undefined,
          entryId: c.area === 'entry' ? c.entryId : undefined,
        }),
        before: null,
        after: op.block.text,
        destructive: false,
        conflict: null,
      };
    }
    case 'addEntry': {
      const e = op.entry;
      const title = [e.title, e.organization].filter(Boolean).join(' · ');
      const lines = [...e.description, ...e.bullets].map((b) => `• ${b.text}`);
      return {
        label: 'Add entry',
        where: sectionLabel(doc, op.sectionId) ?? 'Unknown section',
        before: null,
        after: [title, ...lines].join('\n'),
        destructive: false,
        conflict: null,
      };
    }
    case 'moveSection': {
      const ref = findSection(doc, op.sectionId);
      return {
        label: 'Reorder section',
        where: ref?.section.label ?? 'Unknown section',
        before: ref ? `Position ${ref.index + 1}` : null,
        after: `Position ${op.toIndex + 1}`,
        destructive: false,
        conflict: ref ? null : 'This section no longer exists.',
      };
    }
    case 'setStyle': {
      const current = doc.kind === 'resume' ? (doc.style as unknown as Record<string, unknown>) : {};
      const fmt = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v));
      return {
        label: 'Change design',
        where: 'Design tokens (content is not affected)',
        before: Object.keys(op.patch)
          .map((k) => `${k}: ${fmt(current[k])}`)
          .join('\n'),
        after: Object.entries(op.patch)
          .map(([k, v]) => `${k}: ${fmt(v)}`)
          .join('\n'),
        destructive: false,
        conflict: null,
      };
    }
  }
}

const RISK_CLASS = { low: 'stamp-muted', medium: 'stamp-warning', high: 'stamp-danger' } as const;

function OpCard({
  op,
  index,
  doc,
  candidateId,
  checked,
  disabled,
  serverConflict,
  onToggle,
}: {
  op: ProposalOperation;
  index: number;
  doc: AnyDocument;
  candidateId: string;
  checked: boolean;
  disabled: boolean;
  serverConflict: string | null;
  onToggle: () => void;
}) {
  const uid = useId();
  const v = useMemo(() => describeOp(op, doc), [op, doc]);
  const conflict = v.conflict ?? serverConflict;
  const segs = useMemo(
    () => (v.before !== null && v.after !== null ? diffWords(v.before, v.after) : null),
    [v.before, v.after],
  );
  return (
    <li
      className={`rounded-sm border p-3 ${v.destructive ? 'border-danger/40' : 'hairline'} ${checked ? 'bg-accent-soft/30' : ''}`}
    >
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          id={`${uid}-cb`}
          className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
          checked={checked}
          disabled={disabled || conflict !== null}
          aria-describedby={`${uid}-why${conflict ? ` ${uid}-conflict` : ''}`}
          onChange={onToggle}
        />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor={`${uid}-cb`} className="text-sm font-semibold">
              <span className="numeral mr-1.5 text-muted">{index + 1}</span>
              {v.label}
            </label>
            <span className={`stamp ${RISK_CLASS[op.risk]}`}>Risk: {op.risk}</span>
            {v.destructive && (
              <span className="stamp stamp-danger">
                <Trash2 size={11} aria-hidden /> Deletes content
              </span>
            )}
          </div>
          <p className="eyebrow !mb-0 [overflow-wrap:anywhere]">{v.where}</p>

          {v.before !== null && (
            <Snippet label="Before">
              {segs ? <Segments segs={segs} keep="delete" /> : <del className="text-danger">{v.before}</del>}
            </Snippet>
          )}
          {v.after !== null && (
            <Snippet label={v.before === null ? 'Added' : 'After'}>
              {segs ? <Segments segs={segs} keep="insert" /> : <ins className="no-underline">{v.after}</ins>}
            </Snippet>
          )}

          <div
            id={`${uid}-why`}
            className={`border-l-2 pl-2.5 text-sm ${v.destructive ? 'border-danger' : 'border-line'}`}
          >
            <p className="eyebrow !mb-0">{v.destructive ? 'Why this content is removed' : 'Why'}</p>
            <p className="mt-0.5">{op.rationale}</p>
          </div>

          {(op.claimIds.length > 0 || op.requirementIds.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {op.claimIds.length > 0 && <span className="eyebrow !mb-0">Supported by</span>}
              {op.claimIds.map((c) => (
                <ClaimChip key={c} candidateId={candidateId} claimId={c} />
              ))}
              {op.requirementIds.length > 0 && (
                <span className="numeral text-xs text-muted">
                  · answers {op.requirementIds.length} requirement{op.requirementIds.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
          )}
          {op.claimIds.length === 0 && op.op !== 'moveSection' && op.op !== 'setStyle' && !v.destructive && (
            <p className="text-xs text-muted">No supporting fact is linked to this change.</p>
          )}

          {conflict && (
            <p id={`${uid}-conflict`} className="flex items-start gap-1.5 text-sm text-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span>{conflict} It cannot be applied until it is re-proposed.</span>
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

/* ───────────────────────────── preview result ───────────────────────────── */

function PreviewResult({ r, current }: { r: ProposalPreview; current: LedgerView | null }) {
  const deltas = r.ledger
    ? LEDGER_STATUSES.map((s) => ({
        s,
        before: current?.counts[s] ?? 0,
        after: r.ledger!.counts[s] ?? 0,
      })).filter((d) => d.before !== d.after || (!current && d.after > 0))
    : [];
  return (
    <section aria-label="Preview of the selection" className="sheet space-y-3 p-3">
      <p className="eyebrow">Preview, nothing written</p>
      {r.conflicts.length > 0 && (
        <div>
          <p className="text-sm font-semibold text-danger">
            {r.conflicts.length} change{r.conflicts.length === 1 ? '' : 's'} would be refused
          </p>
          <ul className="mt-1 space-y-1 text-sm">
            {r.conflicts.map((c) => (
              <li key={`${c.index}-${c.reason}`} className="flex gap-1.5">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden />
                <span>
                  <span className="numeral">#{c.index + 1}</span> {c.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.ledger && r.ledger.blockers.length > 0 && (
        <div className="border-l-2 border-danger pl-2.5">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-danger">
            <AlertOctagon size={14} aria-hidden /> Omission blockers if applied
          </p>
          <ul className="mt-1 space-y-1 text-sm">
            {r.ledger.blockers.map((b) => (
              <li key={`${b.claimId}-${b.code}`}>{b.message}</li>
            ))}
          </ul>
        </div>
      )}
      {r.ledger && r.ledger.warnings.length > 0 && (
        <ul className="space-y-1 text-sm">
          {r.ledger.warnings.map((w) => (
            <li key={`${w.claimId}-${w.code}`} className="flex gap-1.5">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden />
              <span>{w.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <p className="eyebrow">Ledger change</p>
        {!r.ledger ? (
          <p className="text-sm text-muted">No base document to compare against, so no omission ledger.</p>
        ) : deltas.length === 0 ? (
          <p className="text-sm text-muted">The ledger counts do not change.</p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-sm">
            {deltas.map((d) => (
              <li key={d.s} className="flex items-center gap-2">
                <span className="flex-1">{LEDGER_LABEL[d.s]}</span>
                <span className="numeral">
                  {d.before} <ArrowRight size={11} className="inline" aria-label="becomes" /> {d.after}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="eyebrow">Checks on the result</p>
        {r.findings.length === 0 ? (
          <p className="flex items-center gap-1.5 text-sm text-success">
            <CheckCircle2 size={14} aria-hidden /> No structural issues in the result.
          </p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {r.findings.map((f: DocumentFinding) => {
              const Icon = SEV_ICON[f.severity];
              return (
                <li key={f.id} className="flex gap-1.5">
                  <Icon
                    size={14}
                    className={`mt-0.5 shrink-0 ${SEV_CLASS[f.severity]}`}
                    aria-label={f.severity}
                  />
                  <span>{f.message}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

/* ───────────────────────────── proposal card ───────────────────────────── */

const ORIGIN_LABEL: Record<string, string> = {
  copilot: 'Copilot',
  workflow: 'Workflow run',
  external_agent: 'External agent',
  user: 'You',
};

function ProposalCard({
  p,
  documentId,
  candidateId,
  doc,
  revision,
  onResolved,
  onStale,
  announce,
}: {
  p: ProposalRow;
  documentId: string;
  candidateId: string;
  doc: AnyDocument;
  revision: number;
  onResolved: () => Promise<void>;
  onStale: (p: ProposalRow, currentRevision: number | null) => Promise<void>;
  announce: (m: string) => void;
}) {
  const replaceFromServer = useEditor((s) => s.replaceFromServer);
  const flush = useEditor((s) => s.flush);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<'preview' | 'apply' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ r: ProposalPreview; current: LedgerView | null } | null>(null);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);

  const behind = p.baseRevision !== revision;
  const accept = useMemo(() => [...picked].sort((a, b) => a - b), [picked]);
  const serverConflicts = useMemo(
    () => new Map((preview?.r.conflicts ?? []).map((c) => [c.index, c.reason])),
    [preview],
  );
  const removals = accept.filter((i) => p.operations[i]?.op === 'removeBlock').length;
  const selectable = p.operations
    .map((op, i) => ({ i, ok: describeOp(op, doc).conflict === null }))
    .filter((x) => x.ok)
    .map((x) => x.i);

  // The selection changed, so an older preview no longer describes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear the preview whenever the selection or document changes
  useEffect(() => {
    setPreview(null);
  }, [accept.join(','), revision]);

  const toggle = (i: number) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(i)) next.add(i);
      return next;
    });

  async function runPreview() {
    setBusy('preview');
    setError(null);
    setPreviewUnavailable(false);
    try {
      const r = await api<ProposalPreview>(`/proposals/${p.id}/preview`, { body: { accept } });
      const current = await api<LedgerResponse>(`/documents/${documentId}/ledger`)
        .then((l) => l.ledger)
        .catch(() => null);
      setPreview({ r, current });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setPreviewUnavailable(true);
      else setError(e instanceof ApiError ? e.message : 'Could not preview this selection.');
    } finally {
      setBusy(null);
    }
  }

  async function resolve(acceptIdx: number[]) {
    const rejecting = acceptIdx.length === 0;
    setBusy(rejecting ? 'reject' : 'apply');
    setError(null);
    try {
      await flush();
      const st = useEditor.getState();
      if (st.save === 'conflict' || st.save === 'error' || st.save === 'offline')
        throw new ApiError(0, 'unsaved', 'Your own edits are not saved yet. Resolve that first, then retry.');
      const res = await api<{
        status: string;
        document: { content: AnyDocument; draftRevision: number; status: 'draft' | 'approved' | 'archived' };
      }>(`/proposals/${p.id}/resolve`, { body: { accept: acceptIdx, baseRevision: st.revision } });
      if (!rejecting)
        replaceFromServer(res.document.content, res.document.draftRevision, res.document.status);
      announce(
        rejecting
          ? 'Proposal rejected. The document was not changed.'
          : `Applied ${acceptIdx.length} of ${p.operations.length} change${p.operations.length === 1 ? '' : 's'}. The document is now at revision ${res.document.draftRevision}.`,
      );
      setPicked(new Set());
      await onResolved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_revision') {
        const cur = (e.details as { currentRevision?: number } | undefined)?.currentRevision ?? null;
        await onStale(p, cur);
      } else setError(e instanceof ApiError ? e.message : 'Could not resolve this proposal.');
    } finally {
      setBusy(null);
    }
  }

  const disabled = busy !== null;
  return (
    <section aria-labelledby={`prop-${p.id}`} className="sheet p-3">
      <header>
        <p className="eyebrow">
          {ORIGIN_LABEL[p.origin] ?? p.origin} ·{' '}
          <time dateTime={p.createdAt}>
            {new Date(p.createdAt).toLocaleString('en-GB', {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </time>{' '}
          · <span className="numeral">made at rev {p.baseRevision}</span>
        </p>
        <h3 id={`prop-${p.id}`} className="mt-0.5 font-display text-[17px] font-semibold leading-snug">
          {p.summary}
        </h3>
        {p.runId && (
          <Link href={`/runs/${p.runId}`} className="text-xs text-accent underline underline-offset-2">
            Open the run that proposed this
          </Link>
        )}
      </header>

      {behind && (
        <div className="mt-2">
          <Note tone="warning" title="The document has moved on">
            This proposal was made at revision {p.baseRevision}; the document is at {revision}. Applying will
            be refused. Reject it, or ask for a fresh proposal.
          </Note>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled || behind}
          onClick={() => setPicked(new Set(selectable))}
        >
          Select all
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled || picked.size === 0}
          onClick={() => setPicked(new Set())}
        >
          Clear
        </button>
        <span className="numeral ml-auto text-xs text-muted" aria-live="polite">
          {picked.size} of {p.operations.length} selected
        </span>
      </div>

      <ol className="mt-2 space-y-2" aria-label="Proposed changes">
        {p.operations.map((op, i) => (
          <OpCard
            // biome-ignore lint/suspicious/noArrayIndexKey: operations are positional; the server resolves by index
            key={i}
            op={op}
            index={i}
            doc={doc}
            candidateId={candidateId}
            checked={picked.has(i)}
            disabled={disabled || behind}
            serverConflict={serverConflicts.get(i) ?? null}
            onToggle={() => toggle(i)}
          />
        ))}
      </ol>

      {previewUnavailable && (
        <div className="mt-3">
          <Note title="Preview is not available yet">
            This server does not offer a dry run for proposals yet. You can still apply; the document is
            checked again when you do.
          </Note>
        </div>
      )}
      {preview && (
        <div className="mt-3">
          <PreviewResult r={preview.r} current={preview.current} />
        </div>
      )}
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}

      <div className="mt-3 space-y-2 border-t hairline pt-3">
        {removals > 0 && (
          <p className="flex items-start gap-1.5 text-sm">
            <Trash2 size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden />
            <span>
              {removals} selected change{removals === 1 ? '' : 's'} delete{removals === 1 ? 's' : ''} content.
              The reason for each is shown above; read it before applying.
            </span>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={disabled || accept.length === 0}
            onClick={() => void runPreview()}
          >
            {busy === 'preview' ? (
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
            ) : (
              <FileSearch size={14} aria-hidden />
            )}
            Preview selection
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled || accept.length === 0 || behind}
            onClick={() => void resolve(accept)}
          >
            {busy === 'apply' ? (
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
            ) : (
              <Check size={14} aria-hidden />
            )}
            Apply selected{accept.length ? ` (${accept.length})` : ''}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => void resolve([])}
          >
            {busy === 'reject' ? (
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
            ) : (
              <X size={14} aria-hidden />
            )}
            Reject all
          </button>
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────────── tray ───────────────────────────── */

export function ReviewTray({
  documentId,
  candidateId,
  proposals,
}: {
  documentId: string;
  candidateId: string;
  proposals: ProposalsState;
}) {
  const doc = useEditor((s) => s.doc);
  const revision = useEditor((s) => s.revision);
  const replaceFromServer = useEditor((s) => s.replaceFromServer);
  const [message, setMessage] = useState('');
  const [rebase, setRebase] = useState<{
    proposalId: string;
    summary: string;
    revision: number | null;
  } | null>(null);
  const { items, error, reload } = proposals;

  const pending = (items ?? []).filter((p) => p.status === 'pending');
  const earlier = (items ?? []).filter((p) => p.status !== 'pending');

  const onResolved = useCallback(async () => {
    setRebase(null);
    await reload();
  }, [reload]);

  /** 409: reload the document and proposals; nothing is applied automatically. */
  const onStale = useCallback(
    async (p: ProposalRow, currentRevision: number | null) => {
      try {
        const d = await api<{
          content: AnyDocument;
          draftRevision: number;
          status: 'draft' | 'approved' | 'archived';
        }>(`/documents/${documentId}`);
        replaceFromServer(d.content, d.draftRevision, d.status);
        setRebase({ proposalId: p.id, summary: p.summary, revision: d.draftRevision });
      } catch {
        setRebase({ proposalId: p.id, summary: p.summary, revision: currentRevision });
      }
      setMessage('The document changed, so the proposal was not applied. Nothing was changed.');
      await reload();
    },
    [documentId, reload, replaceFromServer],
  );

  if (!doc) return null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Proposed edits never touch the document until you accept them. Each change shows what it replaces,
        why, and which supporting facts it rests on.
      </p>

      <div role="status" aria-live="polite" className="min-h-0 text-sm">
        {message && (
          <p className="flex items-start gap-1.5 border-l-2 border-accent pl-2.5">
            <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden />
            {message}
          </p>
        )}
      </div>

      {rebase && (
        <div role="alert" className="space-y-2 border-l-2 border-warning bg-warning/5 p-3 text-sm">
          <p className="flex items-center gap-1.5 font-semibold">
            <RefreshCw size={14} aria-hidden /> The document changed since this proposal was made
          </p>
          <p>
            &ldquo;{rebase.summary}&rdquo; was not applied.{' '}
            {rebase.revision !== null && <>The editor now shows revision {rebase.revision}. </>}
            Changes that still fit are listed below; any whose text has since changed are marked and cannot be
            selected. Review them again before applying.
          </p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRebase(null)}>
            Dismiss
          </button>
        </div>
      )}

      {error && <InlineError>{error}</InlineError>}
      {items === null && !error && <div className="h-24 skeleton" />}

      {items !== null && pending.length === 0 && (
        <p className="text-sm text-muted">
          No changes are waiting for review. When the copilot, a workflow or an external agent proposes edits,
          they appear here.
        </p>
      )}

      {pending.map((p) => (
        <ProposalCard
          key={p.id}
          p={p}
          documentId={documentId}
          candidateId={candidateId}
          doc={doc}
          revision={revision}
          onResolved={onResolved}
          onStale={onStale}
          announce={setMessage}
        />
      ))}

      {earlier.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">Earlier proposals ({earlier.length})</summary>
          <ul className="mt-2 divide-y divide-line border-y hairline">
            {earlier.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{p.summary}</span>
                <span className="stamp stamp-muted">{p.status.replace('_', ' ')}</span>
                {p.resolution && (
                  <span className="numeral text-xs text-muted">
                    {p.resolution.accepted.length} accepted · {p.resolution.rejected.length} rejected
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
