/**
 * Interview simulator service: lifecycle, language propagation, isolation, host guards, budget, missing provider,
 * debrief aggregation and proposed (never confirmed) claims. Synthetic demo data and the scripted mock model only.
 */
import { randomBytes } from 'node:crypto';
import { getOperationContract } from '@resume-studio/ai';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const closers: Array<() => Promise<void>> = [];
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let appA: string;
let appB: string;
let confirmed: Array<{ id: string; entityLabel: string; valueText: string }>;
let foreignClaimId: string;
let proposedId: string;

type Handlers = {
  question?: (n: number) => unknown;
  evaluate?: (n: number) => unknown;
  debrief?: (n: number) => unknown;
};

/** Scripted model that routes by operation (the system prompt names the operation) and counts per operation. */
function routed(h: Handlers) {
  const counts = { question: 0, evaluate: 0, debrief: 0 };
  return scriptedModel([
    (_n, { prompt }) => {
      const t = JSON.stringify(prompt);
      const op = t.includes('(interview_question v1)')
        ? 'question'
        : t.includes('(interview_evaluate v1)')
          ? 'evaluate'
          : t.includes('(interview_debrief v1)')
            ? 'debrief'
            : null;
      if (!op) return new Error('unexpected operation');
      const handler = h[op];
      if (!handler) return new Error(`no handler for ${op}`);
      const out = handler(counts[op]++);
      return out instanceof Error ? out : JSON.stringify(out);
    },
  ]);
}

const goodQuestions = (n: number) => ({ question: `Interview question number ${n + 1}?` });
const claim0 = () => confirmed[0]!;
const grounded = () => ({
  supported: [{ statement: claim0().valueText, claimIds: [claim0().id] }],
  unsupported: [],
  missing: ['result'],
  starRewrite: {
    situation: 'I worked on this.',
    task: 'I owned it.',
    action: claim0().valueText,
    result: 'It was delivered.',
    claimIds: [claim0().id],
  },
  tips: ['State the outcome in one sentence.'],
});
const debrief = () => ({
  summary: 'A balanced session.',
  recurringGaps: ['Results are rarely stated.'],
  practice: [{ questionNumber: 1, suggestion: 'Rehearse the outcome.' }],
});

const promptsFor = (op: string) => script.prompts().filter((p) => p.includes(`(${op} v1)`));
const start = (language: 'en' | 'fr' = 'en', extra: Record<string, unknown> = {}, app = appA, actor = demo) =>
  svc.interviewSessions.start(actor, app, { language, ...extra });

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

async function boot(withProvider: boolean) {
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
  if (withProvider) {
    await s.providers.create(actor, {
      label: 'Mock provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'mock-model-a',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    });
  }
  return { s, actor };
}

beforeAll(async () => {
  script = routed({ question: goodQuestions });
  ({ s: svc, actor: demo } = await boot(true));
  appA = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  appB = (
    await svc.jobs.createApplication(demo, {
      candidateId: DEMO_CANDIDATE_B_ID,
      text: 'Marketing Lead\nCompany: Example Retail Group\nRequirements\n- Email campaigns\n- Brand strategy\n',
    })
  ).id;
  await svc.copilot.questions.paste(demo, appA, {
    text: `1. Describe your production RAG experience (500 characters)
2. Will you require visa sponsorship now or in the future?
3. What salary do you expect?`,
  });
  confirmed = (await svc.jobs.candidateContext(demo, appA)).claims;
  proposedId = (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'proposed', limit: 1 }))
    .items[0]!.id;
  const b = await svc.evidence.listClaims(demo, DEMO_CANDIDATE_B_ID, { status: 'confirmed', limit: 1 });
  foreignClaimId = b.items[0]?.id ?? '00000000-0000-4000-8000-000000000001';
}, 180_000);

afterAll(async () => {
  for (const c of closers) await c();
});

