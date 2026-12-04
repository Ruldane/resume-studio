'use client';

import { Check, ClipboardCopy, LoaderCircle, MessageSquareQuote, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { errorText, type Finding, FindingList, useApiData } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';
import { InterviewLog } from './interview-log';
import { PracticeInterview } from './practice-interview';

interface Question {
  question: string;
  category: string;
  why: string;
  talkingPoints: Array<{ text: string; claimIds: string[] }>;
  starPrompt: string;
  gapNote: string;
}
interface PrepBody {
  summary: string;
  questions: Question[];
  gapsToPrepare: string[];
  droppedTalkingPoints: number;
}
interface FollowBody {
  kind: string;
  subject: string;
  greeting: string;
  paragraphs: Array<{ text: string }>;
  closing: string;
  signature: string;
  openQuestions: string[];
}
interface NoteView {
  id: string;
  kind: 'interview_prep' | 'follow_up';
  title: string;
  body: unknown;
  grounding: Finding[];
  stale: boolean;
  hasBlockers: boolean;
  createdAt: string;
  meta: { model?: string };
}

const CATEGORY: Record<string, string> = {
  behavioral: 'Behavioural',
  technical: 'Technical',
  role_fit: 'Role fit',
  motivation: 'Motivation',
  situational: 'Situational',
  gap: 'Gap to prepare',
};

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, disabled, label }: { text: string; disabled?: boolean; label: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className="btn btn-outline btn-sm"
      disabled={disabled}
      onClick={async () => {
        setState((await copy(text)) ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 2500);
      }}
    >
      {state === 'ok' ? <Check size={14} aria-hidden /> : <ClipboardCopy size={14} aria-hidden />}
      {state === 'ok' ? 'Copied' : state === 'fail' ? 'Copy failed: select the text' : label}
    </button>
  );
}

