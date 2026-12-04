/**
 * MCP tools for the offer card and the employer ledger: scope listing, candidate isolation and parity with the
 * services. Synthetic demo data only; no model, no network.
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
import { INSIGHT_TOOLS } from './insight-tools';

const ENDPOINT = 'http://localhost:3000/api/mcp';
const POSTING = `Platform Engineer
Company: Fictional Systems Ltd
Location: Remote

Requirements
- Python
- COBOL mainframe experience
`;

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: (req: Request) => Promise<Response>;
let appId: string;
let appB: string;

async function connect(scopes: McpScope[], candidateIds: string[] = [DEMO_CANDIDATE_ID]) {
  const { token } = await svc.mcpTokens.create(owner, { label: 'insight agent', scopes, candidateIds });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  const raw = res.content[0]?.text ?? '{}';
  try {
    return { isError: res.isError === true, body: JSON.parse(raw) };
  } catch {
    return { isError: res.isError === true, body: { error: { message: raw } } };
  }
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  handler = createMcpHttpHandler(svc);
  appId = (await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: POSTING })).id;
  appB = (await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_B_ID, text: POSTING })).id;
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('insight tools over MCP', () => {
  it('declares unique tools with real scopes', () => {
    expect(INSIGHT_TOOLS.map((t) => t.name)).toEqual([
      'get_offer_card',
      'get_employer_ledger',
      'get_application_results',
      'add_skill_for_requirement',
    ]);
  });

  it('a read-only token reads the card and the ledger but cannot see or call the write tool', async () => {
    const read = await connect(['jobs:read', 'documents:read', 'candidates:read']);
    const names = (await read.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['get_offer_card', 'get_employer_ledger']));
    expect(names).not.toContain('add_skill_for_requirement');

    const card = await call(read, 'get_offer_card', { applicationId: appId });
    expect(card.isError).toBe(false);
    expect(card.body.company).toBe('Fictional Systems Ltd');
    expect(card.body.summary.label).toBe('From the posting text');
    expect(card.body.matrix.rows.length).toBeGreaterThan(0);

    const ledger = await call(read, 'get_employer_ledger', {
      candidateId: DEMO_CANDIDATE_ID,
      company: 'fictional systems ltd',
    });
    expect(ledger.isError).toBe(false);
    expect(ledger.body.applications.map((a: { id: string }) => a.id)).toContain(appId);

    // Results: counts for this candidate; another candidate outside the token stays hidden.
    const results = await call(read, 'get_application_results', { candidateId: DEMO_CANDIDATE_ID });
    expect(results.isError).toBe(false);
    expect(results.body).toMatchObject({ sent: expect.any(Number), followUps: expect.any(Array) });
    const otherResults = await call(read, 'get_application_results', { candidateId: DEMO_CANDIDATE_B_ID });
    expect(otherResults.isError).toBe(true);

    const denied = await call(read, 'add_skill_for_requirement', {
      applicationId: appId,
      requirementId: card.body.matrix.rows[0].requirementId,
      name: 'Rust',
    });
    expect(denied.isError).toBe(true);
  });

  it("never reaches another candidate's application or ledger", async () => {
    const read = await connect(['jobs:read', 'documents:read', 'candidates:read']);
    expect((await call(read, 'get_offer_card', { applicationId: appB })).isError).toBe(true);
    expect(
      (
        await call(read, 'get_employer_ledger', {
          candidateId: DEMO_CANDIDATE_B_ID,
          company: 'Fictional Systems Ltd',
        })
      ).isError,
    ).toBe(true);
  });

  it('adds a skill the candidate stated, through the profile service, and re-matches', async () => {
    const write = await connect(['jobs:read', 'profile:write', 'applications:write']);
    const before = await call(write, 'get_offer_card', { applicationId: appId });
    const k8s = before.body.matrix.rows.find((r: { phrase: string }) => /cobol/i.test(r.phrase));
    expect(k8s.action.kind).toBe('run_matching'); // nothing is graded before matching has run
    await svc.jobs.matchApplication(owner, appId);
    const matched = await call(write, 'get_offer_card', { applicationId: appId });
    expect(
      matched.body.matrix.rows.find((r: { requirementId: string }) => r.requirementId === k8s.requirementId)
        .action.kind,
    ).toBe('add_skill');
    const added = await call(write, 'add_skill_for_requirement', {
      applicationId: appId,
      requirementId: k8s.requirementId,
      name: matched.body.matrix.rows.find(
        (r: { requirementId: string }) => r.requirementId === k8s.requirementId,
      ).action.suggestedName,
    });
    expect(added.isError).toBe(false);
    expect(added.body.rematched).toBe(true);
    const after = added.body.card.matrix.rows.find(
      (r: { requirementId: string }) => r.requirementId === k8s.requirementId,
    );
    expect(after.status).toBe('have_confirmed');
    const profile = await svc.profile.get(owner, DEMO_CANDIDATE_ID);
    expect(profile.profile.skills.some((s) => /cobol/i.test(s.name))).toBe(true);
  });
});