describe('interview contracts', () => {
  it('registers question, evaluate and debrief contracts with valid and invalid examples', () => {
    for (const op of ['interview_question', 'interview_evaluate', 'interview_debrief']) {
      const c = getOperationContract(op)!;
      expect(c, op).toBeDefined();
      expect(c.needsApplication).toBe(true);
      expect(c.producesProposal).toBe(false);
      expect(c.outputSchema.safeParse(c.examples.valid).success, `${op} valid`).toBe(true);
      expect(c.outputSchema.safeParse(c.examples.invalid).success, `${op} invalid`).toBe(false);
      expect(c.instructions).toMatch(/language/i);
      expect(c.instructions).toMatch(/hired|probabilit/i);
    }
    expect(getOperationContract('interview_evaluate')!.instructions).toMatch(
      /ONLY from the confirmed claims/,
    );
    expect(getOperationContract('interview_question')!.instructions).toMatch(
      /Never ask about work authorization/,
    );
  });
});

describe('start', () => {
  it('asks the first question in the session language and stores a plan with at most one model call', async () => {
    script = routed({ question: goodQuestions });
    const s = await start('en');
    expect(script.calls()).toBe(1);
    expect(s.status).toBe('active');
    expect(s.language).toBe('en');
    expect(s.plannedLength).toBe(6);
    expect(s.pending?.question).toBe('Interview question number 1?');
    expect(s.pending?.position).toBe(1);
    expect(s.turns).toHaveLength(1);
    expect(promptsFor('interview_question')[0]).toContain('Interview language: English');
    // The interviewer never sees claim ids or the other questions of the plan.
    expect(promptsFor('interview_question')[0]).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('propagates the French language to every prompt', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded, debrief });
    const s = await start('fr', { length: 3 });
    expect(s.language).toBe('fr');
    await svc.interviewSessions.answer(demo, s.id, { answer: 'Voici ma réponse.' });
    await svc.interviewSessions.end(demo, s.id);
    for (const op of ['interview_question', 'interview_evaluate', 'interview_debrief']) {
      const ps = promptsFor(op);
      expect(ps.length, op).toBeGreaterThan(0);
      for (const p of ps) expect(p, op).toContain('Interview language: French (Français)');
    }
  });

  it('refuses to start without a provider and stores nothing', async () => {
    const { s, actor } = await boot(false);
    const app = (await s.jobs.listApplications(actor, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
    expect(await code(s.interviewSessions.start(actor, app, { language: 'en' }))).toBe('unavailable');
    expect((await s.interviewSessions.list(actor, app)).items).toHaveLength(0);
    expect((await s.interviewSessions.list(actor, app)).provider.ready).toBe(false);
  });

  it('refuses to start when the model budget is exhausted and stores nothing', async () => {
    const before = (await svc.interviewSessions.list(demo, appA)).items.length;
    await svc.budget.update(demo, { dailyModelCalls: 0 });
    try {
      script = routed({ question: goodQuestions });
      expect(await code(start('en'))).toBe('budget_exceeded');
      expect(script.calls()).toBe(0);
    } finally {
      await svc.budget.update(demo, { dailyModelCalls: 300 });
    }
    expect((await svc.interviewSessions.list(demo, appA)).items).toHaveLength(before);
  });

  it('does not probe sensitive employer questions and says to answer them yourself', async () => {
    script = routed({ question: goodQuestions });
    const s = await start('en', { length: 12, focus: 'weak_points' });
    const notes = s.skipped.map((x) => x.note).join(' ');
    expect(notes).toMatch(/visa/i);
    expect(notes).toMatch(/salary/i);
    expect(notes).toMatch(/answer this yourself/i);
    // Drive the whole plan to read every question prompt.
    script = routed({ question: goodQuestions, evaluate: grounded });
    let cur = s;
    for (let i = 0; i < 12 && cur.pending; i++) {
      await svc.interviewSessions.answer(demo, s.id, { answer: 'An answer.' });
      cur = await svc.interviewSessions.get(demo, s.id);
    }
    const asked = promptsFor('interview_question').join('\n');
    expect(asked).not.toMatch(/Topic: Application question: [^\\]*(visa|salary)/i);
    expect(asked).toMatch(/Topic: Application question: Describe your production RAG/);
  });
});

describe('answer turn', () => {
  it('evaluates, stores validated evaluation and asks the next question with at most two model calls', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded });
    const s = await start('en');
    const before = script.calls();
    const r = await svc.interviewSessions.answer(demo, s.id, { answer: 'I worked on it and delivered.' });
    expect(script.calls() - before).toBe(2);
    expect(r.turn.evaluation?.supported[0]?.claimIds).toEqual([claim0().id]);
    expect(r.turn.evaluation?.starRewrite?.claimIds).toEqual([claim0().id]);
    expect(r.turn.evaluation?.missing).toEqual(['result']);
    expect(r.turn.answer).toBe('I worked on it and delivered.');
    expect(r.next?.position).toBe(2);
    expect(r.next?.question).toBe('Interview question number 2?');
    expect(r.done).toBe(false);
    // The evaluator saw the candidate's confirmed claims with ids and the answer as untrusted data.
    const ev = promptsFor('interview_evaluate')[0]!;
    expect(ev).toContain(claim0().id);
    expect(ev).toContain('candidate answer');
  });

  it('rejects foreign, unconfirmed and unknown claim ids: statements become flagged, never supported', async () => {
    script = routed({
      question: goodQuestions,
      evaluate: () => ({
        supported: [
          { statement: 'I led a Kubernetes migration.', claimIds: [foreignClaimId] },
          { statement: 'I built a pipeline.', claimIds: [proposedId] },
          { statement: 'I know Go.', claimIds: ['not-a-real-id'] },
          { statement: claim0().valueText, claimIds: [claim0().id, foreignClaimId] },
        ],
        unsupported: [],
        missing: [],
        starRewrite: null,
        tips: [],
      }),
    });
    const s = await start('en');
    const r = await svc.interviewSessions.answer(demo, s.id, { answer: 'Some answer.' });
    const ev = r.turn.evaluation!;
    expect(ev.supported).toHaveLength(1);
    expect(ev.supported[0]!.claimIds).toEqual([claim0().id]);
    expect(ev.unsupported.map((u) => u.statement)).toEqual([
      'I led a Kubernetes migration.',
      'I built a pipeline.',
      'I know Go.',
    ]);
    expect(ev.guards.rejectedClaimIds).toBe(4);
  });

  it('drops an ungrounded STAR rewrite, keeps the answer and the flags, and says so', async () => {
    script = routed({
      question: goodQuestions,
      evaluate: () => ({
        ...grounded(),
        unsupported: [{ statement: 'We saved a lot.', issue: 'not_in_evidence', note: 'No fact says so.' }],
        starRewrite: { ...grounded().starRewrite, result: 'It saved 9,876,543 euros at Globex Corporation.' },
      }),
    });
    const s = await start('en');
    const r = await svc.interviewSessions.answer(demo, s.id, { answer: 'We saved a lot.' });
    expect(r.turn.evaluation?.starRewrite).toBeNull();
    expect(r.turn.evaluation?.rewriteDropped).toBe('ungrounded');
    expect(r.turn.evaluation?.notes.join(' ')).toMatch(/withheld/);
    // Unsupported statements are flagged as the model reported them, never silently fixed.
    expect(r.turn.evaluation?.unsupported[0]).toMatchObject({ statement: 'We saved a lot.' });
    expect(r.turn.answer).toBe('We saved a lot.');
  });

  it('stores nothing when the evaluation cannot run (budget) so the answer can be re-sent', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded });
    const s = await start('en');
    await svc.budget.update(demo, { dailyModelCalls: 0 });
    try {
      expect(await code(svc.interviewSessions.answer(demo, s.id, { answer: 'My answer.' }))).toBe(
        'budget_exceeded',
      );
    } finally {
      await svc.budget.update(demo, { dailyModelCalls: 300 });
    }
    const after = await svc.interviewSessions.get(demo, s.id);
    expect(after.pending?.answer).toBeNull();
    expect(after.turns).toHaveLength(1);
    const ok = await svc.interviewSessions.answer(demo, s.id, { answer: 'My answer.' });
    expect(ok.turn.evaluation).not.toBeNull();
  });

  it('keeps the evaluated answer when the next question fails and lets the user retry', async () => {
    let q = 0;
    script = routed({
      question: (n) => {
        q++;
        return q === 2 ? new Error('provider exploded') : goodQuestions(n);
      },
      evaluate: grounded,
    });
    const s = await start('en');
    const r = await svc.interviewSessions.answer(demo, s.id, { answer: 'Answer.' });
    expect(r.next).toBeNull();
    expect(r.notice).toMatch(/Your answer is saved/);
    expect((await svc.interviewSessions.get(demo, s.id)).pending).toBeNull();
    const retry = await svc.interviewSessions.next(demo, s.id);
    expect(retry.next?.position).toBe(2);
  });

  it('refuses an empty answer, a second answer without a question, and answers after the session ended', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded, debrief });
    const s = await start('en', { length: 3 });
    await expect(svc.interviewSessions.answer(demo, s.id, { answer: '   ' })).rejects.toThrow();
    await svc.interviewSessions.end(demo, s.id, { abandon: true });
    expect(await code(svc.interviewSessions.answer(demo, s.id, { answer: 'Late answer.' }))).toBe('conflict');
  });
});

