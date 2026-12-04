/** Tremplin over MCP: scope-gated listing, status without the token, sync as proposals, no way to set the token. */
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestDb } from '@resume-studio/db/testing';
import { createSecretBox } from '@resume-studio/security';
import {
  type Actor,
  createMemoryStorage,
  createServices,
  type McpScope,
  type Services,
  type TremplinClientPort,
} from '@resume-studio/services';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../../services/src/seed';
import { createMcpHttpHandler } from './http';

const ENDPOINT = 'http://localhost:3000/api/mcp';
const TOKEN = 'tmcp_0123456789abcdefghijklmnopqrstuv';

const fake: TremplinClientPort = {
  async listTools() {
    return { tools: [] };
  },
  async callTool(_t, name) {
    if (name === 'skill_transfer_list_proofs')
      return [
        { kind: 'cv', skill_name: 'Python', label: 'CV', at: '2026-11-01' },
        { kind: 'quiz', skill_name: 'SQL', label: 'Quiz SQL : 80 %', at: '2026-11-02' },
      ];
    throw new Error(`unexpected ${name}`);
  },
};

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: ReturnType<typeof createMcpHttpHandler>;

async function connect(scopes: McpScope[]) {
  const { token } = await svc.mcpTokens.create(owner, {
    label: `agent-${scopes.join('-')}`,
    scopes,
    candidateIds: [DEMO_CANDIDATE_ID],
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      fetch: (url, init) => handler(new Request(url as string, init)),
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) };
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    tremplin: { client: fake, allowedHosts: 'host.docker.internal:8000' },
  });
  await seedDemo(h.db);
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  handler = createMcpHttpHandler(svc);
  await svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { token: TOKEN });
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('Tremplin MCP tools', () => {
  it('lists each tool only with its scope, and offers no way to set the token', async () => {
    const reader = await connect(['candidates:read']);
    const names = (await reader.listTools()).tools.map((t) => t.name);
    expect(names).toContain('get_tremplin_link');
    expect(names).not.toContain('sync_tremplin_learning');
    expect(names).not.toContain('plan_gap_in_tremplin');
    const writer = await connect(['candidates:read', 'profile:write', 'applications:write']);
    const all = (await writer.listTools()).tools.map((t) => t.name);
    expect(all).toEqual(
      expect.arrayContaining(['get_tremplin_link', 'sync_tremplin_learning', 'plan_gap_in_tremplin']),
    );
    expect(all.filter((n) => /tremplin/.test(n) && /(save|set|token|connect|delete)/.test(n))).toEqual([]);
  });

  it('shows the link without the token and syncs PROPOSED claims', async () => {
    const client = await connect(['candidates:read', 'profile:write']);
    const status = await call(client, 'get_tremplin_link', { candidateId: DEMO_CANDIDATE_ID });
    expect(status.body.link.tokenMask).toMatch(/^••••/);
    expect(JSON.stringify(status.body)).not.toContain(TOKEN);

    const synced = await call(client, 'sync_tremplin_learning', { candidateId: DEMO_CANDIDATE_ID });
    expect(synced.isError).toBe(false);
    expect(synced.body).toMatchObject({
      created: 1,
      claimStatus: 'proposed',
      items: { quiz: 1, skippedCv: 1 },
    });
    const claims = await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, {
      sourceId: synced.body.sourceId,
    });
    expect(claims.items.map((c) => c.assertionStatus)).toEqual(['proposed']);
  });

  it('refuses sync without a candidate in scope', async () => {
    const client = await connect(['candidates:read', 'profile:write']);
    const r = await call(client, 'sync_tremplin_learning', { candidateId: crypto.randomUUID() });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('not_found');
  });
});
