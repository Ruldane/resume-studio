'use client';

/**
 * Profile "Documents & context": add a course page, certificate, talk, article, portfolio page or any document (file, link or
 * pasted text) with an optional statement in the candidate's own words. Skills read from a document are PROPOSED once and
 * reviewed here in one place (confirm all, pick, reject); confirming re-runs matching for the open applications and says what
 * changed. A link is fetched only when the candidate presses Add. Nothing is confirmed by the model.
 */
import {
  CircleCheck,
  CircleDashed,
  FileText,
  Link2,
  LoaderCircle,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { ApiError, api, pendingModelTasks } from '@/lib/api';
import { errorText, StateStamp, useApiData } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice } from '@/ui/model-task-notice';

type LearningType = 'course' | 'certificate' | 'talk' | 'article' | 'portfolio' | 'other';

interface Fact {
  claimId: string;
  kind: 'skill' | 'certification' | 'statement' | 'other';
  label: string;
  valueText: string;
  status: string;
  verification: string;
  quote: string | null;
}

interface ImpactApp {
  applicationId: string;
  jobTitle: string;
  company: string;
  status: string;
  improved: Array<{ requirementId: string; canonical: string; from: string; to: string }>;
  hasTailoredResume: boolean;
}
interface Impact {
  at: string;
  checked: number;
  applications: ImpactApp[];
  summary: string[];
}

interface Doc {
  id: string;
  title: string;
  origin: 'file' | 'url' | 'text';
  learningType: LearningType;
  url: string | null;
  filename: string | null;
  statement: string | null;
  completedOn: string | null;
  status: 'extracting' | 'awaiting_agent' | 'review' | 'done' | 'failed';
  message: string | null;
  counts: { proposed: number; confirmed: number; rejected: number };
  facts: Fact[];
  pendingTaskIds: string[];
  impact: Impact | null;
  createdAt: string;
}

interface Listing {
  items: Doc[];
  toReview: number;
}

const TYPES: Array<[LearningType, string]> = [
  ['course', 'Course or training'],
  ['certificate', 'Certificate'],
  ['talk', 'Talk or presentation'],
  ['article', 'Article'],
  ['portfolio', 'Portfolio or project page'],
  ['other', 'Other document'],
];
const TYPE_LABEL = Object.fromEntries(TYPES) as Record<LearningType, string>;
const ACCEPT = '.pdf,.docx,.txt,.md,.markdown';
const MAX_BYTES = 10 * 1024 * 1024;

const host = (u: string | null) => {
  try {
    return u ? new URL(u).hostname : null;
  } catch {
    return null;
  }
};

const statusStamp = (d: Doc) => {
  switch (d.status) {
    case 'review':
      return (
        <span className="stamp stamp-copper">
          <CircleDashed size={11} aria-hidden /> {d.counts.proposed} to review
        </span>
      );
    case 'done':
      return (
        <span className="stamp stamp-success">
          <CircleCheck size={11} aria-hidden /> Done
        </span>
      );
    case 'extracting':
      return (
        <span className="stamp stamp-muted">
          <LoaderCircle size={11} className="animate-spin" aria-hidden /> Extracting
        </span>
      );
    case 'awaiting_agent':
      return <StateStamp state="needs_confirmation" />;
    default:
      return (
        <span className="stamp stamp-danger">
          <ShieldAlert size={11} aria-hidden /> Failed
        </span>
      );
  }
};

