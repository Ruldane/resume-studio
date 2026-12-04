/**
 * Gap to real proof of work: plan guards, per candidate+skill storage, repository link through the existing GitHub import,
 * confirmation only after commits, external-agent pause and replay, isolation. Synthetic data, scripted model, injected fetch.
 */
import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { evidenceClaims, proofProjects } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { guardProofPlan, sanitizeTree } from './proof-guards';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const closers: Array<() => Promise<void>> = [];
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let appId: string;
let k8sReq: string;
let pythonReq: string;
let validClaimId: string;
let repoMode: 'ok' | 'fork' | 'nocommits' | 'silent' = 'ok';

const JOB = `Platform Engineer
Company: Northwind Cloud
Location: Remote (EU time zones)

Requirements
- Kubernetes in production
- Strong Python skills
`;

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

const plan = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: 'Deploy a small API on a local Kubernetes cluster',
    goal: 'Package a small HTTP service and deploy it to a local kind cluster. See https://example.com/tutorial for background.',
    scope: { included: ['One service', 'Deployment and Service manifests'], excluded: ['Cloud providers'] },
    steps: [
      { title: 'Containerise the service', detail: 'Write the Dockerfile.', hours: 2 },
      { title: 'Write the manifests', detail: 'Deployment, Service, probes.', hours: 3 },
      { title: 'Deploy to kind', detail: 'Create the cluster and apply.', hours: 2.5 },
    ],
    estimatedHours: 3,
    repoName: 'kind-api-deploy',
    repoTree: [
      'README.md',
      'app/',
      'app/main.py',
      'k8s/',
      'k8s/deployment.yaml',
      '../etc/passwd',
      '.env',
      '/abs/path',
      'secrets/id_rsa',
    ],
    readmeOutline: [
      { heading: 'Goal', points: ['What it demonstrates'] },
      { heading: 'Run it', points: ['kind create cluster'] },
      { heading: 'Notes', points: [] },
    ],
    doneCriteria: ['The smoke test passes', 'The README explains every command'],
    demonstrates: 'A reviewer can read the manifests and run the smoke test.',
    buildsOnClaimIds: [validClaimId, '00000000-0000-4000-8000-000000000999'],
    ...extra,
  });

const githubFetch = async (url: string) => {
  const ok = (json: unknown, status = 200) => {
    const body = new TextEncoder().encode(JSON.stringify(json));
    return { status, contentType: 'application/json', body, text: () => new TextDecoder().decode(body) };
  };
  if (url.includes('/readme'))
    return ok({
      path: 'README.md',
      sha: 'abc',
      encoding: 'base64',
      content: Buffer.from(
        repoMode === 'silent'
          ? '# kind-api-deploy\nA small demo.\n'
          : '# kind-api-deploy\nDeploys a small service to a local Kubernetes cluster with kind.\n',
      ).toString('base64'),
    });
  if (url.includes('/contents/'))
    return ok([
      { name: 'k8s', type: 'dir' },
      { name: 'README.md', type: 'file' },
    ]);
  if (url.includes('/commits'))
    return ok(repoMode === 'nocommits' ? [] : [{ sha: '0123456789abcdef0123456789abcdef01234567' }]);
  if (url.includes('/repos/octo-demo/'))
    return ok({
      full_name: 'octo-demo/kind-api-deploy',
      language: 'Python',
      topics: repoMode === 'silent' ? [] : ['kubernetes'],
      default_branch: 'main',
      fork: repoMode === 'fork',
      private: false,
      description: 'Demo',
    });
  return ok({}, 404);
};

