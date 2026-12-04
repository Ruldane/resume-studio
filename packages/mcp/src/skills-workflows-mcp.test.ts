/**
 * MCP parity for skills management and workflow editing (ADR-0012). Every tool calls the same service method as the
 * app's route, so these tests check that a token with the scope can do it, a token without it is refused by the
 * service (not just hidden from the tool list), and the read tools work with `workspace:read`.
 * Synthetic data only; no model, no network.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import {
  type Actor,
  createMemoryStorage,
  createServices,
  MCP_SCOPE_LABELS,
  MCP_SCOPES,
  type McpScope,
  type Services,
  scopeGroup,
} from '@resume-studio/services';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../../services/src/seed';
import { createMcpHttpHandler } from './http';
import { MODEL_TASK_TOOLS } from './model-task-tools';
import { SKILL_TOOLS } from './skill-tools';
import { STUDIO_TOOLS } from './studio-tools';
import type { ToolDef } from './tool-def';
import { WORKFLOW_TOOLS } from './workflow-tools';

const ENDPOINT = 'http://localhost:3000/api/mcp';

type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
type AnyTool = ToolDef<never>;

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: (req: Request) => Promise<Response>;

async function connectWith(scopes: McpScope[]) {
  const { token } = await svc.mcpTokens.create(owner, {
    label: 'skills agent',
    scopes,
    candidateIds: [DEMO_CANDIDATE_ID],
  });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  const actor = (await svc.mcpTokens.authenticate(token))!.actor;
  return { client, actor };
}
type Conn = Awaited<ReturnType<typeof connectWith>>;

async function call(c: Conn, name: string, args: Record<string, unknown> = {}) {
  const res = (await c.client.callTool({ name, arguments: args })) as CallResult;
  const raw = res.content[0]?.text ?? '{}';
  // biome-ignore lint/suspicious/noExplicitAny: test helper returns untyped JSON
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    body = { error: { code: 'protocol', message: raw } };
  }
  return { isError: res.isError === true, body };
}
const toolNames = async (c: Conn) => (await c.client.listTools()).tools.map((t) => t.name);

async function tokenActor(scopes: McpScope[]): Promise<Actor> {
  const { token } = await svc.mcpTokens.create(owner, {
    label: 'workflow agent',
    scopes,
    candidateIds: [DEMO_CANDIDATE_ID],
  });
  return (await svc.mcpTokens.authenticate(token))!.actor;
}

/** Runs one tool the way server.ts does: a token without a granting scope never reaches it, the service decides. */
async function runTool(actor: Actor, name: string, args: Record<string, unknown> = {}) {
  const tool = [...WORKFLOW_TOOLS, ...SKILL_TOOLS].find((t) => t.name === name) as AnyTool | undefined;
  expect(tool, name).toBeTruthy();
  return tool!.run({ actor, services: svc }, args as never);
}

async function codeOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

