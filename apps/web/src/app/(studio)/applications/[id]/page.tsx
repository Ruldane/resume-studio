import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { OfferCard } from '@/ui/offer/offer-card';
import { Crumbs } from '@/ui/shell/shell';
import { ViewedCandidate } from '@/ui/shell/viewed-candidate';
import type { Grade, MatchView, Priority, ReqView } from './labels';
import { Workbench } from './workbench';

export const metadata: Metadata = { title: 'Application' };

type Fields = {
  salary?: { value: { text: string } } | null;
  workMode?: { value: string } | null;
  location?: { value: string } | null;
  workAuthorization?: { value: { text: string; sponsorship: boolean | null } } | null;
};

export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const application = await services.jobs.getApplication(actor, id).catch(() => null);
  if (!application) notFound();

  const [candidate, job, matchesView, profiles, offer, selfProfile] = await Promise.all([
    services.candidates.get(actor, application.candidateId),
    services.jobs.get(actor, application.jobId, { snapshotId: application.jobSnapshotId ?? undefined }),
    services.jobs.getMatches(actor, id),
    services.candidates.listProfiles(actor, application.candidateId),
    services.applicationInsight.offerCard(actor, id),
    services.profile.get(actor, application.candidateId),
  ]);
  const profile = profiles.find((p) => p.id === application.primaryProfileId) ?? null;
  const fields = ((job.snapshot.extracted ?? {}) as { fields?: Fields }).fields ?? {};

  const requirements: ReqView[] = matchesView.items.map(({ requirement: r }) => ({
    id: r.id,
    phrase: r.phrase,
    canonical: r.canonical,
    priority: r.priority as Priority,
    type: r.type,
    weight: r.weight,
    priorityEvidence: r.priorityEvidence,
    spanStart: r.spanStart,
    spanEnd: r.spanEnd,
    overrideReason: r.overrideReason,
  }));
  const matches: Record<string, MatchView | null> = {};
  for (const { requirement, match } of matchesView.items) {
    matches[requirement.id] = match
      ? {
          grade: match.grade as Grade,
          keywordState: match.keywordState,
          rationale: match.rationale,
          reviewStatus: match.reviewStatus,
          action: match.suggestedAction.action,
          question: match.suggestedAction.question ?? null,
          placement: match.suggestedAction.placement,
          evidence: match.evidence,
        }
      : null;
  }
  const a = matchesView.alignment;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-8 sm:py-12">
      <ViewedCandidate candidateId={application.candidateId} />
      <Crumbs
        items={[{ label: 'Applications', href: '/applications' }, { label: job.job.title || 'Application' }]}
      />
      <Workbench
        overview={
          <OfferCard
            card={offer}
            canWrite={actor.role !== 'viewer'}
            experiences={selfProfile.profile.experience.map((e) => ({
              id: e.id,
              label: `${e.title}, ${e.company}`,
            }))}
          />
        }
        canWrite={actor.role !== 'viewer'}
        application={{ id: application.id, status: application.status, revision: application.revision }}
        candidate={{ id: candidate.id, name: candidate.displayName, isDemo: candidate.isDemo }}
        profileTitle={profile?.title ?? null}
        job={{
          id: job.job.id,
          title: job.job.title,
          company: job.job.company,
          location: job.job.location,
          text: job.snapshot.normalizedText,
          sourceUrl: job.snapshot.sourceUrl,
          fetchedAt: job.snapshot.fetchedAt.toISOString(),
          inputKind: job.snapshot.inputKind,
          textHash: job.snapshot.textHash,
          facts: {
            salary: fields.salary?.value.text ?? null,
            workMode: fields.workMode?.value ?? null,
            workAuthorization: fields.workAuthorization?.value.text ?? null,
          },
        }}
        research={job.companyResearch.map((c) => ({
          id: c.id,
          excerpt: c.excerpt,
          sourceType: c.sourceType,
          url: c.url,
          pageTitle: c.pageTitle,
        }))}
        requirements={requirements}
        matches={matches}
        ran={matchesView.ran}
        stale={matchesView.stale}
        alignment={{
          display: a.display,
          numerator: a.numerator,
          denominator: a.denominator,
          explanation: a.explanation,
          assessed: a.assessed,
          unknown: a.unknown.count,
          conflicting: a.conflicting.count,
          lowerBound: a.conservativeLowerBound.display,
          missingMustHaves: a.missingMustHaves,
        }}
        coverage={
          matchesView.coverage
            ? {
                display: matchesView.coverage.display,
                explanation: matchesView.coverage.explanation,
                source: matchesView.coverageSource?.title ?? null,
              }
            : null
        }
      />
    </div>
  );
}
