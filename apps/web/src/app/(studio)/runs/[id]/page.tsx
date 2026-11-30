import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { type RunData, RunTimeline } from './run-timeline';

export const metadata: Metadata = { title: 'Run' };

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const data = await services.runs.get(actor, id).catch(() => null);
  if (!data) notFound();
  const candidate = await services.candidates.get(actor, data.run.candidateId).catch(() => null);
  const initial = JSON.parse(JSON.stringify(data)) as RunData;
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs
        items={[
          ...(candidate ? [{ label: candidate.displayName, href: `/candidates/${candidate.id}` }] : []),
          { label: 'Run' },
        ]}
      />
      <RunTimeline
        initial={initial}
        candidateName={candidate?.displayName ?? ''}
        canWrite={actor.role !== 'viewer'}
      />
    </div>
  );
}
