'use client';

import { Check, ClipboardCopy, LoaderCircle, MessagesSquare, Play, Send } from 'lucide-react';
import Link from 'next/link';
import { type KeyboardEvent, useId, useState } from 'react';
import { ApiError, api, pendingModelTasks } from '@/lib/api';
import { Chip, errorText, useApiData } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice } from '@/ui/model-task-notice';

type Lang = 'en' | 'fr';
type Status = 'strong' | 'partial' | 'weak';
type StarPart = 'situation' | 'task' | 'action' | 'result';

interface Evaluation {
  supported: Array<{ statement: string; claimIds: string[] }>;
  unsupported: Array<{
    statement: string;
    issue: 'not_in_evidence' | 'exaggerated' | 'contradicts_evidence';
    note: string;
    proposedClaimId?: string;
  }>;
  missing: StarPart[];
  starRewrite: { situation: string; task: string; action: string; result: string; claimIds: string[] } | null;
  rewriteDropped: string | null;
  notes: string[];
  tips: string[];
}
interface Turn {
  id: string;
  position: number;
  targetType: string;
  targetLabel: string;
  question: string;
  answer: string | null;
  evaluation: Evaluation | null;
  status: Status | null;
}
interface Debrief {
  summary: string | null;
  note: string | null;
  recurringGaps: string[];
  practice: Array<{ position: number; suggestion: string }>;
  counts: { strong: number; partial: number; weak: number; unanswered: number };
  questions: Array<{
    position: number;
    topic: string;
    status: Status;
    supported: number;
    unsupported: number;
    missing: StarPart[];
  }>;
  recurring: { missingParts: Array<{ part: StarPart; count: number }> };
  factsToAdd: Array<{ position: number; index: number; statement: string; proposedClaimId: string | null }>;
}
interface Session {
  id: string;
  candidateId: string;
  language: Lang;
  status: 'active' | 'completed' | 'abandoned';
  plannedLength: number;
  skipped: Array<{ id: string; note: string }>;
  turns: Turn[];
  pending: Turn | null;
  allAnswered: boolean;
  debrief: Debrief | null;
}
interface ListView {
  candidateId: string;
  provider: { ready: boolean; label: string | null };
  items: Array<{
    id: string;
    language: Lang;
    focus: string;
    status: string;
    plannedLength: number;
    answered: number;
    createdAt: string;
  }>;
}

const LANG_LABEL: Record<Lang, string> = { en: 'English', fr: 'Français' };
const STAR_LABEL: Record<StarPart, string> = {
  situation: 'Situation',
  task: 'Task',
  action: 'Action',
  result: 'Result',
};
const ISSUE_LABEL = {
  not_in_evidence: 'Not in your confirmed facts',
  exaggerated: 'Stronger than your facts',
  contradicts_evidence: 'Conflicts with your facts',
} as const;
const STATUS_TONE = { strong: 'success', partial: 'warning', weak: 'danger' } as const;
const STATUS_LABEL = { strong: 'Strong', partial: 'Partial', weak: 'Needs work' } as const;
const FOCUS_LABEL: Record<string, string> = {
  mixed: 'Mixed',
  weak_points: 'Weak points',
  technical: 'Technical',
  behavioural: 'Behavioural',
};

function CopyButton({ text }: { text: string }) {
  const [ok, setOk] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className="btn btn-outline btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setOk('ok');
        } catch {
          setOk('fail');
        }
        setTimeout(() => setOk('idle'), 2500);
      }}
    >
      {ok === 'ok' ? <Check size={14} aria-hidden /> : <ClipboardCopy size={14} aria-hidden />}
      {ok === 'ok' ? 'Copied' : ok === 'fail' ? 'Copy failed: select the text' : 'Copy'}
    </button>
  );
}

