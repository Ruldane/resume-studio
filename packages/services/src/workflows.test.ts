import { randomBytes } from 'node:crypto';
import { createTestDb } from '@resume-studio/db/testing';
import type { WorkflowNode } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import type { McpClientPort } from './mcp-connections';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';
import { createWorkflowService } from './workflows';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let baseNodes: WorkflowNode[];
let workflowId: string;
let providerId: string;
let noConsentProviderId: string;

const fake: McpClientPort = {
  async listTools() {
    return [{ name: 'get_file_contents', description: 'Read', readOnlyHint: true }];
  },
  async callTool() {
    return { text: 'x', isError: false };
  },
};

const clone = (n: WorkflowNode[]) => structuredClone(n) as WorkflowNode[];
const codes = (r: { errors: Array<{ code: string }> }) => r.errors.map((e) => e.code);
const tool = (id: string, operation: string, extra: Partial<WorkflowNode> = {}): WorkflowNode => ({
  id,
  kind: 'tool',
  operation,
  skillVersionIds: [],
  dependsOn: ['snapshot'],
  inputMapping: {},
  timeoutMs: 30_000,
  maxAttempts: 1,
  optional: true,
  onFailure: 'skip_optional',
  ...extra,
});
const withExtra = (extra: WorkflowNode[]) => {
  const nodes = [...clone(baseNodes), ...extra];
  const fact = nodes.find((n) => n.id === 'fact_check')!;
  fact.dependsOn = [...fact.dependsOn, ...extra.map((e) => e.id)];
  return nodes;
};

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    mcp: { client: fake },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  const list = await svc.workflows.list(owner);
  workflowId = list[0]!.id;
  baseNodes = (await svc.workflows.get(owner, workflowId)).active!.nodes;
  const mk = async (label: string, dataConsent: boolean) =>
    (
      await svc.providers.create(owner, {
        label,
        providerType: 'openai_compatible',
        baseUrl: 'https://llm.example.com/v1',
        model: 'm',
        apiKey: 'sk-test-0123456789abcdef',
        dataConsent,
      })
    ).id;
  providerId = await mk('With consent', true);
  noConsentProviderId = await mk('No consent', false);
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('DAG workflow validation (A12)', () => {
  it('the seeded workflow is valid and saving creates a NEW immutable version', async () => {
    const before = await svc.workflows.get(owner, workflowId);
    const saved = await svc.workflows.saveVersion(owner, workflowId, { nodes: clone(baseNodes) });
    expect(saved.version).toBe(before.versions[0]!.version + 1);
    const after = await svc.workflows.get(owner, workflowId);
    const old = after.versions.find((v) => v.id === before.versions[0]!.id)!;
    expect(old.nodes).toEqual(before.versions[0]!.nodes);
    expect(after.active?.id).toBe(before.active?.id); // not activated unless asked
  });

  it('rejects cycles', async () => {
    const nodes = clone(baseNodes);
    nodes.find((n) => n.id === 'snapshot')!.dependsOn = ['draft'];
    const r = await svc.workflows.validate(owner, { nodes });
    expect(codes(r)).toContain('cycle');
    await expect(svc.workflows.saveVersion(owner, workflowId, { nodes })).rejects.toMatchObject({
      code: 'validation_failed',
    });
  });

  it.each(['fact_review', 'policy_check', 'user_approval'])(
    'rejects removing the mandatory gate %s',
    async (op) => {
      const nodes = clone(baseNodes).filter((n) => n.operation !== op);
      for (const n of nodes) n.dependsOn = n.dependsOn.filter((d) => nodes.some((x) => x.id === d));
      const r = await svc.workflows.validate(owner, { nodes });
      expect(codes(r)).toContain('mandatory_gate_missing');
    },
  );

  it('rejects approval that does not follow the gates', async () => {
    const nodes = clone(baseNodes);
    nodes.find((n) => n.id === 'user_approval')!.dependsOn = ['draft'];
    expect(codes(await svc.workflows.validate(owner, { nodes }))).toContain('gate_bypass');
  });

  it('rejects operations the engine cannot run (no prompt contract, unknown deterministic or tool)', async () => {
    const model: WorkflowNode = { ...tool('invented', 'invented_operation'), kind: 'model' };
    const det: WorkflowNode = { ...tool('det', 'delete_everything'), kind: 'deterministic' };
    const tl = tool('tl', 'send_email');
    for (const n of [model, det, tl]) {
      const r = await svc.workflows.validate(owner, { nodes: withExtra([n]) });
      expect(r.errors.find((e) => e.stepId === n.id)?.code, n.id).toBe('unknown_operation');
    }
  });

  it('accepts host and external MCP read tools only with the grants and availability they need', async () => {
    const hostTool = await svc.workflows.validate(owner, {
      nodes: withExtra([tool('r', 'read_candidate_claims')]),
    });
    expect(hostTool.errors).toEqual([]);

    const restricted = createWorkflowService(svc.db, svc.skills, { grantedPermissions: ['job:read'] });
    const r1 = await restricted.validate(owner, { nodes: withExtra([tool('r', 'read_candidate_claims')]) });
    expect(r1.errors.find((e) => e.stepId === 'r')?.code).toBe('tool_permission');

    const c = await svc.mcpConnections.create(owner, {
      name: 'GitHub',
      url: 'https://mcp.example.com/mcp',
      secret: 'ghp-secret-token-value-123',
    });
    await svc.mcpConnections.test(owner, c.id);
    const ext = `ext_${c.id.replace(/-/g, '').slice(0, 8)}__get_file_contents`;
    // Not enabled / no consent yet: the tool is not available.
    expect(codes(await svc.workflows.validate(owner, { nodes: withExtra([tool('x', ext)]) }))).toContain(
      'unknown_operation',
    );
    await svc.mcpConnections.update(owner, c.id, {
      enabled: true,
      privateDataConsent: true,
      allowedTools: ['get_file_contents'],
    });
    expect((await svc.workflows.validate(owner, { nodes: withExtra([tool('x', ext)]) })).errors).toEqual([]);

    const noExternalGrant = createWorkflowService(svc.db, svc.skills, {
      grantedPermissions: ['candidate:read', 'job:read'],
      externalTools: (a) => svc.mcpConnections.brokerTools(a, ''),
    });
    const r2 = await noExternalGrant.validate(owner, { nodes: withExtra([tool('x', ext)]) });
    expect(r2.errors.find((e) => e.stepId === 'x')?.code).toBe('tool_permission');
  });

  it('per-step provider override: allowed on model steps with consent, rejected otherwise', async () => {
    const ok = clone(baseNodes);
    ok.find((n) => n.id === 'draft')!.providerId = providerId;
    expect((await svc.workflows.validate(owner, { nodes: ok })).errors).toEqual([]);

    const noConsent = clone(baseNodes);
    noConsent.find((n) => n.id === 'draft')!.providerId = noConsentProviderId;
    expect(codes(await svc.workflows.validate(owner, { nodes: noConsent }))).toContain('provider_no_consent');

    const unknown = clone(baseNodes);
    unknown.find((n) => n.id === 'draft')!.providerId = '00000000-0000-4000-8000-000000000001';
    expect(codes(await svc.workflows.validate(owner, { nodes: unknown }))).toContain('unknown_provider');

    const wrongKind = clone(baseNodes);
    wrongKind.find((n) => n.id === 'snapshot')!.providerId = providerId;
    expect(codes(await svc.workflows.validate(owner, { nodes: wrongKind }))).toContain(
      'provider_not_applicable',
    );
  });
});
