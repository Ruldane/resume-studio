/** Run data sources: every confirmed claim stays citable, however many the candidate has. Synthetic data only. */
import { createTestDb } from '@resume-studio/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { createRunDataSources } from './runs';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let candidateId: string;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  candidateId = (await svc.candidates.create(owner, { displayName: 'Many Claims Tester' })).id;
  for (let i = 0; i < 320; i++)
    await svc.evidence.createClaim(owner, candidateId, {
      predicate: 'responsible_for',
      entityLabel: `Role ${String(i).padStart(3, '0')} at Fictional Ltd`,
      valueText: `Fictional responsibility number ${i}`,
    });
}, 180_000);

afterAll(async () => {
  await close?.();
});

describe('run data sources', () => {
  it('lists every confirmed claim, past the first page of 300', async () => {
    const data = createRunDataSources(svc as never);
    const claims = await data.listConfirmedClaims(owner, candidateId);
    expect(claims).toHaveLength(320);
    expect(new Set(claims.map((c) => c.id)).size).toBe(320);
    expect(claims.some((c) => c.entityLabel === 'Role 319 at Fictional Ltd')).toBe(true);
  });
});