function EvaluationCard({ turn, lang, candidateId }: { turn: Turn; lang: Lang; candidateId: string }) {
  const ev = turn.evaluation;
  if (!ev) return null;
  const rewrite = ev.starRewrite;
  const rewriteText = rewrite
    ? [rewrite.situation, rewrite.task, rewrite.action, rewrite.result].join('\n')
    : '';
  return (
    <section className="sheet space-y-4 p-4" aria-label={`Feedback on question ${turn.position}`}>
      <p className="eyebrow">Feedback · checked against your confirmed facts</p>
      {ev.supported.length > 0 && (
        <div>
          <p className="text-sm font-semibold">Supported by your facts</p>
          <ul className="mt-1 space-y-2">
            {ev.supported.map((s) => (
              <li key={s.statement} className="text-sm">
                <span lang={lang}>{s.statement}</span>{' '}
                {s.claimIds.map((id, i) => (
                  <Link
                    key={id}
                    className="rounded-sm border hairline px-1.5 py-0.5 text-xs underline"
                    href={`/candidates/${candidateId}/evidence?claim=${id}`}
                    aria-label={`Open confirmed fact ${i + 1} in Evidence`}
                  >
                    Fact {i + 1}
                  </Link>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ev.unsupported.length > 0 && (
        <div>
          <p className="text-sm font-semibold">Flagged: no confirmed fact backs these</p>
          <ul className="mt-1 space-y-2">
            {ev.unsupported.map((u) => (
              <li key={u.statement} className="text-sm">
                <Chip tone={u.issue === 'not_in_evidence' ? 'warning' : 'danger'}>
                  {ISSUE_LABEL[u.issue]}
                </Chip>{' '}
                <span lang={lang}>{u.statement}</span>
                <span className="block text-muted" lang={lang}>
                  {u.note}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <p className="text-sm font-semibold">STAR elements</p>
        <p className="mt-1 text-sm text-muted">
          {ev.missing.length === 0
            ? 'Nothing important missing.'
            : `Missing: ${ev.missing.map((m) => STAR_LABEL[m]).join(', ')}.`}
        </p>
      </div>
      {rewrite && (
        <div className="border-t hairline pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">A stronger version using only your confirmed facts</p>
            <CopyButton text={rewriteText} />
          </div>
          <dl className="mt-2 space-y-1 text-sm" lang={lang}>
            {(['situation', 'task', 'action', 'result'] as const).map((k) => (
              <div key={k}>
                <dt className="inline font-semibold">{STAR_LABEL[k]}: </dt>
                <dd className="inline">{rewrite[k]}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {ev.notes.map((n) => (
        <Note key={n} tone="warning" title="Note">
          {n}
        </Note>
      ))}
      {ev.tips.length > 0 && (
        <div>
          <p className="text-sm font-semibold">Practise next</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm" lang={lang}>
            {ev.tips.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function DebriefView({
  session,
  onPropose,
  busy,
}: {
  session: Session;
  onPropose: (position: number, index: number) => void;
  busy: boolean;
}) {
  const d = session.debrief;
  if (!d) return null;
  const lang = session.language;
  return (
    <section className="sheet space-y-5 p-4" aria-label="Debrief">
      <header>
        <p className="eyebrow">Debrief</p>
        <h3 className="text-lg font-semibold">What to practise next</h3>
        <p className="text-sm text-muted">
          {d.counts.strong} strong · {d.counts.partial} partial · {d.counts.weak} need work
          {d.counts.unanswered > 0 ? ` · ${d.counts.unanswered} unanswered` : ''}. Statuses come from counting
          supported and unsupported statements and missing STAR parts. They are not a score and not a hiring
          prediction.
        </p>
      </header>
      {d.note && (
        <Note tone="warning" title="Written feedback unavailable">
          {d.note}
        </Note>
      )}
      {d.summary && (
        <p className="max-w-[70ch] text-sm" lang={lang}>
          {d.summary}
        </p>
      )}
      <div>
        <p className="text-sm font-semibold">Questions, weakest first</p>
        <ol className="mt-2 space-y-2">
          {d.questions.map((q) => {
            const practice = d.practice.filter((p) => p.position === q.position);
            return (
              <li key={q.position} className="border-t hairline pt-2 text-sm">
                <Chip tone={STATUS_TONE[q.status]}>{STATUS_LABEL[q.status]}</Chip>{' '}
                <span className="font-medium">Question {q.position}: </span>
                <span>{q.topic}</span>
                <span className="block text-muted">
                  {q.supported} supported · {q.unsupported} flagged
                  {q.missing.length ? ` · missing ${q.missing.map((m) => STAR_LABEL[m]).join(', ')}` : ''}
                </span>
                {practice.map((p) => (
                  <span key={p.suggestion} className="block" lang={lang}>
                    {p.suggestion}
                  </span>
                ))}
              </li>
            );
          })}
        </ol>
      </div>
      {d.recurringGaps.length > 0 && (
        <div>
          <p className="text-sm font-semibold">Recurring gaps</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm" lang={lang}>
            {d.recurringGaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}
      {d.factsToAdd.length > 0 && (
        <div>
          <p className="text-sm font-semibold">Facts you could add to your profile</p>
          <p className="text-sm text-muted">
            You said these but no confirmed fact covers them. Proposing creates an unconfirmed fact; you
            confirm or reject it in Evidence.
          </p>
          <ul className="mt-2 space-y-2">
            {d.factsToAdd.map((f) => (
              <li key={`${f.position}-${f.index}`} className="flex flex-wrap items-center gap-2 text-sm">
                <span lang={lang}>{f.statement}</span>
                {f.proposedClaimId ? (
                  <Link
                    className="underline"
                    href={`/candidates/${session.candidateId}/evidence?claim=${f.proposedClaimId}`}
                  >
                    Proposed: review in Evidence
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={busy}
                    onClick={() => onPropose(f.position, f.index)}
                  >
                    Propose as a fact
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Practice interview: an AI recruiter asks questions for this offer (weak points first), checks each answer against
 * your confirmed facts and ends with a debrief. UI copy is English; the interview language is chosen per session.
 */
export function PracticeInterview({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const list = useApiData<ListView>(`/applications/${applicationId}/interview-sessions`);
  const [session, setSession] = useState<Session | null>(null);
  const [language, setLanguage] = useState<Lang>('en');
  const [length, setLength] = useState(6);
  const [focus, setFocus] = useState('mixed');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; noProvider: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Work waiting for an external agent (ADR-0011), and what to reload once it is done. */
  const [waiting, setWaiting] = useState<{ ids: string[]; after: () => Promise<void> } | null>(null);

  const fail = (e: unknown, fallback: string) =>
    setError({
      message: errorText(e, fallback),
      noProvider: e instanceof ApiError && e.code === 'unavailable',
    });

  async function run(label: string, fn: () => Promise<void>, after?: () => Promise<void>) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      const ids = pendingModelTasks(e);
      if (ids && after) setWaiting({ ids, after });
      else fail(e, 'That did not work. Try again.');
    } finally {
      setBusy(null);
    }
  }
  const reloadSession = async (id: string) => setSession(await api<Session>(`/interview-sessions/${id}`));
  /** After an external agent planned a session, open the newest active one. */
  const openNewest = async () => {
    const view = await api<ListView>(`/applications/${applicationId}/interview-sessions`);
    await list.reload();
    const latest = view.items.find((i) => i.status === 'active');
    if (latest) await reloadSession(latest.id);
  };

  const start = () =>
    run(
      'start',
      async () => {
        setSession(
          await api<Session>(`/applications/${applicationId}/interview-sessions`, {
            body: { language, length, focus },
          }),
        );
        setAnswer('');
        await list.reload();
      },
      openNewest,
    );
  const open = (id: string) => run('open', () => reloadSession(id));
  const submit = () => {
    if (!session || !answer.trim()) return;
    void run(
      'answer',
      async () => {
        const id = session.id;
        const r = await api<{ notice: string | null; pendingTaskIds?: string[] }>(
          `/interview-sessions/${id}/answer`,
          { body: { answer } },
        );
        setAnswer('');
        if (r.pendingTaskIds?.length) setWaiting({ ids: r.pendingTaskIds, after: () => reloadSession(id) });
        else setNotice(r.notice);
        await reloadSession(id);
      },
      session ? () => reloadSession(session.id) : undefined,
    );
  };
  const afterSession = async () => {
    if (session) await reloadSession(session.id);
    await list.reload();
  };
  const end = (abandon: boolean) =>
    run(
      'end',
      async () => {
        if (!session) return;
        setSession(await api<Session>(`/interview-sessions/${session.id}/end`, { body: { abandon } }));
        await list.reload();
      },
      afterSession,
    );
  const retryNext = () =>
    run(
      'next',
      async () => {
        if (!session) return;
        await api(`/interview-sessions/${session.id}/next`, { body: {} });
        await reloadSession(session.id);
      },
      afterSession,
    );
  const propose = (position: number, index: number) =>
    run('propose', async () => {
      if (!session) return;
      await api(`/interview-sessions/${session.id}/claims`, { body: { items: [{ position, index }] } });
      await reloadSession(session.id);
    });

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  const active = session?.status === 'active';
  const total = session?.plannedLength ?? 0;
  const ready = list.data?.provider.ready ?? false;

  return (
    <section aria-labelledby={`${uid}-h`} className="space-y-5">
      <div>
        <p className="eyebrow">Practice interview</p>
        <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
          Rehearse the questions this offer will raise
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted">
          An AI recruiter presses on your weak points for this job. Each answer is checked against your
          confirmed facts, and a better version is built only from them. Nothing here is a score or a hiring
          prediction.
        </p>
      </div>

      {waiting && (
        <ModelTaskNotice
          taskIds={waiting.ids}
          onDone={(o) => {
            const after = waiting.after;
            setWaiting(null);
            if (o && !o.ok && o.message) setError({ message: o.message, noProvider: false });
            void after();
          }}
        />
      )}
      {error &&
        (error.noProvider ? (
          <Note tone="warning" title="No AI provider is connected">
            The practice interview needs a model.{' '}
            <Link className="underline" href="/settings/providers">
              Connect a provider
            </Link>
            .
          </Note>
        ) : (
          <InlineError>{error.message}</InlineError>
        ))}

      {!session && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
          <div className="sheet space-y-3 p-4">
            <div>
              <label className="label" htmlFor={`${uid}-lang`}>
                Interview language
              </label>
              <select
                id={`${uid}-lang`}
                className="field"
                value={language}
                onChange={(e) => setLanguage(e.target.value as Lang)}
              >
                <option value="en">English</option>
                <option value="fr" lang="fr">
                  Français
                </option>
              </select>
              <p className="mt-1 text-xs text-muted">
                Questions, feedback and the debrief use this language. The app stays in English.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor={`${uid}-len`}>
                  Questions
                </label>
                <select
                  id={`${uid}-len`}
                  className="field"
                  value={length}
                  onChange={(e) => setLength(Number(e.target.value))}
                >
                  {Array.from({ length: 10 }, (_, i) => i + 3).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-focus`}>
                  Focus
                </label>
                <select
                  id={`${uid}-focus`}
                  className="field"
                  value={focus}
                  onChange={(e) => setFocus(e.target.value)}
                >
                  {Object.entries(FOCUS_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary w-full justify-center"
              disabled={!canWrite || busy !== null || (list.data !== null && !ready)}
              onClick={() => void start()}
            >
              {busy === 'start' ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <Play size={16} aria-hidden />
              )}
              Start practice interview
            </button>
            {list.data && !ready && (
              <p className="text-xs text-muted">
                Needs an enabled AI provider with data sharing on. See Settings, Providers.
              </p>
            )}
          </div>
          <div>
            <p className="eyebrow">Past sessions</p>
            {list.error && <InlineError>{list.error}</InlineError>}
            {(list.data?.items.length ?? 0) === 0 ? (
              <p className="border-t hairline pt-3 text-sm text-muted">No practice session yet.</p>
            ) : (
              <ul className="mt-2 divide-y hairline border-y hairline">
                {list.data?.items.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      {new Date(s.createdAt).toLocaleDateString('en-GB')} · {LANG_LABEL[s.language]} ·{' '}
                      {FOCUS_LABEL[s.focus] ?? s.focus} · {s.answered}/{s.plannedLength} answered ·{' '}
                      <span className="text-muted">{s.status}</span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busy !== null}
                      onClick={() => void open(s.id)}
                    >
                      Open
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {session && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              <MessagesSquare size={14} className="mr-1 inline" aria-hidden />
              {active
                ? `Question ${session.pending?.position ?? session.turns.length} of ${total}`
                : session.status === 'completed'
                  ? 'Session finished'
                  : 'Session abandoned'}{' '}
              · <span lang={session.language}>{LANG_LABEL[session.language]}</span>
            </p>
            <div className="flex gap-2">
              {active && (
                <>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={busy !== null || session.turns.every((t) => !t.evaluation)}
                    onClick={() => void end(false)}
                  >
                    {busy === 'end' && <LoaderCircle size={14} className="animate-spin" aria-hidden />}
                    End session and get the debrief
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy !== null}
                    onClick={() => void end(true)}
                  >
                    Abandon
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSession(null);
                  setError(null);
                  void list.reload();
                }}
              >
                Back to sessions
              </button>
            </div>
          </div>

          {session.skipped.length > 0 && (
            <Note tone="info" title="Topics you should answer yourself">
              <ul className="list-disc pl-5">
                {session.skipped.map((s) => (
                  <li key={s.id}>{s.note}</li>
                ))}
              </ul>
            </Note>
          )}

          <ol className="space-y-5">
            {session.turns.map((t) => (
              <li key={t.id} className="space-y-3">
                <div className="border-l-2 pl-3" style={{ borderColor: 'var(--accent)' }}>
                  <p className="eyebrow">
                    Recruiter · question {t.position} · {t.targetLabel}
                  </p>
                  <p className="mt-1 text-[15px]" lang={session.language}>
                    {t.question}
                  </p>
                </div>
                {t.answer !== null && (
                  <div className="ml-6 rounded border hairline p-3">
                    <p className="eyebrow">Your answer</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{t.answer}</p>
                  </div>
                )}
                {t.evaluation && (
                  <EvaluationCard turn={t} lang={session.language} candidateId={session.candidateId} />
                )}
              </li>
            ))}
          </ol>
          <div aria-live="polite" className="sr-only">
            {session.pending
              ? `Question ${session.pending.position} of ${total}: ${session.pending.question}`
              : session.turns.at(-1)?.evaluation
                ? `Feedback ready for question ${session.turns.at(-1)?.position}.`
                : ''}
          </div>

          {notice && <InlineError>{notice}</InlineError>}

          {active && session.pending && (
            <div className="space-y-2">
              <label className="label" htmlFor={`${uid}-ans`}>
                Your answer to question {session.pending.position}
              </label>
              <textarea
                id={`${uid}-ans`}
                className="field min-h-[140px]"
                maxLength={6000}
                lang={session.language}
                value={answer}
                disabled={!canWrite || busy === 'answer'}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={onKey}
                aria-describedby={`${uid}-hint`}
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canWrite || busy !== null || !answer.trim()}
                  onClick={submit}
                >
                  {busy === 'answer' ? (
                    <LoaderCircle size={16} className="animate-spin" aria-hidden />
                  ) : (
                    <Send size={16} aria-hidden />
                  )}
                  Submit answer
                </button>
                <span id={`${uid}-hint`} className="text-xs text-muted">
                  Ctrl+Enter to submit. Answer as you would in the interview; say honestly what you have not
                  done.
                </span>
              </div>
            </div>
          )}
          {active && !session.pending && !session.allAnswered && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null}
              onClick={() => void retryNext()}
            >
              Ask the next question
            </button>
          )}
          {active && session.allAnswered && (
            <Note tone="info" title="All questions answered">
              End the session to see your debrief.
            </Note>
          )}

          <DebriefView session={session} onPropose={(p, i) => void propose(p, i)} busy={busy !== null} />
        </div>
      )}
    </section>
  );
}
