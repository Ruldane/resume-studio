'use client';

import {
  INTERVIEW_DEFAULTS,
  type InterviewFields,
  InterviewFormat,
  InterviewKind,
  InterviewOutcome,
  type InterviewQuestion,
  InterviewStatus,
} from '@resume-studio/domain';
import { Plus, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import {
  FORMAT_LABEL,
  fromLocalInput,
  INTERVIEW_KIND_LABEL,
  type LoggedInterview,
  lines,
  OUTCOME_LABEL,
  parsePeople,
  STATUS_LABEL,
  toLocalInput,
  WENT_LABEL,
} from './interview-log-format';

export interface InterviewFormValue {
  fields: InterviewFields;
  moveStatus: boolean;
}

function Rating({
  legend,
  low,
  high,
  value,
  onChange,
}: {
  legend: string;
  low: string;
  high: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="label">{legend}</legend>
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-muted">{low}</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <label
            key={n}
            className={`grid min-h-[44px] min-w-[44px] cursor-pointer place-items-center rounded border text-sm focus-within:outline-2 focus-within:outline-accent ${value === n ? 'border-accent bg-[color-mix(in_oklab,var(--accent)_14%,transparent)] font-semibold' : 'border-line'}`}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              checked={value === n}
              onChange={() => onChange(n)}
            />
            {n}
          </label>
        ))}
        <span className="text-xs text-muted">{high}</span>
        {value !== null && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)}>
            Clear
          </button>
        )}
      </div>
    </fieldset>
  );
}