const mdOf = (slug: string, note: string) =>
  `---\nname: ${slug}\ndescription: Synthetic skill for tests, ${note}.\n---\n\n# ${slug}\n\nRead the input and report. Do not invent facts.\n`;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  handler = createMcpHttpHandler(svc);
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('tool definitions', () => {
  it('have unique names across the server and name real scopes; workflows:write is a labelled change scope', () => {
    const all = [...STUDIO_TOOLS, ...MODEL_TASK_TOOLS]; // STUDIO_TOOLS includes WORKFLOW_TOOLS
    const names = all.map((t) => t.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    for (const t of [...SKILL_TOOLS, ...WORKFLOW_TOOLS])
      for (const sc of Array.isArray(t.scope) ? t.scope : [t.scope]) expect(MCP_SCOPES).toContain(sc);
    expect(MCP_SCOPES).toContain('workflows:write');
    expect(MCP_SCOPE_LABELS['workflows:write'].length).toBeGreaterThan(10);
    expect(scopeGroup('workflows:write')).toBe('changes');
  });
});

describe('skills: versions, bindings, archive, grants, test', () => {
  let skillId: string;
  let v1: string;
  let v2: string;

  it('skills:write creates, edits and publishes versions; workspace:read lists, reads and diffs them', async () => {
    const w = await connectWith(['workspace:read', 'skills:write']);
    const created = await call(w, 'create_skill', { markdown: mdOf('parity-skill', 'first') });
    expect(created.isError).toBe(false);
    skillId = created.body.skillId;
    expect(
      (await call(w, 'save_skill_draft', { skillId, markdown: mdOf('parity-skill', 'first') })).isError,
    ).toBe(false);
    expect((await call(w, 'publish_skill', { skillId })).isError).toBe(false);
    await call(w, 'save_skill_draft', { skillId, markdown: mdOf('parity-skill', 'second') });
    expect((await call(w, 'publish_skill', { skillId })).isError).toBe(false);

    const versions = await call(w, 'list_skill_versions', { skillId });
    expect(versions.isError).toBe(false);
    const published = (versions.body.versions as Array<{ id: string; version: number; state: string }>)
      .filter((v) => v.state === 'published')
      .sort((a, b) => a.version - b.version);
    expect(published.length).toBeGreaterThanOrEqual(2);
    v1 = published[0]!.id;
    v2 = published[published.length - 1]!.id;

    const one = await call(w, 'get_skill_version', { skillId, versionId: v2 });
    expect(one.isError).toBe(false);
    expect(one.body.instructions).toContain('parity-skill');

    const diff = await call(w, 'diff_skill_versions', { skillId, fromVersionId: v1, toVersionId: v2 });
    expect(diff.isError).toBe(false);
    expect(diff.body.from.id).toBe(v1);

    const preview = await call(w, 'preview_skill_update', { skillId, versionId: v1 });
    expect(preview.isError).toBe(false);
    expect(preview.body.target.id).toBe(v1);
  });

  it('read tools work with workspace:read alone and write tools are not listed for it', async () => {
    const r = await connectWith(['workspace:read']);
    expect((await call(r, 'list_skill_versions', { skillId })).isError).toBe(false);
    expect((await call(r, 'list_skill_bindings', { skillId })).isError).toBe(false);
    const names = await toolNames(r);
    for (const n of ['archive_skill', 'bind_skill', 'unbind_skill', 'set_skill_grants', 'test_skill'])
      expect(names).not.toContain(n);
  });

  it('binds, lists and unbinds with skills:write; the service refuses a token without it', async () => {
    const w = await connectWith(['workspace:read', 'skills:write']);
    const bound = await call(w, 'bind_skill', {
      skillId,
      scopeType: 'candidate',
      scopeId: DEMO_CANDIDATE_ID,
      mode: 'available',
    });
    expect(bound.isError).toBe(false);
    const bindingId = bound.body.id as string;
    const listed = await call(w, 'list_skill_bindings', { skillId });
    expect(listed.body.bindings.map((b: { id: string }) => b.id)).toContain(bindingId);

    const ro = await connectWith(['workspace:read']);
    expect(
      await codeOf(svc.skills.bind(ro.actor, skillId, { scopeType: 'workspace', mode: 'include' })),
    ).toBe('forbidden');
    expect(await codeOf(svc.skills.unbind(ro.actor, bindingId))).toBe('forbidden');

    const gone = await call(w, 'unbind_skill', { bindingId });
    expect(gone.isError).toBe(false);
    const after = await call(w, 'list_skill_bindings', { skillId });
    expect(after.body.bindings.map((b: { id: string }) => b.id)).not.toContain(bindingId);
  });

  it('grants are an approval: approve may narrow them, skills:write alone is refused', async () => {
    const sw = await connectWith(['workspace:read', 'skills:write']);
    expect(await toolNames(sw)).not.toContain('set_skill_grants');
    expect(await codeOf(svc.skills.setGrants(sw.actor, skillId, v2, []))).toBe('forbidden');
    const ap = await connectWith(['workspace:read', 'approve']);
    const res = await call(ap, 'set_skill_grants', { skillId, versionId: v2, granted: [] });
    expect(res.isError).toBe(false);
    expect(res.body.grantedPermissions).toEqual([]);
  });

  it('test_skill runs the checks with ai:run and is not listed without it', async () => {
    const sw = await connectWith(['workspace:read', 'skills:write']);
    expect(await toolNames(sw)).not.toContain('test_skill');
    // the tool needs ai:run because the evaluation can spend AI budget; the service itself accepts skills:write
    const ro = await connectWith(['workspace:read']);
    expect(await codeOf(svc.skills.test(ro.actor, skillId, {}))).toBe('forbidden');

    const ai = await connectWith(['workspace:read', 'ai:run']);
    const res = await call(ai, 'test_skill', { skillId, versionId: v2, request: 'Check one sentence.' });
    expect(res.isError).toBe(false);
    expect(res.body.versionId).toBe(v2);
    expect(res.body.validation.valid).toBe(true);
    expect(res.body.ai.status).toBe('unavailable'); // no provider configured: never "passed"
  });

  it('archives with skills:write; the service refuses a token without it', async () => {
    const ro = await connectWith(['workspace:read']);
    expect(await codeOf(svc.skills.archive(ro.actor, skillId))).toBe('forbidden');
    expect(await toolNames(ro)).not.toContain('archive_skill');
    const w = await connectWith(['workspace:read', 'skills:write']);
    const res = await call(w, 'archive_skill', { skillId });
    expect(res.isError).toBe(false);
    expect(res.body.status).toBe('archived');
  });
});

describe('workflows', () => {
  let workflowId: string;
  let baseNodes: unknown[];

  it('workspace:read lists, reads, validates and reads the catalogs', async () => {
    const r = await tokenActor(['workspace:read']);
    const list = (await runTool(r, 'list_workflows')) as { workflows: Array<{ id: string }> };
    workflowId = list.workflows[0]!.id;
    const wf = (await runTool(r, 'get_workflow', { workflowId })) as {
      active: { nodes: unknown[] } | null;
      mandatoryGates: unknown[];
    };
    expect(wf.active?.nodes.length).toBeGreaterThan(0);
    expect(wf.mandatoryGates.length).toBeGreaterThan(0);
    baseNodes = structuredClone(wf.active!.nodes);

    const valid = (await runTool(r, 'validate_workflow', { nodes: baseNodes })) as { errors: unknown[] };
    expect(valid.errors).toEqual([]);
    const bad = (await runTool(r, 'validate_workflow', { nodes: [] })) as { errors: unknown[] };
    expect(bad.errors.length).toBeGreaterThan(0);

    const cat = (await runTool(r, 'get_workflow_operation_catalog')) as { deterministic: string[] };
    expect(cat.deterministic.length).toBeGreaterThan(0);
    const opts = (await runTool(r, 'list_workflow_skill_options')) as { options: unknown[] };
    expect(Array.isArray(opts.options)).toBe(true);
  });

  it('workflow tools declare workspace:read for reads and workflows:write / approve for changes', () => {
    const scopeOf = (n: string) => WORKFLOW_TOOLS.find((t) => t.name === n)!.scope;
    for (const n of ['get_workflow', 'validate_workflow', 'get_workflow_operation_catalog'])
      expect(scopeOf(n)).toBe('workspace:read');
    expect(scopeOf('create_workflow')).toBe('workflows:write');
    expect(scopeOf('save_workflow_version')).toBe('workflows:write');
    expect(scopeOf('activate_workflow_version')).toBe('approve');
  });

  it('workflows:write creates a workflow and saves a new version; it stays inactive', async () => {
    const w = await tokenActor(['workspace:read', 'workflows:write']);
    const created = (await runTool(w, 'create_workflow', {
      name: 'Parity workflow',
      description: 'Synthetic.',
      nodes: baseNodes,
    })) as { workflowId: string; id: string; version: number };
    expect(created.version).toBe(1);
    const saved = (await runTool(w, 'save_workflow_version', {
      workflowId: created.workflowId,
      nodes: baseNodes,
    })) as { id: string; version: number; activated: boolean };
    expect(saved.version).toBe(2);
    expect(saved.activated).toBe(false);
    const read = (await runTool(w, 'get_workflow', { workflowId: created.workflowId })) as {
      active: { id: string };
      versions: unknown[];
    };
    expect(read.versions).toHaveLength(2);
    expect(read.active.id).toBe(created.id); // saving did not change what runs
    workflowId = created.workflowId;
  });

  it('a token without workflows:write is refused by the service', async () => {
    const r = await tokenActor(['workspace:read', 'skills:write']);
    expect(await codeOf(svc.workflows.create(r, { name: 'Nope', nodes: baseNodes }))).toBe('forbidden');
    expect(await codeOf(svc.workflows.saveVersion(r, workflowId, { nodes: baseNodes }))).toBe('forbidden');
  });

  it('activation is an approval: workflows:write alone cannot activate, with approve it can', async () => {
    const w = await tokenActor(['workspace:read', 'workflows:write']);
    const full = (await runTool(w, 'get_workflow', { workflowId })) as {
      versions: Array<{ id: string; version: number }>;
    };
    const target = full.versions.find((v) => v.version === 2)!;
    expect(await codeOf(svc.workflows.activate(w, workflowId, target.id))).toBe('forbidden');
    // the activate flag of saveVersion is the same approval, not a way around it
    expect(await codeOf(svc.workflows.saveVersion(w, workflowId, { nodes: baseNodes, activate: true }))).toBe(
      'forbidden',
    );

    const ap = await tokenActor(['workspace:read', 'approve']);
    const res = (await runTool(ap, 'activate_workflow_version', {
      workflowId,
      versionId: target.id,
    })) as { versionId: string; version: number };
    expect(res.version).toBe(2);
    const read = (await runTool(ap, 'get_workflow', { workflowId })) as { active: { id: string } };
    expect(read.active.id).toBe(target.id);

    const both = await tokenActor(['workspace:read', 'workflows:write', 'approve']);
    const saved = (await runTool(both, 'save_workflow_version', {
      workflowId,
      nodes: baseNodes,
      activate: true,
    })) as { activated: boolean };
    expect(saved.activated).toBe(true);
  });

  it('workflow tools are reachable over MCP once studio-tools lists them', async () => {
    const c = await connectWith(['workspace:read', 'workflows:write']);
    const names = await toolNames(c);
    expect(names).toContain('get_workflow');
    expect((await call(c, 'get_workflow', { workflowId })).isError).toBe(false);
    expect(names).toContain('create_workflow');
    expect(names).not.toContain('activate_workflow_version');
  });
});
