import { randomBytes } from 'node:crypto';
import { scriptedModel } from '@resume-studio/ai/testing';
import { runEvents, workflows, workflowVersions } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import type { WorkflowNode } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { parallelGroups } from './run-plan';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const n = (id: string, extra: Partial<WorkflowNode> = {}): WorkflowNode => ({
  id,
  kind: 'model',
  operation: 'free_text',
  skillVersionIds: [],
  dependsOn: [],
  inputMapping: {},
  timeoutMs: 120_000,
  maxAttempts: 1,
  optional: false,
  onFailure: 'stop',
  ...extra,
});

describe('parallelGroups (pure)', () => {
  const nodes = [
    n('s1'),
    n('a', { dependsOn: ['s1'] }),
    n('b', { dependsOn: ['s1'] }),
    n('c', { dependsOn: ['s1'] }),
    n('d', { dependsOn: ['a', 'b', 'c'] }),
  ];
  const plan = ['s1', 'a', 'b', 'c', 'd'];

  it('groups consecutive independent model steps, bounded by the concurrency limit', () => {
    expect(parallelGroups(nodes, plan, 2)).toEqual([['s1'], ['a', 'b'], ['c'], ['d']]);
    expect(parallelGroups(nodes, plan, 3)).toEqual([['s1'], ['a', 'b', 'c'], ['d']]);
    expect(parallelGroups(nodes, plan, 1)).toEqual([['s1'], ['a'], ['b'], ['c'], ['d']]);
  });

  it('never groups a step with one of its own dependencies, nor deterministic, tool or human steps', () => {
    const chain = [n('x'), n('y', { dependsOn: ['x'] })];
    expect(parallelGroups(chain, ['x', 'y'], 4)).toEqual([['x'], ['y']]);
    const mixed = [
      n('t', { kind: 'tool', operation: 'read_candidate_claims' }),
      n('m1'),
      n('f', { kind: 'review', operation: 'fact_review' }),
    ];
    expect(parallelGroups(mixed, ['t', 'm1', 'f'], 4)).toEqual([['t'], ['m1'], ['f']]);
  });
});

// ---------------------------------------------------------------- engine

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let script = scriptedModel(['REPLY'], { delayMs: 120 });

let seq = 0;
async function workflow(nodes: WorkflowNode[], maxConcurrency: number) {
  const [w] = await svc.db
    .insert(workflows)
    .values({ workspaceId: owner.workspaceId, slug: `par-${++seq}`, name: 'par' })
    .returning();
  const [v] = await svc.db
    .insert(workflowVersions)
    .values({
      workspaceId: owner.workspaceId,
      workflowId: w!.id,
      version: 1,
      nodes,
      policy: { maxConcurrency },
    })
    .returning();
  return v!.id;
}

async function runIt(maxConcurrency: number) {
  script = scriptedModel([(i) => `REPLY-${i + 1}`], { delayMs: 120 });
  const wf = await workflow(
    [
      n('s1'),
      n('a', { dependsOn: ['s1'] }),
      n('b', { dependsOn: ['s1'] }),
      n('c', { dependsOn: ['a', 'b'] }),
    ],
    maxConcurrency,
  );
  const run = await svc.runs.create(owner, {
    candidateId: DEMO_CANDIDATE_ID,
    workflowVersionId: wf,
    request: 'Summarise the evidence.',
  });
  for (let i = 0; i < 20; i++) if (!(await svc.runs.processOne('w'))) break;
  const view = await svc.runs.get(owner, run.id);
  const evs = await svc.db
    .select()
    .from(runEvents)
    .where(eq(runEvents.runId, run.id))
    .orderBy(asc(runEvents.seq));
  return { view, evs, maxInFlight: script.maxConcurrent(), prompts: script.prompts() };
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    runs: { random: () => 0, heartbeatMs: 50, adapterOptions: { modelFactory: () => script.model } },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  await svc.providers.create(owner, {
    label: 'Mock',
    providerType: 'openai_compatible',
    baseUrl: 'https://llm.example.com/v1',
    model: 'mock-model',
    apiKey: 'sk-test-0123456789abcdef',
    dataConsent: true,
  });
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('parallel independent steps in the run engine', () => {
  it('runs independent steps concurrently (bounded) and commits events deterministically in plan order', async () => {
    const r = await runIt(2);
    expect(r.view.run.state).toBe('completed');
    expect(r.maxInFlight).toBe(2);
    const started = r.evs.filter((e) => e.type === 'step.started').map((e) => e.stepId);
    const completed = r.evs.filter((e) => e.type === 'step.completed').map((e) => e.stepId);
    expect(completed).toEqual(['s1', 'a', 'b', 'c']);
    expect(started.indexOf('a')).toBeLessThan(started.indexOf('b'));
    expect(r.evs.map((e) => e.seq)).toEqual([...r.evs.map((e) => e.seq)].sort((x, y) => x - y));
    // Independent peers never see each other's output; the join step sees both.
    expect(r.prompts).toHaveLength(4);
    const [pa, pb, pc] = [r.prompts[1]!, r.prompts[2]!, r.prompts[3]!];
    expect(pa).not.toContain('REPLY-3');
    expect(pb).not.toContain('REPLY-2');
    expect(pc).toContain('REPLY-2');
    expect(pc).toContain('REPLY-3');
  });

  it('with concurrency 1 the same workflow is strictly sequential and each model is called once per step', async () => {
    const r = await runIt(1);
    expect(r.view.run.state).toBe('completed');
    expect(r.maxInFlight).toBe(1);
    expect(r.prompts).toHaveLength(4);
    expect(r.evs.filter((e) => e.type === 'step.completed').map((e) => e.stepId)).toEqual([
      's1',
      'a',
      'b',
      'c',
    ]);
  });
});
