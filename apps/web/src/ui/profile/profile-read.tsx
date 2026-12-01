import { formatMonthYear, type ProfileDocument } from '@resume-studio/domain';
import { ArrowUpRight, MapPin, Pencil } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Avatar, LinkChips } from './profile-parts';

const LEVELS = [
  ['expert', 'Expert'],
  ['advanced', 'Advanced'],
  ['intermediate', 'Intermediate'],
  ['beginner', 'Beginner'],
] as const;

/** A profile with nothing the candidate wrote yet: the page opens in edit mode with a friendly start. */
export function isEmptyProfile(doc: ProfileDocument, headline: string | null): boolean {
  return (
    !headline?.trim() &&
    !doc.header.about &&
    !doc.header.location &&
    doc.links.length +
      doc.experience.length +
      doc.education.length +
      doc.skills.length +
      doc.certifications.length +
      doc.projects.length +
      doc.languages.length ===
      0
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="sheet p-5 sm:p-6">
      <h2 id={id} className="font-display text-[22px] font-semibold leading-tight">
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Chip({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'strong' }) {
  return (
    <li
      className={`border px-2 py-0.5 text-[13px] ${tone === 'strong' ? 'border-accent bg-accent-soft font-semibold' : 'border-line bg-canvas'}`}
      style={{ borderRadius: 'var(--radius-sm)' }}
    >
      {children}
    </li>
  );
}

function dates(start: string | undefined, end: string | undefined, current?: boolean) {
  const s = formatMonthYear(start);
  const e = current ? 'Present' : formatMonthYear(end);
  if (s && e) return `${s} – ${e}`;
  return s || e || '';
}

export function ProfileReadView({
  candidateId,
  displayName,
  headline,
  location,
  profile,
  canEdit,
  isDemo,
}: {
  candidateId: string;
  displayName: string;
  headline: string | null;
  location: string | undefined;
  profile: ProfileDocument;
  canEdit: boolean;
  isDemo: boolean;
}) {
  const { about } = profile.header;
  const skillGroups: Array<{ label: string; items: ProfileDocument['skills'] }> = [];
  for (const [key, label] of LEVELS) {
    const items = profile.skills.filter((s) => s.level === key);
    if (items.length) skillGroups.push({ label, items });
  }
  const unrated = profile.skills.filter((s) => !s.level);
  if (unrated.length)
    skillGroups.push({ label: skillGroups.length ? 'Other skills' : 'Skills', items: unrated });
  const empty = isEmptyProfile(profile, headline);

  return (
    <div className="space-y-5">
      <header className="sheet p-5 sm:p-7">
        <div className="flex flex-wrap items-start gap-4 sm:gap-5">
          <Avatar name={displayName} size={72} />
          <div className="min-w-0 flex-1">
            <p className="eyebrow">Profile {isDemo && '· synthetic'}</p>
            <h1 className="mt-1 break-words font-display text-[30px] font-semibold leading-tight sm:text-[36px]">
              {displayName}
            </h1>
            {headline && <p className="mt-1 text-[17px]">{headline}</p>}
            {location && (
              <p className="mt-2 flex items-center gap-1.5 text-sm text-muted">
                <MapPin size={14} aria-hidden /> {location}
              </p>
            )}
            <LinkChips links={profile.links} className="mt-3" />
          </div>
          {canEdit && (
            <Link href={`/candidates/${candidateId}/profile?mode=edit`} className="btn btn-outline">
              <Pencil size={15} aria-hidden /> Edit profile
            </Link>
          )}
        </div>
        {about && (
          <div className="mt-5 border-t hairline pt-4">
            <h2 className="eyebrow">About</h2>
            <p className="mt-2 max-w-[75ch] whitespace-pre-line text-[15px] leading-relaxed">{about}</p>
          </div>
        )}
      </header>

      {empty && (
        <p className="sheet p-5 text-sm text-muted">
          This profile is empty.{canEdit ? ' Use Edit profile to add your story in your own words.' : ''}
        </p>
      )}

      {profile.experience.length > 0 && (
        <Section id="read-experience" title="Experience">
          <ol className="relative ml-2 border-l border-line-strong">
            {profile.experience.map((e) => (
              <li key={e.id} className="relative pb-7 pl-6 last:pb-0">
                <span
                  aria-hidden
                  className={`absolute -left-[6px] top-1.5 h-[11px] w-[11px] rounded-full border-2 border-accent ${e.current ? 'bg-accent' : 'bg-surface'}`}
                />
                <h3 className="text-[17px] font-semibold leading-snug">{e.title}</h3>
                <p className="text-sm">
                  {e.company}
                  {e.location ? <span className="text-muted"> · {e.location}</span> : null}
                </p>
                <p className="numeral mt-0.5 text-xs text-muted">
                  {dates(e.start, e.end, e.current)}
                  {e.current && <span className="sr-only"> (current role)</span>}
                </p>
                {e.bullets.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[15px] marker:text-muted">
                    {e.bullets.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                )}
                {e.skills.length > 0 && (
                  <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={`Skills used at ${e.company}`}>
                    {e.skills.map((s) => (
                      <Chip key={s}>{s}</Chip>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </Section>
      )}

      {profile.education.length > 0 && (
        <Section id="read-education" title="Education">
          <ul className="divide-y divide-line">
            {profile.education.map((e) => (
              <li key={e.id} className="py-3 first:pt-0 last:pb-0">
                <h3 className="font-semibold">{e.institution}</h3>
                <p className="text-sm">
                  {e.degree}
                  {e.field ? `, ${e.field}` : ''}
                </p>
                {(e.start || e.end) && <p className="numeral text-xs text-muted">{dates(e.start, e.end)}</p>}
                {e.details && <p className="mt-1 text-sm text-muted">{e.details}</p>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {skillGroups.length > 0 && (
        <Section id="read-skills" title="Skills">
          <div className="space-y-4">
            {skillGroups.map((g) => (
              <div key={g.label}>
                {(skillGroups.length > 1 || g.label !== 'Skills') && <h3 className="eyebrow">{g.label}</h3>}
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {g.items.map((s) => (
                    <Chip
                      key={s.id}
                      tone={s.level === 'expert' || s.level === 'advanced' ? 'strong' : 'plain'}
                    >
                      {s.name}
                      {s.years !== undefined && (
                        <span className="numeral text-xs text-muted"> · {s.years} y</span>
                      )}
                      {s.level && <span className="sr-only"> ({g.label})</span>}
                    </Chip>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      )}

      {profile.certifications.length > 0 && (
        <Section id="read-certifications" title="Certifications">
          <ul className="divide-y divide-line">
            {profile.certifications.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 first:pt-0 last:pb-0"
              >
                <span className="font-semibold">
                  {c.url ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-accent"
                    >
                      {c.name}
                      <ArrowUpRight size={13} aria-hidden />
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    c.name
                  )}
                </span>
                {c.issuer && <span className="text-sm text-muted">{c.issuer}</span>}
                {c.date && <span className="numeral text-xs text-muted">{formatMonthYear(c.date)}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {profile.projects.length > 0 && (
        <Section id="read-projects" title="Projects">
          <ul className="divide-y divide-line">
            {profile.projects.map((p) => (
              <li key={p.id} className="py-3.5 first:pt-0 last:pb-0">
                <h3 className="font-semibold">
                  {p.url ? (
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-accent"
                    >
                      {p.name}
                      <ArrowUpRight size={14} aria-hidden />
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    p.name
                  )}
                </h3>
                {p.description && <p className="mt-1 text-[15px]">{p.description}</p>}
                {p.skills.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Skills used in ${p.name}`}>
                    {p.skills.map((s) => (
                      <Chip key={s}>{s}</Chip>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {profile.languages.length > 0 && (
        <Section id="read-languages" title="Languages">
          <ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
            {profile.languages.map((l) => (
              <li key={l.id} className="flex items-baseline justify-between gap-3 border-b hairline pb-1.5">
                <span className="font-semibold">{l.language}</span>
                {l.proficiency && <span className="text-sm text-muted">{l.proficiency}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
