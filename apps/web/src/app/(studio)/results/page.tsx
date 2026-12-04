import type { ResultsBucket, ResultsView } from '@resume-studio/services';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { InterviewInsightsSection } from './interview-insights';

export const metadata: Metadata = { title: 'Results' };
export const dynamic = 'force-dynamic';

const pct = (r: number | null) => (r === null ? '–' : `${Math.round(r * 100)}%`);
const monthLabel = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

const STAGE: Record<ResultsView['followUps'][number]['stage'], { label: string; stamp: string }> = {
  follow_up: { label: 'Send a follow-up', stamp: 'stamp-accent' },
  second_follow_up: { label: 'Second follow-up', stamp: 'stamp-copper' },
  likely_closed: { label: 'Probably closed', stamp: 'stamp-muted' },
};

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="sheet p-4">
      <dt className="eyebrow">{label}</dt>
      <dd className="numeral mt-1 text-[30px] font-semibold leading-none">{value}</dd>
      <dd className="mt-2 text-xs text-muted">{note}</dd>
    </div>
  );
}

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  if (value === 0) return <span className="block h-3" aria-hidden />;
  return (
    <span className="block h-3" aria-hidden>
      <span
        className="block h-full"
        style={{ width: `${Math.max(3, (value / Math.max(1, max)) * 100)}%`, background: color }}
      />
    </span>
  );
}

function BucketTable({
  caption,
  column,
  rows,
  label,
}: {
  caption: string;
  column: string;
  rows: ResultsBucket[];
  label: (k: string) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.sent));
  return (
    <table className="w-full text-sm">
      <caption className="eyebrow mb-2 text-left">{caption}</caption>
      <thead className="text-left text-xs text-muted">
        <tr>
          <th scope="col" className="py-1 pr-3 font-medium">
            {column}
          </th>
          <th scope="col" className="w-2/5 py-1 pr-3 font-medium">
            Sent
          </th>
          <th scope="col" className="py-1 pr-3 text-right font-medium">
            Answers
          </th>
          <th scope="col" className="py-1 text-right font-medium">
            Interviews
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row" className="py-2 pr-3 text-left font-medium">
              {label(r.key)}
            </th>
            <td className="py-2 pr-3">
              <span className="flex items-center gap-2">
                <span className="numeral w-6 text-right">{r.sent}</span>
                <span className="flex-1">
                  <Bar value={r.sent} max={max} color="var(--accent)" />
                </span>
              </span>
            </td>
            <td className="numeral py-2 pr-3 text-right">
              {r.responded} <span className="text-xs text-muted">({pct(r.responded / r.sent)})</span>
            </td>
            <td className="numeral py-2 text-right">{r.interviews}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function ResultsPage() {
  const { actor, services, current } = await getStudioContext();
  if (!current) {
    return (
      <EmptyState eyebrow="Results" title="Create a candidate first">
        Results are counted per candidate.{' '}
        <Link className="underline" href="/candidates">
          Go to candidates
        </Link>
        .
      </EmptyState>
    );
  }
  const [r, interviews] = await Promise.all([
    services.results.get(actor, current.id),
    services.interviews.insights(actor, current.id),
  ]);
  const funnel = [
    { label: 'Sent', value: r.sent, color: 'var(--accent)' },
    { label: 'Answered', value: r.responded, color: 'var(--accent)' },
    { label: 'Interviewed', value: r.interviews, color: 'var(--copper)' },
    { label: 'Offer', value: r.offers, color: 'var(--copper)' },
  ];

  return (
    <div className="page">
      <Crumbs items={[{ label: 'Results' }]} />
      <PageHeader
        eyebrow={<>Results · {current.displayName}</>}
        title="How your applications are doing"
        lede={
          <>
            Counted from each application&apos;s status history and interview log. An answer is any move to
            Recruiter contacted, interviewing, offer or rejected after you sent it, or a logged interview, so
            an interview that ended in a rejection still counts as an interview. Set an application to
            Recruiter contacted when someone gets in touch.
          </>
        }
      />

      {r.sent === 0 ? (
        <EmptyState eyebrow="Nothing sent yet" title="No results to count">
          Results start when you mark an application as applied on its page.{' '}
          <Link className="underline" href="/applications">
            Open your applications
          </Link>
          .
        </EmptyState>
      ) : (
        <div className="space-y-10">
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              label="Response rate"
              value={pct(r.responseRate)}
              note={`${r.responded} of ${r.sent} sent got an answer`}
            />
            <Stat
              label="Interview rate"
              value={pct(r.interviewRate)}
              note={`${r.interviews} of ${r.sent} reached an interview`}
            />
            <Stat
              label="Offer rate"
              value={pct(r.offerRate)}
              note={`${r.offers} of ${r.sent} led to an offer`}
            />
            <Stat
              label="Time to answer"
              value={r.medianDaysToResponse === null ? '–' : `${Math.round(r.medianDaysToResponse)} d`}
              note={
                r.medianDaysToResponse === null
                  ? 'No dated answer yet'
                  : `Median days from sending to the first answer · ${r.rejections} rejected`
              }
            />
          </dl>
          {r.sent < 10 && (
            <p className="text-sm text-muted">
              With {r.sent} {r.sent === 1 ? 'application' : 'applications'} sent, one more answer moves these
              rates a lot. Read them as counts.
            </p>
          )}

          <section aria-labelledby="res-funnel">
            <h2 id="res-funnel" className="eyebrow">
              Funnel
            </h2>
            <ol className="mt-3 divide-y divide-line border-b hairline">
              {funnel.map((f) => (
                <li
                  key={f.label}
                  className="grid grid-cols-[7rem_minmax(0,1fr)_3rem] items-center gap-3 py-2"
                >
                  <span className="text-sm font-medium">{f.label}</span>
                  <Bar value={f.value} max={r.sent} color={f.color} />
                  <span className="numeral text-right text-sm font-semibold">{f.value}</span>
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="res-follow" className="space-y-3">
            <h2 id="res-follow" className="eyebrow">
              Follow-ups due
            </h2>
            {r.followUps.length === 0 ? (
              <p className="text-sm text-muted">
                Nothing is waiting for more than a week. Applications still waiting after 7 days show up here.
              </p>
            ) : (
              <ul className="divide-y divide-line border-y hairline">
                {r.followUps.map((f) => (
                  <li key={f.id}>
                    <Link
                      href={`/applications/${f.id}`}
                      className="flex min-h-[44px] flex-wrap items-center justify-between gap-3 py-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <span className="min-w-0">
                        <span className="font-medium">{f.jobTitle || 'Untitled role'}</span>{' '}
                        <span className="text-sm text-muted">· {f.company || 'Employer not stated'}</span>
                      </span>
                      <span className="flex items-center gap-3">
                        <span className="numeral text-sm text-muted">{f.daysWaiting} days</span>
                        <span className={`stamp ${STAGE[f.stage].stamp}`}>{STAGE[f.stage].label}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="grid gap-10 lg:grid-cols-2">
            <BucketTable caption="By month sent" column="Month sent" rows={r.byMonth} label={monthLabel} />
            <BucketTable caption="By career lens" column="Career lens" rows={r.byLens} label={(k) => k} />
          </section>
        </div>
      )}

      <div className="mt-12 border-t hairline pt-8">
        <InterviewInsightsSection x={interviews} />
      </div>
    </div>
  );
}
