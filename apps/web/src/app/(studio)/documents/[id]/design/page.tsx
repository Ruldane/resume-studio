import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Atelier } from '@/ui/design/atelier';
import { Crumbs } from '@/ui/shell/shell';
import { ViewedCandidate } from '@/ui/shell/viewed-candidate';

export const metadata: Metadata = { title: 'Design atelier' };

export default async function DesignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const doc = await services.documents.get(actor, id).catch(() => null);
  if (!doc) notFound();
  const candidate = await services.candidates.get(actor, doc.candidateId);
  return (
    <>
      <ViewedCandidate candidateId={doc.candidateId} />
      <Crumbs
        items={[
          { label: candidate.displayName, href: `/candidates/${candidate.id}` },
          { label: 'Documents', href: '/documents' },
          { label: doc.title, href: `/documents/${doc.id}` },
          { label: 'Design' },
        ]}
      />
      <Atelier
        documentId={doc.id}
        candidateId={doc.candidateId}
        title={doc.title}
        content={doc.content}
        revision={doc.draftRevision}
        status={doc.status as 'draft' | 'approved' | 'archived'}
        canWrite={actor.role !== 'viewer'}
      />
    </>
  );
}
