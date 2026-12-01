import { ArrowUpRight, FileText, Layers3, Scale } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import {
  ActivityPanel,
  AttentionPanel,
  CompaniesSection,
  NotAppliedPanel,
  PipelineSection,
  ProfileCard,
} from '@/ui/overview/overview-sections';
import { Crumbs } from '@/ui/shell/shell';
import { NewApplication } from '../applications/new-application';

export const metadata: Metadata = { title: 'Desk' };

const fmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export default async function DeskPage() {
  const { actor, services, current } = await getStudioContext();
  if (!current) {
    return (
      <EmptyState
        eyebrow="Desk"
        title="Start with a candidate"
        action={
          <Link href="/candidates?new=1" className="btn btn-primary">
            Create a candidate
          </Link>
        }
      >
        A candidate holds one person's career record. You can keep several, and they never mix.
      </EmptyState>
    );
  }
  const [profiles, docs, apps, counts, overview] = await Promise.all([
    services.candidates.listProfiles(actor, current.id),
    services.documents.list(actor, { candidateId: current.id }),
    services.jobs.listApplications(actor, { candidateId: current.id }),
    services.evidence.statusCounts(actor, current.id),
    services.overview.get(actor, current.id),
  ]);
  const toReview = counts.proposed ?? 0;
  const master = docs.find((d) => d.isMaster) ?? docs.find((d) => d.kind === 'resume');
  const firstName = current.displayName.split(' ')[0];

  return (
    <div className="mx-auto max-w-[1180px] px-4 sm:px-8 py-8 sm:py-12">
      <Crumbs items={[{ label: 'Desk' }]} />
      <div className="mb-10 rise">
        <ProfileCard candidateId={current.id} profile={overview.profile} />
      </div>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="rise">
          <p className="eyebrow">
            {new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(
              new Date(),
            )}
          </p>
          <h1 className="mt-3 text-[40px] sm:text-[52px] leading-[1.04] font-semibold max-w-[16ch]">
            Paste a job. <span className="text-accent italic font-normal">Build your case.</span>
          </h1>
          <p className="mt-4 text-muted max-w-[58ch]">
            Working as <strong className="text-ink">{current.displayName}</strong>
            {current.headline ? ` — ${current.headline}` : ''}. Paste a posting to open a case file: the role
            is read, matched against {firstName}&apos;s confirmed evidence only, and turned into a resume,
            letter and answers you approve one by one.
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <NewApplication
              candidateId={current.id}
              candidateName={current.displayName}
              profiles={profiles.map((p) => ({ id: p.id, title: p.title, isDefault: p.isDefault }))}
            />
            {master ? (
              <Link href={`/documents/${master.id}`} className="btn btn-outline">
                <FileText size={16} aria-hidden /> Open master resume
              </Link>
            ) : (
              <Link href={`/candidates/${current.id}`} className="btn btn-primary">
                Create a master resume
              </Link>
            )}
            <Link href={`/candidates/${current.id}`} className="btn btn-outline">
              <Layers3 size={16} aria-hidden /> Candidate atlas
            </Link>
          </div>

          <div className="mt-12">
            <PipelineSection pipeline={overview.pipeline} />
          </div>

          <div className="mt-12">
            <CompaniesSection companies={overview.companies} candidateId={current.id} />
          </div>

          <div className="mt-12">
            <div className="flex items-baseline justify-between border-b hairline pb-2">
              <h2 className="text-[20px] font-semibold">Case files</h2>
              <Link href="/applications" className="text-sm text-muted hover:text-ink">
                All applications
              </Link>
            </div>
            {apps.length === 0 ? (
              <p className="py-6 text-sm text-muted">
                No applications yet. Paste a job posting above to start one.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {apps.slice(0, 4).map((a) => (
                  <li key={a.id}>
                    <Link
                      href={`/applications/${a.id}`}
                      className="group flex flex-wrap items-center gap-x-4 gap-y-1 py-3.5"
                    >
                      <span className="font-semibold group-hover:text-accent">{a.jobTitle}</span>
                      <span className="text-sm text-muted">{a.company}</span>
                      <span className="stamp stamp-muted">{a.status}</span>
                      <ArrowUpRight
                        size={15}
                        className="ml-auto text-muted group-hover:text-accent shrink-0"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-12">
            <div className="flex items-baseline justify-between border-b hairline pb-2">
              <h2 className="text-[20px] font-semibold">Recent documents</h2>
              <Link href="/documents" className="text-sm text-muted hover:text-ink">
                All documents
              </Link>
            </div>
            {docs.length === 0 ? (
              <p className="py-6 text-sm text-muted">No documents yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {docs.slice(0, 6).map((d) => (
                  <li key={d.id}>
                    <Link href={`/documents/${d.id}`} className="group flex items-center gap-4 py-3.5">
                      <span className="numeral text-xs text-muted w-14 shrink-0">
                        {d.kind === 'resume' ? 'RESUME' : 'LETTER'}
                      </span>
                      <span className="font-semibold group-hover:text-accent truncate">{d.title}</span>
                      {d.isMaster && <span className="stamp stamp-accent">Master</span>}
                      <span className={`stamp ${d.status === 'approved' ? 'stamp-success' : 'stamp-muted'}`}>
                        {d.status}
                      </span>
                      <span className="ml-auto text-xs text-muted numeral shrink-0">
                        {fmt.format(d.updatedAt)}
                      </span>
                      <ArrowUpRight
                        size={15}
                        className="text-muted group-hover:text-accent shrink-0"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <aside className="space-y-6 lg:pt-4" aria-label="Candidate context">
          <AttentionPanel items={overview.attention} />
          <NotAppliedPanel data={overview.notApplied} />
          <ActivityPanel events={overview.activity} />
          <div className="sheet p-5">
            <p className="eyebrow">Career lenses</p>
            <p className="mt-1 text-sm text-muted">One factual history, several ways to position it.</p>
            <ul className="mt-4 space-y-3">
              {profiles.map((p) => (
                <li key={p.id} className="flex items-start gap-3">
                  <span
                    className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${p.isDefault ? 'bg-accent' : 'border border-line-strong'}`}
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {p.title} {p.isDefault && <span className="sr-only">(default)</span>}
                    </p>
                    {p.positioning && <p className="text-xs text-muted line-clamp-2">{p.positioning}</p>}
                  </div>
                </li>
              ))}
            </ul>
            <Link
              href={`/candidates/${current.id}#profiles`}
              className="mt-4 inline-block text-sm font-semibold text-accent"
            >
              Manage profiles
            </Link>
          </div>
          <div className="sheet p-5">
            <p className="eyebrow">Evidence inbox</p>
            <p className="mt-2 flex items-center gap-2 text-sm">
              <Scale size={16} className="text-copper shrink-0" aria-hidden />
              <span>
                <span className="numeral font-semibold">{toReview}</span> {toReview === 1 ? 'fact' : 'facts'}{' '}
                waiting for your review
              </span>
            </p>
            <Link
              href={`/candidates/${current.id}/evidence`}
              className="mt-3 inline-block text-sm font-semibold text-accent"
            >
              Open the evidence vault
            </Link>
          </div>
          <div className="border-l-2 border-copper pl-4">
            <p className="eyebrow text-copper">House rule</p>
            <p className="mt-1 text-sm">
              Drafts are proposals. Nothing reaches a final export until you approve the exact version and its
              exported text passes verification.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
