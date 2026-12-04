import { applications, jobs } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { computeResults, type ResultsApp, type ResultsEvent } from './results';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// Synthetic data only: fictional companies and test candidates.
const day = (d: number) => new Date(Date.UTC(2026, 0, d));
const NOW = day(40);

const app = (
  id: string,
  status: string,
  appliedAt: Date | null,
  over: Partial<ResultsApp> = {},
): ResultsApp => ({
  id,
  jobTitle: `Role ${id}`,
  company: `Fictional ${id} Ltd`,
  status,
  appliedAt,
  profileTitle: null,
  ...over,
});
const ev = (applicationId: string, status: string, at: Date): ResultsEvent => ({ applicationId, status, at });

describe('computeResults', () => {
  it('counts an answer from the status history, even after it moved on', () => {
    const r = computeResults(
      [
        app('a', 'rejected', day(1)), // interview, then rejected: still an interview
        app('b', 'applied', day(2)),
        app('c', 'offer', day(3)),
        app('d', 'ready', null), // not sent: ignored
      ],
      [ev('a', 'interviewing', day(6)), ev('a', 'rejected', day(20)), ev('c', 'offer', day(13))],
      NOW,
    );
    expect(r.sent).toBe(3);
    expect(r.responded).toBe(2);
    expect(r.interviews).toBe(2);
    expect(r.offers).toBe(1);
    expect(r.rejections).toBe(1);
    expect(r.responseRate).toBeCloseTo(2 / 3);
    expect(r.interviewRate).toBeCloseTo(2 / 3);
    // First answers: a after 5 days, c after 10 days.
    expect(r.medianDaysToResponse).toBe(7.5);
  });

  it('treats a rejection without an interview as an answer, and silence as none', () => {
    const r = computeResults(
      [app('a', 'rejected', day(1)), app('b', 'applied', day(1)), app('c', 'withdrawn', day(1))],
      [ev('a', 'rejected', day(4))],
      NOW,
    );
    expect(r.responded).toBe(1);
    expect(r.interviews).toBe(0);
    expect(r.responseRate).toBeCloseTo(1 / 3);
  });

  it('lists follow-ups by how long the application has waited', () => {
    const r = computeResults(
      [
        app('fresh', 'applied', day(36)), // 4 days: not yet
        app('week', 'applied', day(30)), // 10 days
        app('fortnight', 'applied', day(20)), // 20 days
        app('month', 'applied', day(5)), // 35 days
        app('answered', 'interviewing', day(5)),
      ],
      [ev('answered', 'interviewing', day(9))],
      NOW,
    );
    expect(r.followUps.map((f) => [f.id, f.daysWaiting, f.stage])).toEqual([
      ['month', 35, 'likely_closed'],
      ['fortnight', 20, 'second_follow_up'],
      ['week', 10, 'follow_up'],
    ]);
  });

  it('breaks results down by month sent and by career lens', () => {
    const r = computeResults(
      [
        app('a', 'interviewing', day(3), { profileTitle: 'Data engineer' }),
        app('b', 'applied', day(4), { profileTitle: 'Data engineer' }),
        app('c', 'applied', new Date(Date.UTC(2026, 1, 2)), { profileTitle: null }),
      ],
      [ev('a', 'interviewing', day(8))],
      NOW,
    );
    expect(r.byMonth).toEqual([
      { key: '2026-01', sent: 2, responded: 1, interviews: 1 },
      { key: '2026-02', sent: 1, responded: 0, interviews: 0 },
    ]);
    expect(r.byLens).toEqual([
      { key: 'Data engineer', sent: 2, responded: 1, interviews: 1 },
      { key: 'No career lens', sent: 1, responded: 0, interviews: 0 },
    ]);
  });

  it('counts a recruiter contact as an answer, not an interview, and stops the follow-up reminders', () => {
    const r = computeResults(
      [
        app('called', 'contacted', day(1)), // a recruiter called after the application
        app('inbound', 'contacted', null), // contacted about an offer never applied to: not a sent application
      ],
      [
        ev('called', 'applied', day(1)),
        ev('called', 'contacted', day(5)),
        ev('inbound', 'contacted', day(3)),
      ],
      NOW,
    );
    expect(r.sent).toBe(1);
    expect(r.responded).toBe(1);
    expect(r.interviews).toBe(0);
    expect(r.medianDaysToResponse).toBe(4);
    expect(r.followUps).toEqual([]);
  });

  it('counts an application with a logged interview as an answer and an interview, whatever its status', () => {
    const r = computeResults(
      [app('a', 'applied', day(1)), app('b', 'applied', day(1))],
      [],
      NOW,
      new Set(['a']),
    );
    expect(r.responded).toBe(1);
    expect(r.interviews).toBe(1);
    expect(r.followUps.map((f) => f.id)).toEqual(['b']);
  });

  it('returns null rates when nothing was sent', () => {
    const r = computeResults([app('a', 'saved', null)], [], NOW);
    expect(r.sent).toBe(0);
    expect(r.responseRate).toBeNull();
    expect(r.medianDaysToResponse).toBeNull();
  });
});

