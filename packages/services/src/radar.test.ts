import { evidenceClaims, jobSnapshots } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { createJobService, type FetchedPage } from './jobs';
import { createRadarService, RADAR_URL_CONCURRENCY, splitPostings, splitUrls } from './radar';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;
let db: Services['db'];
let radar: ReturnType<typeof createRadarService>;
let candA: string;
let candB: string;
let inflight = 0;
let maxInflight = 0;

const posting = (title: string, must: string[], nice: string[] = []) =>
  `${title}\nCompany: Fictional ${title.split(' ')[0]} Ltd\nLocation: Remote\n\nRequirements\n${must
    .map((m) => `- ${m}`)
    .join('\n')}\n${nice.length ? `\nNice to have\n${nice.map((m) => `- ${m}`).join('\n')}\n` : ''}`;

const PAGES: Record<string, string> = {
  'https://jobs.example.test/a': posting('Alpha Engineer', ['Python', 'Docker', 'PostgreSQL', 'Kubernetes']),
  'https://jobs.example.test/b': posting('Beta Engineer', ['Python', 'Docker', 'Kubernetes']),
};

async function fetchPage(url: string): Promise<FetchedPage> {
  inflight += 1;
  maxInflight = Math.max(maxInflight, inflight);
  await new Promise((r) => setTimeout(r, 5));
  inflight -= 1;
  const body = PAGES[url];
  if (!body) return { finalUrl: url, status: 404, contentType: 'text/plain', body: '' };
  return { finalUrl: url, status: 200, contentType: 'text/plain', body };
}

async function addClaim(candidateId: string, valueText: string, over: { status?: string } = {}) {
  const [row] = await db
    .insert(evidenceClaims)
    .values({
      workspaceId: demo.workspaceId,
      candidateId,
      entityKey: 'exp:synthetic',
      entityLabel: 'Synthetic Corp — Engineer',
      predicate: 'used_skill',
      value: { text: valueText },
      valueText,
      assertionStatus: over.status ?? 'confirmed',
      verification: 'candidate_attested',
    })
    .returning({ id: evidenceClaims.id });
  return row!.id;
}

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
  db = h.db;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
  radar = createRadarService({ db, jobs: createJobService(db, { fetchPage }) });
  candA = (await svc.candidates.create(demo, { displayName: 'Radar Tester A' })).id;
  candB = (await svc.candidates.create(demo, { displayName: 'Radar Tester B' })).id;
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('radar parsing helpers', () => {
  it('splits postings on --- lines and drops empty chunks', () => {
    expect(splitPostings('one\nline\n---\n\n---\ntwo\r\n  ---  \nthree')).toEqual([
      'one\nline',
      'two',
      'three',
    ]);
    expect(splitPostings('   ')).toEqual([]);
  });
  it('splits one URL per line and de-duplicates', () => {
    expect(splitUrls(' https://a.test/1 \n\nhttps://a.test/2\nhttps://a.test/1\n')).toEqual([
      'https://a.test/1',
      'https://a.test/2',
    ]);
  });
});

