/**
 * Wave-2 model features over MCP (ADR-0014) with an external agent (no provider): profile documents, proof-of-work projects
 * and the hiring committee. Scope checks, pending/submit flow, host guards on submitted output. Synthetic data only.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestDb } from '@resume-studio/db/testing';
import {
  type Actor,
  createMemoryStorage,
  createServices,
  type McpScope,
  type Services,
} from '@resume-studio/services';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../../services/src/seed';
import { createMcpHttpHandler } from './http';
import { WAVE2_MODEL_TOOLS } from './wave2-model-tools';

const ENDPOINT = 'http://localhost:3000/api/mcp';
type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let appId: string;
let handler: (req: Request) => Promise<Response>;

const COURSE = `Cloud Native Fundamentals
Module 1: Containers and images
Module 2: Deploying workloads on Kubernetes
Module 3: Observability with Prometheus
`;

async function connectWith(scopes: McpScope[], candidateIds: string[] = [DEMO_CANDIDATE_ID]) {
  const { token } = await svc.mcpTokens.create(owner, { label: 'agent', scopes, candidateIds });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as CallResult;
  // biome-ignore lint/suspicious/noExplicitAny: test helper returns untyped JSON
  const body: any = JSON.parse(res.content[0]?.text ?? '{}');
  return { isError: res.isError === true, body };
}
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  appId = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  await svc.modelRouting.update(owner, { mode: 'external_agent' });
  handler = createMcpHttpHandler(svc);
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('wave-2 tools and scopes', () => {
  it('are hidden without their scope; approving tools need `approve`', async () => {
    const reader = await connectWith(['candidates:read']);
    const listed = await names(reader);
    for (const t of WAVE2_MODEL_TOOLS) {
      const needed = Array.isArray(t.scope) ? t.scope : [t.scope];
      if (!needed.includes('candidates:read')) expect(listed).not.toContain(t.name);
    }
    expect(listed).toContain('list_profile_documents');
    expect(listed).not.toContain('confirm_profile_document_facts');
    const runner = await connectWith(['ai:run', 'model:work']);
    const r = await names(runner);
    expect(r).toEqual(
      expect.arrayContaining([
        'add_profile_document',
        'plan_proof_project',
        'run_hiring_committee',
        'get_hiring_committee',
        'list_proof_projects',
      ]),
    );
    expect(r).not.toContain('confirm_profile_document_facts');
    expect(r).not.toContain('confirm_proof_project_evidence');
    const approver = await connectWith(['approve']);
    expect(await names(approver)).toEqual(
      expect.arrayContaining(['confirm_profile_document_facts', 'confirm_proof_project_evidence']),
    );
  });
});

describe('profile documents over MCP with an external agent', () => {
  it('add -> pending -> submit -> facts proposed (invented one dropped) -> confirm needs approve and re-matches', async () => {
    const agent = await connectWith(['ai:run', 'model:work']);
    const bad = await call(agent, 'add_profile_document', { candidateId: DEMO_CANDIDATE_ID });
    expect(bad.isError).toBe(true);
    const started = await call(agent, 'add_profile_document', {
      candidateId: DEMO_CANDIDATE_ID,
      text: COURSE,
      title: 'Cloud Native Fundamentals',
      learningType: 'course',
      statement: 'I completed this course on 2026-03-14.',
      completedOn: '2026-03-14',
    });
    expect(started.isError).toBe(false);
    expect(started.body.status).toBe('model_task_pending');
    expect(started.body.document.status).toBe('awaiting_agent');
    const [taskId] = started.body.taskIds as string[];
    const task = await call(agent, 'get_model_task', { taskId });
    expect(task.body.contractId).toBe('learning_extract@1');
    expect(task.body.prompt).toContain('Deploying workloads on Kubernetes');

    const rejected = await call(agent, 'submit_model_output', { taskId, output: { facts: 'nope' } });
    expect(rejected.isError).toBe(true);

    const done = await call(agent, 'submit_model_output', {
      taskId,
      output: {
        facts: [
          { kind: 'skill', label: 'Kubernetes', quote: 'Deploying workloads on Kubernetes', confidence: 80 },
          { kind: 'skill', label: 'Helm', quote: 'Packaging with Helm charts', confidence: 80 },
        ],
      },
    });
    expect(done.isError).toBe(false);
    expect(done.body.status).toBe('completed');

    const listed = await call(agent, 'list_profile_documents', { candidateId: DEMO_CANDIDATE_ID });
    const doc = listed.body.items[0];
    expect(doc.status).toBe('review');
    expect(doc.facts.map((f: { label: string }) => f.label)).toEqual(expect.arrayContaining(['Kubernetes']));
    expect(doc.facts.some((f: { label: string }) => f.label === 'Helm')).toBe(false);
    // The agent's statement stays proposed until the user confirms it.
    expect(doc.facts.find((f: { kind: string }) => f.kind === 'statement').status).toBe('proposed');

    // Confirming is not allowed with ai:run alone (the tool is not even listed) ...
    expect((await names(agent)).includes('confirm_profile_document_facts')).toBe(false);
    // ... and with approve it confirms the picked facts only.
    const approver = await connectWith(['approve']);
    const k8s = doc.facts.find((f: { label: string }) => f.label === 'Kubernetes');
    const ok = await call(approver, 'confirm_profile_document_facts', {
      candidateId: DEMO_CANDIDATE_ID,
      claimIds: [k8s.claimId],
    });
    expect(ok.isError).toBe(false);
    expect(ok.body.decided).toBe(1);
    expect(ok.body.impact.checked).toBeGreaterThanOrEqual(1);
  });

  it('a token scoped to another candidate cannot add or list documents of this one', async () => {
    const other = await connectWith(['ai:run', 'evidence:write', 'candidates:read'], [DEMO_CANDIDATE_B_ID]);
    const a = await call(other, 'add_profile_document', { candidateId: DEMO_CANDIDATE_ID, text: COURSE });
    expect(a.isError).toBe(true);
    expect(a.body.error.code).toBe('not_found');
    const l = await call(other, 'list_profile_documents', { candidateId: DEMO_CANDIDATE_ID });
    expect(l.isError).toBe(true);
    expect(l.body.error.code).toBe('not_found');
  });
});

describe('proof projects over MCP', () => {
  it('plan_proof_project waits for the agent, drops invented claim ids, and stores one plan', async () => {
    const agent = await connectWith(['ai:run', 'model:work']);
    const match = (await svc.jobs.getMatches(owner, appId)).items.find((i) => i.match?.grade !== 'direct');
    const req = match!.requirement;
    const started = await call(agent, 'plan_proof_project', { applicationId: appId, requirementId: req.id });
    expect(started.body.status).toBe('model_task_pending');
    const [taskId] = started.body.taskIds as string[];
    const done = await call(agent, 'submit_model_output', {
      taskId,
      output: {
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
        repoTree: ['README.md', 'src/', 'src/main.py', 'tests/', '../escape'],
        readmeOutline: [
          { heading: 'Goal', points: [] },
          { heading: 'Run', points: [] },
          { heading: 'Notes', points: [] },
        ],
        doneCriteria: ['Tests pass', 'README explains how to run it'],
        demonstrates: 'A reviewer can run the tests and read the code.',
        buildsOnClaimIds: ['00000000-0000-4000-8000-000000000999'],
      },
    });
    expect(done.body.status).toBe('completed');
    const list = await call(agent, 'list_proof_projects', { candidateId: DEMO_CANDIDATE_ID });
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].plan.repoTree).not.toContain('../escape');
    expect(list.body.items[0].plan.buildsOn).toEqual([]);
    expect(list.body.items[0].status).toBe('planned');
  });
});

describe('hiring committee over MCP', () => {
  it('run_hiring_committee waits for the agent four times and get_hiring_committee reads the finished pass', async () => {
    const agent = await connectWith(['ai:run', 'model:work']);
    const review = (verdict: string, quote?: string) => ({
      verdict,
      headline: 'A fair packet.',
      objections: quote
        ? [{ point: 'Generic wording.', source: 'resume', quote, severity: 'low', claimIds: [] }]
        : [],
      wouldChangeMind: [],
    });
    const outputs = [
      review('hold'),
      review('hold', 'a quote that is not in the packet at all'),
      review('advance'),
      {
        turns: [
          { persona: 'hr_screener', message: 'Readable.' },
          { persona: 'tech_lead', message: 'Needs detail.' },
          { persona: 'hiring_manager', message: 'I would call.' },
        ],
        summary: 'The committee leans towards a call with caveats.',
        priorityChanges: [],
        disagreements: [],
      },
    ];
    let r = await call(agent, 'run_hiring_committee', { applicationId: appId });
    expect(r.body.status).toBe('model_task_pending');
    // A real line of the resume, read from the prompt the agent receives.
    const first = await call(agent, 'get_model_task', { taskId: (r.body.taskIds as string[])[0] });
    const resumeBlock = /<untrusted source="resume">\n[^\n]*\n([\s\S]*?)\n<\/untrusted>/.exec(
      first.body.prompt,
    )![1]!;
    const line = resumeBlock
      .split('\n')
      .find((l: string) => l.trim().length > 40 && !/\d/.test(l))!
      .trim();
    outputs[0] = review('hold', line);
    for (let i = 0; i < 4; i++) {
      const taskId = (r.body.taskIds as string[])[0]!;
      r = await call(agent, 'submit_model_output', { taskId, output: outputs[i] });
      expect(r.isError).toBe(false);
    }
    expect(r.body.status).toBe('completed');
    const got = await call(agent, 'get_hiring_committee', { applicationId: appId });
    expect(got.body.items).toHaveLength(1);
    const pass = got.body.items[0];
    expect(pass.status).toBe('completed');
    expect(pass.reviews[0].objections).toHaveLength(1);
    expect(pass.reviews[1].objections).toHaveLength(0); // the invented quote was dropped by the host
    expect(pass.lean).toBe('hold');
    const one = await call(agent, 'get_hiring_committee', { applicationId: appId, passId: pass.id });
    expect(one.body.id).toBe(pass.id);
  });

  it('refuses an application of another candidate', async () => {
    const other = await connectWith(['ai:run', 'model:work'], [DEMO_CANDIDATE_B_ID]);
    const r = await call(other, 'run_hiring_committee', { applicationId: appId });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('not_found');
  });
});
