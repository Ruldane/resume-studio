import { type Db, sources } from '@resume-studio/db';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { and, eq } from 'drizzle-orm';
import { systemActor } from './actor';
import { createEvidenceService } from './evidence';

/** SYNTHETIC demo documents. "Avery Lindqvist" and every organisation are fictional (see seed.ts). */
export const DEMO_EVIDENCE_CV_TITLE = 'Synthetic CV text (demo)';
export const DEMO_EVIDENCE_LINKEDIN_TITLE = 'Synthetic LinkedIn paste (demo)';

const DEMO_CV = `SYNTHETIC DEMO DOCUMENT - fictional person and organisations.

Avery Lindqvist
avery.lindqvist@example.com | https://github.com/avery-demo | https://avery-demo.example.com

Experience
Senior Backend Engineer, Harbourline Freight  Mar 2021 - Present
- Designed an event-driven shipment tracking service in Go and Kafka serving 40 carriers
- Led the migration of the billing API from a monolith to services
Backend Engineer, Ledgerly Payments  Jan 2018 - Feb 2021
- Reduced reconciliation job runtime by 60% by moving it to batch streaming
- Maintained the on-call rotation for the payments API
Software Developer, Northwind Analytics  Jul 2016 - Dec 2017
- Built internal dashboards for customer onboarding reports

Education
BSc Computer Science, Example Institute of Technology, 2016

Skills
Languages: Python, Go, SQL
Tools: PostgreSQL, Kafka, Docker, FastAPI, pgvector
`;

// Deliberately disagrees on the Harbourline start month so the demo shows a real conflict (A02).
const DEMO_LINKEDIN = `SYNTHETIC DEMO DOCUMENT - fictional person and organisations.

Experience
Senior Backend Engineer
Harbourline Freight · Full-time
Apr 2021 - Present · 3 yrs
`;

/** Adds explicitly synthetic evidence sources and proposed claims for demo candidate A. Idempotent. */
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
    text: DEMO_CV,
  });
  const li = await ev.importText(actor, DEMO_CANDIDATE_ID, {
    kind: 'linkedin_paste',
    title: DEMO_EVIDENCE_LINKEDIN_TITLE,
    text: DEMO_LINKEDIN,
  });

  // A few reviewed skills so the review tray shows more than one state.
  const { items } = await ev.listClaims(actor, DEMO_CANDIDATE_ID, {
    predicate: 'used_skill',
    status: 'proposed',
  });
  for (const c of items.filter((x) => ['Python', 'PostgreSQL', 'Kafka'].includes(x.valueText)).slice(0, 3)) {
    await ev.confirm(actor, c.id);
  }
  return { created: true, claims: cv.counts.claims + li.counts.claims };
}
