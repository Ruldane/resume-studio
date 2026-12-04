import type { OverviewView } from '@resume-studio/services';
import { ArrowUpRight, Briefcase, CircleCheck, MapPin } from 'lucide-react';
import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { Avatar, LinkChips } from '@/ui/profile/profile-parts';

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const shortFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function SectionHead({
  id,
  eyebrow,
  title,
  children,
}: {
  id: string;
  eyebrow?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2 border-b hairline pb-2">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 id={id} className="text-[20px] font-semibold leading-tight">
          {title}
        </h2>
      </div>
      {children}
    </div>
  );
}

// ───────────────────────────── profile card ─────────────────────────────

export function ProfileCard({
  candidateId,
  profile,
}: {
  candidateId: string;
  profile: OverviewView['profile'];
}) {
  const hints = profile.hints.slice(0, 4);
  return (
    <section aria-labelledby="ov-profile" className="sheet p-5 sm:p-6">
      <div className="flex flex-wrap items-start gap-4">
        <Avatar name={profile.displayName} size={60} />
        <div className="min-w-0 flex-1 basis-[200px]">
          <p className="eyebrow">Candidate profile</p>
          <h2 id="ov-profile" className="font-display text-[22px] font-semibold leading-tight">
            {profile.displayName}
          </h2>
          {profile.headline && <p className="mt-0.5">{profile.headline}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
            {profile.location && (
              <span className="flex items-center gap-1.5">
                <MapPin size={14} aria-hidden /> {profile.location}
              </span>
            )}
            {profile.currentRoles.map((r) => (
              <span key={`${r.title}-${r.company}`} className="flex items-center gap-1.5">
                <Briefcase size={14} aria-hidden />
                <span>
                  {r.title} at {r.company}
                  {r.since ? <span className="sr-only"> since {r.since}</span> : null}
                </span>
              </span>
            ))}
          </div>
        </div>
        <Link href={`/candidates/${candidateId}/profile`} className="btn btn-outline btn-sm">
          View profile
        </Link>
      </div>

      {(profile.topSkills.length > 0 || profile.links.length > 0) && (
        <div className="mt-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-t hairline pt-4">
          {profile.topSkills.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Top skills">
              {profile.topSkills.map((s) => (
                <li
                  key={s}
                  className="border border-line bg-canvas px-2 py-0.5 text-[13px]"
                  style={{ borderRadius: 'var(--radius-sm)' }}
                >
                  {s}
                </li>
              ))}
            </ul>
          )}
          <LinkChips links={profile.links} />
        </div>
      )}

      {hints.length > 0 && (
        <div className="mt-4 border-t hairline pt-3">
          <p className="eyebrow">To complete the profile</p>
          <ul className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {hints.map((h) => (
              <li key={h}>
                <Link
                  href={`/candidates/${candidateId}/profile?mode=edit`}
                  className="text-accent underline-offset-2 hover:underline"
                >
                  {h}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── pipeline ─────────────────────────────

/** Skins differ by fill pattern AND outline style, so a stage is never identified by colour alone. */
const SKIN: Record<string, { wrap: CSSProperties; fill: CSSProperties }> = {
  not_applied: {
    wrap: { border: '1.5px dashed var(--line-strong)' },
    fill: {
      backgroundImage: 'repeating-linear-gradient(135deg, var(--line-strong) 0 2px, transparent 2px 7px)',
    },
  },
  applied: {
    wrap: { border: '1.5px solid var(--accent)', background: 'var(--accent-soft)' },
    fill: { background: 'color-mix(in oklab, var(--accent) 45%, transparent)' },
  },
  contacted: {
    wrap: { border: '1.5px solid var(--accent)', background: 'var(--accent-soft)' },
    fill: { background: 'color-mix(in oklab, var(--accent) 65%, transparent)' },
  },
  interviewing: {
    wrap: { border: '1.5px solid var(--accent)', background: 'var(--accent-soft)' },
    fill: { backgroundImage: 'repeating-linear-gradient(135deg, var(--accent) 0 3px, transparent 3px 7px)' },
  },
  offer: {
    wrap: { border: '1.5px solid var(--accent)', background: 'var(--accent-soft)' },
    fill: { background: 'var(--accent)' },
  },
  rejected: {
    wrap: { border: '1.5px dashed var(--danger)', background: 'var(--danger-soft)' },
    fill: {
      backgroundImage: 'radial-gradient(circle, var(--danger) 1.3px, transparent 1.6px)',
      backgroundSize: '6px 6px',
    },
  },
  closed: {
    wrap: { border: '1.5px dotted var(--line-strong)' },
    fill: { background: 'color-mix(in oklab, var(--muted) 35%, transparent)' },
  },
};

export function PipelineSection({ pipeline }: { pipeline: OverviewView['pipeline'] }) {
  const { groups, total } = pipeline;
  const max = Math.max(1, ...groups.map((g) => g.count));
  return (
    <section aria-labelledby="ov-pipeline">
      <SectionHead id="ov-pipeline" eyebrow="Pipeline" title="Where your applications stand" />
      {total === 0 ? (
        <p className="py-6 text-sm text-muted">
          No applications yet. Paste a job posting above to start one.
        </p>
      ) : (
        <>
          <ol className="mt-3 divide-y divide-line border-b hairline" aria-label="Applications by stage">
            {groups.map((g) => (
              <li
                key={g.key}
                className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_auto] items-center gap-3 py-2 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]"
              >
                <span className="text-sm font-medium">{g.label}</span>
                <span className="block h-4" aria-hidden>
                  {g.count > 0 && (
                    <span
                      className="block h-full"
                      style={{ width: `${Math.max(3, (g.count / max) * 100)}%`, ...SKIN[g.key]?.wrap }}
                    >
                      <span className="block h-full w-full" style={SKIN[g.key]?.fill} />
                    </span>
                  )}
                </span>
                <span className="numeral min-w-[4.5rem] text-right text-xs text-muted">
                  <span className="text-sm font-semibold text-ink">{g.count}</span> of {total}
                </span>
              </li>
            ))}
          </ol>

          <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-3">
            <div>
              <dt className="eyebrow">Applications sent</dt>
              <dd className="numeral text-[26px] font-semibold leading-none">{pipeline.appliedTotal}</dd>
            </div>
            <div>
              <dt className="eyebrow">Companies applied to</dt>
              <dd className="numeral text-[26px] font-semibold leading-none">{pipeline.companiesApplied}</dd>
            </div>
            <div>
              <dt className="eyebrow">Tracked in total</dt>
              <dd className="numeral text-[26px] font-semibold leading-none">{total}</dd>
            </div>
          </dl>

          <div className="mt-4">
            {pipeline.rates.length > 0 ? (
              <ul className="space-y-1 text-sm">
                {pipeline.rates.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nothing sent yet, so there are no rates to show.</p>
            )}
            <p className="mt-1.5 text-xs text-muted">{pipeline.basis}</p>
          </div>

          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent">
              View the pipeline as a table
            </summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[280px] border-collapse text-left text-sm">
                <caption className="sr-only">Applications by stage</caption>
                <thead>
                  <tr className="border-b hairline text-xs text-muted">
                    <th scope="col" className="py-1.5 pr-3 font-semibold">
                      Stage
                    </th>
                    <th scope="col" className="py-1.5 font-semibold">
                      Applications
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.key} className="border-b hairline">
                      <th scope="row" className="py-1.5 pr-3 font-medium">
                        {g.label}
                      </th>
                      <td className="numeral py-1.5">{g.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

// ───────────────────────────── attention ─────────────────────────────

export function AttentionPanel({ items }: { items: OverviewView['attention'] }) {
  return (
    <section aria-labelledby="ov-attention" className="sheet p-5">
      <p className="eyebrow">Needs your attention</p>
      <h2 id="ov-attention" className="sr-only">
        Needs your attention
      </h2>
      {items.length === 0 ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-muted">
          <CircleCheck size={16} className="shrink-0 text-success" aria-hidden /> Nothing is waiting for you.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {items.map((i) => (
            <li key={i.key}>
              <Link href={i.href} className="group flex items-center gap-3 py-2.5 text-sm">
                <span className="numeral min-w-6 text-lg font-semibold text-copper">{i.count}</span>
                <span className="group-hover:text-accent">{i.label}</span>
                <ArrowUpRight
                  size={14}
                  className="ml-auto shrink-0 text-muted group-hover:text-accent"
                  aria-hidden
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ───────────────────────────── offers not applied to ─────────────────────────────

export function NotAppliedPanel({ data }: { data: OverviewView['notApplied'] }) {
  const { applications, radar } = data;
  if (applications.length === 0 && (!radar || radar.matches.length === 0)) return null;
  return (
    <section aria-labelledby="ov-open" className="sheet p-5">
      <p className="eyebrow">Not applied yet</p>
      <h2 id="ov-open" className="sr-only">
        Offers you have not applied to
      </h2>
      {applications.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {applications.slice(0, 5).map((a) => (
            <li key={a.id}>
              <Link
                href={`/applications/${a.id}`}
                className="group flex flex-wrap items-center gap-x-2 gap-y-0.5 py-2 text-sm"
              >
                <span className="font-semibold group-hover:text-accent">{a.jobTitle}</span>
                <span className="text-muted">{a.company}</span>
                <span className="stamp stamp-muted ml-auto">{a.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {applications.length > 5 && (
        <p className="mt-1 text-xs text-muted">and {plural(applications.length - 5, 'more case file')}.</p>
      )}
      {radar && radar.matches.length > 0 && (
        <div className={applications.length > 0 ? 'mt-3 border-t hairline pt-3' : 'mt-2'}>
          <p className="text-xs text-muted">
            Strong matches in radar set <strong className="text-ink">{radar.setName}</strong> with no
            application:
          </p>
          <ul className="mt-1 divide-y divide-line">
            {radar.matches.map((m) => (
              <li key={m.jobId} className="py-2 text-sm">
                <span className="font-semibold">{m.title}</span>{' '}
                <span className="text-muted">{m.company}</span>
                <span className="numeral block text-xs text-muted">{m.display}</span>
              </li>
            ))}
          </ul>
          <Link
            href={`/radar?set=${radar.setId}`}
            className="mt-1 inline-block text-sm font-semibold text-accent"
          >
            Open the radar
          </Link>
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── recent activity ─────────────────────────────

export function ActivityPanel({ events }: { events: OverviewView['activity'] }) {
  return (
    <section aria-labelledby="ov-activity" className="sheet p-5">
      <p className="eyebrow">Recent activity</p>
      <h2 id="ov-activity" className="sr-only">
        Recent activity
      </h2>
      {events.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Nothing has happened yet.</p>
      ) : (
        <ol className="mt-2 divide-y divide-line">
          {events.map((e) => (
            <li key={`${e.kind}-${e.href}-${e.at.getTime()}`}>
              <Link href={e.href} className="group flex items-baseline gap-3 py-2 text-sm">
                <time dateTime={e.at.toISOString()} className="numeral w-12 shrink-0 text-xs text-muted">
                  {shortFmt.format(e.at)}
                </time>
                <span className="min-w-0 break-words group-hover:text-accent">{e.label}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ───────────────────────────── per company ─────────────────────────────

export function CompaniesSection({
  companies,
  candidateId,
}: {
  companies: OverviewView['companies'];
  candidateId: string;
}) {
  if (companies.length === 0) return null;
  return (
    <section aria-labelledby="ov-companies">
      <SectionHead id="ov-companies" eyebrow="By company" title="Companies" />
      <ul className="divide-y divide-line">
        {companies.slice(0, 12).map((c) => (
          <li key={c.company} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
            {c.company === 'Unknown company' ? (
              <span className="min-w-0 font-semibold">{c.company}</span>
            ) : (
              <Link
                href={`/companies/${encodeURIComponent(c.company)}?candidateId=${candidateId}`}
                className="min-w-0 font-semibold underline decoration-line-strong underline-offset-4 hover:text-accent"
                title="What was sent to this employer"
              >
                {c.company}
                <span className="sr-only"> — what was sent</span>
              </Link>
            )}
            <span className="stamp stamp-muted">{c.latestStatus}</span>
            <span className="numeral text-xs text-muted">{plural(c.applicationCount, 'application')}</span>
            <span className="numeral text-xs text-muted">last activity {dateFmt.format(c.lastActivity)}</span>
            <span className="ml-auto flex flex-wrap gap-x-3 text-sm">
              {c.applications.slice(0, 3).map((a) => (
                <Link
                  key={a.id}
                  href={`/applications/${a.id}`}
                  className="font-semibold text-accent underline-offset-2 hover:underline"
                >
                  {c.applicationCount === 1 ? 'Open case file' : a.jobTitle}
                </Link>
              ))}
              {c.applications.length > 3 && (
                <Link href="/applications" className="text-muted hover:text-ink">
                  +{c.applications.length - 3} more
                </Link>
              )}
            </span>
          </li>
        ))}
      </ul>
      {companies.length > 12 && (
        <p className="mt-2 text-xs text-muted">
          Showing 12 of {companies.length} companies.{' '}
          <Link href="/applications" className="underline">
            All applications
          </Link>
        </p>
      )}
    </section>
  );
}
