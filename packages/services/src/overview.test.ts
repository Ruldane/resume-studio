import { applications, evidenceClaims, jobs } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError, emptyProfileDocument } from '@resume-studio/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { profileHints, ratesFor } from './overview';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// Synthetic data only: fictional companies and test candidates.
let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let candA: string;
let candB: string;

async function addApp(
  candidateId: string,
  company: string,
  title: string,
  status: string,
  over: { appliedAt?: Date; updatedAt?: Date } = {},
) {
  const [job] = await svc.db
    .insert(jobs)
    .values({ workspaceId: owner.workspaceId, title, company })
    .returning({ id: jobs.id });
  const [row] = await svc.db
    .insert(applications)
    .values({
      workspaceId: owner.workspaceId,
      candidateId,
      jobId: job!.id,
      status,
      appliedAt: over.appliedAt,
      updatedAt: over.updatedAt,
    })
    .returning({ id: applications.id });
  return row!.id;
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  candA = (await svc.candidates.create(owner, { displayName: 'Overview Tester' })).id;
  candB = (await svc.candidates.create(owner, { displayName: 'Other Tester' })).id;

  const t = (d: number) => new Date(Date.UTC(2026, 0, d));
  await addApp(candA, 'Fictional Alpha Ltd', 'Engineer', 'saved', { updatedAt: t(1) });
  await addApp(candA, 'Fictional Beta Ltd', 'Analyst', 'ready', { updatedAt: t(2) });
  await addApp(candA, 'Fictional Alpha Ltd', 'Engineer II', 'applied', { appliedAt: t(3), updatedAt: t(3) });
  await addApp(candA, 'fictional alpha ltd', 'Lead', 'interviewing', { appliedAt: t(4), updatedAt: t(5) });
  await addApp(candA, 'Fictional Gamma Ltd', 'Designer', 'offer', { appliedAt: t(4), updatedAt: t(6) });
  await addApp(candA, 'Fictional Delta Ltd', 'Writer', 'rejected', { appliedAt: t(2), updatedAt: t(7) });
  await addApp(candA, 'Fictional Eps Ltd', 'Tester', 'withdrawn', { appliedAt: t(2), updatedAt: t(8) });
  await addApp(candA, 'Fictional Zeta Ltd', 'Tester', 'archived', { updatedAt: t(9) });
  // Another candidate's applications must never appear.
  await addApp(candB, 'Fictional Secret Ltd', 'Hidden', 'offer', { appliedAt: t(1) });
  await addApp(candB, 'Fictional Secret Ltd', 'Hidden 2', 'applied', { appliedAt: t(1) });
  await svc.db.insert(evidenceClaims).values({
    workspaceId: owner.workspaceId,
    candidateId: candA,
    entityKey: 'exp:synthetic',
    predicate: 'used_skill',
    value: { text: 'Python' },
    valueText: 'Python',
    assertionStatus: 'proposed',
    verification: 'candidate_attested',
  });
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('overview.get', () => {
  it('groups applications by status and counts only sent ones as applied', async () => {
    const o = await svc.overview.get(owner, candA);
    const count = (k: string) => o.pipeline.groups.find((g) => g.key === k)?.count;
    expect(o.pipeline.total).toBe(8);
    expect(count('not_applied')).toBe(2);
    expect(count('applied')).toBe(1);
    expect(count('interviewing')).toBe(1);
    expect(count('offer')).toBe(1);
    expect(count('rejected')).toBe(1);
    expect(count('closed')).toBe(2);
    // applied + interviewing + offer + rejected + the withdrawn one that has a sent date; archived without a date is not.
    expect(o.pipeline.appliedTotal).toBe(5);
    // Alpha (twice, case-insensitive), Gamma, Delta, Eps.
    expect(o.pipeline.companiesApplied).toBe(4);
  });

  it('shows recruiter contacts as their own stage and counts them as applied when sent', async () => {
    const cand = (await svc.candidates.create(owner, { displayName: 'Contact Tester' })).id;
    await addApp(cand, 'Fictional Omega Ltd', 'Engineer', 'contacted', {
      appliedAt: new Date(Date.UTC(2026, 0, 3)),
    });
    const o = await svc.overview.get(owner, cand);
    expect(o.pipeline.groups.find((g) => g.key === 'contacted')?.count).toBe(1);
    expect(o.pipeline.appliedTotal).toBe(1);
  });

  it('states rates as plain counts and shows none when nothing was sent', async () => {
    const o = await svc.overview.get(owner, candA);
    expect(o.pipeline.rates).toEqual([
      'Interview rate: 2 of 5 applied are interviewing or have an offer',
      'Offers: 1 of 5 applied',
    ]);
    expect(ratesFor({ appliedTotal: 0, interviewing: 0, offer: 0 })).toEqual([]);
    expect(ratesFor({ appliedTotal: 1, interviewing: 1, offer: 0 })[0]).toBe(
      'Interview rate: 1 of 1 applied is interviewing or has an offer',
    );
  });

  it('lists open applications and builds one row per company, newest first', async () => {
    const o = await svc.overview.get(owner, candA);
    expect(o.notApplied.applications.map((a) => a.jobTitle).sort()).toEqual(['Analyst', 'Engineer']);
    expect(o.notApplied.radar).toBeNull();
    const alpha = o.companies.find((c) => c.company.toLowerCase() === 'fictional alpha ltd');
    expect(alpha?.applicationCount).toBe(3);
    expect(alpha?.latestStatus).toBe('interviewing');
    expect(alpha?.applications).toHaveLength(3);
    expect(o.companies[0]?.company).toBe('Fictional Zeta Ltd');
    expect(o.companies).toHaveLength(6);
  });

  it('reports attention items and recent activity from existing data', async () => {
    const o = await svc.overview.get(owner, candA);
    expect(o.attention.find((a) => a.key === 'facts')?.count).toBe(1);
    expect(o.activity.length).toBeGreaterThan(0);
    expect(o.activity.length).toBeLessThanOrEqual(10);
    const times = o.activity.map((a) => a.at.getTime());
    expect(times).toEqual([...times].sort((x, y) => y - x));
  });

  it('never includes another candidate, lets a viewer read and respects the candidate scope', async () => {
    const o = await svc.overview.get(owner, candA);
    expect(JSON.stringify(o)).not.toContain('Secret');
    const b = await svc.overview.get(owner, candB);
    expect(b.pipeline.total).toBe(2);
    expect(b.companies.map((c) => c.company)).toEqual(['Fictional Secret Ltd']);
    const viewer: Actor = { ...owner, role: 'viewer' };
    expect((await svc.overview.get(viewer, candA)).pipeline.total).toBe(8);
    const scoped: Actor = { ...owner, candidateScope: [candB] };
    await expect(svc.overview.get(scoped, candA)).rejects.toBeInstanceOf(DomainError);
  });

  it('builds the profile card from the self profile', async () => {
    const empty = await svc.overview.get(owner, candB);
    expect(empty.profile.hasProfile).toBe(false);
    expect(empty.profile.hints).toContain('Add an About');
    await svc.profile.apply(owner, candA, {
      revision: 0,
      ops: [
        {
          op: 'header',
          header: { headline: 'Platform engineer', location: 'Testville', about: 'Builds things.' },
        },
        {
          op: 'upsert',
          section: 'experience',
          entry: { company: 'Fictional Systems Ltd', title: 'Engineer', start: '2022-01', current: true },
        },
        { op: 'upsert', section: 'skills', entry: { name: 'Python' } },
        {
          op: 'upsert',
          section: 'links',
          entry: { kind: 'github', label: '', url: 'https://example.test/gh' },
        },
      ],
    });
    const o = await svc.overview.get(owner, candA);
    expect(o.profile.hasProfile).toBe(true);
    expect(o.profile.location).toBe('Testville');
    expect(o.profile.currentRoles).toEqual([
      { title: 'Engineer', company: 'Fictional Systems Ltd', since: 'Jan 2022' },
    ]);
    expect(o.profile.topSkills).toEqual(['Python']);
    expect(o.profile.hints).not.toContain('Add an About');
    expect(o.profile.hints).not.toContain('Add a GitHub link');
    expect(o.profile.hints).toContain('Add a LinkedIn link');
  });
});

describe('profileHints', () => {
  it('is deterministic for an empty profile', () => {
    expect(profileHints(emptyProfileDocument(), null)).toEqual([
      'Add a headline',
      'Add an About',
      'Add a location',
      'Add your experience',
      'Add at least 5 skills',
      'Add a GitHub link',
      'Add a LinkedIn link',
      'Add your education',
    ]);
  });
});
