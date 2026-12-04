'use client';

import { CalendarPlus, Pencil, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { errorText, useApiData } from '@/ui/copilot/common';
import { InlineError } from '@/ui/feedback';
import { InterviewForm, type InterviewFormValue } from './interview-form';
import {
  FORMAT_LABEL,
  INTERVIEW_KIND_LABEL,
  kindTitle,
  type LoggedInterview,
  OUTCOME_LABEL,
  STATUS_LABEL,
  WENT_LABEL,
  whenLabel,
} from './interview-log-format';

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="label">{title}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {items.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
    </div>
  );
}

function Prose({ title, text }: { title: string; text: string }) {
  if (!text.trim()) return null;
  return (
    <div>
      <p className="label">{title}</p>
      <p className="whitespace-pre-wrap text-sm">{text}</p>
    </div>
  );
}

function Card({
  i,
  canWrite,
  onEdit,
  onDelete,
}: {
  i: LoggedInterview;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const status = STATUS_LABEL[i.status];
  const outcome = OUTCOME_LABEL[i.outcome];
  return (
    <li className="sheet p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold">{kindTitle(i, INTERVIEW_KIND_LABEL)}</p>
          <p className="text-sm text-muted">
            {i.scheduledAt ? <time dateTime={i.scheduledAt}>{whenLabel(i.scheduledAt)}</time> : 'No date yet'}
            {' · '}
            {FORMAT_LABEL[i.format]}
            {i.durationMinutes ? ` · ${i.durationMinutes} min` : ''}
          </p>
          {i.interviewers.length > 0 && (
            <p className="text-sm text-muted">
              With{' '}
              {i.interviewers
                .map((p) => [p.name, p.role].filter(Boolean).join(' (') + (p.role ? ')' : ''))
                .join(', ')}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`stamp ${status.stamp}`}>{status.label}</span>
          {i.status === 'done' && <span className={`stamp ${outcome.stamp}`}>{outcome.label}</span>}
          {i.selfRating !== null && (
            <span className="text-sm text-muted" title="How it went for you">
              Felt {i.selfRating}/5
            </span>
          )}
          {canWrite && (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Edit this interview"
                onClick={onEdit}
              >
                <Pencil size={16} aria-hidden />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Delete this interview"
                onClick={onDelete}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
      <details className="mt-3 border-t hairline pt-2">
        <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold">Details</summary>
        <div className="grid gap-4 pt-2 sm:grid-cols-2">
          <Prose title="Place or link" text={i.location} />
          <Prose title="Preparation" text={i.prepNotes} />
          <Prose title="Notes" text={i.notes} />
          <List title="Strengths" items={i.strengths} />
          <List title="To improve" items={i.improvements} />
          {i.questions.length > 0 && (
            <div className="sm:col-span-2">
              <p className="label">Questions</p>
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {i.questions.map((q) => (
                  <li key={q.question}>
                    <span className="font-medium">{q.question}</span>
                    {q.went && <span className="text-muted"> · {WENT_LABEL[q.went]}</span>}
                    {q.answer && <p className="whitespace-pre-wrap text-muted">{q.answer}</p>}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {i.difficulty !== null && <Prose title="Difficulty" text={`${i.difficulty}/5`} />}
          <Prose title="Feedback from the employer" text={i.feedback} />
          <Prose title="Next steps" text={i.nextSteps} />
          {i.tags.length > 0 && <Prose title="Tags" text={i.tags.join(', ')} />}
        </div>
      </details>
    </li>
  );
}

/**
 * The interviews of one application as the candidate records them: before (type, time, people, preparation) and
 * after (notes, questions, strengths, things to improve, ratings, outcome). Results reads them across applications.
 */
export function InterviewLog({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const log = useApiData<{ items: LoggedInterview[] }>(`/applications/${applicationId}/interviews`);
  const [editing, setEditing] = useState<LoggedInterview | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  async function save({ fields, moveStatus }: InterviewFormValue) {
    setBusy(true);
    setError(null);
    try {
      if (editing === 'new') {
        const r = await api<{ applicationStatus: string }>(`/applications/${applicationId}/interviews`, {
          body: { ...fields, moveStatus },
        });
        setNotice(
          r.applicationStatus === 'interviewing'
            ? 'Interview saved. The application is at the Interviewing stage.'
            : 'Interview saved.',
        );
      } else if (editing) {
        await api(`/interview/log/${editing.id}`, { method: 'PATCH', body: fields });
        setNotice('Changes saved.');
      }
      setEditing(null);
      await log.reload();
      headingRef.current?.focus();
    } catch (e) {
      setError(errorText(e, 'The interview could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(i: LoggedInterview) {
    setError(null);
    try {
      await api(`/interview/log/${i.id}`, { method: 'DELETE' });
      setNotice('Interview deleted.');
      await log.reload();
      headingRef.current?.focus();
    } catch (e) {
      setError(errorText(e, 'The interview could not be deleted.'));
    }
  }

  const items = log.data?.items ?? [];
  return (
    <section aria-labelledby={`${uid}-h`} className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Your interviews</p>
          <h2
            id={`${uid}-h`}
            ref={headingRef}
            tabIndex={-1}
            className="text-[22px] font-semibold focus:outline-none"
          >
            Interview log
          </h2>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            Plan each interview, then note how it went: the questions, your strengths, what to improve and the
            outcome. Results gathers them across your applications.
          </p>
        </div>
        {canWrite && editing === null && (
          <button type="button" className="btn btn-accent" onClick={() => setEditing('new')}>
            <CalendarPlus size={16} aria-hidden /> Log an interview
          </button>
        )}
      </div>
      <div aria-live="polite">
        {notice && <p className="text-sm text-muted">{notice}</p>}
        {(error || log.error) && <InlineError>{error ?? log.error}</InlineError>}
      </div>
      {editing !== null && (
        <InterviewForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          creating={editing === 'new'}
          busy={busy}
          onSubmit={(v) => void save(v)}
          onCancel={() => {
            setEditing(null);
            headingRef.current?.focus();
          }}
        />
      )}
      {items.length === 0 && !log.loading && editing === null && (
        <p className="border-t hairline pt-3 text-sm text-muted">
          No interview logged for this application yet.
        </p>
      )}
      <ul className="space-y-3">
        {items.map((i) => (
          <Card
            key={i.id}
            i={i}
            canWrite={canWrite}
            onEdit={() => setEditing(i)}
            onDelete={() => void remove(i)}
          />
        ))}
      </ul>
    </section>
  );
}
