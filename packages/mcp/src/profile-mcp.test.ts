import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auditEvents, candidates, evidenceClaims } from '@resume-studio/db';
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

// Synthetic data only ("Sample Person", fictional organisations).
const ENDPOINT = 'http://localhost:3000/api/mcp';
const WRITE: McpScope[] = ['candidates:read', 'candidates:write', 'profile:write'];

type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

function harness(svc: Services) {
  const handler = createMcpHttpHandler(svc);
  async function connect(token: string) {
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
  return { connect, call };
}

describe('MCP in an EMPTY workspace: token, create_candidate, full profile editing', () => {
  let close: () => Promise<void>;
  let svc: Services;
  let owner: Actor;
  let h: ReturnType<typeof harness>;

  beforeAll(async () => {
    const db = await createTestDb();
    close = db.close;
    svc = createServices(db.db, { demoMode: false, storagePath: '' }, createMemoryStorage());
    await svc.auth.setupOwner({
      email: 'owner@example.org',
      displayName: 'Workspace Owner',
      password: 'a-long-synthetic-passphrase',
    });
    const session = await svc.auth.login({
      email: 'owner@example.org',
      password: 'a-long-synthetic-passphrase',
    });
    owner = (await svc.auth.resolveSession(session.token))!;
    h = harness(svc);
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  it('starts with no candidate at all and still issues an all-candidates token', async () => {
    expect(await svc.candidates.list(owner)).toEqual([]);
    expect(await svc.mcpTokens.list(owner)).toEqual([]);
    // Neither choice is satisfied by an empty list...
    await expect(
      svc.mcpTokens.create(owner, { label: 'x', scopes: ['candidates:read'], candidateIds: [] }),
    ).rejects.toThrow(/Choose at least one candidate/);
    // ...but the explicit all-candidates choice works with zero candidates.
    const { view } = await svc.mcpTokens.create(owner, {
      label: 'Empty workspace agent',
      scopes: WRITE,
      allCandidates: true,
    });
    expect(view).toMatchObject({ allCandidates: true, candidateIds: [], status: 'active' });
  });

  it('an agent creates a candidate and fills every profile section, with the same result as the UI path', async () => {
    const { token } = await svc.mcpTokens.create(owner, {
      label: 'Codex',
      scopes: WRITE,
      allCandidates: true,
    });
    const client = await h.connect(token);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_candidates',
        'create_candidate',
        'update_candidate',
        'get_profile',
        'update_profile',
        'add_profile_entry',
        'update_profile_entry',
        'delete_profile_entry',
        'reorder_profile_entries',
        'import_github_evidence',
        'import_text_evidence',
      ]),
    );
    expect(names.join(' ')).not.toMatch(/approve|final|submit/);

    expect((await h.call(client, 'list_candidates')).body.candidates).toEqual([]);
    const created = await h.call(client, 'create_candidate', {
      displayName: 'Sample Person',
      headline: 'Platform engineer',
    });
    expect(created.isError).toBe(false);
    const candidateId: string = created.body.id;
    expect((await svc.candidates.get(owner, candidateId)).displayName).toBe('Sample Person');
    expect(
      (await h.call(client, 'list_candidates')).body.candidates.map((c: { id: string }) => c.id),
    ).toEqual([candidateId]);

    const p0 = await h.call(client, 'get_profile', { candidateId });
    expect(p0.body).toMatchObject({ revision: 0, experience: [], skills: [] });

    // One atomic call across sections.
    const p1 = await h.call(client, 'update_profile', {
      candidateId,
      revision: 0,
      header: { location: 'Testville', about: 'Synthetic profile used in tests.' },
      sections: {
        links: { upsert: [{ kind: 'github', label: 'GitHub', url: 'https://github.com/example-user' }] },
        experience: {
          upsert: [
            {
              company: 'Fictional Systems Ltd',
              title: 'Platform Engineer',
              start: '2021-03',
              current: true,
              bullets: ['Built the deployment tool'],
              skills: ['Terraform'],
            },
            { company: 'Example Works', title: 'Developer', start: '2018', end: '2021-02', current: false },
          ],
        },
        education: { upsert: [{ institution: 'Test University', degree: 'BSc Computing', end: '2018' }] },
        certifications: {
          upsert: [{ name: 'Example Cloud Practitioner', issuer: 'Example Org', date: '2022-05' }],
        },
        projects: { upsert: [{ name: 'Sample Tool', description: 'A synthetic CLI', skills: ['Rust'] }] },
        languages: { upsert: [{ language: 'French', proficiency: 'native' }, { language: 'English' }] },
      },
    });
    expect(p1.isError).toBe(false);
    expect(p1.body.revision).toBe(1);
    expect(p1.body.header).toMatchObject({ location: 'Testville' });

    const exp = p1.body.experience as Array<{ id: string; company: string }>;
    // Skills with "where used", free text kept as written.
    const p2 = await h.call(client, 'add_profile_entry', {
      candidateId,
      revision: 1,
      section: 'skills',
      entry: { name: 'LangChain', level: 'advanced', years: 2, usedIn: [exp[0]!.id] },
    });
    expect(p2.isError).toBe(false);
    const skillId: string = p2.body.skills[0].id;
    expect(p2.body.recognisedSkills[skillId]).toBe('LangChain');

    const p3 = await h.call(client, 'update_profile_entry', {
      candidateId,
      revision: 2,
      section: 'skills',
      id: skillId,
      patch: { level: 'expert', years: null },
    });
    expect(p3.body.skills[0]).toMatchObject({ name: 'LangChain', level: 'expert' });
    expect(p3.body.skills[0].years).toBeUndefined();

    const p4 = await h.call(client, 'reorder_profile_entries', {
      candidateId,
      revision: 3,
      section: 'experience',
      ids: [exp[1]!.id, exp[0]!.id],
    });
    expect(p4.body.experience.map((e: { company: string }) => e.company)).toEqual([
      'Example Works',
      'Fictional Systems Ltd',
    ]);
    const langs = p4.body.languages as Array<{ id: string }>;
    const p5 = await h.call(client, 'delete_profile_entry', {
      candidateId,
      revision: 4,
      section: 'languages',
      id: langs[1]!.id,
    });
    expect(p5.body.languages).toHaveLength(1);

    // Stale revision, invalid data, wrong ids: stable error codes, nothing changes.
    expect(
      (
        await h.call(client, 'add_profile_entry', {
          candidateId,
          revision: 1,
          section: 'languages',
          entry: { language: 'Dutch' },
        })
      ).body.error.code,
    ).toBe('stale_revision');
    expect(
      (
        await h.call(client, 'add_profile_entry', {
          candidateId,
          revision: 5,
          section: 'links',
          entry: { kind: 'other', url: 'javascript:alert(1)' },
        })
      ).body.error.code,
    ).toBe('validation_failed');
    expect((await h.call(client, 'update_profile', { candidateId, revision: 5 })).body.error.code).toBe(
      'bad_request',
    );

    // Same result as the UI path: the service view equals what the tool returned, and evidence is mirrored.
    const viaService = await svc.profile.get(owner, candidateId);
    expect(viaService.revision).toBe(5);
    expect(viaService.profile.experience.map((e) => e.company)).toEqual([
      'Example Works',
      'Fictional Systems Ltd',
    ]);
    const claims = (await svc.db.select().from(evidenceClaims)).filter((c) => c.candidateId === candidateId);
    const lc = claims.find((c) => c.valueText === 'LangChain' && c.entityKey.startsWith('skill:'))!;
    expect(lc).toMatchObject({ assertionStatus: 'confirmed', verification: 'candidate_attested' });
    const found = await h.call(client, 'search_career_evidence', { candidateId, query: 'LangChain' });
    expect(found.body.claims.map((c: { valueText: string }) => c.valueText)).toContain('LangChain');

    // Evidence imports use the existing services. Pasted text produces PROPOSED claims only.
    const imp = await h.call(client, 'import_text_evidence', {
      candidateId,
      title: 'Pasted notes',
      text: 'Experience\nStaff Engineer, Example Corp  Jan 2015 - Mar 2018\n- Built synthetic things',
    });
    expect(imp.isError).toBe(false);
    expect(imp.body).toMatchObject({ claimStatus: 'proposed', duplicate: false });
    expect(imp.body.counts.claims).toBeGreaterThan(0);
    const proposed = await svc.evidence.listClaims(owner, candidateId, { status: 'proposed' });
    expect(proposed.items.length).toBe(imp.body.counts.claims);
    // No network call for a URL that is not a GitHub repository.
    expect(
      (await h.call(client, 'import_github_evidence', { candidateId, url: 'https://example.org/not-github' }))
        .isError,
    ).toBe(true);

    // Audit entries say they came through the MCP token.
    const audits = await svc.db.select().from(auditEvents);
    const rows = audits.filter((r) => r.action === 'profile.update');
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(
      rows.every(
        (r) => r.actorType === 'mcp_token' && (r.meta as { via?: string }).via === 'MCP token Codex',
      ),
    ).toBe(true);
    const create = audits.find((r) => r.action === 'candidate.create')!;
    expect(create.meta).toMatchObject({ via: 'MCP token Codex' });
    expect((await svc.db.select().from(candidates)).length).toBe(1);
  });

  it('renders the integrations data for an empty workspace without any candidate list assumption', async () => {
    // The token list view must work with zero candidates and zero tokens of any kind (page.tsx uses these calls).
    expect(Array.isArray(await svc.candidates.list(owner))).toBe(true);
    expect(Array.isArray(await svc.mcpTokens.list(owner))).toBe(true);
  });
});

