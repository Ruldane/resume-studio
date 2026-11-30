import { applications, careerProfiles, type Db, jobs } from '@resume-studio/db';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { and, asc, desc, eq } from 'drizzle-orm';
import { systemActor } from './actor';
import { createJobService } from './jobs';

/** Fictional posting used only by the Demo workspace. The employer does not exist. */
export const JOB_TEXT = `Applied AI Engineer
Company: Lumenvale Analytics
Location: Remote, EU time zones
Salary: €85,000 – €105,000 per year

About Lumenvale Analytics
Lumenvale Analytics is a fictional company created for the Resume Studio demo workspace. This posting is synthetic sample data and does not describe a real employer or role. We imagine building retrieval-based assistants for synthetic enterprise customers.

What you will do
- Design and ship retrieval-augmented generation (RAG) services
- Build evaluation harnesses for LLM features and track regressions
- Run services on Kubernetes alongside the platform team

Requirements
- Strong Python skills
- Experience with RAG pipelines and vector databases
- Kubernetes in production
- Production LLM evaluation experience
- PostgreSQL

Nice to have
- Experience with FastAPI
- Familiarity with Docker

Right to work
Visa sponsorship is not available for this role. Candidates must already have the right to work in the EU.
`;

/**
 * Seeds one clearly fictional job posting and an application for demo candidate A. Idempotent. Not called from
 * `seed.ts`; the caller (CLI / test) invokes it after `seedDemo`.
 */
export async function seedDemoJobs(db: Db, workspaceId: string) {
  const actor = systemActor(workspaceId);
  const [existing] = await db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.candidateId, DEMO_CANDIDATE_ID),
        eq(jobs.title, 'Applied AI Engineer'),
        eq(jobs.company, 'Lumenvale Analytics'),
      ),
    )
    .orderBy(asc(applications.createdAt))
    .limit(1);
  if (existing) return { applicationId: existing.id, jobId: existing.jobId, created: false };

  const [profile] = await db
    .select()
    .from(careerProfiles)
    .where(and(eq(careerProfiles.candidateId, DEMO_CANDIDATE_ID), eq(careerProfiles.title, 'AI Engineer')))
    .orderBy(desc(careerProfiles.isDefault));
  const jobsSvc = createJobService(db);
  const app = await jobsSvc.createApplication(actor, {
    candidateId: DEMO_CANDIDATE_ID,
    profileId: profile?.id,
    text: JOB_TEXT,
    notes: 'Synthetic demo application.',
  });
  return { applicationId: app.id, jobId: app.jobId, created: true };
}
