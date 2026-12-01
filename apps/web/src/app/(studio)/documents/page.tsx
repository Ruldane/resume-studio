import { FileText, Mail } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { CreateMasterButton } from '../candidates/[id]/create-master';

export const metadata: Metadata = { title: 'Documents' };

type SearchParams = Record<string, string | string[] | undefined>;

const TYPES = [
  { id: 'master', label: 'Master resume' },
  { id: 'tailored', label: 'Tailored resume' },
  { id: 'letter', label: 'Cover letter' },
] as const;
const STATUSES = [
  { id: 'draft', label: 'Draft' },
  { id: 'approved', label: 'Approved' },
  { id: 'archived', label: 'Archived' },
] as const;
type TypeId = (typeof TYPES)[number]['id'];
type StatusId = (typeof STATUSES)[number]['id'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

interface Selection {
  type?: TypeId;
  status?: StatusId;
  application?: string;
  lens?: string;
}

function readSelection(sp: SearchParams): Selection {
  const type = TYPES.find((t) => t.id === first(sp.type))?.id;
  const status = STATUSES.find((s) => s.id === first(sp.status))?.id;
  const application = first(sp.application);
  const lens = first(sp.lens);
  return {
    ...(type && { type }),
    ...(status && { status }),
    ...(application && UUID.test(application) && { application }),
    ...(lens && UUID.test(lens) && { lens }),
  };
}

/** Link to this page with one filter toggled; selecting the active option clears it. */
function hrefWith(sel: Selection, key: keyof Selection, value: string) {
  const next: Selection = { ...sel };
  if (sel[key] === value) delete next[key];
  else (next as Record<string, string>)[key] = value;
  const qs = new URLSearchParams(next as Record<string, string>).toString();
  return qs ? `/documents?${qs}` : '/documents';
}

function Chip({
  href,
  active,
  label,
  count,
}: {
  href: string;
  active: boolean;
  label: string;
  count: number;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'true' : undefined}
      className={`inline-flex max-w-full min-w-0 items-center gap-2 rounded-sm border px-2.5 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
        active
          ? 'border-ink bg-ink text-canvas'
          : count === 0
            ? 'hairline text-muted hover:text-ink'
            : 'hairline text-ink hover:border-line-strong'
      }`}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span className="shrink-0 font-mono text-[11px] opacity-70">{count}</span>
    </Link>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow">{label}</p>
      <div className="mt-2 flex min-w-0 flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { actor, services, current } = await getStudioContext();
  const sel = readSelection(await searchParams);
  const result = current
    ? await services.documents.browse(actor, {
        candidateId: current.id,
        ...(sel.type && { type: sel.type }),
        ...(sel.status && { status: sel.status }),
        ...(sel.application && { applicationId: sel.application }),
        ...(sel.lens && { profileId: sel.lens }),
      })
    : null;
  const docs = result?.items ?? [];
  const facets = result?.facets;
  const filtered = Object.keys(sel).length > 0;

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Documents' }]} />
      <header className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-6">
        <div className="min-w-0">
          <p className="eyebrow">Document drawer {current ? `· ${current.displayName}` : ''}</p>
          <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Documents</h1>
          <p className="mt-2 max-w-[60ch] text-muted">
            Resumes and letters for the selected candidate. Each one keeps its own history; approvals freeze
            an exact revision.
          </p>
        </div>
      </header>

      {!current || !result || !facets ? (
        <EmptyState eyebrow="No candidate" title="Create a candidate first">
          Documents always belong to one candidate.{' '}
          <Link className="underline" href="/candidates">
            Go to candidates
          </Link>
          .
        </EmptyState>
      ) : result.total === 0 ? (
        <EmptyState
          eyebrow="Empty drawer"
          title="No documents yet"
          action={<CreateMasterButton candidateId={current.id} />}
        >
          Start with a master resume: the complete, unabridged record that tailored versions are drawn from.
        </EmptyState>
      ) : (
        <>
          <section aria-label="Filters" className="sheet mt-6 grid min-w-0 gap-4 p-4">
            <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <FilterGroup label="Type">
                {TYPES.map((t) => (
                  <Chip
                    key={t.id}
                    href={hrefWith(sel, 'type', t.id)}
                    active={sel.type === t.id}
                    label={t.label}
                    count={facets.type[t.id]}
                  />
                ))}
              </FilterGroup>
              <FilterGroup label="Status">
                {STATUSES.map((s) => (
                  <Chip
                    key={s.id}
                    href={hrefWith(sel, 'status', s.id)}
                    active={sel.status === s.id}
                    label={s.label}
                    count={facets.status[s.id]}
                  />
                ))}
              </FilterGroup>
            </div>
            {facets.applications.length > 0 && (
              <FilterGroup label="Application">
                <div className="flex max-h-32 min-w-0 flex-wrap gap-1.5 overflow-y-auto">
                  {facets.applications.map((a) => (
                    <Chip
                      key={a.id}
                      href={hrefWith(sel, 'application', a.id)}
                      active={sel.application === a.id}
                      label={a.label}
                      count={a.count}
                    />
                  ))}
                </div>
              </FilterGroup>
            )}
            {facets.lenses.length > 0 && (
              <FilterGroup label="Career lens">
                {facets.lenses.map((l) => (
                  <Chip
                    key={l.id}
                    href={hrefWith(sel, 'lens', l.id)}
                    active={sel.lens === l.id}
                    label={l.label}
                    count={l.count}
                  />
                ))}
              </FilterGroup>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t hairline pt-3 text-[13px] text-muted">
              <p aria-live="polite">
                Showing {docs.length} of {result.total} · newest first
              </p>
              {filtered && (
                <Link href="/documents" className="underline hover:text-ink">
                  Clear filters
                </Link>
              )}
            </div>
          </section>

          {docs.length === 0 ? (
            <EmptyState eyebrow="No match" title="No documents match these filters">
              Try removing a filter.{' '}
              <Link className="underline" href="/documents">
                Clear filters
              </Link>
              .
            </EmptyState>
          ) : (
            <ul className="mt-6 grid gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))]">
              {docs.map((d, i) => {
                const Icon = d.kind === 'letter' ? Mail : FileText;
                const type = TYPES.find(
                  (t) => t.id === (d.kind === 'letter' ? 'letter' : d.isMaster ? 'master' : 'tailored'),
                );
                const job = [d.jobTitle?.trim(), d.company?.trim()].filter(Boolean).join(' @ ');
                return (
                  <li
                    key={d.id}
                    className="rise min-w-0"
                    style={{ animationDelay: `${Math.min(i, 12) * 40}ms` }}
                  >
                    <article className="sheet group relative flex h-full min-w-0 flex-col gap-3 p-4 transition-shadow focus-within:shadow-md hover:shadow-md">
                      <div className="flex items-start justify-between gap-2">
                        <Icon size={20} className="shrink-0 text-accent" aria-hidden />
                        <span
                          className={`stamp ${
                            d.status === 'approved'
                              ? 'stamp-success'
                              : d.status === 'archived'
                                ? 'stamp-warning'
                                : 'stamp-muted'
                          }`}
                        >
                          {d.status}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <p className="eyebrow">{type?.label}</p>
                        <h2 className="mt-1 break-words font-display text-[19px] font-semibold leading-snug group-hover:underline">
                          <Link
                            href={`/documents/${d.id}`}
                            className="after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-accent"
                          >
                            {d.title}
                          </Link>
                        </h2>
                      </div>
                      {d.applicationId ? (
                        <p className="relative z-10 min-w-0 break-words text-[13px] text-muted">
                          <Link
                            href={`/applications/${d.applicationId}`}
                            className="underline decoration-line-strong underline-offset-2 hover:text-ink"
                          >
                            {job || 'Application'}
                          </Link>
                          {d.profileTitle ? <span> · {d.profileTitle}</span> : null}
                        </p>
                      ) : (
                        <p className="text-[13px] text-muted">
                          {d.isMaster ? 'Source for every tailored resume' : 'Not linked to an application'}
                        </p>
                      )}
                      <p className="mt-auto flex flex-wrap justify-between gap-x-3 font-mono text-[11px] text-muted">
                        <span>rev {d.draftRevision}</span>
                        <time dateTime={new Date(d.updatedAt).toISOString()}>
                          {new Date(d.updatedAt).toLocaleDateString('en-GB', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </time>
                      </p>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
