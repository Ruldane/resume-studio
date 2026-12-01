import { createTestDb } from '@resume-studio/db/testing';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { DEMO_RADAR_SET_NAME, seedDemoRadar } from './seed-radar';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
}, 90_000);

afterAll(async () => {
  await close?.();
});

describe('demo radar seed', () => {
  it('seeds one labelled synthetic set that is idempotent and does not create applications', async () => {
    const sets = await svc.radar.list(demo, { candidateId: DEMO_CANDIDATE_ID });
    expect(sets.map((s) => [s.name, s.jobCount])).toEqual([[DEMO_RADAR_SET_NAME, 12]]);
    expect(DEMO_RADAR_SET_NAME).toMatch(/SYNTHETIC/);
    const again = await seedDemoRadar(svc.db, demo.workspaceId);
    expect(again.created).toBe(false);
    const apps = await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID });
    expect(apps).toHaveLength(1); // only the pre-existing demo application
  });

  it('gives the demo page something to show: strong matches, an unlock term and rising terms', async () => {
    const [set] = await svc.radar.list(demo, { candidateId: DEMO_CANDIDATE_ID });
    const a = await svc.radar.analyze(demo, set!.id);
    expect(a.totalJobs).toBe(12);
    expect(a.strongMatches.length).toBeGreaterThan(0);
    expect(a.unlock.singles[0]!.label).toBe('Kubernetes');
    expect(a.rising.status).toBe('ok');
  });
});
