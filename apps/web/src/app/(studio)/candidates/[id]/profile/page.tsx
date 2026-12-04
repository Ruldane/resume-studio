import { Eye } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { ContextDocuments } from '@/ui/profile/context-documents';
import { isEmptyProfile, ProfileReadView } from '@/ui/profile/profile-read';
import { ProofProjectsPanel } from '@/ui/proof/proof-projects';
import { Crumbs } from '@/ui/shell/shell';
import { TremplinProfileSync } from '@/ui/tremplin/profile-sync';
import { ProfileEditor, type ProfileViewData } from './profile-editor';

export const metadata: Metadata = { title: 'Profile' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function CandidateProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();
  const view = await services.profile.get(actor, id);
  const contact = (candidate.contact ?? {}) as { location?: string };
  const canWrite = actor.role !== 'viewer';

  // ?mode=edit opens the editor directly; a brand-new empty profile opens there too (when the viewer may write).
  const empty = isEmptyProfile(view.profile, view.headline);
  const wantsEdit = (Array.isArray(sp.mode) ? sp.mode[0] : sp.mode) === 'edit';
  const editing = canWrite && (wantsEdit || empty);

  const initial: ProfileViewData = {
    revision: view.revision,
    displayName: view.displayName,
    headline: view.headline,
    profile: view.profile,
    recognisedSkills: view.recognisedSkills,
    claimCounts: view.claimCounts,
  };
  return (
    <div className="page page-narrow">
      <Crumbs
        items={[
          { label: 'Candidates', href: '/candidates' },
          { label: candidate.displayName, href: `/candidates/${id}` },
          { label: 'Profile' },
        ]}
      />
      {editing ? (
        <>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <p className="eyebrow">Editing</p>
            {!empty && (
              <Link href={`/candidates/${id}/profile`} className="btn btn-outline btn-sm">
                <Eye size={15} aria-hidden /> View profile
              </Link>
            )}
          </div>
          {empty && (
            <div className="mb-6">
              <Note title="Start your profile">
                Nothing here yet. Add a headline, your roles and your skills in your own words. Each saved
                entry becomes a confirmed fact that your resumes can draw on.
              </Note>
            </div>
          )}
          <ProfileEditor
            candidateId={id}
            initial={initial}
            fallbackLocation={contact.location}
            canWrite={canWrite}
            isDemo={candidate.isDemo}
          />
        </>
      ) : (
        <ProfileReadView
          candidateId={id}
          displayName={view.displayName}
          headline={view.headline}
          location={view.profile.header.location ?? contact.location}
          profile={view.profile}
          canEdit={canWrite}
          isDemo={candidate.isDemo}
        />
      )}
      {/* Wave 2: material beyond the CV, and plans that turn a gap into real proof. */}
      <div className="mt-8 space-y-8">
        <ContextDocuments candidateId={id} canWrite={canWrite} />
        <TremplinProfileSync candidateId={id} canWrite={canWrite} />
        <ProofProjectsPanel candidateId={id} canWrite={canWrite} />
      </div>
    </div>
  );
}
