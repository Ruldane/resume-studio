import { applications, jobs } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError, INTERVIEW_DEFAULTS } from '@resume-studio/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { computeInterviewInsights, type InterviewView } from './interviews';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// Synthetic data only: fictional companies and test candidates.
const NOW = new Date('2026-12-04T10:00:00Z');
const at = (iso: string) => new Date(iso).toISOString();

const view = (id: string, over: Partial<InterviewView> = {}): InterviewView => ({
  ...INTERVIEW_DEFAULTS,
  id,
  applicationId: `app-${id}`,
  candidateId: 'cand',
  jobTitle: `Role ${id}`,
  company: `Fictional ${id} Ltd`,
  createdAt: at('2026-11-01T00:00:00Z'),
  updatedAt: at('2026-11-01T00:00:00Z'),
  ...over,
});

const isCode = (code: string) => (e: unknown) => e instanceof DomainError && e.code === code;

describe('computeInterviewInsights', () => {
  it('lists the next interviews soonest first and the past ones still waiting for notes', () => {
    const r = computeInterviewInsights(
      [
        view('late', { scheduledAt: at('2026-12-20T09:00:00Z') }),
        view('soon', { scheduledAt: at('2026-12-11T13:00:00Z') }),
        view('past', { scheduledAt: at('2026-11-28T09:00:00Z') }),
        view('done', { scheduledAt: at('2026-11-20T09:00:00Z'), status: 'done' }),
        view('off', { scheduledAt: at('2026-12-15T09:00:00Z'), status: 'cancelled' }),
      ],
      NOW,
    );
    expect(r.upcoming.map((i) => i.id)).toEqual(['soon', 'late']);
    expect(r.needsDebrief.map((i) => i.id)).toEqual(['past']);
    expect(r.total).toBe(5);
    expect(r.done).toBe(1);
  });

  it('breaks interviews down by type with outcomes and average ratings', () => {
    const r = computeInterviewInsights(
      [
        view('a', { kind: 'technical', status: 'done', outcome: 'passed', selfRating: 4, difficulty: 3 }),
        view('b', { kind: 'technical', status: 'done', outcome: 'not_passed', selfRating: 2, difficulty: 5 }),
        view('c', { kind: 'recruiter_screen', status: 'done', outcome: 'passed', selfRating: 5 }),
        view('d', { kind: 'technical', status: 'cancelled' }),
      ],
      NOW,
    );
    const tech = r.byKind.find((k) => k.kind === 'technical')!;
    expect(tech).toMatchObject({ count: 3, done: 2, passed: 1, notPassed: 1, averageSelfRating: 3 });
    expect(tech.averageDifficulty).toBe(4);
    expect(r.byKind[0]!.kind).toBe('technical');
    expect(r.outcomes).toMatchObject({ passed: 2, not_passed: 1, pending: 1 });
    expect(r.averageSelfRating).toBeCloseTo(11 / 3);
  });

  it('finds the strengths and things to improve that come back, whatever their case', () => {
    const r = computeInterviewInsights(
      [
        view('a', { strengths: ['Clear system design', 'Python depth'], improvements: ['Too long answers'] }),
        view('b', {
          strengths: ['clear system design '],
          improvements: ['too long answers', 'Pricing questions'],
        }),
        view('c', { strengths: ['Python depth'], tags: ['ai', 'fintech'] }),
      ],
      NOW,
    );
    expect(r.strengths.slice(0, 2)).toEqual([
      { text: 'Clear system design', count: 2 },
      { text: 'Python depth', count: 2 },
    ]);
    expect(r.improvements[0]).toEqual({ text: 'Too long answers', count: 2 });
    expect(r.tags.map((t) => t.text)).toEqual(['ai', 'fintech']);
  });

  it('collects the questions that went poorly to practise them, newest interview first', () => {
    const r = computeInterviewInsights(
      [
        view('old', {
          scheduledAt: at('2026-11-01T09:00:00Z'),
          questions: [{ question: 'Why fintech?', answer: '', went: 'poorly' }],
        }),
        view('new', {
          scheduledAt: at('2026-11-25T09:00:00Z'),
          questions: [
            { question: 'Design a rate limiter', answer: 'Token bucket', went: 'poorly' },
            { question: 'Tell me about you', answer: '', went: 'well' },
          ],
        }),
      ],
      NOW,
    );
    expect(r.toPractise.map((q) => q.question)).toEqual(['Design a rate limiter', 'Why fintech?']);
    expect(r.toPractise[0]).toMatchObject({ interviewId: 'new', company: 'Fictional new Ltd' });
  });

  it('returns empty lists and null averages with no interview', () => {
    const r = computeInterviewInsights([], NOW);
    expect(r).toMatchObject({ total: 0, averageSelfRating: null, upcoming: [], byKind: [] });
  });
});

