'use client';

import { CircleCheck, CircleDashed, CircleX, FileText, LoaderCircle, RotateCw, Square } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

export interface RunEventView {
  seq: number;
  type: string;
  stepId: string | null;
  payload: Record<string, unknown>;
  at: string;
}
export interface RunStepView {
  nodeId: string;
  attempt: number;
  state: string;
  model: string | null;
  output: unknown;
  error: { code: string; message: string } | null;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface RunView {
  id: string;
  candidateId: string;
  kind: string;
  state: string;
  request: string;
  documentId: string | null;
  provider: { label: string; providerType: string; model: string } | null;
  nodes: Array<{ id: string; kind: string; operation: string; label: string }>;
  usage: {
    modelCalls: number;
    toolCalls: number;
    repairCycles: number;
    inputTokens: number;
    outputTokens: number;
    activeMs: number;
  };
  budget: { maxModelCalls: number; maxToolCalls: number };
  error: { code: string; message: string; nodeId?: string | null } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface RunData {
  run: RunView;
  steps: RunStepView[];
  events: RunEventView[];
}

const STATE_LABEL: Record<string, { label: string; cls: string }> = {
  queued: { label: 'Queued', cls: 'stamp-muted' },
  running: { label: 'Running', cls: 'stamp-accent' },
  awaiting_input: { label: 'Waiting for you', cls: 'stamp-copper' },
  awaiting_model: { label: 'Waiting for your external agent', cls: 'stamp-copper' },
  awaiting_approval: { label: 'Needs review', cls: 'stamp-warning' },
  cancel_requested: { label: 'Cancelling', cls: 'stamp-warning' },
  cancelled: { label: 'Cancelled', cls: 'stamp-muted' },
  failed: { label: 'Failed', cls: 'stamp-danger' },
  completed: { label: 'Completed', cls: 'stamp-success' },
  skipped: { label: 'Skipped', cls: 'stamp-muted' },
};

const EVENT_LABEL: Record<string, string> = {
  'run.started': 'Run started',
  'step.started': 'Step started',
  'step.completed': 'Step completed',
  'step.failed': 'Step failed',
  'tool.started': 'Tool call',
  'tool.completed': 'Tool result',
  'proposal.created': 'Proposal created',
  'input.required': 'Waiting for your answer',
  'model.waiting': 'Waiting for your external agent',
  'approval.required': 'Review needed',
  'budget.warning': 'Budget limit',
  'run.completed': 'Run completed',
  'run.failed': 'Run failed',
  'run.cancelled': 'Run cancelled',
};

// awaiting_model stays polled: the run continues by itself once the external agent submits its output.
const ACTIVE = new Set(['queued', 'running', 'cancel_requested', 'awaiting_model']);

function brief(e: RunEventView): string {
  const p = e.payload as Record<string, unknown>;
  const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
  const n = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined);
  switch (e.type) {
    case 'step.started':
      return [s('operation'), s('model') && `model ${s('model')}`, n('attempt') && `attempt ${n('attempt')}`]
        .filter(Boolean)
        .join(' · ');
    case 'tool.started':
      return s('tool') ?? '';
    case 'tool.completed': {
      const ok = p.ok === true;
      const extra = ['claims', 'requirements', 'blocks', 'accepted', 'rejected']
        .filter((k) => typeof p[k] === 'number')
        .map((k) => `${k} ${p[k]}`)
        .join(', ');
      return `${s('tool') ?? 'tool'} ${ok ? 'ok' : `denied/failed (${s('code') ?? 'error'})`}${extra ? ` · ${extra}` : ''}`;
    }
    case 'step.completed':
      return p.skipped
        ? 'Skipped'
        : [
            s('model'),
            n('latencyMs') !== undefined && `${n('latencyMs')} ms`,
            n('calls') && `${n('calls')} call(s)`,
          ]
            .filter(Boolean)
            .join(' · ');
    case 'step.failed': {
      const err = p.error as { code?: string; message?: string } | undefined;
      return `${err?.code ?? 'error'}: ${err?.message ?? ''}${p.willRetry ? ' · will retry' : ''}`;
    }
    case 'proposal.created':
      return `${n('operations') ?? 0} edit(s) waiting for your review`;
    case 'input.required':
      return s('question') ?? '';
    case 'run.failed':
      return s('message') ?? '';
    case 'budget.warning':
      return s('message') ?? '';
    default:
      return '';
  }
}

function StepOutput({ step, documentId }: { step: RunStepView; documentId: string | null }) {
  const out = step.output as Record<string, unknown> | null;
  if (!out) return null;
  if (typeof out.text === 'string') {
    return <p className="mt-2 whitespace-pre-wrap text-sm">{out.text}</p>;
  }
  if ('proposalId' in out) {
    const rejected = (out.rejected as Array<{ blockId: string; reason: string }>) ?? [];
    return (
      <div className="mt-2 text-sm">
        {out.proposalId ? (
          <p>
            <FileText size={15} className="mr-1 inline" aria-hidden />
            Proposal with {String(out.accepted)} verified edit(s). Nothing was changed in the document.{' '}
            {documentId && (
              <Link href={`/documents/${documentId}?tab=changes`} className="underline underline-offset-2">
                Review in the document
              </Link>
            )}
          </p>
        ) : (
          <p className="text-muted">No edit passed the evidence checks, so no proposal was created.</p>
        )}
        {rejected.length > 0 && (
          <details className="mt-1">
            <summary className="cursor-pointer text-muted">
              {rejected.length} suggestion(s) not applied
            </summary>
            <ul className="mt-1 list-disc pl-5 text-[13px] text-muted">
              {rejected.map((r) => (
                <li key={`${r.blockId}-${r.reason}`}>
                  <span className="numeral">{r.blockId}</span>: {r.reason.replaceAll('_', ' ')}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    );
  }
  if (typeof out.question === 'string' && !('answer' in out)) return null;
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-muted">Output</summary>
      <pre className="numeral mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[12px]">
        {JSON.stringify(out, null, 2)}
      </pre>
    </details>
  );
}

export function RunTimeline({
  initial,
  candidateName,
  canWrite,
}: {
  initial: RunData;
  candidateName: string;
  canWrite: boolean;
}) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastSeq = useRef(initial.events.at(-1)?.seq ?? 0);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const { run } = data;

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const next = await api<RunData>(`/runs/${initial.run.id}?after=${lastSeq.current}`, { signal });
      setData((cur) => {
        const seen = new Set(cur.events.map((e) => e.seq));
        const events = [...cur.events, ...next.events.filter((e) => !seen.has(e.seq))];
        lastSeq.current = events.at(-1)?.seq ?? lastSeq.current;
        return { run: next.run, steps: next.steps, events };
      });
    },
    [initial.run.id],
  );

  useEffect(() => {
    if (!ACTIVE.has(run.state)) return;
    const ctl = new AbortController();
    const t = setInterval(() => {
      refresh(ctl.signal).catch(() => {
        /* transient: the next poll retries */
      });
    }, 1500);
    return () => {
      clearInterval(t);
      ctl.abort();
    };
  }, [run.state, refresh]);

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `${name} failed.`);
    } finally {
      setBusy(null);
    }
  }

  const waiting = useMemo(() => {
    if (run.state !== 'awaiting_input') return null;
    const step = data.steps.find((s) => s.state === 'awaiting_input');
    if (!step) return null;
    const q =
      (step.output as { question?: string } | null)?.question ?? 'The workflow needs an answer from you.';
    return { nodeId: step.nodeId, question: q };
  }, [run.state, data.steps]);

  const waitingNode = waiting?.nodeId;
  useEffect(() => {
    if (waitingNode) answerRef.current?.focus();
  }, [waitingNode]);

  const st = STATE_LABEL[run.state] ?? { label: run.state, cls: 'stamp-muted' };
  const elapsedMs = run.startedAt
    ? (run.finishedAt ? Date.parse(run.finishedAt) : Date.now()) - Date.parse(run.startedAt)
    : 0;
  const tokensKnown = run.usage.inputTokens > 0 || run.usage.outputTokens > 0;

  return (
    <div>
      <header className="border-b hairline pb-6">
        <p className="eyebrow">Run {candidateName ? `· ${candidateName}` : ''}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-[36px] font-semibold leading-[1.05]">{run.nodes[0]?.label ?? run.kind}</h1>
          <span className={`stamp ${st.cls}`} role="status" aria-live="polite">
            {ACTIVE.has(run.state) && <LoaderCircle size={12} className="animate-spin" aria-hidden />}{' '}
            {st.label}
          </span>
        </div>
        <p className="mt-2 max-w-[70ch] text-sm text-muted">{run.request}</p>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="eyebrow">Provider</dt>
            <dd className="numeral break-all">{run.provider ? `${run.provider.label}` : 'none'}</dd>
            {run.provider && <dd className="numeral break-all text-xs text-muted">{run.provider.model}</dd>}
          </div>
          <div>
            <dt className="eyebrow">Model calls</dt>
            <dd className="numeral">
              {run.usage.modelCalls} / {run.budget.maxModelCalls}
            </dd>
            <dd className="text-xs text-muted">{run.usage.toolCalls} tool calls</dd>
          </div>
          <div>
            <dt className="eyebrow">Tokens</dt>
            <dd className="numeral">
              {tokensKnown ? `${run.usage.inputTokens} in · ${run.usage.outputTokens} out` : 'unknown'}
            </dd>
            <dd className="text-xs text-muted">as reported by the provider</dd>
          </div>
          <div>
            <dt className="eyebrow">Elapsed</dt>
            <dd className="numeral">{run.startedAt ? `${Math.round(elapsedMs / 1000)} s` : 'not started'}</dd>
          </div>
        </dl>
        {canWrite && (
          <div className="mt-4 flex flex-wrap gap-2">
            {ACTIVE.has(run.state) && run.state !== 'cancel_requested' && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={busy !== null}
                onClick={() => act('Cancel', () => api(`/runs/${run.id}/cancel`, { method: 'POST' }))}
              >
                <Square size={14} aria-hidden /> Cancel run
              </button>
            )}
            {run.state === 'failed' && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy !== null}
                onClick={() => act('Resume', () => api(`/runs/${run.id}/resume`, { method: 'POST' }))}
              >
                <RotateCw size={14} aria-hidden /> Retry failed step
              </button>
            )}
            {(run.state === 'awaiting_input' || run.state === 'awaiting_approval') && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy !== null}
                onClick={() => act('Cancel', () => api(`/runs/${run.id}/cancel`, { method: 'POST' }))}
              >
                <Square size={14} aria-hidden /> Cancel run
              </button>
            )}
          </div>
        )}
        <div aria-live="polite" className="mt-3 min-h-5">
          {run.state === 'awaiting_model' && (
            <Note tone="info" title="Waiting for your external agent">
              Ask Claude Code or Codex to run the pending Resume Studio tasks. The run continues on its own
              once the agent submits a valid output; no API budget is spent. Pending tasks are listed in{' '}
              <Link href="/settings/ai-routing" className="underline">
                Settings &gt; AI routing
              </Link>
              .
            </Note>
          )}
          {error && <InlineError>{error}</InlineError>}
        </div>
      </header>

      {run.state === 'failed' && run.error && (
        <div className="mt-5">
          <Note tone="danger" title={`Step failed: ${run.error.code.replaceAll('_', ' ')}`}>
            {run.error.message} Completed steps are kept. Retrying runs the failed step as a new attempt and
            never repeats finished steps.
          </Note>
        </div>
      )}
      {run.state === 'awaiting_approval' && (
        <section className="sheet mt-5 p-4 sm:p-5" aria-labelledby="approval-h">
          <p className="eyebrow">Needs your review</p>
          <h2 id="approval-h" className="mt-1 font-display text-[20px] font-semibold">
            The run paused before continuing
          </h2>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            {run.error
              ? `${run.error.code.replaceAll('_', ' ')}: ${run.error.message}`
              : 'A step asked for a human decision.'}{' '}
            Nothing after this step has run. Retrying runs the step again as a new attempt; finished steps are
            kept and never repeated.
          </p>
          {canWrite && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy !== null}
                onClick={() => act('Resume', () => api(`/runs/${run.id}/resume`, { method: 'POST' }))}
              >
                <RotateCw size={14} aria-hidden /> Retry the step and continue
              </button>
              {run.documentId && (
                <Link href={`/documents/${run.documentId}?tab=changes`} className="btn btn-outline btn-sm">
                  <FileText size={14} aria-hidden /> Open the document
                </Link>
              )}
            </div>
          )}
        </section>
      )}
      {run.state === 'completed' && run.documentId && (
        <div className="mt-5">
          <Note tone="success" title="Run completed">
            Edits from this run are proposals, not changes.{' '}
            <Link
              href={`/documents/${run.documentId}?tab=changes`}
              className="font-semibold text-accent underline underline-offset-2"
            >
              Review the proposed changes in the document
            </Link>
            .
          </Note>
        </div>
      )}
      {run.state === 'cancelled' && (
        <div className="mt-5">
          <Note title="Cancelled">Completed steps and any proposals already created are preserved.</Note>
        </div>
      )}

      {waiting && canWrite && (
        <form
          className="sheet mt-5 p-4 sm:p-5"
          onSubmit={(e) => {
            e.preventDefault();
            const answer = answerRef.current?.value.trim() ?? '';
            void act('Answer', () =>
              api(`/runs/${run.id}/answer`, { body: { nodeId: waiting.nodeId, answer } }),
            );
          }}
        >
          <p className="eyebrow">Waiting for you</p>
          <label htmlFor="run-answer" className="mt-1 block font-display text-[20px] font-semibold">
            {waiting.question}
          </label>
          <p className="mt-1 text-sm text-muted">
            No provider request is open while this waits; the run continues when you answer.
          </p>
          <textarea
            id="run-answer"
            ref={answerRef}
            className="field mt-3 min-h-28"
            maxLength={8000}
            aria-describedby="run-answer-help"
            required
          />
          <p id="run-answer-help" className="mt-1 text-xs text-muted">
            Answer only with facts you can stand behind. Skipping leaves the question unanswered; the run
            continues without inventing an answer.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null}>
              Send answer
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy !== null}
              onClick={() =>
                act('Skip', () =>
                  api(`/runs/${run.id}/answer`, { body: { nodeId: waiting.nodeId, skip: true } }),
                )
              }
            >
              Skip this question
            </button>
          </div>
        </form>
      )}

      <section className="mt-8" aria-labelledby="steps-h">
        <h2 id="steps-h" className="text-[22px] font-semibold">
          Steps
        </h2>
        <ol className="mt-3 divide-y divide-line border-y hairline">
          {run.nodes.map((n, i) => {
            const attempts = data.steps.filter((s) => s.nodeId === n.id);
            const last = attempts.at(-1);
            const state = last?.state ?? 'queued';
            const label = STATE_LABEL[state] ?? { label: state, cls: 'stamp-muted' };
            const Icon = state === 'completed' ? CircleCheck : state === 'failed' ? CircleX : CircleDashed;
            return (
              <li key={n.id} className="py-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="numeral text-muted">{String(i + 1).padStart(2, '0')}</span>
                  <Icon
                    size={16}
                    className={
                      state === 'completed'
                        ? 'text-success'
                        : state === 'failed'
                          ? 'text-danger'
                          : 'text-muted'
                    }
                    aria-hidden
                  />
                  <span className="font-semibold">{n.label}</span>
                  <span className="numeral text-xs text-muted">
                    {n.kind} · {n.operation}
                  </span>
                  <span className={`stamp ${label.cls}`}>{label.label}</span>
                  {attempts.length > 1 && (
                    <span className="numeral text-xs text-muted">{attempts.length} attempts</span>
                  )}
                </div>
                {last?.error && (
                  <p className="mt-2 text-sm text-danger">
                    {last.error.code.replaceAll('_', ' ')}: {last.error.message}
                  </p>
                )}
                {last && last.state === 'completed' && <StepOutput step={last} documentId={run.documentId} />}
              </li>
            );
          })}
        </ol>
      </section>

      <section className="mt-8" aria-labelledby="events-h">
        <h2 id="events-h" className="text-[22px] font-semibold">
          Activity
        </h2>
        <p className="mt-1 text-sm text-muted">
          Observable actions only: no hidden reasoning, prompts or keys are recorded.
        </p>
        <ol className="mt-3 divide-y divide-line border-y hairline text-sm">
          {data.events.map((e) => (
            <li
              key={e.seq}
              className="grid grid-cols-[2.5rem_1fr] gap-x-3 py-2 sm:grid-cols-[2.5rem_9rem_1fr]"
            >
              <span className="numeral text-muted">{e.seq}</span>
              <span className="font-semibold">
                {EVENT_LABEL[e.type] ?? e.type}
                {e.stepId ? (
                  <span className="numeral ml-1 text-xs font-normal text-muted">{e.stepId}</span>
                ) : null}
              </span>
              <span className="col-span-2 text-muted sm:col-span-1 break-words">
                <time dateTime={e.at} className="numeral mr-2 text-xs">
                  {new Date(e.at).toLocaleTimeString('en-GB')}
                </time>
                {brief(e)}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
