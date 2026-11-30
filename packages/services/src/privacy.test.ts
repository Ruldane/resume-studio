import { candidates, deletionJobs, mcpTokens } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { CANDIDATE_OWNED_TABLES } from './privacy';
import { seedDemo } from './seed';
import { createMemoryStorage, storageKeys } from './storage';
import { listZipEntries } from './zip';

let close: () => Promise<void>;
let svc: Services;
let storage: ReturnType<typeof createMemoryStorage>;
let owner: Actor;
let clock = new Date('2026-12-01T10:00:00Z');

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

type SqlRows = { rows: Array<Record<string, unknown>> };
const query = async (q: ReturnType<typeof sql>) => ((await svc.db.execute(q)) as unknown as SqlRows).rows;

const countFor = async (table: string, candidateId: string) => {
  const rows = await query(
    sql.raw(`select count(*)::int as n from "${table}" where candidate_id = '${candidateId}'`),
  );
  return (rows[0] as { n: number }).n;
};

const tables = Object.keys(CANDIDATE_OWNED_TABLES);

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  storage = createMemoryStorage();
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, storage, { runs: { now: () => clock } });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  // The seeded demo candidates are protected from deletion; for these tests they are ordinary candidates.
  await h.db.update(candidates).set({ isDemo: false });
  const ws = owner.workspaceId;
  await storage.put(storageKeys.source(ws, DEMO_CANDIDATE_ID, 'a-file'), new Uint8Array([1, 2, 3]));
  await storage.put(
    `${storageKeys.candidatePrefix(ws, DEMO_CANDIDATE_ID)}packets/p.zip`,
    new Uint8Array([4]),
  );
  await storage.put(storageKeys.source(ws, DEMO_CANDIDATE_B_ID, 'b-file'), new Uint8Array([9]));
}, 120_000);

afterAll(async () => {
  await close?.();
});

describe('candidate-owned table registry', () => {
  it('covers every table that has a candidate_id column (new tables cannot be forgotten)', async () => {
    const rows = await query(
      sql`select table_name from information_schema.columns where column_name = 'candidate_id' and table_schema = 'public'`,
    );
    const live = (rows as Array<{ table_name: string }>).map((x) => x.table_name).sort();
    expect([...tables].sort()).toEqual(live);
  });
});

describe('candidate export', () => {
  it("contains only the selected candidate's rows and no secrets", async () => {
    const { bundle, filename } = await svc.privacy.exportBundle(owner, DEMO_CANDIDATE_ID);
    expect(filename).toMatch(/^candidate-.*-export\.json$/);
    expect(bundle.candidate.id).toBe(DEMO_CANDIDATE_ID);
    const b = await svc.candidates.get(owner, DEMO_CANDIDATE_B_ID);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(DEMO_CANDIDATE_B_ID);
    expect(text).not.toContain(b.displayName);
    expect(text).not.toMatch(/secretCiphertext|tokenHash|passwordHash/i);
    for (const [name, rows] of Object.entries(bundle.tables)) {
      for (const row of rows as Array<{ candidateId: string }>) {
        expect(row.candidateId, name).toBe(DEMO_CANDIDATE_ID);
      }
    }
    expect(bundle.tables.documents?.length).toBeGreaterThan(0);
    expect(bundle.tables.evidence_claims?.length).toBeGreaterThan(0);
    expect(bundle.jobs.jobs.length).toBeGreaterThan(0);
  });

  it('builds a ZIP with data.json and audits the export', async () => {
    const { bytes, filename } = await svc.privacy.exportArchive(owner, DEMO_CANDIDATE_ID);
    expect(filename).toMatch(/\.zip$/);
    expect(listZipEntries(bytes).map((e) => e.name)).toContain('data.json');
    const rows = await query(
      sql`select count(*)::int as n from audit_events where action = 'candidate.export'`,
    );
    expect((rows[0] as { n: number }).n).toBeGreaterThanOrEqual(1);
  });

  it('is refused for other workspaces, non-user actors and unknown ids', async () => {
    const foreign = { ...owner, workspaceId: '00000000-0000-4000-8000-000000000009' };
    expect(await code(svc.privacy.exportBundle(foreign, DEMO_CANDIDATE_ID))).toBe('not_found');
    const token: Actor = {
      ...owner,
      kind: 'mcp_token',
      role: 'viewer',
      candidateScope: [DEMO_CANDIDATE_B_ID],
      scopes: ['candidates:read'],
    };
    expect(await code(svc.privacy.exportBundle(token, DEMO_CANDIDATE_ID))).toBe('forbidden');
    expect(await code(svc.privacy.exportBundle(owner, '00000000-0000-4000-8000-0000000000ff'))).toBe(
      'not_found',
    );
  });
});