export function ContextDocuments({ candidateId, canWrite }: { candidateId: string; canWrite: boolean }) {
  const base = `/candidates/${candidateId}/context-documents`;
  const { data, error, loading, reload } = useApiData<Listing>(base);
  const router = useRouter();
  const [waiting, setWaiting] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [impact, setImpact] = useState<Impact | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const sharedImpact =
    impact ??
    data?.items
      .map((d) => d.impact)
      .filter((i): i is Impact => !!i)
      .sort((a, b) => b.at.localeCompare(a.at))[0] ??
    null;

  /** Runs one action; true when it worked or is waiting for an external agent, false when it failed. */
  async function act<T>(key: string, fn: () => Promise<T>, after?: (r: T) => void): Promise<boolean> {
    setBusy(key);
    setProblem(null);
    try {
      const r = await fn();
      after?.(r);
      await reload();
      router.refresh();
      return true;
    } catch (e) {
      const ids = pendingModelTasks(e);
      if (ids) {
        setWaiting(ids);
        await reload();
        return true;
      }
      setProblem(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const toReviewFacts =
    data?.items.flatMap((d) =>
      d.facts.filter((f) => f.status === 'proposed').map((f) => ({ ...f, doc: d })),
    ) ?? [];

  const decide = (action: 'confirm' | 'reject', all: boolean) =>
    act(
      `${action}-${all ? 'all' : 'picked'}`,
      () =>
        api<{ decided: number; failed: Array<{ message: string }>; impact: Impact | null }>(
          `${base}/review`,
          {
            body: all ? { action, all: true } : { action, claimIds: [...picked] },
          },
        ),
      (r) => {
        setPicked(new Set());
        if (r.impact) setImpact(r.impact);
        if (r.failed.length > 0)
          setProblem(
            `${r.failed.length} fact${r.failed.length === 1 ? ' was' : 's were'} not updated: ${r.failed[0]!.message}`,
          );
      },
    );

  return (
    <section id="documents-context" aria-labelledby="ctx-h" className="sheet p-5 sm:p-6">
      <p className="eyebrow">Evidence beyond your CV</p>
      <h2 id="ctx-h" className="mt-1 font-display text-[22px] font-semibold leading-tight">
        Documents &amp; context
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Add a course, certificate, talk, article, portfolio page or any document. The skills it names are
        proposed once, you confirm them once, and then every application can use them. Nothing is confirmed
        for you.
      </p>

      {error && !data && (
        <div className="mt-4">
          <InlineError>{error}</InlineError>
        </div>
      )}
      {problem && (
        <div className="mt-4">
          <InlineError>{problem}</InlineError>
        </div>
      )}
      <div aria-live="polite">
        {waiting && (
          <div className="mt-4 max-w-[70ch]">
            <ModelTaskNotice
              taskIds={waiting}
              onDone={(o) => {
                setWaiting(null);
                if (o && !o.ok && o.message) setProblem(o.message);
                void reload();
                router.refresh();
              }}
            />
          </div>
        )}
      </div>

      {canWrite && <AddForm base={base} busy={busy === 'add'} onSubmit={(run) => act('add', run)} />}

      {toReviewFacts.length > 0 && (
        <fieldset className="mt-6 border-t hairline pt-5">
          <legend className="eyebrow">
            Review · {toReviewFacts.length} fact{toReviewFacts.length === 1 ? '' : 's'} to confirm
          </legend>
          <p className="mt-1 text-sm text-muted">
            Read from your documents. Each one points at the exact line it came from. Confirm what is true;
            reject the rest.
          </p>
          <ul className="mt-3 divide-y divide-line border-y hairline">
            {toReviewFacts.map((f) => {
              const id = `fact-${f.claimId}`;
              return (
                <li key={f.claimId} className="flex items-start gap-3 py-3">
                  <input
                    id={id}
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                    checked={picked.has(f.claimId)}
                    disabled={!canWrite}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(f.claimId);
                      else next.delete(f.claimId);
                      setPicked(next);
                    }}
                  />
                  <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block text-sm font-semibold [overflow-wrap:anywhere]">
                      {f.valueText}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">
                      {f.kind === 'statement'
                        ? 'Your statement'
                        : f.kind === 'certification'
                          ? 'Credential'
                          : 'Skill'}{' '}
                      · from {f.doc.title}
                    </span>
                    {f.quote && f.kind !== 'statement' && (
                      <q className="mt-1 block border-l-2 border-accent pl-2 text-xs text-muted [overflow-wrap:anywhere]">
                        {f.quote}
                      </q>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
          {canWrite && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-accent"
                disabled={busy !== null}
                onClick={() => void decide('confirm', true)}
              >
                {busy === 'confirm-all' ? (
                  <LoaderCircle size={15} className="animate-spin" aria-hidden />
                ) : null}
                Confirm all ({toReviewFacts.length})
              </button>
              <button
                type="button"
                className="btn btn-outline"
                disabled={busy !== null || picked.size === 0}
                onClick={() => void decide('confirm', false)}
              >
                Confirm selected ({picked.size})
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null || picked.size === 0}
                onClick={() => void decide('reject', false)}
              >
                Reject selected
              </button>
            </div>
          )}
        </fieldset>
      )}

      {sharedImpact && <ImpactPanel impact={sharedImpact} />}

      <div className="mt-6 border-t hairline pt-5">
        <h3 className="eyebrow">Your documents</h3>
        {loading && !data && <p className="mt-2 text-sm text-muted">Loading…</p>}
        {data && data.items.length === 0 && (
          <p className="mt-2 text-sm text-muted">
            Nothing added yet. A completed course or a certificate is a good first one.
          </p>
        )}
        <ul className="mt-2 space-y-3">
          {data?.items.map((d) => (
            <li key={d.id} className="rounded-[var(--radius-sm)] border border-line bg-surface p-3 sm:p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold [overflow-wrap:anywhere]">{d.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    <span>{TYPE_LABEL[d.learningType]}</span>
                    <span aria-hidden>·</span>
                    {d.origin === 'url' ? (
                      <span className="inline-flex items-center gap-1">
                        <Link2 size={12} aria-hidden /> {host(d.url) ?? 'link'}
                      </span>
                    ) : d.origin === 'file' ? (
                      <span className="inline-flex items-center gap-1">
                        <FileText size={12} aria-hidden /> {d.filename}
                      </span>
                    ) : (
                      <span>Pasted text</span>
                    )}
                    <span aria-hidden>·</span>
                    <time dateTime={d.createdAt}>
                      {new Date(d.createdAt).toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </time>
                  </p>
                </div>
                {statusStamp(d)}
              </div>
              {d.statement && (
                <p className="mt-2 text-sm [overflow-wrap:anywhere]">
                  <span className="text-muted">You wrote:</span> &ldquo;{d.statement}&rdquo;
                  {d.completedOn ? <span className="text-muted"> · {d.completedOn}</span> : null}
                </p>
              )}
              <p className="mt-2 text-xs text-muted">
                {d.counts.confirmed} confirmed · {d.counts.proposed} to review · {d.counts.rejected} rejected
              </p>
              {d.message && <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">{d.message}</p>}
              {d.status === 'awaiting_agent' && d.pendingTaskIds.length > 0 && !waiting && (
                <div className="mt-2">
                  <ModelTaskNotice
                    taskIds={d.pendingTaskIds}
                    compact
                    onDone={(o) => {
                      if (o && !o.ok && o.message) setProblem(o.message);
                      void reload();
                      router.refresh();
                    }}
                  />
                </div>
              )}
              {canWrite && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {(d.status === 'failed' || d.status === 'awaiting_agent') && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void act(`extract-${d.id}`, () => api(`${base}/${d.id}/extract`, { body: {} }))
                      }
                    >
                      Read again
                    </button>
                  )}
                  {confirmRemove === d.id ? (
                    <>
                      <span className="text-xs text-muted">
                        Unconfirmed facts are deleted; {d.counts.confirmed} confirmed stay.
                      </span>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy !== null}
                        onClick={() =>
                          void act(
                            `rm-${d.id}`,
                            () => api(`${base}/${d.id}`, { method: 'DELETE' }),
                            () => setConfirmRemove(null),
                          )
                        }
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setConfirmRemove(null)}
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Remove ${d.title}`}
                      onClick={() => setConfirmRemove(d.id)}
                    >
                      <Trash2 size={14} aria-hidden /> Remove
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function AddForm({
  base,
  busy,
  onSubmit,
}: {
  base: string;
  busy: boolean;
  onSubmit: (run: () => Promise<unknown>) => Promise<boolean>;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'url' | 'text' | 'file'>('url');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState<LearningType>('course');
  const [title, setTitle] = useState('');
  const [statement, setStatement] = useState('');
  const [completedOn, setCompletedOn] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const ready = mode === 'url' ? url.trim().length > 0 : mode === 'text' ? text.trim().length >= 20 : !!file;

  async function submit() {
    setLocal(null);
    if (mode === 'file' && file && file.size > MAX_BYTES) {
      setLocal('Files can be at most 10 MB.');
      return;
    }
    const meta = {
      title: title.trim() || undefined,
      learningType: type,
      statement: statement.trim() || undefined,
      completedOn: completedOn || undefined,
    };
    const ok = await onSubmit(async () => {
      if (mode === 'file' && file) {
        const form = new FormData();
        form.set('file', file);
        for (const [k, v] of Object.entries(meta)) if (v) form.set(k, v);
        const res = await fetch(base, { method: 'POST', body: form, credentials: 'same-origin' });
        const json = (await res.json().catch(() => ({}))) as {
          status?: string;
          taskIds?: string[];
          message?: string;
          error?: { code?: string; message?: string; requestId?: string };
        };
        if (res.status === 202 && json.status === 'model_task_pending')
          throw new ApiError(
            202,
            'model_task_pending',
            json.message ?? 'Waiting for your external agent.',
            undefined,
            {
              taskIds: json.taskIds ?? [],
            },
          );
        if (!res.ok)
          throw new ApiError(
            res.status,
            json.error?.code ?? 'error',
            json.error?.message ?? 'The upload failed.',
          );
        return json;
      }
      return api(base, {
        body:
          mode === 'url' ? { origin: 'url', url: url.trim(), ...meta } : { origin: 'text', text, ...meta },
      });
    });
    if (!ok) return;
    setUrl('');
    setText('');
    setFile(null);
    setTitle('');
    setStatement('');
    setCompletedOn('');
    if (fileRef.current) fileRef.current.value = '';
    setOpen(false);
  }

  if (!open)
    return (
      <div className="mt-4">
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          <Upload size={15} aria-hidden /> Add a document
        </button>
      </div>
    );

  return (
    <form
      className="mt-5 space-y-4 rounded-[var(--radius-sm)] border border-line-strong p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void submit();
      }}
    >
      <fieldset>
        <legend className="label">What are you adding?</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {(
            [
              ['url', 'A link'],
              ['text', 'Pasted text'],
              ['file', 'A file'],
            ] as const
          ).map(([v, l]) => (
            <label key={v} className="inline-flex min-h-[32px] items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${uid}-mode`}
                value={v}
                checked={mode === v}
                onChange={() => setMode(v)}
                className="accent-[var(--accent)]"
              />
              {l}
            </label>
          ))}
        </div>
      </fieldset>

      {mode === 'url' && (
        <div>
          <label className="label" htmlFor={`${uid}-url`}>
            Address of the page
          </label>
          <input
            id={`${uid}-url`}
            className="field"
            type="url"
            inputMode="url"
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-describedby={`${uid}-url-help`}
          />
          <p id={`${uid}-url-help`} className="mt-1 text-xs text-muted">
            The page is fetched only when you press Add, and read as text. Pages that need a login cannot be
            read: paste their text instead.
          </p>
        </div>
      )}
      {mode === 'text' && (
        <div>
          <label className="label" htmlFor={`${uid}-text`}>
            Text (at least 20 characters)
          </label>
          <textarea
            id={`${uid}-text`}
            className="field min-h-[140px]"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      )}
      {mode === 'file' && (
        <div>
          <label className="label" htmlFor={`${uid}-file`}>
            File (PDF, DOCX, TXT or MD, up to 10 MB)
          </label>
          <input
            id={`${uid}-file`}
            ref={fileRef}
            className="field"
            type="file"
            accept={ACCEPT}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            aria-describedby={`${uid}-file-help`}
          />
          <p id={`${uid}-file-help`} className="mt-1 text-xs text-muted">
            Scanned images and photos are not read (no OCR). Paste the text of a certificate instead.
          </p>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-type`}>
            What is it?
          </label>
          <select
            id={`${uid}-type`}
            className="field"
            value={type}
            onChange={(e) => setType(e.target.value as LearningType)}
          >
            {TYPES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-title`}>
            Title (optional)
          </label>
          <input
            id={`${uid}-title`}
            className="field"
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
        <div>
          <label className="label" htmlFor={`${uid}-stmt`}>
            In your own words (optional)
          </label>
          <textarea
            id={`${uid}-stmt`}
            className="field min-h-[72px]"
            maxLength={1000}
            placeholder="I completed this course and built a small project with it."
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            aria-describedby={`${uid}-stmt-help`}
          />
          <p id={`${uid}-stmt-help`} className="mt-1 text-xs text-muted">
            Saved as a fact you attest yourself. Only write what is true.
          </p>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-date`}>
            Completed on (optional)
          </label>
          <input
            id={`${uid}-date`}
            className="field"
            type="date"
            value={completedOn}
            onChange={(e) => setCompletedOn(e.target.value)}
          />
        </div>
      </div>

      {local && <InlineError>{local}</InlineError>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-accent" disabled={!ready || busy}>
          {busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : null}
          Add
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ImpactPanel({ impact }: { impact: Impact }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function propose(applicationId: string) {
    setBusy(applicationId);
    setProblem(null);
    try {
      const r = await api<{ runId: string | null; reason?: string }>(
        `/applications/${applicationId}/tailor`,
        {
          body: {},
        },
      );
      if (r.runId) router.push(`/runs/${r.runId}`);
      else
        setProblem(
          'No AI provider or external agent is set up for drafting, so no update could be proposed.',
        );
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-6 border-t hairline pt-5" aria-live="polite">
      <h3 className="eyebrow">What changed in your applications</h3>
      <ul className="mt-2 space-y-1 text-sm">
        {impact.summary.map((l) => (
          <li key={l} className="flex gap-2">
            <CircleCheck size={15} className="mt-0.5 shrink-0 text-success" aria-hidden />
            <span>{l}</span>
          </li>
        ))}
      </ul>
      {impact.applications.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-y hairline">
          {impact.applications.map((a) => (
            <li key={a.applicationId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0 text-sm">
                <Link
                  href={`/applications/${a.applicationId}`}
                  className="font-semibold underline-offset-2 hover:underline"
                >
                  {a.jobTitle}
                  {a.company ? ` · ${a.company}` : ''}
                </Link>
                <p className="text-xs text-muted">
                  {a.improved.map((c) => `${c.canonical}: ${c.from} → ${c.to}`).join(' · ')}
                </p>
              </div>
              {a.hasTailoredResume && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy !== null}
                  onClick={() => void propose(a.applicationId)}
                >
                  {busy === a.applicationId ? (
                    <LoaderCircle size={14} className="animate-spin" aria-hidden />
                  ) : null}
                  New evidence available: propose an update
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <div className="mt-2">
          <InlineError>{problem}</InlineError>
        </div>
      )}
      {impact.applications.some((a) => a.hasTailoredResume) && (
        <div className="mt-3 max-w-[70ch]">
          <Note title="Nothing is edited automatically">
            Proposing an update starts the normal tailoring run. It only creates proposals that you accept or
            reject.
          </Note>
        </div>
      )}
    </div>
  );
}
