import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { ProfileEditor, type ProfileViewData } from './profile-editor';

export const metadata: Metadata = { title: 'Profile' };
export const dynamic = 'force-dynamic';

export default async function CandidateProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();
  const view = await services.profile.get(actor, id);
  const contact = (candidate.contact ?? {}) as { location?: string };

  const initial: ProfileViewData = {
    revision: view.revision,
    displayName: view.displayName,
    headline: view.headline,
    profile: view.profile,
    recognisedSkills: view.recognisedSkills,
    claimCounts: view.claimCounts,
  };
  return (
    <div className="mx-auto max-w-[980px] px-4 sm:px-8 py-8 sm:py-12">
      <Crumbs
        items={[
          { label: 'Candidates', href: '/candidates' },
          { label: candidate.displayName, href: `/candidates/${id}` },
          { label: 'Profile' },
        ]}
      />
      <ProfileEditor
        candidateId={id}
        initial={initial}
        fallbackLocation={contact.location}
        canWrite={actor.role !== 'viewer'}
        isDemo={candidate.isDemo}
      />
    </div>
  );
}