describe('results.get', () => {
  let close: () => Promise<void>;
  let svc: Services;
  let owner: Actor;
  let candA: string;
  let candB: string;

  async function addApp(candidateId: string, status: string, appliedAt?: Date) {
    const [job] = await svc.db
      .insert(jobs)
      .values({ workspaceId: owner.workspaceId, title: 'Engineer', company: 'Fictional Results Ltd' })
      .returning({ id: jobs.id });
    const [row] = await svc.db
      .insert(applications)
      .values({ workspaceId: owner.workspaceId, candidateId, jobId: job!.id, status, appliedAt })
      .returning({ id: applications.id });
    return row!.id;
  }

  /** An application created from a posting, as in the app (marking it applied reads its snapshot). */
  async function postedApp(candidateId: string, status?: 'interviewing') {
    const text = `Data Engineer
Company: Fictional Posting Ltd
Location: Remote

Requirements
- Python
`;
    const app = await svc.jobs.createApplication(owner, { candidateId, text });
    if (status) await svc.jobs.setApplicationStatus(owner, app.id, { status, revision: app.revision });
    return app.id;
  }

  beforeAll(async () => {
    const h = await createTestDb();
    close = h.close;
    svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
    await seedDemo(h.db, { extras: false });
    owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
    candA = (await svc.candidates.create(owner, { displayName: 'Results Tester' })).id;
    candB = (await svc.candidates.create(owner, { displayName: 'Other Tester' })).id;
    const a1 = await addApp(candA, 'applied', day(1));
    await addApp(candA, 'applied', day(2));
    await svc.jobs.setApplicationStatus(owner, a1, { status: 'interviewing', revision: 1 });
    await addApp(candB, 'offer', day(1));
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  it('reads the status history of this candidate only', async () => {
    const r = await svc.results.get(owner, candA);
    expect(r.sent).toBe(2);
    expect(r.responded).toBe(1);
    expect(r.interviews).toBe(1);
    expect(r.offers).toBe(0);
  });

  it('counts the interviews logged on an application, but not cancelled ones', async () => {
    const before = await svc.results.get(owner, candA);
    const held = await addApp(candA, 'applied', day(3));
    await svc.interviews.create(owner, held, { kind: 'technical', status: 'done' }, { moveStatus: false });
    const off = await addApp(candA, 'applied', day(3));
    await svc.interviews.create(
      owner,
      off,
      { kind: 'technical', status: 'cancelled' },
      { moveStatus: false },
    );
    const after = await svc.results.get(owner, candA);
    expect(after.sent).toBe(before.sent + 2);
    expect(after.interviews).toBe(before.interviews + 1);
    expect(after.responded).toBe(before.responded + 1);
  });

  it('marks an application applied on the day the candidate sent it', async () => {
    const id = await postedApp(candA);
    const r = await svc.copilot.tracker.markApplied(owner, id, { confirm: true, appliedOn: '2026-01-05' });
    expect(r.status).toBe('applied');
    expect(r.appliedAt).toBe('2026-01-05T12:00:00.000Z');
    expect(r.submissions[0]?.submittedAt).toBe('2026-01-05T12:00:00.000Z');
    const later = await postedApp(candA);
    await expect(
      svc.copilot.tracker.markApplied(owner, later, { confirm: true, appliedOn: '2999-01-01' }),
    ).rejects.toSatisfy((e) => e instanceof DomainError && e.code === 'validation_failed');
  });

  it('records the sending date of an application already further along without moving it back', async () => {
    const id = await postedApp(candA, 'interviewing');
    const r = await svc.copilot.tracker.markApplied(owner, id, { confirm: true, appliedOn: '2026-01-10' });
    expect(r.status).toBe('interviewing');
    expect(r.appliedAt).toBe('2026-01-10T12:00:00.000Z');
    const results = await svc.results.get(owner, candA);
    expect(results.byMonth.find((m) => m.key === '2026-01')?.interviews).toBeGreaterThan(0);
  });

  it('refuses another candidate outside the actor scope', async () => {
    const scoped: Actor = { ...owner, candidateScope: [candB] };
    await expect(svc.results.get(scoped, candA)).rejects.toSatisfy(
      (e) => e instanceof DomainError && e.code === 'not_found',
    );
    expect((await svc.results.get(scoped, candB)).offers).toBe(1);
  });
});
