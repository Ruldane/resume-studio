/**
 * External-agent execution over MCP (ADR-0011): an agent starts a feature with `ai:run`, receives the pending model
 * task, reads it and submits the output with `model:work`; Resume Studio validates it and finishes the feature.
 * Synthetic demo data only; no provider exists in this workspace.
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
import { MODEL_TASK_TOOLS } from './model-task-tools';

const ENDPOINT = 'http://localhost:3000/api/mcp';
type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let appId: string;
let handler: (req: Request) => Promise<Response>;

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

const reply = (text: string) => ({ reply: text, answerDrafts: [], documentEdits: [], followUpQuestions: [] });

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

describe('model task tools', () => {
  it('are listed only with their scopes, in English', async () => {
    const reader = await connectWith(['candidates:read']);
    const listed = await names(reader);
    for (const t of MODEL_TASK_TOOLS) expect(listed).not.toContain(t.name);
    const worker = await connectWith(['model:work']);
    expect(await names(worker)).toEqual(
      expect.arrayContaining([
        'list_model_tasks',
        'get_model_task',
        'submit_model_output',
        'cancel_model_task',
      ]),
    );
    expect(await names(worker)).not.toContain('ask_advisor');
    const runner = await connectWith(['ai:run']);
    expect(await names(runner)).toEqual(
      expect.arrayContaining(['ask_advisor', 'start_tailoring', 'run_review']),
    );
    expect(await names(runner)).not.toContain('submit_model_output');
  });

  it('an agent starts the advisor, answers its model task and gets the finished reply', async () => {
    const agent = await connectWith(['ai:run', 'model:work']);
    const started = await call(agent, 'ask_advisor', {
      applicationId: appId,
      content: 'Where do I fit best?',
    });
    expect(started.isError).toBe(false);
    expect(started.body.status).toBe('model_task_pending');
    const [taskId] = started.body.taskIds as string[];

    const listed = await call(agent, 'list_model_tasks');
    expect(listed.body.tasks.map((t: { id: string }) => t.id)).toContain(taskId);
    const task = await call(agent, 'get_model_task', { taskId });
    expect(task.body.outputSchema).toBeTruthy();
    expect(task.body.prompt).toContain('Where do I fit best?');

    const bad = await call(agent, 'submit_model_output', { taskId, output: { reply: 3 } });
    expect(bad.isError).toBe(true);
    expect(bad.body.error.code).toBe('validation_failed');

    const ok = await call(agent, 'submit_model_output', {
      taskId,
      output: JSON.stringify(reply('Your retrieval services are the strongest match.')),
    });
    expect(ok.isError).toBe(false);
    expect(ok.body.status).toBe('completed');
    const conv = await svc.advisor.conversation(owner, appId);
    expect(conv.messages.filter((m) => m.role === 'assistant').map((m) => m.content.text)).toContain(
      'Your retrieval services are the strongest match.',
    );
  });

  it('respects the candidate scope of the token', async () => {
    const own = await connectWith(['ai:run']);
    const started = await call(own, 'ask_advisor', { applicationId: appId, content: 'Scope?' });
    const [taskId] = started.body.taskIds as string[];
    const other = await connectWith(['model:work', 'ai:run'], [DEMO_CANDIDATE_B_ID]);
    const got = await call(other, 'get_model_task', { taskId });
    expect(got.isError).toBe(true);
    expect(got.body.error.code).toBe('not_found');
    const ask = await call(other, 'ask_advisor', { applicationId: appId, content: 'Not mine' });
    expect(ask.isError).toBe(true);
    expect(ask.body.error.code).toBe('not_found');
  });

  it('a tailoring run started over MCP waits for model tasks and reports its state', async () => {
    const agent = await connectWith(['ai:run', 'model:work']);
    const started = await call(agent, 'start_tailoring', { applicationId: appId });
    expect(started.isError).toBe(false);
    expect(started.body.runId).toBeTruthy();
    for (let i = 0; i < 30; i++) if (!(await svc.runs.processOne('w1'))) break;
    const status = await call(agent, 'get_run_status', { runId: started.body.runId });
    expect(status.body.run.state).toBe('awaiting_model');
    const tasks = await call(agent, 'list_model_tasks');
    expect(
      tasks.body.tasks.some((t: { origin: { runId?: string } }) => t.origin.runId === started.body.runId),
    ).toBe(true);
  });
});
