/**
 * ADR-0011: model routing and external-agent execution. No provider exists in this workspace: every model call becomes
 * a model task that a simulated agent answers through the same service methods the MCP tools use. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { auditEvents, evidenceClaims, messages, modelTasks } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import {
  DomainError,
  isModelTaskPending,
  type ProposalOperation,
  pendingTaskIds,
  type ResumeDocument,
} from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { DEFAULT_ROUTING, decideRoute, type ModelRouting } from './model-routing';
import { MAX_SUBMIT_ATTEMPTS, operationKey } from './model-tasks';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const JOB = `Applied AI Engineer
Company: Lumenvale Analytics
Location: Remote (EU time zones)

Requirements
- Strong Python skills
- Experience with RAG pipelines
- Kubernetes in production
- PostgreSQL
`;
const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let appId: string;

async function pending(p: Promise<unknown>): Promise<string[]> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(isModelTaskPending(e), String(e)).toBe(true);
  return pendingTaskIds(e);
}

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  return e as DomainError;
}

const contractOf = async (id: string) => (await svc.modelTasks.get(owner, id)).contractId ?? '';

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    runs: { random: () => 0, leaseMs: 60_000, heartbeatMs: 25 },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  appId = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  // No provider exists: the whole workspace runs on the external agent.
  await svc.modelRouting.update(owner, { mode: 'external_agent' });
}, 120_000);

afterAll(async () => {
  await close?.();
});

describe('routing decisions', () => {
  const r = (mode: ModelRouting['mode'], classes: Partial<ModelRouting['classes']> = {}): ModelRouting => ({
    mode,
    classes: { ...DEFAULT_ROUTING.classes, ...classes },
  });

  it('api mode uses providers; an external class target is ignored outside hybrid mode', () => {
    expect(decideRoute(r('api'), 'drafting', null)).toEqual({ kind: 'api', providerId: null });
    expect(decideRoute(r('api', { drafting: PROVIDER_ID }), 'drafting', null)).toEqual({
      kind: 'api',
      providerId: PROVIDER_ID,
    });
    expect(decideRoute(r('api', { drafting: 'external_agent' }), 'drafting', null)).toEqual({
      kind: 'api',
      providerId: null,
    });
  });

  it('an explicit provider wins unless the whole workspace runs on the external agent', () => {
    const explicit = '22222222-2222-4222-8222-222222222222';
    expect(decideRoute(r('hybrid', { review: 'external_agent' }), 'review', explicit)).toEqual({
      kind: 'api',
      providerId: explicit,
    });
    expect(decideRoute(r('external_agent'), 'review', explicit)).toEqual({ kind: 'external_agent' });
  });

  it('hybrid mode routes per class', () => {
    const routing = r('hybrid', { advisor: 'external_agent', drafting: PROVIDER_ID });
    expect(decideRoute(routing, 'advisor', null)).toEqual({ kind: 'external_agent' });
    expect(decideRoute(routing, 'drafting', null)).toEqual({ kind: 'api', providerId: PROVIDER_ID });
    expect(decideRoute(routing, 'review', null)).toEqual({ kind: 'api', providerId: null });
  });
});

describe('routing settings', () => {
  it('only the owner changes it; provider targets must exist; the change is audited', async () => {
    await rejectsWith(
      svc.modelRouting.update({ ...owner, role: 'editor' }, { mode: 'external_agent' }),
      'forbidden',
    );
    await rejectsWith(
      svc.modelRouting.update(owner, { mode: 'hybrid', classes: { drafting: PROVIDER_ID } }),
      'validation_failed',
    );
    const next = await svc.modelRouting.update(owner, { mode: 'external_agent' });
    expect(next.mode).toBe('external_agent');
    expect((await svc.modelRouting.get(owner)).mode).toBe('external_agent');
    const rows = await svc.db
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.workspaceId, owner.workspaceId), eq(auditEvents.action, 'model_routing.update')),
      );
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  it('resolves every class to the external agent without any provider', async () => {
    for (const cls of ['drafting', 'review', 'advisor', 'interview', 'extraction', 'bulk'] as const)
      expect((await svc.providers.resolveForTask(owner.workspaceId, cls)).kind).toBe('external_agent');
  });
});

const advisorReply = (text: string) =>
  JSON.stringify({ reply: text, answerDrafts: [], documentEdits: [], followUpQuestions: [] });

describe('offer advisor through an external agent', () => {
  it('pauses, then one submitted output produces exactly one user message and one reply', async () => {
    const [taskId] = await pending(
      svc.advisor.postMessage(owner, appId, { content: 'How well do I match?' }),
    );
    expect(taskId).toBeTruthy();
    const task = await svc.modelTasks.get(owner, taskId!);
    expect(task.status).toBe('pending');
    expect(task.contractId).toMatch(/^application_advice@/);
    expect(task.prompt).toContain('How well do I match?');
    expect(task.outputSchema).toBeTruthy();
    expect(task.instructions).toMatch(/Never invent facts/);

    // The UI retrying the same message does not duplicate anything while it waits.
    const conv = await svc.advisor.conversation(owner, appId);
    expect(conv.messages.filter((m) => m.role === 'user')).toHaveLength(1);

    const r = await svc.modelTasks.submit(owner, taskId!, {
      output: advisorReply('Your retrieval work matches the core requirement.'),
    });
    expect(r).toMatchObject({ accepted: true, status: 'completed', operation: 'advisor.reply' });

    const after = await svc.advisor.conversation(owner, appId);
    expect(after.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    const replies = after.messages.filter((m) => m.role === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.content.text).toContain('Your retrieval work matches');

    // Resuming again (a duplicate submit hook) never adds a second reply.
    const msgId = after.messages.find((m) => m.role === 'user')!.id;
    await svc.advisor.resumeReply(owner, { applicationId: appId, messageId: msgId });
    const rows = await svc.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, after.conversation.id));
    expect(rows.filter((m) => m.role === 'assistant')).toHaveLength(1);

    const settled = await svc.modelTasks.get(owner, taskId!);
    expect(settled.status).toBe('consumed');
    expect(settled.outcome).toMatchObject({ ok: true });
    await rejectsWith(svc.modelTasks.submit(owner, taskId!, { output: advisorReply('again') }), 'conflict');
  });

  it('rejects invalid output with precise errors and cancels after the attempt bound', async () => {
    const [taskId] = await pending(svc.advisor.postMessage(owner, appId, { content: 'What is missing?' }));
    const e1 = await rejectsWith(
      svc.modelTasks.submit(owner, taskId!, { output: '{not json' }),
      'validation_failed',
    );
    expect((e1.details as { errors: Array<{ message: string }> }).errors[0]!.message).toMatch(
      /not valid JSON/,
    );
    const e2 = await rejectsWith(
      svc.modelTasks.submit(owner, taskId!, { output: { reply: 42 } }),
      'validation_failed',
    );
    const d2 = e2.details as { errors: Array<{ path: string }>; attemptsLeft: number };
    expect(d2.errors.some((x) => x.path === 'reply')).toBe(true);
    expect(d2.attemptsLeft).toBe(MAX_SUBMIT_ATTEMPTS - 2);
    for (let i = 3; i <= MAX_SUBMIT_ATTEMPTS; i++)
      await rejectsWith(
        svc.modelTasks.submit(owner, taskId!, { output: { nope: true } }),
        'validation_failed',
      );
    const t = await svc.modelTasks.get(owner, taskId!);
    expect(t.status).toBe('cancelled');
    expect(t.attempts).toBe(MAX_SUBMIT_ATTEMPTS);
    const conv = await svc.advisor.conversation(owner, appId);
    expect(conv.messages.filter((m) => m.role === 'assistant')).toHaveLength(1); // still only the first reply
  });
});

const GOOD_PARAGRAPHS = [
  'I am applying for the Applied AI Engineer role at Lumenvale Analytics, which builds retrieval-based assistants.',
  'At Harbourline Freight I designed and built a document question-answering service over 40,000 shipping contracts using FastAPI, PostgreSQL with pgvector and a hybrid BM25 + vector retriever.',
  'I also introduced an offline evaluation harness that runs in CI and blocks regressions before release.',
];

describe('cover letter and application answers through an external agent', () => {
  it('letter: two tasks (strategy, then draft) end in exactly one pending proposal', async () => {
    const claims = (await svc.jobs.candidateContext(owner, appId)).claims;
    const ids = [
      claims.find((c) => /document question-answering service/.test(c.valueText))!.id,
      claims.find((c) => /offline evaluation harness/.test(c.valueText))!.id,
    ];
    const [t1] = await pending(svc.copilot.letter.generate(owner, appId, { tone: 'direct' }));
    expect(await contractOf(t1!)).toBe('letter_strategy@1');
    // Asking again while it waits resolves to the same task.
    expect(await pending(svc.copilot.letter.generate(owner, appId, { tone: 'direct' }))).toEqual([t1]);

    const r1 = await svc.modelTasks.submit(owner, t1!, {
      output: {
        angle: 'Backend engineer whose retrieval work matches the role.',
        arguments: [
          { point: 'Built a document question-answering service.', claimIds: [ids[0]] },
          { point: 'Introduced an evaluation harness.', claimIds: [ids[1]] },
        ],
        companyFacts: [
          { fact: 'Builds retrieval-based assistants.', source: 'job', sourceNote: 'Job posting' },
        ],
        motivation: { status: 'missing', note: 'No motivation supplied.' },
        questionsForCandidate: [],
      },
    });
    expect(r1.status).toBe('model_task_pending');
    const [t2] = (r1 as { taskIds: string[] }).taskIds;
    expect(await contractOf(t2!)).toBe('letter_draft@1');

    const r2 = await svc.modelTasks.submit(owner, t2!, {
      output: {
        summary: 'Three paragraphs.',
        paragraphs: [
          { text: GOOD_PARAGRAPHS[0], claimIds: [] },
          { text: GOOD_PARAGRAPHS[1], claimIds: [ids[0]] },
          { text: GOOD_PARAGRAPHS[2], claimIds: [ids[1]] },
        ],
        usedCandidateMotivation: false,
        openQuestions: [],
      },
    });
    expect(r2.status).toBe('completed');
    const state = await svc.copilot.letter.get(owner, appId);
    expect(state.pendingProposals).toBe(1);
    const proposals = await svc.documents.listProposals(owner, state.document!.id);
    expect(proposals.filter((p) => p.status === 'pending')).toHaveLength(1);

    // The operation settled: asking again starts a fresh strategy task (no stale replay).
    const [t3] = await pending(svc.copilot.letter.generate(owner, appId, { tone: 'direct' }));
    expect(t3).not.toBe(t1);
    await svc.modelTasks.cancel(owner, t3!);
    expect((await svc.modelTasks.get(owner, t3!)).status).toBe('cancelled');
  });

  it('answer draft: the agent output goes through the same answer checks', async () => {
    const pasted = await svc.copilot.questions.paste(owner, appId, {
      text: '1. Describe your production RAG experience (500 characters)',
    });
    const qid = pasted.items[0]!.id;
    const claims = (await svc.jobs.candidateContext(owner, appId)).claims;
    const claim = claims.find((c) => /document question-answering service/.test(c.valueText))!;
    const [t] = await pending(svc.copilot.questions.draft(owner, qid, {}));
    const r = await svc.modelTasks.submit(owner, t!, {
      output: {
        value:
          'I built a document question-answering service over shipping contracts with a hybrid retriever.',
        claimIds: [claim.id, '00000000-0000-4000-8000-000000000999'],
        rationale: 'From the confirmed service claim.',
        missingFacts: [],
      },
    });
    expect(r.status).toBe('completed');
    const q = await svc.copilot.questions.get(owner, qid);
    expect(q.answer!.status).not.toBe('approved'); // never approved automatically
    expect(q.answer!.origin).toBe('model');
    expect(q.answer!.claimIds).toEqual([claim.id]); // the invented claim id was dropped by the host
  });
});

describe('interview simulator through an external agent', () => {
  it('start, answer, next question and debrief each wait once and persist exactly one result', async () => {
    const claim = (await svc.jobs.candidateContext(owner, appId)).claims[0]!;
    const before = (await svc.interviewSessions.list(owner, appId)).items.length;
    const [t1] = await pending(svc.interviewSessions.start(owner, appId, { language: 'en', length: 3 }));
    expect(await contractOf(t1!)).toBe('interview_question@1');
    const r1 = await svc.modelTasks.submit(owner, t1!, {
      output: { question: 'Tell me about a retrieval system?' },
    });
    expect(r1.status).toBe('completed');
    const sessions = (await svc.interviewSessions.list(owner, appId)).items;
    expect(sessions).toHaveLength(before + 1);
    const sessionId = sessions.find((x) => x.status === 'active')!.id;
    let s = await svc.interviewSessions.get(owner, sessionId);
    expect(s.turns).toHaveLength(1);
    expect(s.pending?.question).toBe('Tell me about a retrieval system?');

    const [t2] = await pending(svc.interviewSessions.answer(owner, sessionId, { answer: 'I built one.' }));
    expect(await contractOf(t2!)).toBe('interview_evaluate@1');
    const r2 = (await svc.modelTasks.submit(owner, t2!, {
      output: {
        supported: [{ statement: claim.valueText, claimIds: [claim.id] }],
        unsupported: [],
        missing: ['result'],
        starRewrite: {
          situation: 'I worked on this.',
          task: 'I owned it.',
          action: claim.valueText,
          result: 'It was delivered.',
          claimIds: [claim.id],
        },
        tips: ['State the outcome.'],
      },
    })) as { status: string; result?: { pendingTaskIds?: string[] } };
    expect(r2.status).toBe('completed');
    const [t3] = r2.result?.pendingTaskIds ?? [];
    expect(t3).toBeTruthy();
    expect(await contractOf(t3!)).toBe('interview_question@1');
    s = await svc.interviewSessions.get(owner, sessionId);
    expect(s.turns.filter((t) => t.answer !== null)).toHaveLength(1);
    await svc.modelTasks.submit(owner, t3!, { output: { question: 'How did you measure quality?' } });
    s = await svc.interviewSessions.get(owner, sessionId);
    expect(s.turns).toHaveLength(2);

    const [t4] = await pending(svc.interviewSessions.end(owner, sessionId, {}));
    expect(await contractOf(t4!)).toBe('interview_debrief@1');
    const r4 = await svc.modelTasks.submit(owner, t4!, {
      output: {
        summary: 'A short session.',
        recurringGaps: ['Results are rarely stated.'],
        practice: [{ questionNumber: 1, suggestion: 'Rehearse the outcome.' }],
      },
    });
    expect(r4.status).toBe('completed');
    s = await svc.interviewSessions.get(owner, sessionId);
    expect(s.status).toBe('completed');
    expect(s.turns).toHaveLength(2);
  });
});

describe('screenshot import through an external agent', () => {
  it('keeps the transcription on the settled task so the screen can read it; nothing is stored', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 9, 9, 9, 9]);
    const [t] = await pending(
      svc.questionImport.extract(owner, {
        applicationId: appId,
        consent: true,
        mediaType: 'image/png',
        dataBase64: png.toString('base64'),
      }),
    );
    const task = await svc.modelTasks.get(owner, t!);
    expect(task.images).toHaveLength(1);
    const r = await svc.modelTasks.submit(owner, t!, {
      output: {
        unreadable: false,
        questions: [{ text: 'Why do you want to work at Acme? (max 500 characters)', required: true }],
        notes: [],
      },
    });
    expect(r.status).toBe('completed');
    const progress = await svc.modelTasks.progress(owner, [t!]);
    expect(progress.done).toBe(true);
    expect(JSON.stringify(progress.outcome?.result)).toContain('Why do you want to work at Acme?');
  });
});

describe('candidate scope and lifecycle', () => {
  it('a token scoped to another candidate cannot see or answer the task', async () => {
    const [t] = await pending(svc.advisor.postMessage(owner, appId, { content: 'Scope check' }));
    const { token } = await svc.mcpTokens.create(owner, {
      label: 'Agent B',
      scopes: ['model:work'],
      candidateIds: [DEMO_CANDIDATE_B_ID],
    });
    const agentB = (await svc.mcpTokens.authenticate(token))!.actor;
    expect((await svc.modelTasks.list(agentB)).map((x) => x.id)).not.toContain(t);
    await rejectsWith(svc.modelTasks.get(agentB, t!), 'not_found');
    await rejectsWith(svc.modelTasks.submit(agentB, t!, { output: advisorReply('x') }), 'not_found');

    const { token: noScope } = await svc.mcpTokens.create(owner, {
      label: 'Reader',
      scopes: ['candidates:read'],
      candidateIds: [DEMO_CANDIDATE_ID],
    });
    const reader = (await svc.mcpTokens.authenticate(noScope))!.actor;
    await rejectsWith(svc.modelTasks.list(reader), 'forbidden');

    const { token: scopedA } = await svc.mcpTokens.create(owner, {
      label: 'Agent A',
      scopes: ['model:work'],
      candidateIds: [DEMO_CANDIDATE_ID],
    });
    const agentA = (await svc.mcpTokens.authenticate(scopedA))!.actor;
    expect((await svc.modelTasks.list(agentA)).map((x) => x.id)).toContain(t);
    const r = await svc.modelTasks.submit(agentA, t!, { output: advisorReply('Scoped answer.') });
    expect(r.status).toBe('completed');
  });

  it('a task expires after 24 hours and cannot be answered any more', async () => {
    const [t] = await pending(svc.advisor.postMessage(owner, appId, { content: 'Expiry check' }));
    await svc.db
      .update(modelTasks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(modelTasks.id, t!));
    expect((await svc.modelTasks.list(owner)).map((x) => x.id)).not.toContain(t);
    expect((await svc.modelTasks.get(owner, t!)).status).toBe('expired');
    await rejectsWith(svc.modelTasks.submit(owner, t!, { output: advisorReply('late') }), 'conflict');
  });

  it('records drift once when a replayed request differs from the answered one, and accepts it', async () => {
    const store = svc.providers.taskStore;
    const key = operationKey('test.drift', [randomBytes(4).toString('hex')]);
    const spec = {
      actor: owner,
      candidateId: DEMO_CANDIDATE_ID,
      key,
      feature: 'test.drift',
      origin: { kind: 'operation' as const, name: 'test.none', args: {} },
    };
    const call = (prompt: string) =>
      store.runOperation(spec, () =>
        store.call({ taskClass: 'drafting', feature: 'test.drift', request: { prompt }, outputMode: 'text' }),
      );
    const [t] = await pending(call('first prompt'));
    const r = await svc.modelTasks.submit(owner, t!, { output: 'An answer.' });
    expect(r.status).toBe('stored'); // no resumable operation registered under that name
    expect(await call('changed prompt')).toBe('An answer.');
    const [row] = await svc.db.select().from(modelTasks).where(eq(modelTasks.id, t!));
    expect(row!.drift).toBeTruthy();
    const drifts = await svc.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'model_task.drift'), eq(auditEvents.targetId, t!)));
    expect(drifts).toHaveLength(1);
  });

  it('outside a resumable operation the external adapter refuses instead of running', async () => {
    await rejectsWith(
      svc.providers.taskStore.call({
        taskClass: 'drafting',
        feature: 'x',
        request: { prompt: 'p' },
        outputMode: 'json',
        schema: z.object({}),
      }),
      'internal',
    );
  });
});

describe('tailoring run through an external agent', () => {
  let kubernetesClaim: string;
  let pciBlockId: string;
  let pciClaim: string;

  it('waits without failing, resumes on submit and ends in a pending proposal; no API budget spent', async () => {
    const master = (await svc.documents.findMaster(owner, DEMO_CANDIDATE_ID))!;
    const cur = await svc.documents.get(owner, master.id);
    const content = cur.content as ResumeDocument;
    const pci = content.sections[0]!.entries.find((e) => e.id === 'exp-ledgerly')!.bullets.at(-1)!;
    pciBlockId = pci.id;
    pciClaim = pci.claimIds[0]!;
    expect(pciClaim).toBeTruthy();
    const [row] = await svc.db
      .insert(evidenceClaims)
      .values({
        workspaceId: owner.workspaceId,
        candidateId: DEMO_CANDIDATE_ID,
        entityKey: 'exp:exp-harbourline',
        entityLabel: 'Harbourline Freight',
        predicate: 'used_skill',
        value: { text: 'Deployed the document question-answering service on Kubernetes with Helm charts' },
        valueText: 'Deployed the document question-answering service on Kubernetes with Helm charts',
        assertionStatus: 'confirmed',
        verification: 'candidate_attested',
      })
      .returning({ id: evidenceClaims.id });
    kubernetesClaim = row!.id;

    const usage0 = await svc.budget.usage(owner.workspaceId);
    const app = await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: JOB });
    const r = await svc.tailor.tailor(owner, app.id, { mode: 'comprehensive' });
    expect(r.runId).toBeTruthy();
    const runId = r.runId!;
    const drain = async () => {
      for (let i = 0; i < 30; i++) if (!(await svc.runs.processOne('w1'))) break;
    };

    await drain();
    let view = await svc.runs.get(owner, runId);
    expect(view.run.state).toBe('awaiting_model');
    expect(view.steps.find((s) => s.nodeId === 'strategy')!.state).toBe('awaiting_model');
    expect(view.events.filter((e) => e.type === 'model.waiting')).toHaveLength(1);
    // Waiting costs no retry: nothing is queued and a second drain changes nothing.
    await drain();
    expect((await svc.runs.get(owner, runId)).run.state).toBe('awaiting_model');

    const open = (await svc.modelTasks.list(owner)).filter((t) => t.origin.runId === runId);
    expect(open).toHaveLength(1);
    const s1 = await svc.modelTasks.submit(owner, open[0]!.id, {
      output: {
        positioning: 'Backend engineer with production retrieval services.',
        emphasis: [
          { theme: 'Retrieval services on Kubernetes', claimIds: [kubernetesClaim], requirementIds: [] },
        ],
        sectionOrder: [],
        omissions: [{ claimId: pciClaim, what: 'PCI DSS evidence collection', reason: 'Not relevant.' }],
        risks: [],
      },
    });
    expect(s1).toMatchObject({ status: 'run_resumed', runId });

    await drain();
    view = await svc.runs.get(owner, runId);
    expect(view.run.state).toBe('awaiting_model');
    expect(view.steps.find((s) => s.nodeId === 'strategy')!.state).toBe('completed');
    const draftTask = (await svc.modelTasks.list(owner)).find((t) => t.origin.runId === runId)!;
    expect(draftTask).toBeTruthy();
    await svc.modelTasks.submit(owner, draftTask.id, {
      output: {
        summary: 'Add the Kubernetes deployment; drop one unrelated bullet.',
        operations: [
          {
            op: 'insertBlock',
            sectionId: 'sec-experience',
            entryId: 'exp-harbourline',
            field: 'bullets',
            afterBlockId: null,
            text: 'Deployed the document question-answering service on Kubernetes with Helm charts.',
            rationale: 'Supports the Kubernetes requirement.',
            claimIds: [kubernetesClaim],
          },
          { op: 'removeBlock', blockId: pciBlockId, rationale: 'Not relevant to retrieval work.' },
          {
            op: 'insertBlock',
            sectionId: 'sec-experience',
            entryId: 'exp-ledgerly',
            field: 'bullets',
            afterBlockId: null,
            text: 'Invented a 45% cost saving.',
            rationale: 'Sounds good.',
            claimIds: ['99999999-9999-4999-8999-999999999999'],
          },
        ],
      },
    });
    await drain();
    view = await svc.runs.get(owner, runId);
    expect(view.run.state).toBe('awaiting_input');
    const draftOut = view.steps.find((s) => s.nodeId === 'draft')!.output as {
      accepted: number;
      rejected: Array<{ reason: string }>;
    };
    expect(draftOut.accepted).toBe(2);
    expect(draftOut.rejected.map((x) => x.reason)).toEqual(['unknown_claim']);
    const pendingProposals = (await svc.documents.listProposals(owner, r.documentId)).filter(
      (p) => p.status === 'pending',
    );
    expect(pendingProposals).toHaveLength(1);
    expect((pendingProposals[0]!.operations as ProposalOperation[]).map((o) => o.op)).toEqual([
      'insertBlock',
      'removeBlock',
    ]);

    const usage1 = await svc.budget.usage(owner.workspaceId);
    expect(usage1.day.calls).toBe(usage0.day.calls); // no API budget spent
    expect(usage1.externalAgent.dayCalls).toBe(usage0.externalAgent.dayCalls + 2);
  });

  it('cancelling the waiting task stops the run visibly', async () => {
    const app = await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: JOB });
    const r = await svc.tailor.tailor(owner, app.id, { mode: 'optimized' });
    for (let i = 0; i < 30; i++) if (!(await svc.runs.processOne('w1'))) break;
    const t = (await svc.modelTasks.list(owner)).find((x) => x.origin.runId === r.runId)!;
    await svc.modelTasks.cancel(owner, t.id);
    const view = await svc.runs.get(owner, r.runId!);
    expect(view.run.state).toBe('failed');
  });
});
