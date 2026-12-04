import { INTERVIEW_KIND_LABEL } from '@resume-studio/domain';
import type { InterviewInsights, InterviewView } from '@resume-studio/services';
import Link from 'next/link';

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Paris',
      })
    : 'No date';
const avg = (n: number | null) => (n === null ? '–' : n.toFixed(1));

function InterviewLink({ i, note }: { i: InterviewView; note?: string }) {
  return (
    <Link
      href={`/applications/${i.applicationId}#interview`}
      className="flex min-h-[44px] flex-wrap items-center justify-between gap-3 py-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span className="min-w-0">
        <span className="font-medium">{i.title || INTERVIEW_KIND_LABEL[i.kind]}</span>{' '}
        <span className="text-sm text-muted">
          · {i.company || 'Employer not stated'} · {i.jobTitle || 'Untitled role'}
        </span>
      </span>
      <span className="text-sm text-muted">
        {i.scheduledAt && <time dateTime={i.scheduledAt}>{when(i.scheduledAt)}</time>}
        {note && ` · ${note}`}
      </span>
    </Link>
  );
}

function Recurring({
  title,
  items,
  empty,
}: {
  title: string;
  items: Array<{ text: string; count: number }>;
  empty: string;
}) {
  return (
    <div>
      <h3 className="eyebrow">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line border-y hairline">
          {items.map((s) => (
            <li key={s.text} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>{s.text}</span>
              <span className="numeral text-muted">×{s.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the interview log shows across applications. Counts of the candidate's own notes; no prediction. */
export function InterviewInsightsSection({ x }: { x: InterviewInsights }) {
  return (
    <section aria-labelledby="res-interviews" className="space-y-8">
      <div>
        <h2 id="res-interviews" className="eyebrow">
          Interviews
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted">
          From the interview log of each application: {x.total} logged, {x.done} done. Average feeling{' '}
          {avg(x.averageSelfRating)}/5, average difficulty {avg(x.averageDifficulty)}/5. Log interviews in the
          Interview tab of an application.
        </p>
      </div>

      {x.total === 0 ? (
        <p className="text-sm text-muted">
          No interview logged yet. Open an application, then its Interview tab, and choose “Log an interview”.{' '}
          <Link className="underline" href="/applications">
            Open your applications
          </Link>
          .
        </p>
      ) : (
        <>
          <div className="grid gap-8 lg:grid-cols-2">
            <div>
              <h3 className="eyebrow">Coming up</h3>
              {x.upcoming.length === 0 ? (
                <p className="mt-2 text-sm text-muted">Nothing planned.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line border-y hairline">
                  {x.upcoming.map((i) => (
                    <li key={i.id}>
                      <InterviewLink i={i} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="eyebrow">Waiting for your notes</h3>
              {x.needsDebrief.length === 0 ? (
                <p className="mt-2 text-sm text-muted">Every past interview has its notes.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line border-y hairline">
                  {x.needsDebrief.map((i) => (
                    <li key={i.id}>
                      <InterviewLink i={i} note="add how it went" />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <table className="w-full text-sm">
            <caption className="eyebrow mb-2 text-left">By type</caption>
            <thead className="text-left text-xs text-muted">
              <tr>
                <th scope="col" className="py-1 pr-3 font-medium">
                  Type
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Logged
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Done
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Passed
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Not passed
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Feeling
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Difficulty
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {x.byKind.map((k) => (
                <tr key={k.kind}>
                  <th scope="row" className="py-2 pr-3 text-left font-medium">
                    {INTERVIEW_KIND_LABEL[k.kind]}
                  </th>
                  <td className="numeral py-2 pr-3 text-right">{k.count}</td>
                  <td className="numeral py-2 pr-3 text-right">{k.done}</td>
                  <td className="numeral py-2 pr-3 text-right">{k.passed}</td>
                  <td className="numeral py-2 pr-3 text-right">{k.notPassed}</td>
                  <td className="numeral py-2 pr-3 text-right">{avg(k.averageSelfRating)}</td>
                  <td className="numeral py-2 text-right">{avg(k.averageDifficulty)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid gap-8 lg:grid-cols-2">
            <Recurring
              title="Strengths that come back"
              items={x.strengths}
              empty="Add strengths after each interview."
            />
            <Recurring
              title="To improve, most often"
              items={x.improvements}
              empty="Add what to improve after each interview."
            />
          </div>

          <div className="grid gap-8 lg:grid-cols-2">
            <div>
              <h3 className="eyebrow">Questions to practise</h3>
              {x.toPractise.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No question marked as gone poorly.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line border-y hairline">
                  {x.toPractise.map((q) => (
                    <li key={`${q.interviewId}-${q.question}`} className="py-2 text-sm">
                      {q.question} <span className="text-muted">· {q.company || 'Employer not stated'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Recurring title="Tags" items={x.tags} empty="No tags yet." />
          </div>
        </>
      )}
    </section>
  );
}
