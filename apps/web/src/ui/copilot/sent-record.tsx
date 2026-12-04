'use client';

import type { TrackerState } from './types';

type Submission = TrackerState['submissions'][number];

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function Part({ label, text }: { label: string; text: string }) {
  return (
    <details className="border-t hairline pt-2">
      <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold">{label}</summary>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">
        {text}
      </pre>
    </details>
  );
}

/** What the user sent, frozen when they marked the application applied. Later edits never change it. */
export function SentRecord({ submissions }: { submissions: readonly Submission[] }) {
  return (
    <div className="sheet p-4 sm:p-5">
      <p className="eyebrow">What you sent</p>
      {submissions.length === 0 ? (
        <p className="mt-1 text-sm text-muted">
          Recorded when you mark the application as applied: the resume, the letter and your answers as they
          were.
        </p>
      ) : (
        <ul className="mt-2 space-y-4">
          {submissions.map((s) => (
            <li key={s.id} className="space-y-1">
              <p className="text-sm">
                Sent on <time dateTime={s.submittedAt}>{day(s.submittedAt)}</time>
              </p>
              {s.resume && <Part label={`Resume · ${s.resume.title}`} text={s.resume.text} />}
              {s.letter && <Part label={`Cover letter · ${s.letter.title}`} text={s.letter.text} />}
              {s.answers.length > 0 && (
                <Part
                  label={`Answers (${s.answers.length})`}
                  text={s.answers.map((a, i) => `${i + 1}. ${a.question}\n${a.answer}`).join('\n\n')}
                />
              )}
              {!s.resume && !s.letter && s.answers.length === 0 && (
                <p className="text-xs text-muted">Nothing was prepared in Resume Studio for this one.</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
