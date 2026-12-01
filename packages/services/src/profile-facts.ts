/**
 * Pure derivation of evidence facts and of the "self-declared" source text from the candidate's structured profile
 * (docs/adr/0010). No database access here: the profile service diffs these facts against stored claims.
 *
 * Every fact has a stable `factKey` so an edit updates the same claim and a removal retires exactly that claim.
 * Only statements of the user's career are facts. The free-text "about" summary and the links are NOT turned into
 * claims: a summary can contain aspirations, and links are contact details.
 */

import { createHash } from 'node:crypto';
import { formatMonthYear, type ProfileDocument } from '@resume-studio/domain';
import { canonicalize } from '@resume-studio/intelligence';

export const PROFILE_ORIGIN = 'profile';

export interface ProfileFact {
  /** Stable key, unique per candidate: `${entryId}#...`. */
  factKey: string;
  /** The profile entry (or 'header') the fact comes from; used to link the fact to its source span. */
  entryId: string;
  entityKey: string;
  entityLabel: string;
  predicate:
    | 'held_title'
    | 'employed_at'
    | 'responsible_for'
    | 'used_skill'
    | 'earned_degree'
    | 'holds_certification'
    | 'worked_on_project'
    | 'speaks_language';
  value: Record<string, unknown>;
  valueText: string;
  precision: 'month' | 'year' | 'unknown';
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const shortHash = (s: string) => createHash('sha256').update(norm(s)).digest('hex').slice(0, 12);
const range = (start: string, end: string | undefined, current: boolean) =>
  `${formatMonthYear(start)} – ${current ? 'Present' : formatMonthYear(end)}`;
const joinText = (parts: Array<string | undefined>) => parts.filter(Boolean).join(', ');

function withOrigin(entryId: string, section: string, factKey: string, value: Record<string, unknown>) {
  return {
    ...value,
    origin: PROFILE_ORIGIN,
    profileSection: section,
    profileEntryId: entryId,
    profileFactKey: factKey,
  };
}

/** The user's spelling is kept; the taxonomy canonical form (when one matches) is only added alongside. */
function skillValue(name: string) {
  const c = canonicalize(name);
  return c.termId ? { skill: name, canonical: c.canonical, termId: c.termId } : { skill: name };
}

export function deriveProfileFacts(doc: ProfileDocument): ProfileFact[] {
  const out: ProfileFact[] = [];
  const push = (section: string, f: Omit<ProfileFact, 'value'> & { value: Record<string, unknown> }) =>
    out.push({ ...f, value: withOrigin(f.entryId, section, f.factKey, f.value) });

  // Skills used inside an experience: its own list plus top-level skills that point at it.
  const usedBy = new Map<string, string[]>();
  for (const s of doc.skills) {
    for (const id of s.usedIn) usedBy.set(id, [...(usedBy.get(id) ?? []), s.name]);
  }

  for (const e of doc.experience) {
    const entityKey = `exp:p-${e.id}`;
    const entityLabel = `${e.title} at ${e.company}`;
    const precision = e.start.length === 4 ? 'year' : 'month';
    push('experience', {
      factKey: `${e.id}#title`,
      entryId: e.id,
      entityKey,
      entityLabel,
      predicate: 'held_title',
      value: { title: e.title, organization: e.company, ...(e.location && { location: e.location }) },
      valueText: `${e.title}, ${e.company}`,
      precision: 'unknown',
    });
    push('experience', {
      factKey: `${e.id}#dates`,
      entryId: e.id,
      entityKey,
      entityLabel,
      predicate: 'employed_at',
      value: {
        organization: e.company,
        title: e.title,
        start: e.start,
        end: e.current ? null : (e.end ?? null),
        current: e.current,
      },
      valueText: `${e.company}, ${range(e.start, e.end, e.current)}`,
      precision,
    });
    const seenBullets = new Set<string>();
    for (const b of e.bullets) {
      const k = shortHash(b);
      if (seenBullets.has(k)) continue;
      seenBullets.add(k);
      push('experience', {
        factKey: `${e.id}#bullet:${k}`,
        entryId: e.id,
        entityKey,
        entityLabel,
        predicate: 'responsible_for',
        value: { text: b },
        valueText: b,
        precision: 'unknown',
      });
    }
    const seenSkills = new Set<string>();
    for (const name of [...e.skills, ...(usedBy.get(e.id) ?? [])]) {
      const k = norm(name);
      if (seenSkills.has(k)) continue;
      seenSkills.add(k);
      push('experience', {
        factKey: `${e.id}#skill:${k}`,
        entryId: e.id,
        entityKey,
        entityLabel,
        predicate: 'used_skill',
        value: skillValue(name),
        valueText: name,
        precision: 'unknown',
      });
    }
  }

  for (const s of doc.skills) {
    push('skills', {
      factKey: `${s.id}#skill`,
      entryId: s.id,
      entityKey: `skill:p-${s.id}`,
      entityLabel: s.name,
      predicate: 'used_skill',
      value: {
        ...skillValue(s.name),
        ...(s.level && { level: s.level }),
        ...(s.years !== undefined && { years: s.years }),
        ...(s.usedIn.length && { usedIn: s.usedIn }),
      },
      valueText: s.name,
      precision: 'unknown',
    });
  }

  for (const e of doc.education) {
    const year = e.end?.slice(0, 4);
    push('education', {
      factKey: `${e.id}#degree`,
      entryId: e.id,
      entityKey: `edu:p-${e.id}`,
      entityLabel: joinText([e.degree, e.institution]),
      predicate: 'earned_degree',
      value: {
        degree: e.degree,
        institution: e.institution,
        ...(e.field && { field: e.field }),
        ...(e.start && { start: e.start }),
        ...(e.end && { end: e.end }),
        ...(year && { year }),
      },
      valueText: joinText([e.degree, e.field, e.institution, year]),
      precision: year ? 'year' : 'unknown',
    });
  }

  for (const c of doc.certifications) {
    const year = c.date?.slice(0, 4);
    push('certifications', {
      factKey: `${c.id}#cert`,
      entryId: c.id,
      entityKey: `cert:p-${c.id}`,
      entityLabel: c.name,
      predicate: 'holds_certification',
      value: {
        name: c.name,
        ...(c.issuer && { issuer: c.issuer }),
        ...(c.date && { date: c.date }),
        ...(year && { year }),
        ...(c.url && { url: c.url }),
      },
      valueText: joinText([c.name, c.issuer, year]),
      precision: c.date ? (c.date.length === 4 ? 'year' : 'month') : 'unknown',
    });
  }

  for (const p of doc.projects) {
    const entityKey = `project:p-${p.id}`;
    push('projects', {
      factKey: `${p.id}#project`,
      entryId: p.id,
      entityKey,
      entityLabel: p.name,
      predicate: 'worked_on_project',
      value: {
        name: p.name,
        ...(p.description && { description: p.description }),
        ...(p.url && { url: p.url }),
      },
      valueText: p.description ? `${p.name} – ${p.description}` : p.name,
      precision: 'unknown',
    });
    const seen = new Set<string>();
    for (const name of p.skills) {
      const k = norm(name);
      if (seen.has(k)) continue;
      seen.add(k);
      push('projects', {
        factKey: `${p.id}#skill:${k}`,
        entryId: p.id,
        entityKey,
        entityLabel: p.name,
        predicate: 'used_skill',
        value: skillValue(name),
        valueText: name,
        precision: 'unknown',
      });
    }
  }

  for (const l of doc.languages) {
    push('languages', {
      factKey: `${l.id}#language`,
      entryId: l.id,
      entityKey: `lang:p-${l.id}`,
      entityLabel: l.language,
      predicate: 'speaks_language',
      value: { language: l.language, ...(l.proficiency && { proficiency: l.proficiency }) },
      valueText: l.proficiency ? `${l.language} (${l.proficiency})` : l.language,
      precision: 'unknown',
    });
  }
  return out;
}

// ───────────── source text ("Profile (self-declared)") ─────────────

export interface ProfileSourceText {
  text: string;
  /** Character range of each entry's block, keyed by entry id. */
  spans: Map<string, { start: number; end: number }>;
}

/**
 * Deterministic text of the profile with one block per entry. It is the snapshot of the `manual_entry` source, so each
 * claim can point at the exact lines the user wrote.
 */
export function renderProfileSource(
  doc: ProfileDocument,
  header: { displayName: string; headline?: string | null },
): ProfileSourceText {
  let text = '';
  const spans = new Map<string, { start: number; end: number }>();
  const line = (s: string) => {
    text += `${s}\n`;
  };
  const block = (id: string, lines: string[]) => {
    const start = text.length;
    for (const l of lines) line(l);
    spans.set(id, { start, end: text.length - 1 });
  };
  line('Profile (self-declared by the candidate)');
  line(header.displayName + (header.headline ? ` - ${header.headline}` : ''));
  if (doc.header.location) line(doc.header.location);
  line('');

  const section = (name: string, any: boolean) => {
    if (!any) return false;
    line(name);
    return true;
  };
  const dateRange = (a?: string, b?: string) =>
    a || b ? ` (${[formatMonthYear(a), formatMonthYear(b)].filter(Boolean).join(' – ')})` : '';

  if (section('Experience', doc.experience.length > 0)) {
    for (const e of doc.experience) {
      const lines = [
        `${e.title}, ${e.company}${e.location ? `, ${e.location}` : ''} | ${range(e.start, e.end, e.current)}`,
        ...e.bullets.map((b) => `- ${b}`),
      ];
      const skills = [...e.skills, ...doc.skills.filter((s) => s.usedIn.includes(e.id)).map((s) => s.name)];
      if (skills.length) lines.push(`Skills used: ${[...new Set(skills)].join(', ')}`);
      block(e.id, lines);
    }
    line('');
  }
  if (section('Education', doc.education.length > 0)) {
    for (const e of doc.education)
      block(e.id, [
        `${joinText([e.degree, e.field, e.institution])}${dateRange(e.start, e.end)}`,
        ...(e.details ? [e.details] : []),
      ]);
    line('');
  }
  if (section('Skills', doc.skills.length > 0)) {
    const exp = new Map(doc.experience.map((e) => [e.id, e.company]));
    for (const s of doc.skills) {
      const meta = [s.level, s.years !== undefined ? `${s.years} years` : undefined]
        .filter(Boolean)
        .join(', ');
      const where = s.usedIn.map((id) => exp.get(id)).filter(Boolean);
      block(s.id, [
        `${s.name}${meta ? ` (${meta})` : ''}${where.length ? ` - used at ${where.join(', ')}` : ''}`,
      ]);
    }
    line('');
  }
  if (section('Certifications', doc.certifications.length > 0)) {
    for (const c of doc.certifications)
      block(c.id, [joinText([c.name, c.issuer, c.date ? formatMonthYear(c.date) : undefined])]);
    line('');
  }
  if (section('Projects', doc.projects.length > 0)) {
    for (const p of doc.projects)
      block(p.id, [
        `${p.name}${p.description ? ` – ${p.description}` : ''}`,
        ...(p.skills.length ? [`Skills used: ${p.skills.join(', ')}`] : []),
      ]);
    line('');
  }
  if (section('Languages', doc.languages.length > 0)) {
    for (const l of doc.languages)
      block(l.id, [l.proficiency ? `${l.language} (${l.proficiency})` : l.language]);
    line('');
  }
  return { text: text.trimEnd(), spans };
}
