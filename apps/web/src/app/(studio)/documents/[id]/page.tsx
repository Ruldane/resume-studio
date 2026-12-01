import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Workbench } from '@/ui/editor/workbench';
import { Crumbs } from '@/ui/shell/shell';
import { ViewedCandidate } from '@/ui/shell/viewed-candidate';

export const metadata: Metadata = { title: 'Document workbench' };

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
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
          { label: doc.title },
        ]}
      />
      <Workbench
        documentId={doc.id}
        candidateId={doc.candidateId}
        applicationId={doc.applicationId ?? null}
        title={doc.title}
        kind={doc.content.kind}
        content={doc.content}
        revision={doc.draftRevision}
        status={doc.status as 'draft' | 'approved' | 'archived'}
        candidateName={candidate.displayName}
        isMaster={doc.isMaster}
      />
    </>
  );
}
