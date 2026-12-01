import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import {
  type Capabilities,
  type SessionListItem,
  type SessionView,
  SpokenInterviewWorkbench,
} from '@/ui/spoken/spoken-interview';

export const metadata: Metadata = { title: 'Spoken interview' };
export const dynamic = 'force-dynamic';

/** Server data is passed through JSON so dates arrive as strings, exactly like the client API responses. */
const plain = <T,>(v: unknown) => JSON.parse(JSON.stringify(v)) as T;

export default async function SpokenInterviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ s?: string }>;
}) {
  const { id } = await params;
  const { s } = await searchParams;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();

  const [list, capabilities] = await Promise.all([
    services.voice.list(actor, id),
    services.voice.capabilities(actor),
  ]);
  const chosen = list.find((x) => x.id === s) ?? null;
  const selected = chosen ? await services.voice.get(actor, chosen.id).catch(() => null) : null;

  return (
    <div className="page">
      <Crumbs
        items={[
          { label: 'Candidates', href: '/candidates' },
          { label: candidate.displayName, href: `/candidates/${id}` },
          { label: 'Spoken interview' },
        ]}
      />
      <PageHeader
        eyebrow={<>Spoken interview {candidate.isDemo && '· synthetic'}</>}
        title={<>Tell {candidate.displayName.split(' ')[0]}&apos;s story out loud</>}
        lede="Talk about the career, or type it. The transcript becomes source evidence with a line for every segment, and facts are proposed from it for you to confirm one by one. Nothing is added to a resume until you confirm it."
        actions={
          <Link href={`/candidates/${id}`} className="btn btn-outline">
            Back to the candidate atlas
          </Link>
        }
      />
      <SpokenInterviewWorkbench
        candidateId={id}
        candidateName={candidate.displayName}
        canWrite={actor.role !== 'viewer'}
        capabilities={plain<Capabilities>(capabilities)}
        sessions={plain<SessionListItem[]>(list)}
        selected={selected ? plain<SessionView>(selected) : null}
      />
    </div>
  );
}
