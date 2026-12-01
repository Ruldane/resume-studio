import { AnyDocument, type PartialDate, type ResumeDocument } from '@resume-studio/domain';
import { FileText, Mail, MapPin, Mic, Phone, UserRound } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { CreateMasterButton } from './create-master';
import { PrivacyPanel } from './privacy-panel';
import { ProfilesPanel } from './profiles-panel';

export const metadata: Metadata = { title: 'Candidate atlas' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(d: PartialDate | null | undefined, isEnd = false) {
  if (d === null) return 'Present';
  if (!d || d.precision === 'unknown') return isEnd ? '' : 'Date unknown';
  if (d.precision === 'year') return String(d.year);
  return `${MONTHS[(d.month ?? 1) - 1]} ${d.year}`;
}

export default async function CandidateAtlas({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();
  const [profiles, master] = await Promise.all([
    services.candidates.listProfiles(actor, id),
    services.documents.findMaster(actor, id),
  ]);
  const content = master ? AnyDocument.parse(master.draft) : null;
  const resume = content?.kind === 'resume' ? (content as ResumeDocument) : null;
  const contact = (candidate.contact ?? {}) as { email?: string; phone?: string; location?: string };
  const spine = resume?.sections
    .filter((s) => s.kind === 'experience' || s.kind === 'projects' || s.kind === 'education')
    .flatMap((s) => s.entries.map((e) => ({ ...e, sectionLabel: s.label, sectionKind: s.kind })));

  return (
    <div className="mx-auto max-w-[1180px] px-4 sm:px-8 py-8 sm:py-12">
      <Crumbs items={[{ label: 'Candidates', href: '/candidates' }, { label: candidate.displayName }]} />
      <header className="grid gap-6 border-b hairline pb-8 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div>
          <p className="eyebrow">Candidate atlas {candidate.isDemo && '· synthetic'}</p>
          <h1 className="mt-2 text-[40px] sm:text-[52px] leading-[1.02] font-semibold">
            {candidate.displayName}
          </h1>
          {candidate.headline && (
            <p className="mt-2 text-lg text-muted font-display italic">{candidate.headline}</p>
          )}
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
            {contact.email && (
              <li className="flex items-center gap-1.5">
                <Mail size={14} aria-hidden /> {contact.email}
              </li>
            )}
            {contact.phone && (
              <li className="flex items-center gap-1.5">
                <Phone size={14} aria-hidden /> {contact.phone}
              </li>
            )}
            {contact.location && (
              <li className="flex items-center gap-1.5">
                <MapPin size={14} aria-hidden /> {contact.location}
              </li>
            )}
          </ul>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/candidates/${id}/profile`} className="btn btn-primary">
            <UserRound size={16} aria-hidden /> Profile
          </Link>
          {master ? (
            <Link href={`/documents/${master.id}`} className="btn btn-outline">
              <FileText size={16} aria-hidden /> Open master resume
            </Link>
          ) : (
            <CreateMasterButton candidateId={id} />
          )}
          <Link href={`/candidates/${id}/evidence`} className="btn btn-outline">
            Evidence vault
          </Link>
          <Link href={`/candidates/${id}/spoken`} className="btn btn-outline">
            <Mic size={16} aria-hidden /> Spoken interview
          </Link>
        </div>
      </header>

      <div className="mt-10 grid gap-12 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-labelledby="spine-h">
          <div className="flex items-baseline justify-between">
            <h2 id="spine-h" className="text-[24px] font-semibold">
              Career spine
            </h2>
            <span className="eyebrow">From master resume</span>
          </div>
          {!spine || spine.length === 0 ? (
            <p className="mt-6 text-sm text-muted">
              No entries yet. Create or open the master resume to add roles, projects and education. Source
              imports and evidence review arrive with the evidence vault.
            </p>
          ) : (
            <ol className="relative mt-6 ml-2 border-l hairline">
              {spine.map((e) => (
                <li key={e.id} className="relative pl-7 pb-8 last:pb-0">
                  <span
                    className={`absolute -left-[5px] top-[7px] h-[9px] w-[9px] rounded-full border-2 ${
                      e.sectionKind === 'experience' ? 'border-accent bg-surface' : 'border-copper bg-surface'
                    }`}
                    aria-hidden
                  />
                  <p className="numeral text-xs text-muted">
                    {fmtDate(e.start)}
                    {e.end !== undefined && ` — ${fmtDate(e.end, true)}`}
                    <span className="ml-2 uppercase tracking-[0.06em]">{e.sectionLabel}</span>
                  </p>
                  <h3 className="mt-1 text-[19px] font-semibold">{e.title}</h3>
                  {(e.organization || e.subtitle) && (
                    <p className="text-sm text-muted">{e.organization ?? e.subtitle}</p>
                  )}
                  {e.bullets.length > 0 && (
                    <p className="mt-2 text-sm text-muted">
                      <span className="numeral">{e.bullets.length}</span> documented point
                      {e.bullets.length === 1 ? '' : 's'}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
        <section id="profiles" aria-labelledby="profiles-h">
          <h2 id="profiles-h" className="text-[24px] font-semibold">
            Career lenses
          </h2>
          <p className="mt-1 text-sm text-muted">
            Lenses change emphasis and positioning. They reuse the same factual history and never hold
            separate facts.
          </p>
          <ProfilesPanel
            candidateId={id}
            initial={profiles.map((p) => ({
              id: p.id,
              title: p.title,
              positioning: p.positioning,
              targetRoles: p.targetRoles,
              emphasizedSkills: p.emphasizedSkills,
              isDefault: p.isDefault,
              revision: p.revision,
            }))}
          />
        </section>
      </div>
      <PrivacyPanel
        candidateId={id}
        candidateName={candidate.displayName}
        isDemo={candidate.isDemo}
        canDelete={actor.kind === 'user' && actor.role === 'owner'}
      />
    </div>
  );
}
