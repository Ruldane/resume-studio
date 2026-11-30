import { FileText, Mail } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { CreateMasterButton } from '../candidates/[id]/create-master';

export const metadata: Metadata = { title: 'Documents' };

export default async function DocumentsPage() {
  const { actor, services, current } = await getStudioContext();
  const docs = current ? await services.documents.list(actor, { candidateId: current.id }) : [];

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Documents' }]} />
      <header className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-6">
        <div>
          <p className="eyebrow">Document drawer {current ? `· ${current.displayName}` : ''}</p>
          <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Documents</h1>
          <p className="mt-2 max-w-[60ch] text-muted">
            Resumes and letters for the selected candidate. Each one keeps its own history; approvals freeze
            an exact revision.
          </p>
        </div>
      </header>

      {!current ? (
        <EmptyState eyebrow="No candidate" title="Create a candidate first">
          Documents always belong to one candidate.{' '}
          <Link className="underline" href="/candidates">
            Go to candidates
          </Link>
          .
        </EmptyState>
      ) : docs.length === 0 ? (
        <EmptyState
          eyebrow="Empty drawer"
          title="No documents yet"
          action={<CreateMasterButton candidateId={current.id} />}
        >
          Start with a master resume: the complete, unabridged record that tailored versions are drawn from.
        </EmptyState>
      ) : (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {docs.map((d, i) => {
            const Icon = d.kind === 'letter' ? Mail : FileText;
            return (
              <li key={d.id} className="rise" style={{ animationDelay: `${i * 40}ms` }}>
                <Link
                  href={`/documents/${d.id}`}
                  className="sheet group flex h-full flex-col gap-3 p-4 transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Icon size={20} className="text-accent" aria-hidden />
                    <span className={`stamp ${d.status === 'approved' ? 'stamp-success' : 'stamp-muted'}`}>
                      {d.status}
                    </span>
                  </div>
                  <div>
                    <p className="eyebrow">
                      {d.isMaster ? 'Master resume' : d.kind === 'letter' ? 'Cover letter' : 'Resume'}
                    </p>
                    <h2 className="mt-1 font-display text-[19px] font-semibold leading-snug group-hover:underline">
                      {d.title}
                    </h2>
                  </div>
                  <p className="mt-auto flex justify-between font-mono text-[11px] text-muted">
                    <span>rev {d.draftRevision}</span>
                    <time dateTime={new Date(d.updatedAt).toISOString()}>
                      {new Date(d.updatedAt).toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </time>
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