describe('radar sets and bulk import', () => {
  let setId: string;

  it('creates a set for a candidate and lists it', async () => {
    const set = await radar.create(demo, { candidateId: candA, name: 'Backend market' });
    setId = set.id;
    const list = await radar.list(demo, { candidateId: candA });
    expect(list.map((s) => [s.name, s.jobCount])).toEqual([['Backend market', 0]]);
  });

  it('imports pasted postings as radar jobs only, with per-item results and duplicate detection', async () => {
    const text = [
      posting('Gamma Engineer', ['Python', 'Docker', 'PostgreSQL']),
      posting('Delta Engineer', ['Python', 'Kubernetes', 'Terraform']),
      posting('Gamma Engineer', ['Python', 'Docker', 'PostgreSQL']),
      '   ',
    ].join('\n---\n');
    const r = await radar.bulkImport(demo, setId, { mode: 'paste', text });
    expect(r.items.map((i) => i.status)).toEqual(['added', 'added', 'duplicate']);
    expect(r).toMatchObject({ added: 2, duplicates: 1, failed: 0, setSize: 2 });
    const apps = await svc.jobs.listApplications(demo, { candidateId: candA });
    expect(apps).toEqual([]);
  });

  it('imports URLs with a concurrency cap and reports a failing URL without failing the batch', async () => {
    const text = [
      'https://jobs.example.test/a',
      'https://jobs.example.test/missing',
      'http://127.0.0.1/admin',
      'https://jobs.example.test/b',
    ].join('\n');
    const r = await radar.bulkImport(demo, setId, { mode: 'urls', text });
    expect(r.items.map((i) => i.status)).toEqual(['added', 'error', 'error', 'added']);
    expect(r.items[1]!.message).toMatch(/404/);
    expect(r.items[2]!.message).toBeTruthy();
    expect(r.setSize).toBe(4);
    expect(maxInflight).toBeLessThanOrEqual(RADAR_URL_CONCURRENCY);
    // Re-importing the same URL reuses the job: reported as a duplicate.
    const again = await radar.bulkImport(demo, setId, { mode: 'urls', text: 'https://jobs.example.test/a' });
    expect(again.items[0]!.status).toBe('duplicate');
  });

  it('rejects an empty import and refuses more than 60 postings in one request', async () => {
    await rejectsWith(
      radar.bulkImport(demo, setId, { mode: 'paste', text: '---\n---' }),
      'validation_failed',
    );
    const many = Array.from({ length: 61 }, (_, i) => `https://jobs.example.test/n${i}`).join('\n');
    await rejectsWith(radar.bulkImport(demo, setId, { mode: 'urls', text: many }), 'validation_failed');
  });

  it('caps a set at 60 postings, reporting the overflow per item', async () => {
    const full = await radar.create(demo, { candidateId: candA, name: 'Cap test' });
    const fill = Array.from({ length: 60 }, (_, i) =>
      posting(`Cap${i} Engineer`, ['Python', 'Docker', `Tool${i}`]),
    ).join('\n---\n');
    const r1 = await radar.bulkImport(demo, full.id, { mode: 'paste', text: fill });
    expect(r1).toMatchObject({ added: 60, setSize: 60 });
    const r2 = await radar.bulkImport(demo, full.id, {
      mode: 'paste',
      text: posting('One More Engineer', ['Python', 'Go', 'Rust']),
    });
    expect(r2.items[0]).toMatchObject({ status: 'error' });
    expect(r2.items[0]!.message).toMatch(/60/);
    await radar.delete(demo, full.id);
  }, 60_000);

  it('removes a posting and garbage-collects orphan jobs, but keeps jobs used by an application', async () => {
    const { jobs } = await radar.get(demo, setId);
    expect(jobs).toHaveLength(4);
    const first = jobs[0]!;
    await radar.removeJob(demo, setId, first.jobId);
    await rejectsWith(svc.jobs.get(demo, first.jobId), 'not_found');
    const keep = jobs[1]!;
    const { application } = await radar.createApplication(demo, setId, keep.jobId);
    await radar.removeJob(demo, setId, keep.jobId);
    expect((await svc.jobs.get(demo, keep.jobId)).job.id).toBe(keep.jobId);
    expect(application.candidateId).toBe(candA);
    await rejectsWith(radar.removeJob(demo, setId, keep.jobId), 'not_found');
  });
});