/** Every field of one interview: the plan before, the notes and the verdict after. Nothing here is generated. */
export function InterviewForm({
  initial,
  creating,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: LoggedInterview | null;
  creating: boolean;
  busy: boolean;
  onSubmit: (v: InterviewFormValue) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const start = initial ?? INTERVIEW_DEFAULTS;
  const [f, setF] = useState<InterviewFields>({ ...INTERVIEW_DEFAULTS, ...start });
  const [when, setWhen] = useState(toLocalInput(start.scheduledAt));
  const [people, setPeople] = useState(
    start.interviewers.map((p) => [p.name, p.role].filter(Boolean).join(', ')).join('\n'),
  );
  const [strengths, setStrengths] = useState(start.strengths.join('\n'));
  const [improvements, setImprovements] = useState(start.improvements.join('\n'));
  const [tags, setTags] = useState(start.tags.join(', '));
  const [questions, setQuestions] = useState<InterviewQuestion[]>(start.questions);
  // Stable keys for the question rows, which have no id of their own.
  const [rowKeys, setRowKeys] = useState<number[]>(() => start.questions.map((_, i) => i));
  const nextKey = useRef(start.questions.length);
  const [moveStatus, setMoveStatus] = useState(true);
  const set = <K extends keyof InterviewFields>(k: K, v: InterviewFields[K]) =>
    setF((cur) => ({ ...cur, [k]: v }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const id = (s: string) => `${uid}-${s}`;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    onSubmit({
      moveStatus,
      fields: {
        ...f,
        scheduledAt: fromLocalInput(when),
        interviewers: parsePeople(people),
        strengths: lines(strengths),
        improvements: lines(improvements),
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        questions: questions.filter((q) => q.question.trim() !== ''),
      },
    });
  }

  const select = <T extends string>(
    key: 'kind' | 'format' | 'status' | 'outcome',
    label: string,
    values: readonly T[],
    labelOf: (v: T) => string,
  ) => (
    <div>
      <label className="label" htmlFor={id(key)}>
        {label}
      </label>
      <select
        id={id(key)}
        className="field"
        value={f[key]}
        onChange={(e) => set(key, e.target.value as never)}
      >
        {values.map((v) => (
          <option key={v} value={v}>
            {labelOf(v)}
          </option>
        ))}
      </select>
    </div>
  );
  const text = (
    key: 'title' | 'location' | 'prepNotes' | 'notes' | 'feedback' | 'nextSteps',
    label: string,
    opts: { area?: boolean; max: number; hint?: string },
  ) => (
    <div>
      <label className="label" htmlFor={id(key)}>
        {label}
      </label>
      {opts.area ? (
        <textarea
          id={id(key)}
          className="field min-h-[96px]"
          maxLength={opts.max}
          value={f[key]}
          placeholder={opts.hint}
          onChange={(e) => set(key, e.target.value)}
        />
      ) : (
        <input
          id={id(key)}
          className="field"
          maxLength={opts.max}
          value={f[key]}
          placeholder={opts.hint}
          onChange={(e) => set(key, e.target.value)}
        />
      )}
    </div>
  );

  return (
    <form
      onSubmit={submit}
      className="sheet space-y-6 p-4 sm:p-5"
      aria-label={creating ? 'Log an interview' : 'Edit the interview'}
    >
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="eyebrow mb-2">The interview</legend>
        {select('kind', 'Type', InterviewKind.options, (v) => INTERVIEW_KIND_LABEL[v])}
        {text('title', 'Label (optional)', { max: 160, hint: 'For example: pair programming with the CTO' })}
        {select('format', 'Format', InterviewFormat.options, (v) => FORMAT_LABEL[v])}
        {select('status', 'Status', InterviewStatus.options, (v) => STATUS_LABEL[v].label)}
        <div>
          <label className="label" htmlFor={id('when')}>
            Date and time
          </label>
          <input
            id={id('when')}
            type="datetime-local"
            className="field"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor={id('dur')}>
              Minutes
            </label>
            <input
              id={id('dur')}
              type="number"
              min={5}
              max={600}
              className="field"
              value={f.durationMinutes ?? ''}
              onChange={(e) => set('durationMinutes', num(e.target.value))}
            />
          </div>
          <div>
            <label className="label" htmlFor={id('round')}>
              Round
            </label>
            <input
              id={id('round')}
              type="number"
              min={1}
              max={20}
              className="field"
              value={f.round ?? ''}
              onChange={(e) => set('round', num(e.target.value))}
            />
          </div>
        </div>
        {text('location', 'Place or meeting link', { max: 500 })}
        <div>
          <label className="label" htmlFor={id('people')}>
            Interviewers, one per line: name, role
          </label>
          <textarea
            id={id('people')}
            className="field min-h-[72px]"
            value={people}
            placeholder="Alex Martin, Engineering manager"
            onChange={(e) => setPeople(e.target.value)}
          />
        </div>
        <div className="sm:col-span-2">
          {text('prepNotes', 'Preparation notes', {
            area: true,
            max: 10_000,
            hint: 'What to revise, stories to tell, questions to ask them',
          })}
        </div>
      </fieldset>

      <fieldset className="space-y-4 border-t hairline pt-4">
        <legend className="eyebrow mb-2">How it went</legend>
        {text('notes', 'Notes', { area: true, max: 20_000, hint: 'What happened, in your words' })}
        <div className="space-y-3">
          <p className="label">Questions they asked</p>
          {questions.map((q, i) => (
            <div
              key={rowKeys[i]}
              className="grid gap-2 rounded border border-line p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_auto]"
            >
              <label className="sr-only" htmlFor={id(`q${i}`)}>
                Question {i + 1}
              </label>
              <input
                id={id(`q${i}`)}
                className="field"
                maxLength={1000}
                placeholder="Question"
                value={q.question}
                onChange={(e) =>
                  setQuestions(questions.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)))
                }
              />
              <label className="sr-only" htmlFor={id(`a${i}`)}>
                Your answer to question {i + 1}
              </label>
              <input
                id={id(`a${i}`)}
                className="field"
                maxLength={4000}
                placeholder="What you answered"
                value={q.answer}
                onChange={(e) =>
                  setQuestions(questions.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)))
                }
              />
              <label className="sr-only" htmlFor={id(`w${i}`)}>
                How question {i + 1} went
              </label>
              <select
                id={id(`w${i}`)}
                className="field"
                value={q.went ?? ''}
                onChange={(e) =>
                  setQuestions(
                    questions.map((x, j) =>
                      j === i ? { ...x, went: (e.target.value || null) as InterviewQuestion['went'] } : x,
                    ),
                  )
                }
              >
                <option value="">How it went</option>
                {(['well', 'ok', 'poorly'] as const).map((w) => (
                  <option key={w} value={w}>
                    {WENT_LABEL[w]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={`Remove question ${i + 1}`}
                onClick={() => {
                  setQuestions(questions.filter((_, j) => j !== i));
                  setRowKeys(rowKeys.filter((_, j) => j !== i));
                }}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={questions.length >= 60}
            onClick={() => {
              setQuestions([...questions, { question: '', answer: '', went: null }]);
              setRowKeys([...rowKeys, nextKey.current++]);
            }}
          >
            <Plus size={14} aria-hidden /> Add a question
          </button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor={id('str')}>
              Strengths, one per line
            </label>
            <textarea
              id={id('str')}
              className="field min-h-[96px]"
              value={strengths}
              onChange={(e) => setStrengths(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor={id('imp')}>
              To improve, one per line
            </label>
            <textarea
              id={id('imp')}
              className="field min-h-[96px]"
              value={improvements}
              onChange={(e) => setImprovements(e.target.value)}
            />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Rating
            legend="How it went for you"
            low="Badly"
            high="Very well"
            value={f.selfRating}
            onChange={(v) => set('selfRating', v)}
          />
          <Rating
            legend="Difficulty"
            low="Easy"
            high="Very hard"
            value={f.difficulty}
            onChange={(v) => set('difficulty', v)}
          />
        </div>
      </fieldset>

      <fieldset className="grid gap-4 border-t hairline pt-4 sm:grid-cols-2">
        <legend className="eyebrow mb-2">After</legend>
        {select('outcome', 'Outcome', InterviewOutcome.options, (v) => OUTCOME_LABEL[v].label)}
        <div>
          <label className="label" htmlFor={id('tags')}>
            Tags, separated by commas
          </label>
          <input
            id={id('tags')}
            className="field"
            value={tags}
            placeholder="ai, fintech, english"
            onChange={(e) => setTags(e.target.value)}
          />
        </div>
        {text('feedback', 'Feedback from the employer', { area: true, max: 10_000 })}
        {text('nextSteps', 'Next steps', { area: true, max: 4000 })}
      </fieldset>

      {creating && (
        <label className="flex min-h-[44px] items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={moveStatus}
            onChange={(e) => setMoveStatus(e.target.checked)}
          />
          Move the application to Interviewing if it is not there yet, so Results counts it.
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {creating ? 'Save the interview' : 'Save changes'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