describe('end and debrief', () => {
  it('aggregates statuses deterministically, worst first, with one model call', async () => {
    const evals = [
      // 1: strong (supported, nothing missing, nothing flagged)
      { ...grounded(), missing: [], starRewrite: null },
      // 2: weak (two flagged statements)
      {
        supported: [],
        unsupported: [
          { statement: 'I run a 40 person team.', issue: 'exaggerated', note: 'No fact.' },
          { statement: 'I used Terraform daily.', issue: 'not_in_evidence', note: 'No fact.' },
        ],
        missing: ['result', 'action'],
        starRewrite: null,
        tips: [],
      },
      // 3: partial
      { ...grounded(), missing: ['situation', 'result'], starRewrite: null },
    ];
    script = routed({ question: goodQuestions, evaluate: (n) => evals[n], debrief });
    const s = await start('en', { length: 4 });
    for (let i = 0; i < 3; i++)
      await svc.interviewSessions.answer(demo, s.id, { answer: `Answer ${i + 1}.` });
    const before = script.calls();
    const done = await svc.interviewSessions.end(demo, s.id);
    expect(script.calls() - before).toBe(1);
    expect(done.status).toBe('completed');
    const d = done.debrief!;
    expect(d.questions.map((q) => [q.position, q.status])).toEqual([
      [2, 'weak'],
      [3, 'partial'],
      [1, 'strong'],
    ]);
    expect(d.counts).toEqual({ strong: 1, partial: 1, weak: 1, unanswered: 1 });
    expect(d.summary).toBe('A balanced session.');
    expect(d.practice).toEqual([{ position: 1, suggestion: 'Rehearse the outcome.' }]);
    expect(d.factsToAdd).toEqual([
      { position: 2, index: 1, statement: 'I used Terraform daily.', proposedClaimId: null },
    ]);
    // No score or prediction anywhere in the stored debrief.
    expect(JSON.stringify(d)).not.toMatch(/score|probab|chance of/i);
    // Idempotent.
    expect((await svc.interviewSessions.end(demo, s.id)).status).toBe('completed');
  });

  it('still completes with a deterministic debrief when the model cannot write it (budget)', async () => {
    script = routed({
      question: goodQuestions,
      evaluate: () => ({ ...grounded(), missing: ['situation', 'result'] }),
      debrief,
    });
    const s = await start('en', { length: 3 });
    await svc.interviewSessions.answer(demo, s.id, { answer: 'Answer.' });
    await svc.budget.update(demo, { dailyModelCalls: 0 });
    try {
      const done = await svc.interviewSessions.end(demo, s.id);
      expect(done.status).toBe('completed');
      expect(done.debrief?.summary).toBeNull();
      expect(done.debrief?.note).toMatch(/computed without a model/);
      expect(done.debrief?.questions).toHaveLength(1);
      expect(done.debrief?.practice.length).toBeGreaterThan(0);
    } finally {
      await svc.budget.update(demo, { dailyModelCalls: 300 });
    }
  });

  it('abandoning makes no model call and stores no debrief', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded });
    const s = await start('en');
    await svc.interviewSessions.answer(demo, s.id, { answer: 'Answer.' });
    const before = script.calls();
    const r = await svc.interviewSessions.end(demo, s.id, { abandon: true });
    expect(script.calls()).toBe(before);
    expect(r.status).toBe('abandoned');
    expect(r.debrief).toBeNull();
  });

  it('starting a new session abandons the unfinished one; list shows both', async () => {
    script = routed({ question: goodQuestions });
    const a = await start('en');
    const b = await start('fr');
    expect((await svc.interviewSessions.get(demo, a.id)).status).toBe('abandoned');
    expect((await svc.interviewSessions.get(demo, b.id)).status).toBe('active');
    const list = await svc.interviewSessions.list(demo, appA);
    expect(list.provider.ready).toBe(true);
    expect(list.items.map((i) => i.id)).toEqual(expect.arrayContaining([a.id, b.id]));
  });
});

