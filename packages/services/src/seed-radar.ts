import { type Db, jobSnapshots, radarSets } from '@resume-studio/db';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { and, eq } from 'drizzle-orm';
import { systemActor } from './actor';
import { createJobService } from './jobs';
import { createRadarService } from './radar';

export const DEMO_RADAR_SET_NAME = 'Backend and AI market (SYNTHETIC demo)';

type Fixture = { title: string; company: string; must: string[]; nice: string[]; daysAgo: number };

/** Fictional postings and employers. Older postings lean on classic backend skills, newer ones on platform skills. */
const FIXTURES: Fixture[] = [
  {
    title: 'Backend Engineer, Payments',
    company: 'Fenwick Ledger',
    must: ['Python', 'PostgreSQL', 'Docker', 'Kafka'],
    nice: ['AWS'],
    daysAgo: 38,
  },
  {
    title: 'Integration Engineer',
    company: 'Corvid Logistics',
    must: ['Python', 'Django', 'PostgreSQL', 'Kafka'],
    nice: ['Docker'],
    daysAgo: 34,
  },
  {
    title: 'API Engineer',
    company: 'Tideway Systems',
    must: ['FastAPI', 'PostgreSQL', 'Docker', 'AWS'],
    nice: ['Kubernetes'],
    daysAgo: 31,
  },
  {
    title: 'Senior Backend Engineer, Go',
    company: 'Marlowe Freight',
    must: ['Go', 'PostgreSQL', 'Docker', 'Kubernetes'],
    nice: ['Kafka'],
    daysAgo: 27,
  },
  {
    title: 'Applied AI Engineer',
    company: 'Quillon Labs',
    must: ['Python', 'RAG', 'LLM evaluation', 'FastAPI'],
    nice: ['Docker'],
    daysAgo: 22,
  },
  {
    title: 'Data Platform Engineer',
    company: 'Harrow Metrics',
    must: ['Python', 'SQL', 'Kafka', 'Kubernetes'],
    nice: ['Terraform'],
    daysAgo: 18,
  },
  {
    title: 'LLM Application Engineer',
    company: 'Brightwater AI',
    must: ['Python', 'RAG', 'FastAPI', 'Kubernetes'],
    nice: ['LLM evaluation'],
    daysAgo: 14,
  },
  {
    title: 'Platform Engineer',
    company: 'Oakmere Cloud',
    must: ['Kubernetes', 'Terraform', 'AWS', 'Docker', 'Go'],
    nice: ['Kafka'],
    daysAgo: 10,
  },
  {
    title: 'ML Platform Engineer',
    company: 'Lanternfield',
    must: ['Python', 'Kubernetes', 'Terraform', 'Docker'],
    nice: ['RAG'],
    daysAgo: 7,
  },
  {
    title: 'Search Engineer',
    company: 'Pellam Retail',
    must: ['Python', 'RAG', 'pgvector', 'PostgreSQL'],
    nice: ['Kubernetes'],
    daysAgo: 5,
  },
  {
    title: 'Cloud Backend Engineer',
    company: 'Starling Dock',
    must: ['Go', 'Kubernetes', 'AWS', 'Terraform'],
    nice: ['PostgreSQL'],
    daysAgo: 3,
  },
  {
    title: 'Retrieval Engineer',
    company: 'Vesper Docs',
    must: ['Python', 'RAG', 'Kubernetes', 'LLM evaluation'],
    nice: ['FastAPI'],
    daysAgo: 1,
  },
];

const posting = (f: Fixture) => `${f.title}
Company: ${f.company} (fictional)
Location: Remote, EU time zones

About ${f.company}
SYNTHETIC SAMPLE POSTING for the Resume Studio demo workspace. ${f.company} does not exist and this is not a real role.

Requirements
${f.must.map((m) => `- ${m}`).join('\n')}

Nice to have
${f.nice.map((m) => `- ${m}`).join('\n')}
`;

/**
 * Seeds one clearly synthetic radar set for demo candidate A. Idempotent. Capture dates are spread over five weeks
 * so the rising-terms view has data. Not called from `seedDemo` base path; `seedDemo` invokes it with the extras.
 */
export async function seedDemoRadar(db: Db, workspaceId: string) {
  const [existing] = await db
    .select({ id: radarSets.id })
    .from(radarSets)
    .where(
      and(
        eq(radarSets.workspaceId, workspaceId),
        eq(radarSets.candidateId, DEMO_CANDIDATE_ID),
        eq(radarSets.name, DEMO_RADAR_SET_NAME),
      ),
    );
  if (existing) return { setId: existing.id, created: false };

  const actor = systemActor(workspaceId);
  const radar = createRadarService({ db, jobs: createJobService(db) });
  const set = await radar.create(actor, { candidateId: DEMO_CANDIDATE_ID, name: DEMO_RADAR_SET_NAME });
  await radar.bulkImport(actor, set.id, { mode: 'paste', text: FIXTURES.map(posting).join('\n---\n') });
  const { jobs } = await radar.get(actor, set.id);
  const day = 86_400_000;
  for (const j of jobs) {
    const f = FIXTURES.find((x) => x.title === j.title);
    if (!f) continue;
    await db
      .update(jobSnapshots)
      .set({ fetchedAt: new Date(Date.now() - f.daysAgo * day) })
      .where(eq(jobSnapshots.id, j.snapshotId));
  }
  return { setId: set.id, created: true };
}
