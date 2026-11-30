import { auditEvents, mcpTokens } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { hashToken } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let nowMs = Date.parse('2026-12-01T10:00:00Z');

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    mcp: { now: () => new Date(nowMs) },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('MCP tokens', () => {
  it('shows the plaintext once, stores only the hash and scopes the actor', async () => {
    const { token, view } = await svc.mcpTokens.create(owner, {
      label: 'Codex',
      scopes: ['candidates:read', 'proposals:write'],
      candidateIds: [DEMO_CANDIDATE_ID],
    });
    expect(token).toMatch(/^rs_mcp_/);
    const [row] = await svc.db.select().from(mcpTokens).where(eq(mcpTokens.id, view.id));
    expect(row?.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(await svc.mcpTokens.list(owner))).not.toContain(token);
    expect(view.status).toBe('active');
    expect(view.expiresAt).not.toBeNull();

    const auth = await svc.mcpTokens.authenticate(token);
    expect(auth?.actor).toMatchObject({
      kind: 'mcp_token',
      workspaceId: owner.workspaceId,
      candidateScope: [DEMO_CANDIDATE_ID],
      scopes: ['candidates:read', 'proposals:write'],
      role: 'viewer',
    });
    expect((await svc.mcpTokens.list(owner))[0]?.lastUsedAt).not.toBeNull();
  });

  it('rejects unknown, malformed and foreign candidate ids', async () => {
    expect(await svc.mcpTokens.authenticate('rs_mcp_nope')).toBeNull();
    expect(await svc.mcpTokens.authenticate('')).toBeNull();
    expect(await svc.mcpTokens.authenticate(null)).toBeNull();
    await expect(
      svc.mcpTokens.create(owner, { label: 'x', scopes: ['candidates:read'], candidateIds: [] }),
    ).rejects.toThrow();
    await expect(
      svc.mcpTokens.create(owner, {
        label: 'x',
        scopes: ['candidates:read'],
        candidateIds: ['00000000-0000-4000-8000-000000000000'],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('expires and revokes immediately, with audit trail and no secrets', async () => {
    const a = await svc.mcpTokens.create(owner, {
      label: 'short',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_B_ID],
      expiresInDays: 1,
    });
    expect(await svc.mcpTokens.authenticate(a.token)).not.toBeNull();
    await svc.mcpTokens.revoke(owner, a.view.id);
    expect(await svc.mcpTokens.authenticate(a.token)).toBeNull();

    const b = await svc.mcpTokens.create(owner, {
      label: 'expiring',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_ID],
      expiresInDays: 1,
    });
    nowMs += 2 * 86_400_000;
    expect(await svc.mcpTokens.authenticate(b.token)).toBeNull();
    expect((await svc.mcpTokens.list(owner)).find((t) => t.id === b.view.id)?.status).toBe('expired');

    const events = await svc.db.select().from(auditEvents);
    const text = JSON.stringify(events);
    expect(text).toContain('mcp_token.revoke');
    expect(text).toContain('mcp.auth');
    expect(text).not.toContain(a.token);
    expect(text).not.toContain(b.token);
  });

  it('only owners manage tokens; token actors cannot', async () => {
    const { token } = await svc.mcpTokens.create(owner, {
      label: 'agent',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_ID],
      expiresInDays: 365,
    });
    const agent = (await svc.mcpTokens.authenticate(token))!.actor;
    await rejectsWith(svc.mcpTokens.list(agent), 'forbidden');
    await rejectsWith(
      svc.mcpTokens.create(agent, {
        label: 'x',
        scopes: ['candidates:read'],
        candidateIds: [DEMO_CANDIDATE_ID],
      }),
      'forbidden',
    );
  });
});
