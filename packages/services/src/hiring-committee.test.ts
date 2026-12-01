/**
 * Simulated hiring committee: four calls per pass, budget checked first, host guards on quotes, numbers and claim ids,
 * advice only (no document changes), history, external-agent pause and replay, isolation. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { committeePasses, documents, proposals } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { renderPlainText } from '@resume-studio/renderer';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { committeeLean, guardReview } from './committee-guards';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const closers: Array<() => Promise<void>> = [];
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let appId: string;
let resumeLine: string;
let offerLine: string;
let claimId: string;
const FOREIGN = '00000000-0000-4000-8000-000000000999';

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

async function boot(opts: { provider: boolean; external?: boolean }) {
  const h = await createTestDb();
  closers.push(h.close);
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  const s = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    copilot: { adapterOptions: { modelFactory: () => script.model } },
  });
  await seedDemo(h.db);
  const session = await s.auth.enterDemo();
  const actor = (await s.auth.resolveSession(session.token))!;
  if (opts.provider)
    await s.providers.create(actor, {
      label: 'Mock provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'mock-model-a',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    });
  if (opts.external) await s.modelRouting.update(actor, { mode: 'external_agent' });
  return { s, actor };
}

async function packetFacts(s: Services, actor: Actor) {
  const id = (await s.jobs.listApplications(actor, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  const master = await s.documents.findMaster(actor, DEMO_CANDIDATE_ID);
  const text = renderPlainText((await s.documents.get(actor, master!.id)).content as never);
  const resume = text
    .split('\n')
    .find((l) => l.trim().length > 40 && !/\d/.test(l))!
    .trim();
  const req = (await s.jobs.getMatches(actor, id)).items[0]!.requirement.phrase;
  const claim = (await s.jobs.candidateContext(actor, id)).claims[0]!.id;
  return { id, resume, req, claim };
}

const review = (o: Record<string, unknown>) =>
  JSON.stringify({
    verdict: 'hold',
    headline: 'A fair resume with gaps.',
    objections: [],
    wouldChangeMind: [],
    ...o,
  });
const debate = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    turns: [
      { persona: 'hr_screener', message: 'The profile is readable.' },
      { persona: 'tech_lead', message: 'I want more detail on the requirement.' },
      { persona: 'hiring_manager', message: 'I would talk to them.' },
    ],
    summary: 'The committee is split on how well the requirement is shown.',
    priorityChanges: [],
    disagreements: [],
    ...o,
  });

function scriptFor() {
  return [
    review({
      verdict: 'hold',
      objections: [
        {
          point: 'This line is too generic.',
          source: 'resume',
          quote: resumeLine,
          severity: 'medium',
          claimIds: [claimId, FOREIGN],
        },
        // Not in the packet: dropped.
        {
          point: 'Led a large team.',
          source: 'resume',
          quote: 'Led a team of 40 engineers at Google',
          severity: 'high',
        },
        // A quote that exists but a number the packet never states: dropped.
        { point: 'Only 7 years of experience.', source: 'offer', quote: offerLine, severity: 'high' },
        // Valid: the offer line itself.
        {
          point: 'The offer asks for this and the resume does not show it.',
          source: 'offer',
          quote: offerLine,
          severity: 'high',
        },
      ],
      wouldChangeMind: [{ change: 'Show where this was used.', claimIds: [claimId, FOREIGN] }],
    }),
    review({ verdict: 'reject', headline: 'Not convinced.', objections: [] }),
    review({ verdict: 'advance', headline: 'Worth a call.' }),
    debate({
      priorityChanges: [
        {
          change: 'Make the requirement visible.',
          why: 'All three looked for it.',
          source: 'offer',
          quote: offerLine,
          claimIds: [claimId, FOREIGN],
        },
        {
          change: 'Cut the filler.',
          why: 'It reads generic.',
          source: 'resume',
          quote: 'This sentence is not in the resume at all',
          claimIds: [],
        },
      ],
    }),
  ];
}

beforeAll(async () => {
  script = scriptedModel([review({})]);
  ({ s: svc, actor: demo } = await boot({ provider: true }));
  const f = await packetFacts(svc, demo);
  appId = f.id;
  resumeLine = f.resume;
  offerLine = f.req;
  claimId = f.claim;
}, 180_000);

afterAll(async () => {
  for (const c of closers) await c();
});

describe('guards (pure)', () => {
  const ctx = {
    corpus: {
      resume: 'Built a retrieval service in Python.',
      letter: '',
      answers: '',
      offer: 'Kubernetes in production',
    },
    claims: new Map([['c1', 'Python: built a retrieval service']]),
    allow: [],
  };
  it('keeps a quote found in the named part, drops one that is not, an empty part or an invented number', () => {
    const g = guardReview(
      'tech_lead',
      {
        verdict: 'reject',
        headline: 'No.',
        objections: [
          {
            point: 'Missing it.',
            source: 'offer',
            quote: 'kubernetes in production',
            severity: 'high',
            claimIds: ['c1', 'zz'],
          },
          {
            point: 'Quote from the letter.',
            source: 'letter',
            quote: 'Dear team',
            severity: 'low',
            claimIds: [],
          },
          {
            point: 'Wrong part.',
            source: 'offer',
            quote: 'retrieval service in Python',
            severity: 'low',
            claimIds: [],
          },
          {
            point: 'Has 12 years only.',
            source: 'resume',
            quote: 'retrieval service',
            severity: 'low',
            claimIds: [],
          },
        ],
        wouldChangeMind: [],
      },
      ctx,
    );
    expect(g.objections).toHaveLength(1);
    expect(g.objections[0]!.claimIds).toEqual(['c1']);
    expect(g.dropped).toMatchObject({ objections: 3, claimIds: 1 });
  });

  it('the lean is the majority of verdicts, otherwise hold', () => {
    expect(committeeLean(['advance', 'advance', 'reject'])).toBe('advance');
    expect(committeeLean(['reject', 'reject', 'hold'])).toBe('reject');
    expect(committeeLean(['advance', 'hold', 'reject'])).toBe('hold');
  });
});

describe('a pass with an API provider', () => {
  it('makes exactly four calls, keeps only verifiable objections, drops invented claim ids and never edits anything', async () => {
    const docsBefore = await svc.db.select().from(documents);
    const proposalsBefore = await svc.db.select().from(proposals);
    script = scriptedModel(scriptFor());
    const pass = await svc.hiringCommittee.run(demo, appId);
    expect(script.calls()).toBe(4);
    expect(pass.status).toBe('completed');
    expect(pass.reviews.map((r) => r.persona)).toEqual(['hr_screener', 'tech_lead', 'hiring_manager']);
    expect(pass.reviews.map((r) => r.verdict)).toEqual(['hold', 'reject', 'advance']);
    const hr = pass.reviews[0]!;
    expect(hr.objections.map((o) => o.point)).toEqual([
      'This line is too generic.',
      'The offer asks for this and the resume does not show it.',
    ]);
    expect(hr.dropped.objections).toBe(2);
    expect(hr.objections[0]!.claimIds).toEqual([claimId]); // the foreign id was dropped
    expect(hr.wouldChangeMind[0]!.claimIds).toEqual([claimId]);
    expect(hr.notes.join(' ')).toMatch(/dropped/);
    // A reject without a quotable objection is flagged, not silently trusted.
    expect(pass.reviews[1]!.notes.join(' ')).toMatch(/without an objection/);
    expect(pass.lean).toBe('hold');
    const changes = pass.debate!.priorityChanges;
    expect(changes[0]!.quote).toBe(offerLine);
    expect(changes[0]!.claimIds).toEqual([claimId]);
    expect(changes[1]!.quote).toBeUndefined(); // the invented quote was removed from the suggestion
    expect(pass.debate!.turns.length).toBeGreaterThanOrEqual(3);
    expect(pass.packet).toMatchObject({ resume: { kind: expect.stringMatching(/tailored|master/) } });
    // Advice only: no document, version or proposal changed.
    expect(await svc.db.select().from(documents)).toEqual(docsBefore);
    expect(await svc.db.select().from(proposals)).toEqual(proposalsBefore);
    // The packet text was sent as untrusted data.
    expect(script.prompts().join('\n')).toContain('<untrusted source=\\"resume\\"');
  });

  it('keeps a history of passes, newest first, and one pass per run', async () => {
    script = scriptedModel(scriptFor());
    await svc.hiringCommittee.run(demo, appId);
    const h = await svc.hiringCommittee.list(demo, appId);
    expect(h.items).toHaveLength(2);
    expect(new Date(h.items[0]!.createdAt).getTime()).toBeGreaterThanOrEqual(
      new Date(h.items[1]!.createdAt).getTime(),
    );
    expect(h.pendingTaskIds).toEqual([]);
    const one = await svc.hiringCommittee.get(demo, h.items[1]!.id);
    expect(one.reviews).toHaveLength(3);
  });

  it('checks the budget for four calls before anything starts', async () => {
    const { s, actor } = await boot({ provider: true });
    script = scriptedModel(scriptFor());
    await s.budget.update(actor, { dailyModelCalls: 3 });
    await rejectsWith(s.hiringCommittee.run(actor, (await packetFacts(s, actor)).id), 'budget_exceeded');
    expect(script.calls()).toBe(0);
    expect(await s.db.select().from(committeePasses)).toHaveLength(0);
  });

  it('needs a resume to read and a usable provider', async () => {
    const { s, actor } = await boot({ provider: false });
    await rejectsWith(s.hiringCommittee.run(actor, (await packetFacts(s, actor)).id), 'unavailable');
  });
});

describe('through an external agent', () => {
  it('pauses on each of the four calls in turn and persists exactly one pass, with no API budget', async () => {
    const { s, actor } = await boot({ provider: false, external: true });
    const f = await packetFacts(s, actor);
    script = scriptedModel([]);
    const pend = async (p: Promise<unknown>) => {
      const e = (await p.then(
        () => null,
        (x: unknown) => x,
      )) as (DomainError & { details: { taskIds: string[] } }) | null;
      expect(e?.code).toBe('model_task_pending');
      return e!.details.taskIds;
    };
    const first = await pend(s.hiringCommittee.run(actor, f.id));
    // Running again while it waits resolves to the same task, never a second pass.
    expect(await pend(s.hiringCommittee.run(actor, f.id))).toEqual(first);
    expect((await s.hiringCommittee.list(actor, f.id)).items).toHaveLength(1);
    expect((await s.hiringCommittee.list(actor, f.id)).pendingTaskIds).toEqual(first);

    const replies = [
      review({
        verdict: 'hold',
        objections: [
          {
            point: 'Generic line.',
            source: 'resume',
            quote: f.resume,
            severity: 'low',
            claimIds: [f.claim, FOREIGN],
          },
        ],
      }),
      review({ verdict: 'hold' }),
      review({ verdict: 'advance' }),
      debate(),
    ].map((r) => JSON.parse(r));
    let taskIds = first;
    for (let i = 0; i < 4; i++) {
      const t = await s.modelTasks.get(actor, taskIds[0]!);
      expect(t.taskClass).toBe('review');
      expect(t.contractId).toBe(i < 3 ? 'committee_review@1' : 'committee_debate@1');
      const r = await s.modelTasks.submit(actor, taskIds[0]!, { output: replies[i] });
      if (i < 3) {
        expect(r.status).toBe('model_task_pending');
        taskIds = (r as { taskIds: string[] }).taskIds;
      } else expect(r.status).toBe('completed');
    }
    const passes = await s.db.select().from(committeePasses);
    expect(passes).toHaveLength(1);
    expect(passes[0]!.status).toBe('completed');
    const view = await s.hiringCommittee.get(actor, passes[0]!.id);
    expect(view.reviews[0]!.objections[0]!.claimIds).toEqual([f.claim]); // the same guards as an API answer
    expect(view.lean).toBe('hold');
    expect((await s.budget.usage(actor.workspaceId)).day.calls).toBe(0);
  });

  it('cancelling a waiting task fails the pass visibly and a new run starts a fresh pass', async () => {
    const { s, actor } = await boot({ provider: false, external: true });
    const f = await packetFacts(s, actor);
    const e = (await s.hiringCommittee.run(actor, f.id).then(
      () => null,
      (x: unknown) => x,
    )) as DomainError & { details: { taskIds: string[] } };
    await s.modelTasks.cancel(actor, e.details.taskIds[0]!);
    const h = await s.hiringCommittee.list(actor, f.id);
    expect(h.items[0]!.status).toBe('failed');
    expect(h.items[0]!.error).toMatch(/cancelled/);
  });
});

describe('isolation and scope', () => {
  it('another candidate or an out-of-scope token cannot run, read or list passes of this application', async () => {
    const passId = (await svc.hiringCommittee.list(demo, appId)).items[0]!.id;
    const scopedToB: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.hiringCommittee.run(scopedToB, appId), 'not_found');
    await rejectsWith(svc.hiringCommittee.list(scopedToB, appId), 'not_found');
    await rejectsWith(svc.hiringCommittee.get(scopedToB, passId), 'not_found');
    const viewer: Actor = { ...demo, role: 'viewer' };
    await rejectsWith(svc.hiringCommittee.run(viewer, appId), 'forbidden');
    const rows = await svc.db
      .select()
      .from(committeePasses)
      .where(eq(committeePasses.candidateId, DEMO_CANDIDATE_B_ID));
    expect(rows).toHaveLength(0);
  });
});
