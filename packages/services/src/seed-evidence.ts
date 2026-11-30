import { type Db, documents, documentVersions, sources } from '@resume-studio/db';
import { documentHash } from '@resume-studio/documents';
import {
  AnyDocument,
  type DocumentBlock,
  type PartialDate,
  type ResumeDocument,
  type ResumeEntry,
} from '@resume-studio/domain';
import { buildDemoResume, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { and, eq } from 'drizzle-orm';
import { systemActor } from './actor';
import { createEvidenceService } from './evidence';
import { slugKey } from './evidence-extract';

/** SYNTHETIC demo documents. "Avery Lindqvist" and every organisation are fictional (see seed.ts). */
export const DEMO_EVIDENCE_CV_TITLE = 'Synthetic CV text (demo)';
export const DEMO_EVIDENCE_LINKEDIN_TITLE = 'Synthetic LinkedIn paste (demo)';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const stripMarkup = (s: string) => s.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
const stripFictional = (s: string) => s.replace(/\s*\(fictional\)\s*/gi, '').trim();
const fmtDate = (d: PartialDate | null | undefined) =>
  !d ? 'Present' : d.month ? `${MONTHS[d.month - 1]} ${d.year}` : String(d.year ?? '');
const fmtRange = (e: ResumeEntry) => `${fmtDate(e.start)} - ${fmtDate(e.end)}`;
/** Lower-case alphanumerics only, so dash styles and markup never break a text match. */
const norm = (s: string) =>
  stripMarkup(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/**
 * The synthetic CV text is DERIVED from the demo master resume, so the evidence and the document describe the same
 * facts (fictional names only). Skill parenthetical lists with commas are flattened so the heuristic extractor reads
 * one skill per item.
 */
export function buildDemoCvText(resume: ResumeDocument = buildDemoResume()): string {
  const out: string[] = ['SYNTHETIC DEMO DOCUMENT - fictional person and organisations.', ''];
  out.push(resume.header.fullName);
  out.push(
    [
      resume.header.email,
      resume.header.phone,
      resume.header.location,
      ...resume.header.links.map((l) => l.url),
    ]
      .filter(Boolean)
      .join(' | '),
  );
  for (const s of resume.sections) {
    out.push('', s.label);
    for (const e of s.entries) {
      if (s.kind === 'experience') {
        out.push(`${e.title}, ${stripFictional(e.organization ?? '')}  ${fmtRange(e)}`);
        for (const b of e.bullets) out.push(`- ${stripMarkup(b.text)}`);
      } else if (s.kind === 'projects') {
        out.push(e.title);
        for (const b of e.bullets) out.push(`- ${stripMarkup(b.text)}`);
      } else if (s.kind === 'skills') {
        const items = e.items.map((i) => i.replace(/\s*\([^)]*,[^)]*\)/, ''));
        out.push(`${e.title}: ${items.join(', ')}`);
      } else if (s.kind === 'education') {
        const [degree, ...rest] = e.title.split(/,\s*/);
        out.push(
          [degree, ...rest, stripFictional(e.organization ?? ''), fmtRange(e)].filter(Boolean).join(' | '),
        );
      } else if (s.kind === 'certifications') {
        out.push([e.title, e.organization, fmtDate(e.start)].filter(Boolean).join(' | '));
      } else if (s.kind === 'languages') {
        out.push(e.items.join(', '));
      }
    }
  }
  return `${out.join('\n')}\n`;
}

// Deliberately disagrees on the Harbourline start month so the demo shows a real conflict (A02).
const DEMO_LINKEDIN = `SYNTHETIC DEMO DOCUMENT - fictional person and organisations.

Experience
Senior Backend Engineer
Harbourline Freight · Full-time
Apr 2021 - Present · 3 yrs
`;

interface ClaimRef {
  id: string;
  entityKey: string;
  predicate: string;
  valueText: string;
}

/**
 * Links each factual block and entry of the demo master resume to the CONFIRMED claim that states it (exact text
 * match for bullets; entity keys for roles, projects, degrees, certifications and skill groups). Unconfirmed or
 * conflicting claims are never linked. Returns the number of references added. Idempotent.
 */