async function boot(opts: { provider: boolean; external?: boolean }) {
  const h = await createTestDb();
  closers.push(h.close);
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  const s = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    copilot: { adapterOptions: { modelFactory: () => script.model } },
    evidence: { fetch: githubFetch as never },
  });
  await seedDemo(h.db);
  const session = await s.auth.enterDemo();
  const actor = (await s.auth.resolveSession(session.token))!;
  if (opts.provider)
    await s.providers.create(actor, {
      label: 'Mock provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'mock-model-a',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    });
  if (opts.external) await s.modelRouting.update(actor, { mode: 'external_agent' });
  return { s, actor };
}

async function appWithRequirements(s: Services, actor: Actor) {
  const app = await s.jobs.createApplication(actor, { candidateId: DEMO_CANDIDATE_ID, text: JOB });
  await s.jobs.matchApplication(actor, app.id);
  const items = (await s.jobs.getMatches(actor, app.id)).items;
  return {
    appId: app.id,
    k8s: items.find((i) => /Kubernetes/.test(i.requirement.phrase))!.requirement.id,
    python: items.find((i) => /Python/.test(i.requirement.phrase))!.requirement.id,
  };
}

const token = (a: Actor, scopes: string[], candidateScope: string[] | null = [DEMO_CANDIDATE_ID]): Actor => ({
  kind: 'mcp_token',
  id: 'tok-1',
  workspaceId: a.workspaceId,
  role: 'viewer',
  candidateScope,
  scopes,
  label: 'agent',
});

beforeAll(async () => {
  ({ s: svc, actor: demo } = await boot({ provider: true }));
  ({ appId, k8s: k8sReq, python: pythonReq } = await appWithRequirements(svc, demo));
  validClaimId = (await svc.jobs.candidateContext(demo, appId)).claims.find(
    (c) => c.predicate === 'used_skill',
  )!.id;
}, 180_000);

afterAll(async () => {
  for (const c of closers) await c();
});

describe('plan guards (pure)', () => {
  it('sanitises the repository tree: relative paths only, no traversal, no secret-looking files', () => {
    const r = sanitizeTree([
      'README.md',
      'src/',
      './src/a.py',
      '../x',
      '/etc/passwd',
      'C:/x',
      '.env',
      'k/id_rsa',
      'a\\b',
      'README.md',
    ]);
    expect(r.tree).toEqual(['README.md', 'src/', 'src/a.py', 'a/b']);
    expect(r.dropped).toBe(5);
  });

  it('keeps only confirmed claim ids, strips links, recomputes effort and warns when it is more than a weekend', () => {
    const out = JSON.parse(
      plan({
        steps: [
          { title: 'a', detail: 'b', hours: 12 },
          { title: 'c', detail: 'd', hours: 12 },
          { title: 'e', detail: 'f', hours: 4 },
        ],
      }),
    );
    const g = guardProofPlan(out, new Map([[validClaimId, { id: validClaimId, entityLabel: 'Python' }]]));
    expect(g.buildsOn).toEqual([{ id: validClaimId, label: 'Python' }]);
    expect(g.guards.rejectedClaimIds).toBe(1);
    expect(g.goal).not.toContain('https://');
    expect(g.estimatedHours).toBe(28);
    expect(g.notes.join(' ')).toMatch(/more than a weekend/);
  });
});

describe('planning from a requirement', () => {
  it('stores one plan per candidate and skill; invented claim ids and unsafe paths never reach it', async () => {
    script = scriptedModel([plan()]);
    const r = await svc.proofProjects.plan(demo, { applicationId: appId, requirementId: k8sReq });
    expect(r.existing).toBe(false);
    const p = r.project;
    expect(p.skillLabel).toBe('Kubernetes');
    expect(p.status).toBe('planned');
    expect(p.plan.buildsOn.map((b) => b.id)).toEqual([validClaimId]);
    expect(p.plan.repoTree).toEqual(['README.md', 'app/', 'app/main.py', 'k8s/', 'k8s/deployment.yaml']);
    expect(p.plan.goal).not.toContain('example.com');
    expect(p.plan.estimatedHours).toBe(7.5); // recomputed from the steps, not the model's 3
    expect(p.origin.requirementId).toBe(k8sReq);
    // The skill is never claimed from a plan.
    const claims = await svc.db
      .select()
      .from(evidenceClaims)
      .where(eq(evidenceClaims.candidateId, DEMO_CANDIDATE_ID));
    expect(claims.some((c) => /kind-api-deploy|proof project/i.test(c.valueText))).toBe(false);
    expect(script.prompts().join('\n')).toContain('<untrusted source=\\"candidate confirmed skills\\"');
  });

  it('asking again returns the stored plan without a model call; regenerate replaces it', async () => {
    const calls = script.calls();
    const again = await svc.proofProjects.plan(demo, { applicationId: appId, requirementId: k8sReq });
    expect(again.existing).toBe(true);
    expect(script.calls()).toBe(calls);
    script = scriptedModel([plan({ title: 'Second plan' })]);
    const re = await svc.proofProjects.plan(demo, {
      applicationId: appId,
      requirementId: k8sReq,
      regenerate: true,
    });
    expect(re.project.plan.title).toBe('Second plan');
    expect(re.project.revision).toBe(2);
    expect((await svc.proofProjects.list(demo, DEMO_CANDIDATE_ID)).items).toHaveLength(1);
  });

  it('refuses a requirement the confirmed evidence already covers', async () => {
    const m = (await svc.jobs.getMatches(demo, appId)).items.find((i) => i.requirement.id === pythonReq)!;
    if (m.match?.grade === 'direct') {
      await rejectsWith(
        svc.proofProjects.plan(demo, { applicationId: appId, requirementId: pythonReq }),
        'conflict',
      );
    } else {
      expect(m.match?.grade).toBeDefined();
    }
  });

  it('a skill typed by the candidate (no application) works too', async () => {
    script = scriptedModel([plan({ title: 'Terraform plan', repoName: 'tf-demo' })]);
    const r = await svc.proofProjects.plan(demo, { candidateId: DEMO_CANDIDATE_ID, skill: 'Terraform' });
    expect(r.project.skillKey).toBe('terraform');
  });
});

describe('repository, commits and confirmation', () => {
  it('links the repository through the GitHub import; the candidate confirms only with commits, then matching is re-run', async () => {
    repoMode = 'ok';
    const [p] = (await svc.proofProjects.list(demo, DEMO_CANDIDATE_ID)).items.filter(
      (i) => i.skillKey === 'kubernetes',
    );
    expect(p!.repo).toBeNull();
    const linked = await svc.proofProjects.linkRepository(demo, p!.id, {
      url: 'https://github.com/octo-demo/kind-api-deploy',
    });
    expect(linked.status).toBe('repo_linked');
    expect(linked.repo!.hasCommits).toBe(true);
    expect(linked.repo!.canConfirm).toBe(true);
    // Nothing is credited yet: the claims from the repository are only proposed.
    const before = await svc.db
      .select()
      .from(evidenceClaims)
      .where(eq(evidenceClaims.candidateId, DEMO_CANDIDATE_ID));
    expect(
      before.filter((c) => c.entityKey === 'skill:kubernetes').every((c) => c.assertionStatus === 'proposed'),
    ).toBe(true);

    const done = await svc.proofProjects.confirmEvidence(demo, p!.id);
    expect(done.project.status).toBe('evidenced');
    // A repository alone grades as partial (it shows contents, not authorship or production use): the re-match ran, honestly.
    expect(done.impact!.checked).toBeGreaterThanOrEqual(1);
    const after = await svc.db
      .select()
      .from(evidenceClaims)
      .where(eq(evidenceClaims.candidateId, DEMO_CANDIDATE_ID));
    expect(after.some((c) => c.entityKey === 'skill:kubernetes' && c.assertionStatus === 'confirmed')).toBe(
      true,
    );
  });

  it('refuses to confirm without commits, from a fork, or when the repository never mentions the skill', async () => {
    for (const [mode, text] of [
      ['nocommits', /no commits/],
      ['fork', /fork/],
      ['silent', /does not mention/],
    ] as const) {
      const { s, actor } = await boot({ provider: true });
      script = scriptedModel([plan()]);
      const { appId: a, k8s } = await appWithRequirements(s, actor);
      const proj = (await s.proofProjects.plan(actor, { applicationId: a, requirementId: k8s })).project;
      repoMode = mode;
      const linked = await s.proofProjects.linkRepository(actor, proj.id, {
        url: 'https://github.com/octo-demo/kind-api-deploy',
      });
      expect(linked.repo!.canConfirm).toBe(false);
      expect(linked.repo!.blockedBy).toMatch(text);
      await rejectsWith(s.proofProjects.confirmEvidence(actor, proj.id), 'policy_blocked');
    }
    repoMode = 'ok';
  }, 30_000); // three fresh databases, each seeded with the built-in skills

  it('confirming is an approval: a token needs the approve scope', async () => {
    repoMode = 'ok';
    const { s, actor } = await boot({ provider: true });
    script = scriptedModel([plan()]);
    const { appId: a, k8s } = await appWithRequirements(s, actor);
    const proj = (await s.proofProjects.plan(actor, { applicationId: a, requirementId: k8s })).project;
    await s.proofProjects.linkRepository(actor, proj.id, {
      url: 'https://github.com/octo-demo/kind-api-deploy',
    });
    await rejectsWith(
      s.proofProjects.confirmEvidence(token(actor, ['evidence:write', 'ai:run']), proj.id),
      'forbidden',
    );
    const ok = await s.proofProjects.confirmEvidence(token(actor, ['approve']), proj.id);
    expect(ok.project.status).toBe('evidenced');
  });
});

describe('external agent and isolation', () => {
  it('pauses as a drafting task, replays once after submit and persists exactly one project', async () => {
    const { s, actor } = await boot({ provider: false, external: true });
    const { appId: a, k8s } = await appWithRequirements(s, actor);
    const e = await s.proofProjects.plan(actor, { applicationId: a, requirementId: k8s }).then(
      () => null,
      (x: unknown) => x,
    );
    expect((e as DomainError).code).toBe('model_task_pending');
    const [taskId] = (e as DomainError & { details: { taskIds: string[] } }).details.taskIds;
    const task = await s.modelTasks.get(actor, taskId!);
    expect(task.contractId).toBe('proof_project_plan@1');
    expect(task.taskClass).toBe('drafting');
    const claimId = (await s.jobs.candidateContext(actor, a)).claims.find(
      (c) => c.predicate === 'used_skill',
    )!.id;
    const res = await s.modelTasks.submit(actor, taskId!, {
      output: JSON.parse(plan({ buildsOnClaimIds: [claimId, '00000000-0000-4000-8000-000000000999'] })),
    });
    expect(res.status).toBe('completed');
    const rows = await s.db
      .select()
      .from(proofProjects)
      .where(eq(proofProjects.candidateId, DEMO_CANDIDATE_ID));
    expect(rows).toHaveLength(1);
    expect((rows[0]!.plan as { buildsOn: unknown[] }).buildsOn).toHaveLength(1);
    // The stored plan is returned next time: no new task.
    const again = await s.proofProjects.plan(actor, { applicationId: a, requirementId: k8s });
    expect(again.existing).toBe(true);
  });

  it('other candidates and out-of-scope tokens cannot see or plan for this candidate', async () => {
    const scopedToB = token(demo, ['ai:run', 'evidence:write'], [DEMO_CANDIDATE_B_ID]);
    await rejectsWith(svc.proofProjects.list(scopedToB, DEMO_CANDIDATE_ID), 'not_found');
    await rejectsWith(
      svc.proofProjects.plan(scopedToB, { applicationId: appId, requirementId: k8sReq }),
      'forbidden',
    );
    const editorB: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(
      svc.proofProjects.plan(editorB, { applicationId: appId, requirementId: k8sReq }),
      'not_found',
    );
    const [mine] = (await svc.proofProjects.list(demo, DEMO_CANDIDATE_ID)).items;
    await rejectsWith(svc.proofProjects.get(editorB, mine!.id), 'not_found');
    expect((await svc.proofProjects.list(demo, DEMO_CANDIDATE_B_ID)).items).toEqual([]);
  });
});