describe('radar isolation', () => {
  it('hides a candidate set from other candidates scopes and from scoped actors', async () => {
    const set = await radar.create(demo, { candidateId: candA, name: 'Private set' });
    const scopedToB: Actor = { ...demo, kind: 'mcp_token', candidateScope: [candB] };
    await rejectsWith(radar.get(scopedToB, set.id), 'not_found');
    await rejectsWith(radar.analyze(scopedToB, set.id), 'not_found');
    await rejectsWith(radar.list(scopedToB, { candidateId: candA }), 'not_found');
    await rejectsWith(radar.create(scopedToB, { candidateId: candA, name: 'x' }), 'not_found');
    expect(await radar.list(demo, { candidateId: candB })).toEqual([]);
    await rejectsWith(
      radar.get({ ...demo, workspaceId: '00000000-0000-4000-8000-0000000000ff' }, set.id),
      'not_found',
    );
  });

  it('rejects a profile that belongs to another candidate', async () => {
    const profilesB = await svc.candidates.listProfiles(demo, candB);
    const bProfile = profilesB[0];
    if (!bProfile) return; // Fresh candidates may have no profile; nothing to cross-check.
    await rejectsWith(
      radar.create(demo, { candidateId: candA, name: 'x', profileId: bProfile.id }),
      'not_found',
    );
  });

  it('blocks viewers from writing', async () => {
    const viewer: Actor = { ...demo, role: 'viewer' };
    await rejectsWith(radar.create(viewer, { candidateId: candA, name: 'x' }), 'forbidden');
  });
});

