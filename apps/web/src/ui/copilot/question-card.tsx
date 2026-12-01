'use client';

import { BookmarkPlus, Check, ClipboardCopy, Library, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';
import { Chip, errorText, StateStamp } from './common';
import type { QuestionView, SuggestionView } from './types';

type CountMode = 'codepoints' | 'utf16' | 'utf8_bytes';

const MODE_LABEL: Record<CountMode, string> = {
  codepoints: 'Unicode characters',
  utf16: 'UTF-16 units',
  utf8_bytes: 'UTF-8 bytes',
};

/** Same counting as the server (SPEC 12.2): default Unicode code points, never an automatic truncation. */
export function countChars(text: string, mode: CountMode): number {
  if (mode === 'utf16') return text.length;
  if (mode === 'utf8_bytes') return new TextEncoder().encode(text).length;
  let n = 0;
  for (const _ of text) n++;
  return n;
}
export const countWords = (text: string) =>
  text
    .trim()
    .split(/\s+/)
    .filter((t) => /[\p{L}\p{N}]/u.test(t)).length;

const TYPE_LABEL: Record<string, string> = {
  motivation: 'Why us',
  fit: 'Fit',
  technical: 'Technical',
  behavioral: 'Behavioral',
  short_text: 'Short text',
  long_text: 'Long text',
  yes_no: 'Yes / no',
  single_choice: 'Single choice',
  multiple_choice: 'Multiple choice',
  numeric: 'Number',
  availability: 'Availability',
  salary: 'Salary',
  work_authorization: 'Work authorization',
  demographic: 'Voluntary demographic',
  custom: 'Custom',
};
const TYPE_ORDER = Object.keys(TYPE_LABEL);

const BOOLEAN_TYPES = ['yes_no', 'work_authorization'];

/** The text a user is editing, derived from the stored value of the latest revision. */
function initialText(q: QuestionView): string {
  const v = q.answer?.value;
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

export function QuestionCard({
  q,
  index,
  canWrite,
  onChanged,
  onRemoved,
}: {
  q: QuestionView;
  index: number;
  canWrite: boolean;
  onChanged: (next: QuestionView) => void;
  onRemoved: (id: string) => void;
}) {
  const uid = useId();
  const [text, setText] = useState(() => initialText(q));
  const [bool, setBool] = useState<boolean | null>(
    typeof q.answer?.value === 'boolean' ? q.answer.value : null,
  );
  const [picked, setPicked] = useState<string[]>(
    Array.isArray(q.answer?.value)
      ? (q.answer.value as string[])
      : typeof q.answer?.value === 'string' && q.options
        ? [q.answer.value]
        : [],
  );
  const [confirmAccurate, setConfirmAccurate] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const agent = useModelTaskWait();
  const [copied, setCopied] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionView[] | null>(null);
  const [instruction, setInstruction] = useState('');

  // A new server revision (draft, confirm, approve) replaces the local editor value.
  const revision = q.answer?.revision ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new stored revision resets the editor
  useEffect(() => {
    setText(initialText(q));
    setBool(typeof q.answer?.value === 'boolean' ? q.answer.value : null);
  }, [revision]);

  const mode = (q.limits?.countMode ?? 'codepoints') as CountMode;
  const isBool = BOOLEAN_TYPES.includes(q.type);
  const hasOptions =
    (q.type === 'single_choice' || q.type === 'multiple_choice') && (q.options?.length ?? 0) > 0;
  const isNumber = q.type === 'numeric';
  const chars = countChars(text, mode);
  const words = countWords(text);
  const maxChars = q.limits?.maxChars;
  const maxWords = q.limits?.maxWords;
  const minChars = q.limits?.minChars;
  const over = (maxChars !== undefined && chars > maxChars) || (maxWords !== undefined && words > maxWords);
  const under = minChars !== undefined && text.length > 0 && chars < minChars;
  const status = q.answer?.status ?? 'unanswered';
  const approved = status === 'approved';

  const currentValue = (): string | number | boolean | string[] | null => {
    if (isBool && bool !== null && text.trim() === '') return bool;
    if (hasOptions) return q.type === 'single_choice' ? (picked[0] ?? null) : picked;
    if (isNumber) return text.trim() === '' ? null : Number(text);
    return text;
  };

  async function post(action: string, body: Record<string, unknown> = {}) {
    setBusy(action);
    setProblem(null);
    try {
      const next = await api<QuestionView>(`/questions/${q.id}/answer`, { body: { action, ...body } });
      onChanged(next);
      return next;
    } catch (e) {
      if (!agent.catchPending(e)) setProblem(errorText(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function patch(body: Record<string, unknown>) {
    setBusy('patch');
    setProblem(null);
    try {
      onChanged(await api<QuestionView>(`/questions/${q.id}`, { method: 'PATCH', body }));
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    const v = q.answer?.value;
    const out =
      typeof v === 'boolean' ? (v ? 'Yes' : 'No') : Array.isArray(v) ? v.join('; ') : String(v ?? text);
    try {
      await navigator.clipboard.writeText(out);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setProblem('Copy is not available here. Select the text and copy it manually.');
    }
  }

  async function loadBank() {
    setBusy('bank');
    try {
      setSuggestions((await api<{ items: SuggestionView[] }>(`/questions/${q.id}/bank`)).items);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const draftable = q.modelDraftable;
  const sensitive = q.requiresConfirmation;
  const ariaCounter = `${uid}-count`;

  return (
    <article aria-labelledby={`${uid}-t`} className="sheet p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Question {index + 1}</p>
          <h3
            id={`${uid}-t`}
            className="mt-1 text-[17px] font-semibold leading-snug [overflow-wrap:anywhere]"
          >
            {q.originalText}
          </h3>
        </div>
        <StateStamp state={status} />
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Chip tone="accent">{TYPE_LABEL[q.type] ?? q.type}</Chip>
        {maxChars !== undefined && <Chip>≤ {maxChars} characters</Chip>}
        {maxWords !== undefined && <Chip>≤ {maxWords} words</Chip>}
        {minChars !== undefined && <Chip>≥ {minChars} characters</Chip>}
        <Chip tone={q.required ? 'copper' : 'muted'}>{q.required ? 'Required' : 'Optional'}</Chip>
        {q.sensitivity !== 'normal' && (
          <Chip tone={q.sensitivity === 'sensitive' ? 'danger' : 'copper'}>
            {q.sensitivity === 'sensitive' ? 'Sensitive' : 'Personal fact'}
          </Chip>
        )}
        {canWrite && (
          <>
            <label className="sr-only" htmlFor={`${uid}-type`}>
              Question type
            </label>
            <select
              id={`${uid}-type`}
              className="field !w-auto !py-0.5 text-xs"
              value={q.type}
              disabled={busy !== null}
              onChange={(e) => void patch({ type: e.target.value })}
            >
              {TYPE_ORDER.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {q.constraintNotes.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-muted">
          {q.constraintNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      {sensitive && (
        <div className="mt-3 max-w-[70ch]">
          <Note tone="warning" title="Your own answer is required">
            This question asks for a personal or material fact. Resume Studio never drafts it and never infers
            it from your resume, name or location. Enter the answer yourself and confirm it is accurate for
            this application.
          </Note>
        </div>
      )}

      {/* Answer editor */}
      <div className="mt-4">
        {isBool && (
          <fieldset className="mb-3">
            <legend className="label">Your answer</legend>
            <div className="flex flex-wrap gap-4 text-sm">
              {([true, false] as const).map((v) => (
                <label key={String(v)} className="flex min-h-[44px] items-center gap-2">
                  <input
                    type="radio"
                    name={`${uid}-bool`}
                    checked={bool === v && text.trim() === ''}
                    disabled={!canWrite || approved}
                    onChange={() => {
                      setBool(v);
                      setText('');
                    }}
                  />
                  {v ? 'Yes' : 'No'}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {hasOptions && (
          <fieldset className="mb-3">
            <legend className="label">Allowed options</legend>
            <div className="space-y-1 text-sm">
              {q.options!.map((o) => (
                <label key={o.id} className="flex min-h-[44px] items-center gap-2">
                  <input
                    type={q.type === 'single_choice' ? 'radio' : 'checkbox'}
                    name={`${uid}-opt`}
                    checked={picked.includes(o.id)}
                    disabled={!canWrite || approved}
                    onChange={(e) =>
                      setPicked((p) =>
                        q.type === 'single_choice'
                          ? [o.id]
                          : e.target.checked
                            ? [...p, o.id]
                            : p.filter((x) => x !== o.id),
                      )
                    }
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {!hasOptions && (
          <div>
            <label className="label" htmlFor={`${uid}-a`}>
              {isBool ? 'Or answer in words (optional)' : isNumber ? 'Number' : 'Answer'}
            </label>
            {isNumber ? (
              <input
                id={`${uid}-a`}
                className="field numeral"
                inputMode="decimal"
                value={text}
                disabled={!canWrite || approved}
                onChange={(e) => setText(e.target.value)}
              />
            ) : (
              <textarea
                id={`${uid}-a`}
                className="field min-h-[132px]"
                value={text}
                disabled={!canWrite || approved}
                aria-describedby={ariaCounter}
                aria-invalid={over || undefined}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </div>
        )}
        {(maxChars !== undefined || maxWords !== undefined || minChars !== undefined || text.length > 0) &&
          !hasOptions &&
          !isNumber && (
            <p
              id={ariaCounter}
              role="status"
              className={`mt-1 text-xs numeral ${over || under ? 'text-danger' : 'text-muted'}`}
            >
              {chars}
              {maxChars !== undefined ? ` / ${maxChars}` : ''} characters ({MODE_LABEL[mode]})
              {maxChars !== undefined &&
                (chars <= maxChars
                  ? ` · ${maxChars - chars} left`
                  : ` · ${chars - maxChars} over, shorten it; nothing is cut for you`)}
              {' · '}
              {words}
              {maxWords !== undefined ? ` / ${maxWords}` : ''} words
              {under && ` · below the minimum of ${minChars}`}
            </p>
          )}
      </div>

      {q.answer && q.answer.status !== 'approved' && q.answer.validation.errors.length > 0 && (
        <ul className="mt-2 space-y-1">
          {q.answer.validation.errors.map((e) => (
            <li key={e.code}>
              <InlineError>{e.message}</InlineError>
            </li>
          ))}
        </ul>
      )}
      {q.answer && q.answer.missingFacts.length > 0 && (
        <div className="mt-3 max-w-[70ch]">
          <Note tone="warning" title="Needs your input before approval">
            <ul className="list-disc pl-4">
              {q.answer.missingFacts.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </Note>
        </div>
      )}
      {q.answer?.stale && (
        <div className="mt-3 max-w-[70ch]">
          <Note tone="warning" title="Out of date">
            The resume, job posting or evidence this answer relied on changed. Read it again, then approve it
            again.
          </Note>
        </div>
      )}
      {q.answer?.origin === 'model' && q.answer.rationale && (
        <p className="mt-2 text-xs text-muted">Drafted by AI from your evidence: {q.answer.rationale}</p>
      )}

      {sensitive && canWrite && !approved && (
        <label className="mt-3 flex min-h-[44px] items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={confirmAccurate}
            onChange={(e) => setConfirmAccurate(e.target.checked)}
          />
          I confirm this answer is accurate for this application.
        </label>
      )}

      <div aria-live="polite" className="mt-2">
        {agent.waiting && (
          <ModelTaskNotice
            compact
            taskIds={agent.waiting}
            onDone={(o) => {
              agent.clear();
              if (o && !o.ok && o.message) setProblem(o.message);
              void api<QuestionView>(`/questions/${q.id}`)
                .then(onChanged)
                .catch(() => {});
            }}
          />
        )}
        {problem && <InlineError>{problem}</InlineError>}
      </div>

      {/* Actions */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canWrite && !approved && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null || currentValue() === null || currentValue() === ''}
            onClick={async () => {
              const next = await post('save', {
                value: currentValue(),
                confirm: sensitive && confirmAccurate,
              });
              if (next) setConfirmAccurate(false);
            }}
          >
            {busy === 'save' ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <Check size={16} aria-hidden />
            )}
            Save answer
          </button>
        )}
        {canWrite && !approved && draftable && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy !== null}
            onClick={() => void post('draft', instruction ? { instruction } : {})}
          >
            {busy === 'draft' ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <Sparkles size={16} aria-hidden />
            )}
            Draft with AI
          </button>
        )}
        {canWrite &&
          !approved &&
          q.answer &&
          (status === 'needs_confirmation' || status === 'draft') &&
          !sensitive && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null}
              onClick={() => void post('confirm')}
            >
              I checked it
            </button>
          )}
        {canWrite && !approved && q.answer && status === 'needs_confirmation' && sensitive && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy !== null || !confirmAccurate}
            onClick={() => void post('confirm')}
          >
            Confirm answer
          </button>
        )}
        {canWrite && q.answer && !approved && (
          <button
            type="button"
            className="btn btn-accent"
            disabled={busy !== null || over || status === 'needs_confirmation' || status === 'invalid'}
            onClick={() => void post('approve')}
          >
            {busy === 'approve' ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <Check size={16} aria-hidden />
            )}
            Approve
          </button>
        )}
        {q.answer && (
          <button type="button" className="btn btn-ghost" onClick={() => void copy()}>
            <ClipboardCopy size={16} aria-hidden /> {copied ? 'Copied' : 'Copy'}
          </button>
        )}
        {canWrite && approved && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null}
            onClick={async () => {
              setBusy('bankSave');
              try {
                await api(`/questions/${q.id}/bank`, { body: {} });
                setProblem(null);
                await loadBank();
              } catch (e) {
                setProblem(errorText(e));
              } finally {
                setBusy(null);
              }
            }}
          >
            <BookmarkPlus size={16} aria-hidden /> Save to answer bank
          </button>
        )}
        {canWrite && !approved && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null}
            onClick={() => void loadBank()}
          >
            <Library size={16} aria-hidden /> Saved answers
          </button>
        )}
        {canWrite && (
          <button
            type="button"
            className="btn btn-ghost text-danger"
            aria-label={`Remove question ${index + 1}`}
            disabled={busy !== null}
            onClick={async () => {
              setBusy('remove');
              try {
                await api(`/questions/${q.id}`, { method: 'DELETE' });
                onRemoved(q.id);
              } catch (e) {
                setProblem(errorText(e));
                setBusy(null);
              }
            }}
          >
            <Trash2 size={16} aria-hidden />
          </button>
        )}
      </div>

      {canWrite && !approved && draftable && (
        <div className="mt-2 max-w-[60ch]">
          <label className="label" htmlFor={`${uid}-ins`}>
            Guidance for the draft (optional)
          </label>
          <input
            id={`${uid}-ins`}
            className="field"
            maxLength={1000}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </div>
      )}

      {suggestions && (
        <div className="mt-4 border-t hairline pt-3">
          <p className="eyebrow">Saved answers of this candidate</p>
          {suggestions.length === 0 ? (
            <p className="mt-1 text-sm text-muted">Nothing saved matches this question yet.</p>
          ) : (
            <ul className="mt-2 space-y-3">
              {suggestions.map((s) => (
                <li key={s.id} className="text-sm">
                  <p className="text-muted">{s.prompt}</p>
                  <p className="mt-0.5 [overflow-wrap:anywhere]">{s.answer}</p>
                  {s.sensitive && (
                    <p className="text-xs text-warning">
                      Sensitive: needs your confirmation for this application.
                    </p>
                  )}
                  {s.conflicts.length > 0 && (
                    <p className="text-xs text-danger">
                      Not supported by the current resume and evidence:{' '}
                      {s.conflicts
                        .map((c) => c.excerpt)
                        .filter(Boolean)
                        .join(', ')}
                    </p>
                  )}
                  {canWrite && !approved && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm mt-1"
                      disabled={busy !== null}
                      onClick={async () => {
                        const next = await post('bank_use', { entryId: s.id });
                        if (next) setSuggestions(null);
                      }}
                    >
                      Use as a starting point
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <footer className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {canWrite && !q.required && (
          <label className="flex min-h-[32px] items-center gap-2">
            <input
              type="checkbox"
              checked={q.includeInPacket}
              disabled={busy !== null}
              onChange={(e) => void patch({ includeInPacket: e.target.checked })}
            />
            Include in the packet
          </label>
        )}
        {q.revisions > 0 && (
          <span className="numeral">
            {q.revisions} revision{q.revisions === 1 ? '' : 's'}
          </span>
        )}
        {q.answer?.approvedAt && (
          <span>Approved {new Date(q.answer.approvedAt).toLocaleString('en-GB')}</span>
        )}
      </footer>
    </article>
  );
}