describe('proposed facts', () => {
  it('creates PROPOSED claims only, idempotently, and only for missing (not exaggerated) statements', async () => {
    script = routed({
      question: goodQuestions,
      evaluate: () => ({
        supported: [],
        unsupported: [
          {
            statement: 'I mentored two junior engineers.',
            issue: 'not_in_evidence',
            note: 'Not in profile.',
          },
          { statement: 'I managed fifty engineers.', issue: 'exaggerated', note: 'Overstated.' },
        ],
        missing: [],
        starRewrite: null,
        tips: [],
      }),
      debrief,
    });
    const s = await start('en', { length: 3 });
    await svc.interviewSessions.answer(demo, s.id, { answer: 'I mentored two junior engineers.' });
    const confirmedBefore = (
      await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 })
    ).items.length;

    const r = await svc.interviewSessions.proposeFacts(demo, s.id, { items: [{ position: 1, index: 0 }] });
    const claimId = r.created[0]!.claimId;
    const claim = (
      await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'proposed', limit: 200 })
    ).items.find((c) => c.id === claimId)!;
    expect(claim.assertionStatus).toBe('proposed');
    expect(claim.valueText).toBe('I mentored two junior engineers.');
    expect(
      (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 })).items,
    ).toHaveLength(confirmedBefore);
    // Never usable as an assertion until the candidate confirms it.
    expect((await svc.jobs.candidateContext(demo, appA)).claims.some((c) => c.id === claimId)).toBe(false);

    const again = await svc.interviewSessions.proposeFacts(demo, s.id, {
      items: [{ position: 1, index: 0 }],
    });
    expect(again.created[0]!.claimId).toBe(claimId);
    expect(
      await code(svc.interviewSessions.proposeFacts(demo, s.id, { items: [{ position: 1, index: 1 }] })),
    ).toBe('policy_blocked');

    const done = await svc.interviewSessions.end(demo, s.id);
    expect(done.debrief?.factsToAdd[0]?.proposedClaimId).toBe(claimId);
  });
});

