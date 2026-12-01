import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import type { ClaimItem, SourceItem } from './types';
import { EvidenceWorkbench } from './workbench';

export const metadata: Metadata = { title: 'Evidence vault' };

export default async function EvidencePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ claim?: string }>;
}) {
  const { id } = await params;
  const { claim: linkedClaim } = await searchParams;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();

  const [{ items }, sources, counts] = await Promise.all([
    services.evidence.listClaims(actor, id, { limit: 500 }),
    services.evidence.listSources(actor, id),
    services.evidence.statusCounts(actor, id),
  ]);

  const claims: ClaimItem[] = items.map((c) => ({
    id: c.id,
    entityKey: c.entityKey,
    entityLabel: c.entityLabel,
    predicate: c.predicate,
    valueText: c.valueText,
    assertionStatus: c.assertionStatus as ClaimItem['assertionStatus'],
    verification: c.verification,
    revision: c.revision,
    value: (c.value ?? {}) as Record<string, unknown>,
    conflictWith: c.conflictWith,
    supports: c.supports,
    twinIds: c.twinIds,
  }));
  const sourceItems: SourceItem[] = sources.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    url: s.url,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
    claimCount: s.claimCount,
    proposedCount: s.proposedCount,
  }));
  const conflictCount = new Set(claims.filter((c) => c.conflictWith.length > 0).map((c) => c.entityKey)).size;

  return (
    <div className="page">
      <Crumbs
        items={[
          { label: 'Candidates', href: '/candidates' },
          { label: candidate.displayName, href: `/candidates/${id}` },
          { label: 'Evidence' },
        ]}
      />
      <PageHeader
        eyebrow={<>Evidence vault {candidate.isDemo && '· synthetic'}</>}
        title={<>What can be said about {candidate.displayName.split(' ')[0]}</>}
        lede="Sources go in, facts come out as proposals linked to the exact lines they were read from. Only facts you confirm can support a document. Extraction here is rule-based and can miss or misread things, so review before relying on it."
        actions={
          <>
            <dl className="grid grid-cols-4 gap-x-6 text-sm">
              {[
                ['To review', counts.proposed ?? 0],
                ['Confirmed', counts.confirmed ?? 0],
                ['Disputed', counts.disputed ?? 0],
                ['Conflicts', conflictCount],
              ].map(([label, n]) => (
                <div key={label as string}>
                  <dt className="eyebrow">{label}</dt>
                  <dd className="numeral mt-1 text-[28px] leading-none font-semibold">{n}</dd>
                </div>
              ))}
            </dl>
          </>
        }
      />
      <p className="mt-3 text-sm text-muted">
        <Link href={`/candidates/${id}`} className="underline underline-offset-2">
          Back to the candidate atlas
        </Link>
      </p>

      <EvidenceWorkbench
        candidateId={id}
        canWrite={actor.role !== 'viewer'}
        claims={claims}
        sources={sourceItems}
        initialClaimId={linkedClaim ?? null}
      />
    </div>
  );
}