describe('MCP write scopes with a fixed candidate list', () => {
  let close: () => Promise<void>;
  let svc: Services;
  let owner: Actor;
  let h: ReturnType<typeof harness>;

  beforeAll(async () => {
    const db = await createTestDb();
    close = db.close;
    svc = createServices(db.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
    await seedDemo(db.db);
    const s = await svc.auth.enterDemo();
    owner = (await svc.auth.resolveSession(s.token))!;
    h = harness(svc);
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  it('cannot create candidates (the new one would be unreachable) but edits the listed candidate only', async () => {
    const { token } = await svc.mcpTokens.create(owner, {
      label: 'Fixed',
      scopes: WRITE,
      candidateIds: [DEMO_CANDIDATE_ID],
    });
    const client = await h.connect(token);
    const create = await h.call(client, 'create_candidate', { displayName: 'Unreachable Person' });
    expect(create.isError).toBe(true);
    expect(create.body.error.code).toBe('forbidden');
    expect(create.body.error.message).toMatch(/all candidates/i);
    expect((await svc.candidates.list(owner)).some((c) => c.displayName === 'Unreachable Person')).toBe(
      false,
    );

    const own = await h.call(client, 'get_profile', { candidateId: DEMO_CANDIDATE_ID });
    expect(own.isError).toBe(false);
    const added = await h.call(client, 'add_profile_entry', {
      candidateId: DEMO_CANDIDATE_ID,
      revision: own.body.revision,
      section: 'languages',
      entry: { language: 'Synthetic Esperanto' },
    });
    expect(added.isError).toBe(false);

    for (const tool of ['get_profile', 'update_profile']) {
      const r = await h.call(client, tool, {
        candidateId: DEMO_CANDIDATE_B_ID,
        revision: 0,
        header: { about: 'x' },
      });
      expect(r.isError).toBe(true);
      expect(r.body.error.code).toBe('not_found');
    }
  });

  it('shows write tools only when the matching scope is granted', async () => {
    const readOnly = await h.connect(
      (
        await svc.mcpTokens.create(owner, {
          label: 'R',
          scopes: ['candidates:read'],
          candidateIds: [DEMO_CANDIDATE_ID],
        })
      ).token,
    );
    const names = (await readOnly.listTools()).tools.map((t) => t.name);
    expect(names).toContain('get_profile');
    expect(names.some((n) => /create_|update_|add_|delete_|reorder_|import_/.test(n))).toBe(false);
    expect(
      (
        await h.call(readOnly, 'update_profile', {
          candidateId: DEMO_CANDIDATE_ID,
          revision: 0,
          header: { about: 'x' },
        })
      ).isError,
    ).toBe(true);

    const profileOnly = await h.connect(
      (await svc.mcpTokens.create(owner, { label: 'P', scopes: ['profile:write'], allCandidates: true }))
        .token,
    );
    const pNames = (await profileOnly.listTools()).tools.map((t) => t.name);
    expect(pNames).toContain('update_profile');
    expect(pNames).not.toContain('create_candidate');
    expect(pNames).not.toContain('list_candidates');
  });

  it('the token view and actor reflect the all-candidates choice; a token never defaults to it', async () => {
    const all = await svc.mcpTokens.create(owner, {
      label: 'All',
      scopes: ['candidates:read'],
      allCandidates: true,
    });
    const auth = await svc.mcpTokens.authenticate(all.token);
    expect(auth!.actor.candidateScope).toBeNull();
    expect(auth!.actor.label).toBe('All');
    const fixed = await svc.mcpTokens.create(owner, {
      label: 'Fixed2',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_ID],
    });
    expect((await svc.mcpTokens.authenticate(fixed.token))!.actor.candidateScope).toEqual([
      DEMO_CANDIDATE_ID,
    ]);
    await expect(
      svc.mcpTokens.create(owner, { label: 'None', scopes: ['candidates:read'] } as never),
    ).rejects.toThrow();
  });
});