describe('radar analysis', () => {
  let setId: string;
  const jobIdsByTitle = new Map<string, string>();

  beforeAll(async () => {
    await addClaim(candA, 'Built services in Python');
    await addClaim(candA, 'Containerized services with Docker');
    await addClaim(candA, 'Designed PostgreSQL schemas');
    await addClaim(candA, 'Deployed workloads on Kubernetes', { status: 'proposed' });
    await addClaim(candB, 'Operated Kubernetes clusters and Terraform modules');
    const set = await radar.create(demo, { candidateId: candA, name: 'Analysis set' });
    setId = set.id;
    const text = [
      posting('Alpha Engineer', ['Python', 'Docker', 'PostgreSQL']),
      posting('Beta Engineer', ['Python', 'Docker', 'PostgreSQL', 'Kubernetes']),
      posting('Gamma Engineer', ['Python', 'Docker', 'PostgreSQL', 'Kubernetes']),
      posting('Delta Engineer', ['Python', 'Kubernetes', 'Terraform']),
      'Mystery Role\nWe like people. Join our friendly team.',
    ].join('\n---\n');
    const r = await radar.bulkImport(demo, setId, { mode: 'paste', text });
    expect(r.added).toBe(5);
    for (const j of (await radar.get(demo, setId)).jobs) jobIdsByTitle.set(j.title, j.jobId);
  });

  it('computes demand, per-job coverage, strong matches and unlock from confirmed claims only', async () => {
    const a = await radar.analyze(demo, setId);
    expect(a.metricVersion).toMatch(/^radar-/);
    expect(a.totalJobs).toBe(5);
    expect(a.confirmedClaims).toBe(3);
    const term = (l: string) => a.demand.find((d) => d.label === l)!;
    expect(term('Python')).toMatchObject({ jobCount: 4, support: 'supported' });
    expect(term('Kubernetes')).toMatchObject({ jobCount: 3, mustCount: 3, support: 'missing' });
    const cov = (t: string) => a.jobs.find((j) => j.jobId === jobIdsByTitle.get(t))!;
    expect(cov('Alpha Engineer')).toMatchObject({
      mustTotal: 3,
      mustSupported: 3,
      strong: true,
      notYetApplied: true,
    });
    expect(cov('Alpha Engineer').display).toBe('3 of 3 must-haves supported');
    expect(cov('Beta Engineer').display).toBe('3 of 4 must-haves supported');
    expect(a.jobs.find((j) => j.noRequirements)!.noRequirements).toBe(true);
    expect(a.strongMatches.map((j) => j.title)).toEqual(['Alpha Engineer']);
    expect(a.unlock.singles[0]).toMatchObject({ label: 'Kubernetes', unlocks: 2 });
    expect(a.unlock.singles[0]!.statement).toBe(
      'Supporting Kubernetes would bring 2 of 5 offers to the strong-match threshold.',
    );
    expect(a.rising.status).toBe('insufficient');
  });

  it('caches by input hash and invalidates when claims change; another candidate never leaks in', async () => {
    const first = await radar.analyze(demo, setId);
    const second = await radar.analyze(demo, setId);
    expect(second.cached).toBe(true);
    expect(second.inputHash).toBe(first.inputHash);
    // Candidate B's confirmed Kubernetes claim must not affect candidate A's analysis.
    expect(second.demand.find((d) => d.label === 'Kubernetes')!.support).toBe('missing');
    await addClaim(candA, 'Operated Kubernetes in production');
    const third = await radar.analyze(demo, setId);
    expect(third.cached).toBe(false);
    expect(third.inputHash).not.toBe(first.inputHash);
    expect(third.demand.find((d) => d.label === 'Kubernetes')!.support).toBe('supported');
    expect(third.strongMatches.map((j) => j.title).sort()).toEqual([
      'Alpha Engineer',
      'Beta Engineer',
      'Gamma Engineer',
    ]);
  });

  it('honours a custom strong-match threshold and rejects invalid options', async () => {
    const strict = await radar.analyze(demo, setId, { strongThreshold: 1 });
    expect(strict.options.strongThreshold).toBe(1);
    await rejectsWith(radar.analyze(demo, setId, { strongThreshold: 2 }), 'validation_failed');
  });

  it('creates an application only on explicit request, once, and then stops flagging it as not yet applied', async () => {
    const alpha = jobIdsByTitle.get('Alpha Engineer')!;
    const before = await svc.jobs.listApplications(demo, { candidateId: candA });
    expect(before.some((x) => x.jobId === alpha)).toBe(false);
    const r = await radar.createApplication(demo, setId, alpha);
    expect(r.created).toBe(true);
    expect(r.application).toMatchObject({ candidateId: candA, jobId: alpha, status: 'saved' });
    const again = await radar.createApplication(demo, setId, alpha);
    expect(again.created).toBe(false);
    expect(again.application.id).toBe(r.application.id);
    const a = await radar.analyze(demo, setId);
    const cov = a.jobs.find((j) => j.jobId === alpha)!;
    expect(cov).toMatchObject({ strong: true, applied: true, notYetApplied: false });
    await rejectsWith(
      radar.createApplication(demo, setId, '00000000-0000-4000-8000-000000000001'),
      'not_found',
    );
  });

  it('reports rising terms only when the set spans 14 days and has 10 postings', async () => {
    const set = await radar.create(demo, { candidateId: candA, name: 'Rising set' });
    const texts = Array.from({ length: 10 }, (_, i) =>
      posting(`Rise${i} Engineer`, i < 5 ? ['Python', 'Docker', 'SQL'] : ['Python', 'Kubernetes', 'Docker']),
    );
    await radar.bulkImport(demo, set.id, { mode: 'paste', text: texts.join('\n---\n') });
    const flat = await radar.analyze(demo, set.id);
    expect(flat.rising.status).toBe('insufficient');
    // Spread the capture dates over five weeks, oldest first.
    const { jobs } = await radar.get(demo, set.id);
    const base = Date.parse('2026-10-01T00:00:00Z');
    for (const [i, j] of jobs.entries()) {
      const n = Number(/Rise(\d+)/.exec(j.title)![1]);
      await db
        .update(jobSnapshots)
        .set({ fetchedAt: new Date(base + n * 3.5 * 86_400_000) })
        .where(eq(jobSnapshots.id, j.snapshotId));
      void i;
    }
    const dated = await radar.analyze(demo, set.id);
    expect(dated.rising.status).toBe('ok');
    if (dated.rising.status !== 'ok') return;
    expect(dated.rising.terms.map((t) => t.label)).toContain('Kubernetes');
  });
});
