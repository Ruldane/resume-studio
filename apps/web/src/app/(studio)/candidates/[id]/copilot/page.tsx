import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { type ChatData, CopilotChat } from '@/ui/chat/copilot-chat';
import { Crumbs } from '@/ui/shell/shell';

export const metadata: Metadata = { title: 'Career Copilot' };
export const dynamic = 'force-dynamic';

export default async function CopilotPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ c?: string }>;
}) {
  const { id } = await params;
  const { c } = await searchParams;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();

  const [conversations, applications, documents, providers] = await Promise.all([
    services.conversations.list(actor, { candidateId: id }),
    services.jobs.listApplications(actor, { candidateId: id }),
    services.documents.list(actor, { candidateId: id }),
    services.providers.list(actor),
  ]);
  const active = c ? await services.conversations.get(actor, c).catch(() => null) : null;
  const activeValid = active && active.conversation.candidateId === id ? active : null;

  const data: ChatData = JSON.parse(
    JSON.stringify({
      candidate: { id: candidate.id, name: candidate.displayName },
      conversations: conversations.map((x) => ({
        id: x.id,
        title: x.title,
        applicationId: x.applicationId,
        updatedAt: x.updatedAt,
      })),
      applications: applications.map((a) => ({ id: a.id, label: `${a.jobTitle} · ${a.company}` })),
      documents: documents.map((d) => ({
        id: d.id,
        title: d.title,
        kind: d.kind,
        applicationId: d.applicationId,
      })),
      providerReady: providers.some((p) => p.enabled && p.dataConsent),
      canWrite: actor.role !== 'viewer',
      active: activeValid
        ? {
            id: activeValid.conversation.id,
            title: activeValid.conversation.title,
            applicationId: activeValid.conversation.applicationId,
            archived: activeValid.conversation.archived,
            messages: activeValid.messages,
            pending: activeValid.pending,
          }
        : null,
    }),
  );

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs
        items={[
          { label: 'Candidates', href: '/candidates' },
          { label: candidate.displayName, href: `/candidates/${candidate.id}` },
          { label: 'Copilot' },
        ]}
      />
      <CopilotChat key={data.active?.id ?? 'none'} data={data} />
    </div>
  );
}