describe('permanent deletion', () => {
  it('requires an owner, a valid single-use token and the exact name', async () => {
    expect(await code(svc.privacy.requestDeletion({ ...owner, role: 'editor' }, DEMO_CANDIDATE_ID))).toBe(
      'forbidden',
    );
    const req = await svc.privacy.requestDeletion(owner, DEMO_CANDIDATE_ID);
    expect(req.irreversible).toBe(true);
    expect(req.willDelete.rows.documents).toBeGreaterThan(0);
    // dry run changed nothing
    expect(await countFor('documents', DEMO_CANDIDATE_ID)).toBeGreaterThan(0);
    const cand = await svc.candidates.get(owner, DEMO_CANDIDATE_ID);
    const attempt = (confirmationToken: string, confirmName: string, id = DEMO_CANDIDATE_ID) =>
      svc.privacy.deleteCandidate(owner, id, { confirmationToken, confirmName });

    expect(await code(attempt(req.confirmationToken, 'wrong name'))).toBe('forbidden');
    expect(await code(attempt('x'.repeat(30), cand.displayName))).toBe('forbidden');
    // a token for candidate A is useless for candidate B
    const b = await svc.candidates.get(owner, DEMO_CANDIDATE_B_ID);
    expect(await code(attempt(req.confirmationToken, b.displayName, DEMO_CANDIDATE_B_ID))).toBe('forbidden');
    expect(await countFor('documents', DEMO_CANDIDATE_ID)).toBeGreaterThan(0);

    // expiry
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect(await code(attempt(req.confirmationToken, cand.displayName))).toBe('forbidden');
    clock = new Date('2026-12-01T10:00:00Z');
  });

  it('removes every candidate row and file, leaves the other candidate intact, and is irreversible', async () => {
    const bBefore = await Promise.all(tables.map((t) => countFor(t, DEMO_CANDIDATE_B_ID)));
    expect(bBefore.some((n) => n > 0)).toBe(true);
    const token = await svc.mcpTokens.create(owner, {
      label: 'scoped to A',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_ID],
    });

    const cand = await svc.candidates.get(owner, DEMO_CANDIDATE_ID);
    const req = await svc.privacy.requestDeletion(owner, DEMO_CANDIDATE_ID);
    const input = { confirmationToken: req.confirmationToken, confirmName: cand.displayName };
    const result = await svc.privacy.deleteCandidate(owner, DEMO_CANDIDATE_ID, input);
    expect(result.state).toBe('done');

    for (const t of tables) expect(await countFor(t, DEMO_CANDIDATE_ID), t).toBe(0);
    expect(await code(svc.candidates.get(owner, DEMO_CANDIDATE_ID))).toBe('not_found');
    expect((await svc.candidates.list(owner)).map((c) => c.id)).not.toContain(DEMO_CANDIDATE_ID);

    // files: A's prefix is gone, B's survives
    const keys = storage.keys();
    expect(keys.some((k) => k.includes(`/cand/${DEMO_CANDIDATE_ID}/`))).toBe(false);
    expect(keys.some((k) => k.includes(`/cand/${DEMO_CANDIDATE_B_ID}/`))).toBe(true);

    // the other candidate is untouched
    const bAfter = await Promise.all(tables.map((t) => countFor(t, DEMO_CANDIDATE_B_ID)));
    expect(bAfter).toEqual(bBefore);

    // a token scoped only to the deleted candidate is revoked and holds no reference
    const [t] = await svc.db.select().from(mcpTokens).where(eq(mcpTokens.id, token.view.id));
    expect(t?.candidateIds).toEqual([]);
    expect(t?.revokedAt).not.toBeNull();

    // deletion job + audit trail without personal metadata
    const [job] = await svc.db
      .select()
      .from(deletionJobs)
      .where(eq(deletionJobs.targetId, DEMO_CANDIDATE_ID));
    expect(job).toBeDefined();
    const audits = await query(
      sql`select count(*)::int as n from audit_events where action = 'candidate.delete'`,
    );
    expect((audits[0] as { n: number }).n).toBe(1);
    const leaked = await query(
      sql`select count(*)::int as n from audit_events where meta::text like ${`%${cand.displayName}%`}`,
    );
    expect((leaked[0] as { n: number }).n).toBe(0);

    // single use: the candidate no longer exists
    expect(await code(svc.privacy.deleteCandidate(owner, DEMO_CANDIDATE_ID, input))).toBe('not_found');
  });

  it('protects synthetic demo candidates', async () => {
    await svc.db.update(candidates).set({ isDemo: true }).where(eq(candidates.id, DEMO_CANDIDATE_B_ID));
    expect(await code(svc.privacy.requestDeletion(owner, DEMO_CANDIDATE_B_ID))).toBe('forbidden');
  });
});
