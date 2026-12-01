import {
  candidates,
  careerProfiles,
  type Db,
  documents,
  documentVersions,
  memberships,
  users,
  workspaces,
} from '@resume-studio/db';
import { documentHash } from '@resume-studio/documents';
import { POLICY_VERSION, type ResumeDocument } from '@resume-studio/domain';
import { buildDemoResume, DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { seedDemoEvidence } from './seed-evidence';
import { seedDemoJobs } from './seed-jobs';
import { seedDemoRadar } from './seed-radar';
import { seedSkills } from './seed-skills';

export const DEMO_WORKSPACE_SLUG = 'demo';

/**
 * Seeds the clearly labeled synthetic Demo workspace (§0). Idempotent: does nothing if it exists unless reset.
 * Contains two candidates with deliberately similar names to exercise isolation (A03).
 */
/** `extras: false` seeds only workspace, candidates, profiles and resumes (used by tests that import evidence themselves). */
export async function seedDemo(db: Db, opts: { reset?: boolean; extras?: boolean } = {}) {
  const [existing] = await db.select().from(workspaces).where(eq(workspaces.slug, DEMO_WORKSPACE_SLUG));
  if (existing && !opts.reset) return { workspaceId: existing.id, created: false };
  if (existing) await db.delete(workspaces).where(eq(workspaces.id, existing.id));

  const result = await db.transaction(async (tx) => {
    const [ws] = await tx
      .insert(workspaces)
      .values({ slug: DEMO_WORKSPACE_SLUG, name: 'Demo workspace (synthetic data)', isDemo: true })
      .returning();
    let [user] = await tx.select().from(users).where(eq(users.email, 'demo@resume-studio.invalid'));
    if (!user) {
      [user] = await tx
        .insert(users)
        .values({ email: 'demo@resume-studio.invalid', displayName: 'Demo user', passwordHash: null })
        .returning();
    }
    await tx.insert(memberships).values({ workspaceId: ws!.id, userId: user!.id, role: 'owner' });

    const resume = buildDemoResume();
    await tx.insert(candidates).values([
      {
        id: DEMO_CANDIDATE_ID,
        workspaceId: ws!.id,
        displayName: 'Avery Lindqvist',
        headline: 'Backend engineer moving into applied AI',
        contact: resume.header,
        locale: 'en-GB',
        isDemo: true,
      },
      {
        id: DEMO_CANDIDATE_B_ID,
        workspaceId: ws!.id,
        displayName: 'Avery Lindqvist-Hale',
        headline: 'Marketing operations lead',
        contact: { fullName: 'Avery Lindqvist-Hale', email: 'avery.hale@example.org', links: [] },
        locale: 'en-US',
        isDemo: true,
      },
    ]);

    await tx.insert(careerProfiles).values([
      {
        workspaceId: ws!.id,
        candidateId: DEMO_CANDIDATE_ID,
        title: 'AI Engineer',
        positioning: 'Retrieval systems, evaluation harnesses and production APIs for LLM features.',
        targetRoles: ['AI Engineer', 'Applied ML Engineer'],
        emphasizedSkills: ['RAG', 'pgvector', 'LLM evaluation', 'FastAPI', 'Python'],
        isDefault: true,
      },
      {
        workspaceId: ws!.id,
        candidateId: DEMO_CANDIDATE_ID,
        title: 'Backend Engineer',
        positioning: 'Reliable Python and Go services, API design and event-driven systems.',
        targetRoles: ['Senior Backend Engineer'],
        emphasizedSkills: ['Go', 'Python', 'PostgreSQL', 'Kafka', 'API design'],
      },
      {
        workspaceId: ws!.id,
        candidateId: DEMO_CANDIDATE_ID,
        title: 'AI Solutions Engineer',
        positioning: 'Translating operational problems into grounded LLM prototypes with guardrails.',
        targetRoles: ['AI Solutions Engineer'],
        emphasizedSkills: ['Prototyping', 'Stakeholder demos', 'RAG', 'Guardrails'],
      },
      {
        workspaceId: ws!.id,
        candidateId: DEMO_CANDIDATE_B_ID,
        title: 'Marketing Operations',
        positioning: 'Campaign operations and analytics.',
        isDefault: true,
      },
    ]);

    const docB: ResumeDocument = {
      ...resume,
      candidateId: DEMO_CANDIDATE_B_ID,
      locale: 'en-US',
      header: { fullName: 'Avery Lindqvist-Hale', email: 'avery.hale@example.org', links: [] },
      headline: null,
      summary: [
        {
          id: 'b-sum-1',
          kind: 'paragraph',
          text: 'Marketing operations lead focused on lifecycle campaigns and reporting.',
          claimIds: [],
          requirementIds: [],
          locked: false,
        },
      ],
      sections: [
        {
          id: 'b-exp',
          kind: 'experience',
          label: 'Experience',
          order: 0,
          locked: false,
          hidden: false,
          entries: [
            {
              id: 'b-exp-1',
              kind: 'experience',
              title: 'Marketing Operations Lead',
              organization: 'Brightfield Retail (fictional)',
              start: { precision: 'year', year: 2019 },
              end: null,
              description: [],
              bullets: [
                {
                  id: 'b-b1',
                  kind: 'bullet',
                  text: 'Run lifecycle email programmes and campaign reporting for a regional retailer.',
                  claimIds: [],
                  requirementIds: [],
                  locked: false,
                },
              ],
              items: [],
              claimIds: [],
              locked: false,
            },
          ],
        },
      ],
    };

    for (const [candidateId, content, title] of [
      [DEMO_CANDIDATE_ID, resume, 'Master resume'],
      [DEMO_CANDIDATE_B_ID, docB, 'Master resume'],
    ] as const) {
      const hash = documentHash(content);
      const [doc] = await tx
        .insert(documents)
        .values({
          workspaceId: ws!.id,
          candidateId,
          kind: 'resume',
          title,
          isMaster: true,
          draft: content,
          draftHash: hash,
        })
        .returning();
      const [v] = await tx
        .insert(documentVersions)
        .values({
          workspaceId: ws!.id,
          candidateId,
          documentId: doc!.id,
          versionNumber: 1,
          reason: 'Seeded demo content',
          label: 'Demo import',
          content,
          contentHash: hash,
          policyVersion: POLICY_VERSION,
        })
        .returning();
      await tx.update(documents).set({ currentVersionId: v!.id }).where(eq(documents.id, doc!.id));
    }
    return { workspaceId: ws!.id, created: true };
  });
  // Synthetic evidence (sources + claims), then a job posting + application. Evidence first so matching has claims.
  if (opts.extras !== false) {
    await seedSkills(db, result.workspaceId);
    await seedDemoEvidence(db, result.workspaceId);
    await seedDemoJobs(db, result.workspaceId);
    await seedDemoRadar(db, result.workspaceId);
  }
  return result;
}