export function linkResumeToClaims(
  resume: ResumeDocument,
  confirmed: readonly ClaimRef[],
): { resume: ResumeDocument; links: number } {
  const doc = structuredClone(resume);
  let links = 0;
  const byText = new Map<string, string>();
  for (const c of confirmed) {
    if (c.predicate === 'responsible_for' || c.predicate === 'achieved') byText.set(norm(c.valueText), c.id);
  }
  const linkBlock = (b: DocumentBlock) => {
    const id = byText.get(norm(b.text));
    if (id && !b.claimIds.includes(id)) {
      b.claimIds = [...b.claimIds, id];
      links++;
    }
  };
  const setEntry = (e: ResumeEntry, ids: string[]) => {
    const merged = [...new Set([...e.claimIds, ...ids])];
    links += merged.length - e.claimIds.length;
    e.claimIds = merged;
  };
  const pick = (pred: (c: ClaimRef) => boolean) => confirmed.filter(pred).map((c) => c.id);
  for (const s of doc.sections) {
    for (const e of s.entries) {
      for (const b of [...e.description, ...e.bullets]) linkBlock(b);
      if (s.kind === 'experience') {
        const key = `exp:${slugKey(stripFictional(e.organization ?? ''))}:${slugKey(e.title)}`;
        setEntry(
          e,
          pick((c) => c.entityKey === key && (c.predicate === 'held_title' || c.predicate === 'employed_at')),
        );
      } else if (s.kind === 'projects') {
        setEntry(
          e,
          pick((c) => c.predicate === 'worked_on_project' && norm(c.valueText) === norm(e.title)),
        );
      } else if (s.kind === 'education') {
        const org = norm(stripFictional(e.organization ?? ''));
        setEntry(
          e,
          pick((c) => c.predicate === 'earned_degree' && !!org && norm(c.valueText).includes(org)),
        );
      } else if (s.kind === 'certifications') {
        setEntry(
          e,
          pick((c) => c.predicate === 'holds_certification' && norm(c.valueText).includes(norm(e.title))),
        );
      } else if (s.kind === 'languages') {
        const wanted = new Set(e.items.map(norm));
        setEntry(
          e,
          pick((c) => c.predicate === 'speaks_language' && wanted.has(norm(c.valueText))),
        );
      } else if (s.kind === 'skills') {
        const wanted = new Set(e.items.flatMap((i) => [norm(i), norm(i.replace(/\s*\(.*\)\s*$/, ''))]));
        setEntry(
          e,
          pick((c) => c.predicate === 'used_skill' && wanted.has(norm(c.valueText))),
        );
      }
    }
  }
  return { resume: doc, links };
}

/** Adds explicitly synthetic evidence sources and claims for demo candidate A. Idempotent. */
export async function seedDemoEvidence(db: Db, workspaceId: string) {
  const [existing] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(
      and(
        eq(sources.candidateId, DEMO_CANDIDATE_ID),
        eq(sources.workspaceId, workspaceId),
        eq(sources.title, DEMO_EVIDENCE_CV_TITLE),
      ),
    );
  if (existing) return { created: false, claims: 0 };

  const actor = systemActor(workspaceId);
  const ev = createEvidenceService(db, null);
  const cv = await ev.importText(actor, DEMO_CANDIDATE_ID, {
    kind: 'text_note',
    title: DEMO_EVIDENCE_CV_TITLE,
    text: buildDemoCvText(),
  });
  const li = await ev.importText(actor, DEMO_CANDIDATE_ID, {
    kind: 'linkedin_paste',
    title: DEMO_EVIDENCE_LINKEDIN_TITLE,
    text: DEMO_LINKEDIN,
  });

  // Confirm everything the demo master resume states, except the deliberate LinkedIn start-month conflict (A02) and
  // contact details, which stay proposed so the evidence review still has work.
  const { items } = await ev.listClaims(actor, DEMO_CANDIDATE_ID, { status: 'proposed', limit: 500 });
  const { groups } = await ev.listConflicts(actor, DEMO_CANDIDATE_ID);
  const conflicting = new Set(groups.flatMap((g) => g.claims.map((c) => c.id)));
  for (const c of items) {
    if (conflicting.has(c.id) || c.predicate === 'contact_detail') continue;
    await ev.confirm(actor, c.id);
  }

  await linkDemoMasterResume(db, workspaceId);
  return { created: true, claims: cv.counts.claims + li.counts.claims };
}

/** Writes the confirmed-claim references into the demo master resume (draft and its seeded first version). */
export async function linkDemoMasterResume(db: Db, workspaceId: string) {
  const actor = systemActor(workspaceId);
  const ev = createEvidenceService(db, null);
  const confirmed = (await ev.listClaims(actor, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 }))
    .items;
  const [master] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.candidateId, DEMO_CANDIDATE_ID),
        eq(documents.isMaster, true),
        eq(documents.kind, 'resume'),
      ),
    );
  if (!master) return { links: 0 };
  const parsed = AnyDocument.parse(master.draft);
  if (parsed.kind !== 'resume') return { links: 0 };
  const { resume, links } = linkResumeToClaims(parsed, confirmed);
  if (links === 0) return { links: 0 };
  const hash = documentHash(resume);
  await db.transaction(async (tx) => {
    await tx.update(documents).set({ draft: resume, draftHash: hash }).where(eq(documents.id, master.id));
    if (master.currentVersionId)
      await tx
        .update(documentVersions)
        .set({ content: resume, contentHash: hash })
        .where(eq(documentVersions.id, master.currentVersionId));
  });
  return { links };
}