describe('interviews service', () => {
  let close: () => Promise<void>;
  let svc: Services;
  let owner: Actor;
  let candA: string;
  let candB: string;

  async function addApp(candidateId: string, status: string) {
    const [job] = await svc.db
      .insert(jobs)
      .values({ workspaceId: owner.workspaceId, title: 'AI Engineer', company: 'Fictional Interviews Ltd' })
      .returning({ id: jobs.id });
    const [row] = await svc.db
      .insert(applications)
      .values({ workspaceId: owner.workspaceId, candidateId, jobId: job!.id, status })
      .returning({ id: applications.id });
    return row!.id;
  }

  beforeAll(async () => {
    const h = await createTestDb();
    close = h.close;
    svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
    await seedDemo(h.db, { extras: false });
    owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
    candA = (await svc.candidates.create(owner, { displayName: 'Interview Tester' })).id;
    candB = (await svc.candidates.create(owner, { displayName: 'Other Tester' })).id;
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  it('logs an interview and moves an application still waiting to interviewing', async () => {
    const appId = await addApp(candA, 'applied');
    const { interview, applicationStatus } = await svc.interviews.create(owner, appId, {
      kind: 'hiring_manager',
      format: 'video',
      scheduledAt: '2026-12-11T14:00:00+01:00',
      interviewers: [{ name: 'Fictional Manager', role: 'Engineering manager' }],
    });
    expect(applicationStatus).toBe('interviewing');
    expect(interview).toMatchObject({
      applicationId: appId,
      kind: 'hiring_manager',
      status: 'planned',
      outcome: 'pending',
      scheduledAt: '2026-12-11T13:00:00.000Z',
      company: 'Fictional Interviews Ltd',
    });
    expect(interview.interviewers).toEqual([{ name: 'Fictional Manager', role: 'Engineering manager' }]);
    expect((await svc.jobs.getApplication(owner, appId)).status).toBe('interviewing');
  });

  it('keeps a later status and can leave the status alone', async () => {
    const offered = await addApp(candA, 'offer');
    expect((await svc.interviews.create(owner, offered, { kind: 'final' })).applicationStatus).toBe('offer');
    const saved = await addApp(candA, 'applied');
    const r = await svc.interviews.create(owner, saved, { kind: 'technical' }, { moveStatus: false });
    expect(r.applicationStatus).toBe('applied');
  });

  it('updates only the fields named and lists the interviews of an application in date order', async () => {
    const appId = await addApp(candA, 'interviewing');
    const second = (
      await svc.interviews.create(owner, appId, {
        kind: 'technical',
        round: 2,
        scheduledAt: '2026-12-18T09:00:00Z',
        prepNotes: 'Revise queues.',
      })
    ).interview;
    const first = (
      await svc.interviews.create(owner, appId, {
        kind: 'recruiter_screen',
        scheduledAt: '2026-12-01T09:00:00Z',
      })
    ).interview;
    const updated = await svc.interviews.update(owner, second.id, {
      status: 'done',
      outcome: 'passed',
      selfRating: 4,
      strengths: ['Clear trade-offs'],
      questions: [{ question: 'Design a queue', went: 'well' }],
    });
    expect(updated).toMatchObject({
      kind: 'technical',
      round: 2,
      prepNotes: 'Revise queues.',
      status: 'done',
    });
    expect(updated.questions).toEqual([{ question: 'Design a queue', answer: '', went: 'well' }]);
    expect((await svc.interviews.list(owner, appId)).map((i) => i.id)).toEqual([first.id, second.id]);
    expect((await svc.interviews.get(owner, second.id)).strengths).toEqual(['Clear trade-offs']);
  });

  it('deletes an interview', async () => {
    const appId = await addApp(candA, 'interviewing');
    const { interview } = await svc.interviews.create(owner, appId, { kind: 'behavioral' });
    await svc.interviews.remove(owner, interview.id);
    await expect(svc.interviews.get(owner, interview.id)).rejects.toSatisfy(isCode('not_found'));
  });

  it('rejects a date without an offset and an out-of-range rating', async () => {
    const appId = await addApp(candA, 'interviewing');
    await expect(
      svc.interviews.create(owner, appId, { scheduledAt: '2026-12-11 14:00' } as never),
    ).rejects.toSatisfy(isCode('validation_failed'));
    const { interview } = await svc.interviews.create(owner, appId, {});
    await expect(svc.interviews.update(owner, interview.id, { selfRating: 9 })).rejects.toSatisfy(
      isCode('validation_failed'),
    );
  });

  it('lists every interview of a candidate with its application and computes the insights', async () => {
    const all = await svc.interviews.listForCandidate(owner, candA);
    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(all.every((i) => i.candidateId === candA && i.company === 'Fictional Interviews Ltd')).toBe(true);
    const insights = await svc.interviews.insights(owner, candA, NOW);
    expect(insights.total).toBe(all.length);
    expect(insights.strengths[0]?.text).toBe('Clear trade-offs');
  });

  it('keeps other candidates, viewers and read-only tokens out', async () => {
    const appB = await addApp(candB, 'applied');
    const { interview } = await svc.interviews.create(owner, appB, { kind: 'technical' });
    const scoped: Actor = { ...owner, candidateScope: [candA] };
    await expect(svc.interviews.get(scoped, interview.id)).rejects.toSatisfy(isCode('not_found'));
    await expect(svc.interviews.list(scoped, appB)).rejects.toSatisfy(isCode('not_found'));
    await expect(svc.interviews.update(scoped, interview.id, { notes: 'x' })).rejects.toSatisfy(
      isCode('not_found'),
    );
    expect((await svc.interviews.listForCandidate(owner, candB)).map((i) => i.id)).toEqual([interview.id]);

    const viewer: Actor = { ...owner, role: 'viewer' };
    await expect(svc.interviews.create(viewer, appB, {})).rejects.toSatisfy(isCode('forbidden'));
    const reader: Actor = { ...owner, kind: 'mcp_token', role: 'viewer', scopes: ['jobs:read'] };
    await expect(svc.interviews.remove(reader, interview.id)).rejects.toSatisfy(isCode('forbidden'));
    expect((await svc.interviews.list(reader, appB)).length).toBe(1);
    const writer: Actor = { ...reader, scopes: ['jobs:read', 'applications:write'] };
    expect((await svc.interviews.update(writer, interview.id, { notes: 'Went fine.' })).notes).toBe(
      'Went fine.',
    );
  });
});
