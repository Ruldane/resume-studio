/**
 * Wave-2 tables are candidate-owned: they are exported with the candidate, deleted with the candidate, never reach another
 * candidate, and the database itself refuses cross-candidate references (composite foreign keys). Also a file upload through
 * the same document path. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { scriptedModel } from '@resume-studio/ai/testing';
import { candidates, committeePasses, profileDocuments, proofProjects, sources } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { CANDIDATE_OWNED_TABLES } from './privacy';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let appA: string;
let k8sReq: string;

const COURSE = `Cloud Native Fundamentals
Module 2: Deploying workloads on Kubernetes
`;

const reply = (_i: number, { prompt }: { prompt: unknown }) => {
  const p = JSON.stringify(prompt);
  if (p.includes('learning_extract'))
    return JSON.stringify({
      facts: [
        { kind: 'skill', label: 'Kubernetes', quote: 'Deploying workloads on Kubernetes', confidence: 70 },
      ],
    });
  if (p.includes('proof_project_plan'))
    return JSON.stringify({
      title: 'A weekend project',
      goal: 'Build a small service that shows the skill in code.',
      scope: { included: ['One service'], excluded: [] },
      steps: [
        { title: 'Plan', detail: 'Write the plan.', hours: 1 },
        { title: 'Build', detail: 'Build the thing.', hours: 4 },
        { title: 'Document', detail: 'Write the README.', hours: 1 },
      ],
      estimatedHours: 6,
      repoName: 'weekend-proof',
      repoTree: ['README.md', 'src/', 'src/main.py', 'tests/'],
      readmeOutline: [
        { heading: 'Goal', points: [] },
        { heading: 'Run', points: [] },
        { heading: 'Notes', points: [] },
      ],
      doneCriteria: ['Tests pass', 'README explains how to run it'],
      demonstrates: 'A reviewer can run the tests and read the code.',
    });
  if (p.includes('committee_debate'))
    return JSON.stringify({
      turns: [
        { persona: 'hr_screener', message: 'Readable.' },
        { persona: 'tech_lead', message: 'Needs detail.' },
        { persona: 'hiring_manager', message: 'I would call.' },
      ],
      summary: 'The committee leans towards a call with caveats.',
    });
  return JSON.stringify({ verdict: 'hold', headline: 'A fair packet.' });
};

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const script = scriptedModel([reply]);
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' }),
    copilot: { adapterOptions: { modelFactory: () => script.model } },
  });
  await seedDemo(h.db);
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  await svc.providers.create(owner, {
    label: 'Mock provider',
    providerType: 'openai_compatible',
    baseUrl: 'https://llm.example.com/v1',
    model: 'mock-model-a',
    apiKey: 'sk-test-0123456789abcdef',
    dataConsent: true,
  });
  await h.db.update(candidates).set({ isDemo: false });
  appA = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  k8sReq = (await svc.jobs.getMatches(owner, appA)).items.find((i) => i.match?.grade !== 'direct')!
    .requirement.id;
}, 180_000);

afterAll(async () => {
  await close?.();
});

describe('wave-2 tables are registered', () => {
  it('are in the candidate-owned registry', () => {
    for (const t of ['profile_documents', 'proof_projects', 'committee_passes'])
      expect(Object.keys(CANDIDATE_OWNED_TABLES)).toContain(t);
  });
});

describe('a document file goes through the same upload path', () => {
  it('reads a markdown file and proposes facts', async () => {
    const r = await svc.profileDocuments.addFile(owner, DEMO_CANDIDATE_ID, {
      filename: 'course notes.md',
      bytes: new TextEncoder().encode(COURSE),
      learningType: 'course',
      statement: 'I completed this course.',
    });
    expect(r.document.origin).toBe('file');
    expect(r.document.filename).toBe('course notes.md');
    expect(r.document.facts.some((f) => f.label === 'Kubernetes' && f.status === 'proposed')).toBe(true);
    await expect(
      svc.profileDocuments.addFile(owner, DEMO_CANDIDATE_ID, {
        filename: 'evil.pdf',
        bytes: new TextEncoder().encode('not a pdf'),
      }),
    ).rejects.toMatchObject({ code: 'unsupported_media_type' });
  });
});

describe('export, deletion and database-level isolation', () => {
  it('creates a document, a plan and a pass for candidate A and a document and a plan for B', async () => {
    await svc.proofProjects.plan(owner, { applicationId: appA, requirementId: k8sReq });
    const pass = await svc.hiringCommittee.run(owner, appA);
    expect(pass.status).toBe('completed');
    await svc.profileDocuments.add(owner, DEMO_CANDIDATE_B_ID, {
      origin: 'text',
      title: 'B course',
      text: COURSE.replace('Kubernetes', 'Email campaigns'),
      learningType: 'course',
    });
    await svc.proofProjects.plan(owner, { candidateId: DEMO_CANDIDATE_B_ID, skill: 'Brand strategy' });
  });

  it('the database refuses rows that point at another candidate (composite foreign keys)', async () => {
    const [bSource] = await svc.db.select().from(sources).where(eq(sources.candidateId, DEMO_CANDIDATE_B_ID));
    expect(bSource).toBeDefined();
    const ws = owner.workspaceId;
    await expect(
      svc.db.insert(profileDocuments).values({
        workspaceId: ws,
        candidateId: DEMO_CANDIDATE_ID,
        title: 'x',
        origin: 'text',
        sourceId: bSource!.id,
      }),
    ).rejects.toThrow();
    await expect(
      svc.db.insert(proofProjects).values({
        workspaceId: ws,
        candidateId: DEMO_CANDIDATE_ID,
        skillKey: 'x',
        skillLabel: 'x',
        plan: {},
        planVersion: 'x',
        repoSourceId: bSource!.id,
      }),
    ).rejects.toThrow();
    await expect(
      svc.db.insert(committeePasses).values({
        workspaceId: ws,
        candidateId: DEMO_CANDIDATE_B_ID,
        applicationId: appA,
      }),
    ).rejects.toThrow();
  });

  it('exports and deletes the rows with the candidate and leaves the other candidate alone', async () => {
    const { bundle } = await svc.privacy.exportBundle(owner, DEMO_CANDIDATE_ID);
    expect(bundle.tables.profile_documents?.length).toBeGreaterThan(0);
    expect(bundle.tables.proof_projects?.length).toBeGreaterThan(0);
    expect(bundle.tables.committee_passes?.length).toBeGreaterThan(0);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain('B course');
    expect(text).not.toContain('Brand strategy');

    const cand = await svc.candidates.get(owner, DEMO_CANDIDATE_ID);
    const req = await svc.privacy.requestDeletion(owner, DEMO_CANDIDATE_ID);
    expect(req.willDelete.rows.profile_documents).toBeGreaterThan(0);
    await svc.privacy.deleteCandidate(owner, DEMO_CANDIDATE_ID, {
      confirmationToken: req.confirmationToken,
      confirmName: cand.displayName,
    });
    const count = async (
      t: typeof profileDocuments | typeof proofProjects | typeof committeePasses,
      id: string,
    ) => (await svc.db.select().from(t).where(eq(t.candidateId, id))).length;
    for (const t of [profileDocuments, proofProjects, committeePasses])
      expect(await count(t, DEMO_CANDIDATE_ID)).toBe(0);
    expect(await count(profileDocuments, DEMO_CANDIDATE_B_ID)).toBe(1);
    expect(await count(proofProjects, DEMO_CANDIDATE_B_ID)).toBe(1);
  });
});