function PrepView({ note, onDelete, canWrite }: { note: NoteView; onDelete: () => void; canWrite: boolean }) {
  const b = note.body as PrepBody;
  const text = [
    b.summary,
    ...b.questions.map(
      (q, i) =>
        `${i + 1}. ${q.question}\n${q.talkingPoints.map((t) => `   - ${t.text}`).join('\n')}${q.gapNote ? `\n   Prepare: ${q.gapNote}` : ''}`,
    ),
  ].join('\n\n');
  return (
    <article className="sheet space-y-4 p-4" aria-label={note.title}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="eyebrow">Interview preparation · draft note</p>
          <h3 className="text-lg font-semibold">{note.title}</h3>
          <p className="text-sm text-muted">{b.summary}</p>
        </div>
        <div className="flex gap-2">
          <CopyButton text={text} label="Copy outline" />
          {canWrite && (
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              aria-label="Delete this preparation"
              onClick={onDelete}
            >
              <Trash2 size={14} aria-hidden />
            </button>
          )}
        </div>
      </header>
      {note.stale && (
        <Note tone="warning" title="The job posting changed">
          This preparation was written for an earlier snapshot of the posting. Generate it again.
        </Note>
      )}
      <ol className="space-y-4">
        {b.questions.map((q, i) => (
          <li key={q.question} className="border-t hairline pt-3">
            <p className="eyebrow">
              {i + 1}. {CATEGORY[q.category] ?? q.category}
            </p>
            <p className="font-semibold leading-snug">{q.question}</p>
            <p className="text-xs text-muted">Why it is likely: {q.why}</p>
            {q.talkingPoints.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {q.talkingPoints.map((t) => (
                  <li key={t.text} className="flex gap-2">
                    <Check size={14} className="mt-1 shrink-0 text-success" aria-hidden />
                    <span>
                      {t.text}{' '}
                      <span className="stamp stamp-success" title="Backed by confirmed evidence">
                        {t.claimIds.length} confirmed {t.claimIds.length === 1 ? 'fact' : 'facts'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {q.gapNote && (
              <p className="mt-2 border-l-2 border-copper pl-3 text-sm">
                <span className="eyebrow block">Not covered by your evidence</span>
                {q.gapNote}
              </p>
            )}
            {q.starPrompt && (
              <p className="mt-2 text-sm text-muted">
                <span className="eyebrow block">Story prompt for you</span>
                {q.starPrompt}
              </p>
            )}
          </li>
        ))}
      </ol>
      {b.gapsToPrepare.length > 0 && (
        <div>
          <p className="eyebrow">Gaps to prepare honestly</p>
          <ul className="list-disc pl-5 text-sm">
            {b.gapsToPrepare.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}
      {b.droppedTalkingPoints > 0 && (
        <p className="text-xs text-muted">
          {b.droppedTalkingPoints} suggested talking{' '}
          {b.droppedTalkingPoints === 1 ? 'point was' : 'points were'} removed because they were not backed by
          your confirmed evidence.
        </p>
      )}
    </article>
  );
}

function FollowView({
  note,
  onDelete,
  canWrite,
}: {
  note: NoteView;
  onDelete: () => void;
  canWrite: boolean;
}) {
  const b = note.body as FollowBody;
  const text = `Subject: ${b.subject}\n\n${b.greeting}\n\n${b.paragraphs.map((p) => p.text).join('\n\n')}\n\n${b.closing}\n${b.signature}`;
  return (
    <article className="sheet space-y-3 p-4" aria-label={note.title}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="eyebrow">Draft message · never sent by Resume Studio</p>
          <h3 className="text-lg font-semibold">{note.title}</h3>
        </div>
        <div className="flex gap-2">
          <CopyButton text={text} disabled={note.hasBlockers} label="Copy message" />
          {canWrite && (
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              aria-label="Delete this draft"
              onClick={onDelete}
            >
              <Trash2 size={14} aria-hidden />
            </button>
          )}
        </div>
      </header>
      {note.hasBlockers && (
        <Note tone="danger" title="Copying is withheld">
          The draft contains facts or placeholders that your evidence and text do not support. Generate it
          again with the details you want mentioned.
        </Note>
      )}
      <div className="border-l-2 border-line pl-4 text-[15px] leading-relaxed">
        <p className="font-semibold">Subject: {b.subject}</p>
        <p className="mt-3">{b.greeting}</p>
        {b.paragraphs.map((p) => (
          <p key={p.text} className="mt-3">
            {p.text}
          </p>
        ))}
        <p className="mt-3">{b.closing}</p>
        <p>{b.signature}</p>
      </div>
      {b.openQuestions.length > 0 && (
        <div>
          <p className="eyebrow">Questions for you</p>
          <ul className="list-disc pl-5 text-sm">
            {b.openQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}
      <FindingList findings={note.grounding} label="Grounding checks" />
    </article>
  );
}

/**
 * Interview preparation and follow-up drafts for one application. Everything is a draft note grounded in confirmed
 * evidence; nothing is sent. Without an AI provider the panel says so and links to the settings.
 */
export function InterviewPanel({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const notes = useApiData<{ items: NoteView[] }>(`/interview/notes?applicationId=${applicationId}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; noProvider: boolean } | null>(null);
  const [focus, setFocus] = useState('');
  const [kind, setKind] = useState<'thank_you' | 'follow_up' | 'recruiter_outreach'>('thank_you');
  const [recipient, setRecipient] = useState('');
  const [details, setDetails] = useState('');
  const agent = useModelTaskWait();

  async function generate(which: 'prep' | 'follow') {
    setBusy(which);
    setError(null);
    try {
      if (which === 'prep')
        await api('/interview/prep', { body: { applicationId, ...(focus.trim() && { focus }) } });
      else
        await api('/interview/follow-up', {
          body: {
            applicationId,
            kind,
            ...(recipient.trim() && { recipientName: recipient }),
            ...(details.trim() && { details }),
          },
        });
      await notes.reload();
    } catch (e) {
      if (agent.catchPending(e)) return;
      setError({
        message: errorText(e, 'The draft could not be generated.'),
        noProvider: e instanceof ApiError && e.code === 'unavailable',
      });
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    try {
      await api(`/interview/notes/${id}`, { method: 'DELETE' });
      await notes.reload();
    } catch (e) {
      setError({ message: errorText(e, 'Could not delete the draft.'), noProvider: false });
    }
  }

  const items = notes.data?.items ?? [];
  const preps = items.filter((n) => n.kind === 'interview_prep');
  const follows = items.filter((n) => n.kind === 'follow_up');

  return (
    <div className="space-y-10">
      <InterviewLog applicationId={applicationId} canWrite={canWrite} />
      <PracticeInterview applicationId={applicationId} canWrite={canWrite} />
      <section
        aria-labelledby={`${uid}-h`}
        className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(300px,400px)]"
      >
        <div className="min-w-0 space-y-8">
          <div>
            <p className="eyebrow">Interview</p>
            <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
              Prepare with what you can truthfully say
            </h2>
            <p className="mt-1 max-w-[70ch] text-sm text-muted">
              Likely questions come from this posting. Talking points appear only where your confirmed
              evidence supports them; everything else is a gap to prepare or a story prompt for you. Nothing
              is written for you to claim.
            </p>
          </div>
          {error && (
            <div aria-live="polite">
              {error.noProvider ? (
                <Note tone="warning" title="No AI provider is connected">
                  Preparation and follow-up drafts need a model.{' '}
                  <Link className="underline" href="/settings/providers">
                    Connect a provider
                  </Link>{' '}
                  or use an external agent through an integration; the rest of the application works without
                  one.
                </Note>
              ) : (
                <InlineError>{error.message}</InlineError>
              )}
            </div>
          )}
          {agent.waiting && (
            <ModelTaskNotice
              taskIds={agent.waiting}
              onDone={(o) => {
                agent.clear();
                if (o && !o.ok && o.message) setError({ message: o.message, noProvider: false });
                void notes.reload();
              }}
            />
          )}
          {notes.error && <InlineError>{notes.error}</InlineError>}
          {preps.map((n) => (
            <PrepView key={n.id} note={n} canWrite={canWrite} onDelete={() => void remove(n.id)} />
          ))}
          {preps.length === 0 && !notes.loading && (
            <p className="border-t hairline pt-3 text-sm text-muted">
              No preparation yet. Generate one from the panel to see questions and grounded talking points.
            </p>
          )}
          {follows.length > 0 && <h3 className="eyebrow">Follow-up drafts</h3>}
          {follows.map((n) => (
            <FollowView key={n.id} note={n} canWrite={canWrite} onDelete={() => void remove(n.id)} />
          ))}
        </div>

        <aside aria-label="Generate drafts" className="min-w-0 space-y-6 lg:sticky lg:top-4 lg:self-start">
          <div className="sheet space-y-3 p-4">
            <p className="eyebrow">Interview preparation</p>
            <label className="label" htmlFor={`${uid}-focus`}>
              Anything to focus on (optional)
            </label>
            <textarea
              id={`${uid}-focus`}
              className="field min-h-[72px]"
              maxLength={600}
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder="For example: a panel with the engineering lead"
            />
            <button
              type="button"
              className="btn btn-primary w-full justify-center"
              disabled={!canWrite || busy !== null}
              onClick={() => void generate('prep')}
            >
              {busy === 'prep' ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <MessageSquareQuote size={16} aria-hidden />
              )}
              Generate preparation
            </button>
          </div>
          <div className="sheet space-y-3 p-4">
            <p className="eyebrow">Follow-up or thank-you</p>
            <div>
              <label className="label" htmlFor={`${uid}-kind`}>
                Type
              </label>
              <select
                id={`${uid}-kind`}
                className="field"
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
              >
                <option value="thank_you">Thank-you after an interview</option>
                <option value="follow_up">Follow-up on my application</option>
                <option value="recruiter_outreach">Message to a recruiter</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-rcpt`}>
                Recipient name (optional, as you know it)
              </label>
              <input
                id={`${uid}-rcpt`}
                className="field"
                maxLength={120}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-det`}>
                What happened (optional)
              </label>
              <textarea
                id={`${uid}-det`}
                className="field min-h-[96px]"
                maxLength={2000}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="Topics you discussed, anything you promised. Only this is used."
              />
            </div>
            <button
              type="button"
              className="btn btn-outline w-full justify-center"
              disabled={!canWrite || busy !== null}
              onClick={() => void generate('follow')}
            >
              {busy === 'follow' && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
              Draft message
            </button>
            <p className="text-xs text-muted">
              Drafts are for you to copy and send yourself. Nothing is sent.
            </p>
          </div>
        </aside>
      </section>
    </div>
  );
}