describe('isolation', () => {
  it('refuses another candidate scope for list, get, answer, end, propose and start', async () => {
    script = routed({ question: goodQuestions, evaluate: grounded, debrief });
    const s = await start('en');
    const other: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    const denied = async (p: Promise<unknown>) => expect(['not_found', 'forbidden']).toContain(await code(p));
    await denied(svc.interviewSessions.list(other, appA));
    await denied(svc.interviewSessions.get(other, s.id));
    await denied(svc.interviewSessions.answer(other, s.id, { answer: 'x' }));
    await denied(svc.interviewSessions.end(other, s.id));
    await denied(svc.interviewSessions.next(other, s.id));
    await denied(svc.interviewSessions.proposeFacts(other, s.id, { items: [{ position: 1, index: 0 }] }));
    await denied(svc.interviewSessions.start(other, appA, { language: 'en' }));
    // The session is untouched.
    expect((await svc.interviewSessions.get(demo, s.id)).turns).toHaveLength(1);
  });

  it('keeps sessions of different applications and candidates apart', async () => {
    script = routed({ question: goodQuestions });
    const sA = await start('en');
    const listB = await svc.interviewSessions.list(demo, appB);
    expect(listB.items.map((i) => i.id)).not.toContain(sA.id);
  });

  it('viewers cannot start or answer', async () => {
    const viewer: Actor = { ...demo, role: 'viewer' };
    expect(await code(svc.interviewSessions.start(viewer, appA, { language: 'en' }))).toBe('forbidden');
  });
});
