import { BriefcaseBusiness } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { NewApplication } from './new-application';

export const metadata: Metadata = { title: 'Applications' };

const STATUS_STAMP: Record<string, string> = {
  saved: 'stamp-muted',
  analyzing: 'stamp-accent',
  drafting: 'stamp-accent',
  ready: 'stamp-success',
  applied: 'stamp-success',
  interviewing: 'stamp-copper',
  offer: 'stamp-success',
  rejected: 'stamp-danger',
  withdrawn: 'stamp-muted',
  archived: 'stamp-muted',
};

export default async function ApplicationsPage() {
  const { actor, services, current } = await getStudioContext();
  const [apps, profiles] = current
    ? await Promise.all([
        services.jobs.listApplications(actor, { candidateId: current.id }),
        services.candidates.listProfiles(actor, current.id),
      ])
    : [[], []];

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Applications' }]} />
      <header className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-6">
        <div>
          <p className="eyebrow">Case files {current ? `· ${current.displayName}` : ''}</p>
          <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Applications</h1>
          <p className="mt-2 max-w-[62ch] text-muted">
            Each application pairs one job posting with one candidate and one career lens. Requirements are
            read from the posting and checked against this candidate&apos;s own evidence only.
          </p>
        </div>
        {current && (
          <NewApplication
            candidateId={current.id}
            candidateName={current.displayName}
            profiles={profiles.map((p) => ({ id: p.id, title: p.title, isDefault: p.isDefault }))}
          />
        )}
      </header>

      {!current ? (
        <EmptyState eyebrow="No candidate" title="Create a candidate first">
          Applications always belong to one candidate.{' '}
          <Link className="underline" href="/candidates">
            Go to candidates
          </Link>
          .
        </EmptyState>
      ) : apps.length === 0 ? (
        <EmptyState eyebrow="Nothing filed" title="No applications yet">
          Paste a job posting or import a job page to see its requirements next to {current.displayName}
          &apos;s evidence.
        </EmptyState>
      ) : (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {apps.map((a, i) => (
            <li key={a.id} className="rise" style={{ animationDelay: `${i * 40}ms` }}>
              <Link
                href={`/applications/${a.id}`}
                className="sheet group flex h-full flex-col gap-3 p-4 transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div className="flex items-start justify-between gap-2">
                  <BriefcaseBusiness size={20} className="text-accent" aria-hidden />
                  <span className={`stamp ${STATUS_STAMP[a.status] ?? 'stamp-muted'}`}>{a.status}</span>
                </div>
                <div>
                  <p className="eyebrow">{a.company || 'Employer not stated'}</p>
                  <h2 className="mt-1 font-display text-[19px] font-semibold leading-snug group-hover:underline">
                    {a.jobTitle || 'Untitled role'}
                  </h2>
                  {a.location && <p className="mt-1 text-sm text-muted">{a.location}</p>}
                </div>
                <p className="mt-auto flex justify-between gap-2 font-mono text-[11px] text-muted">
                  <span>{a.profileTitle ? `Lens: ${a.profileTitle}` : 'No lens'}</span>
                  <time dateTime={new Date(a.updatedAt).toISOString()}>
                    {new Date(a.updatedAt).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </time>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
