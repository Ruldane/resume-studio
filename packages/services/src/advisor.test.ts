/**
 * Offer advisor: context isolation, host rules for answer drafts and document edits, missing provider notice and
 * deterministic context bounds. Synthetic data and the scripted mock model only; no live provider.
 */
import { randomBytes } from 'node:crypto';
import { getOperationContract } from '@resume-studio/ai';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { listBlocks } from '@resume-studio/documents';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { ADVISOR_LIMITS, type AdvisorContextInput, buildAdvisorContext } from './advisor-context';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const closers: Array<() => Promise<void>> = [];
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let appA: string;
let appB: string;
let qRag: string;
let qSponsor: string;
let qWhy: string;
let resumeId: string;
let blockId: string;
let blockRef: string;
let blockText: string;
let confirmedIds: string[];
let confirmedClaimText: string;
let proposedId: string;
let proposedText: string;

const reply = (o: Record<string, unknown>) =>
  JSON.stringify({ answerDrafts: [], documentEdits: [], followUpQuestions: [], ...o });
const promptOf = () => script.prompts().join('\n');
const ask = (content: string, app = appA, actor = demo) => svc.advisor.postMessage(actor, app, { content });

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
  script = scriptedModel([reply({ reply: 'ok' })]);
  ({ s: svc, actor: demo } = await boot(true));
  appA = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  appB = (
    await svc.jobs.createApplication(demo, {
      candidateId: DEMO_CANDIDATE_B_ID,
      text: 'Marketing Lead\nCompany: Example Retail Group\nRequirements\n- Email campaigns\n- Brand strategy\n',
    })
  ).id;
  const pasted = await svc.copilot.questions.paste(demo, appA, {
    text: `1. Describe your production RAG experience (500 characters)
2. Will you require visa sponsorship now or in the future?
3. Why do you want to work here? (max 60 characters)`,
  });
  [qRag, qSponsor, qWhy] = pasted.items.map((q) => q.id) as [string, string, string];

  // An application-specific resume so wording edits are available.
  const master = await svc.documents.findMaster(demo, DEMO_CANDIDATE_ID);
  const full = await svc.documents.get(demo, master!.id);
  const doc = await svc.documents.create(demo, {
    candidateId: DEMO_CANDIDATE_ID,
    applicationId: appA,
    kind: 'resume',
    title: 'Tailored resume',
    content: full.content,
    baseDocumentId: master!.id,
  });
  resumeId = doc.id;
  const blocks = listBlocks((await svc.documents.get(demo, resumeId)).content).filter((b) =>
    b.block.text.trim(),
  );
  const idx = blocks.findIndex(
    (b) => !b.effectiveLocked && b.block.text.length > 30 && !/\d/.test(b.block.text),
  );
  blockId = blocks[idx]!.block.id;
  blockRef = `b${idx + 1}`;
  blockText = blocks[idx]!.block.text;

  const confirmed = (await svc.jobs.candidateContext(demo, appA)).claims;
  confirmedIds = confirmed.map((c) => c.id);
  confirmedClaimText = confirmed[0]!.valueText;
  const proposed = (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'proposed', limit: 5 }))
    .items[0]!;
  proposedId = proposed.id;
  proposedText = proposed.valueText;
}, 180_000);

afterAll(async () => {
  for (const c of closers) await c();
});

describe('advisor contract', () => {
  it('is registered with a policy version, examples and structured output', () => {
    const c = getOperationContract('application_advice')!;
    expect(c).toBeDefined();
    expect(c.needsApplication).toBe(true);
    expect(c.producesProposal).toBe(false);
    expect(c.outputSchema.safeParse(c.examples.valid).success).toBe(true);
    expect(c.outputSchema.safeParse(c.examples.invalid).success).toBe(false);
    expect(c.inputSchema.safeParse({ request: 'How well do I match?' }).success).toBe(true);
    expect(c.instructions).toMatch(/never invent/i);
    expect(c.instructions).toMatch(/not confirmed/i);
  });
});

describe('advisor context', () => {
  it('contains this candidate and this application only, with labelled sections', async () => {
    script = scriptedModel([reply({ reply: 'You match well on retrieval work.' })]);
    const sent = await ask('How well do I match this offer?');
    expect(sent.notice).toBeNull();
    expect(sent.reply?.content.text).toContain('retrieval work');
    const prompt = promptOf();

    for (const label of [
      'confirmed candidate claims',
      'not confirmed - ask before using',
      'job posting',
      'company research',
      'employer application questions',
      'current resume text',
      'current cover letter text',
    ])
      expect(prompt, label).toContain(label);
    expect(prompt).toContain('Lumenvale Analytics');
    expect(prompt).toContain(confirmedClaimText.slice(0, 40));
    expect(prompt).toContain('## CV');
    // Source excerpts accompany claims.
    expect(prompt).toContain('source');
    // Unconfirmed claims are shown but their ids are never offered for citation.
    expect(prompt).toContain(proposedText.slice(0, 30));
    expect(prompt).not.toContain(proposedId);
    // Employer questions with limits, sensitivity and status.
    expect(prompt).toContain('limit: at most 500 characters');
    expect(prompt).toContain('PERSONAL/SENSITIVE');
    expect(prompt).toContain('Answer status: unanswered');
    // Job text is inside an untrusted block.
    expect(prompt).toMatch(/<untrusted source=\\"job posting\\">/);

    // Nothing of the other candidate or the other application.
    const other = (await svc.candidates.list(demo)).find((c) => c.id === DEMO_CANDIDATE_B_ID)!;
    expect(prompt).not.toContain(other.displayName);
    expect(prompt).not.toContain('Example Retail Group');
    const bClaims = (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_B_ID, { limit: 50 })).items;
    for (const c of bClaims) expect(prompt).not.toContain(c.valueText);
  });

  it('for the other application never includes the first candidate or job', async () => {
    script = scriptedModel([reply({ reply: 'Needs more evidence.' })]);
    await ask('What is missing?', appB);
    const prompt = promptOf();
    expect(prompt).toContain('Example Retail Group');
    expect(prompt).not.toContain('Lumenvale Analytics');
    expect(prompt).not.toContain(confirmedClaimText);
    expect(prompt).not.toContain(proposedText);
    expect(prompt).not.toContain('Describe your production RAG experience');
    for (const id of confirmedIds.slice(0, 20)) expect(prompt).not.toContain(id);
  });

  it('carries recent turns and reuses one conversation per application', async () => {
    script = scriptedModel([reply({ reply: 'Second answer.' })]);
    await ask('Second question about the offer');
    expect(promptOf()).toContain('How well do I match this offer?');
    const a = await svc.advisor.conversation(demo, appA);
    const b = await svc.advisor.conversation(demo, appA);
    expect(a.conversation.id).toBe(b.conversation.id);
    expect(a.conversation.applicationId).toBe(appA);
    expect(a.messages.map((m) => m.role).slice(0, 2)).toEqual(['user', 'assistant']);
    expect(a.provider.ready).toBe(true);
    const other = await svc.advisor.conversation(demo, appB);
    expect(other.conversation.id).not.toBe(a.conversation.id);
  });

  it('is deterministic and bounded', () => {
    const big: AdvisorContextInput = {
      job: { title: 'T', company: 'C', postingText: 'x'.repeat(ADVISOR_LIMITS.postingChars + 500) },
      requirements: Array.from({ length: ADVISOR_LIMITS.requirements + 5 }, (_, i) => ({
        id: `r${i}`,
        phrase: `Requirement ${i}`,
        priority: 'must',
        weight: 3,
        grade: 'direct',
        rationale: 'ok',
      })),
      matchesRan: true,
      claims: Array.from({ length: ADVISOR_LIMITS.confirmedClaims + 10 }, (_, i) => ({
        id: `c${i}`,
        entityLabel: 'Entity',
        predicate: 'used_skill',
        valueText: `Skill ${i} ${'y'.repeat(900)}`,
        confirmed: true,
        sourceKind: i % 2 ? 'github_repository' : 'resume_pdf',
        sourceTitle: 'Source',
        excerpt: 'z'.repeat(1000),
      })),
      research: Array.from({ length: 9 }, (_, i) => `note ${i}`),
      questions: [],
      resume: {
        title: 'R',
        editable: true,
        blocks: Array.from({ length: ADVISOR_LIMITS.resumeBlocks + 7 }, (_, i) => ({
          ref: `b${i + 1}`,
          kind: 'bullet',
          text: `Block ${i}`,
          locked: false,
        })),
      },
      letterText: 'l'.repeat(ADVISOR_LIMITS.letterChars + 100),
      history: 'h'.repeat(ADVISOR_LIMITS.historyChars + 100),
    };
    const one = buildAdvisorContext(big);
    const two = buildAdvisorContext(structuredClone(big));
    expect(one).toEqual(two);
    expect(one.truncations.join('|')).toContain('10 more confirmed claims not shown');
    expect(one.truncations.join('|')).toContain('5 more requirements not shown');
    expect(one.truncations.join('|')).toContain('3 more research notes not shown');
    expect(one.truncations.join('|')).toContain('7 more resume blocks not shown');
    expect(one.truncations.join('|')).toContain('posting text clipped');
    expect(one.truncations.join('|')).toContain('letter clipped');
    const text = one.blocks.join('\n');
    expect(text).not.toContain('c120]');
    expect(text.length).toBeLessThan(200_000);
    expect(one.sections).toEqual([
      'confirmed_claims',
      'job_posting',
      'company_research',
      'employer_questions',
      'resume',
      'letter',
      'history',
    ]);
  });
});

describe('answer drafts', () => {
  it('drops sensitive questions and tells the user to answer personally', async () => {
    script = scriptedModel([
      reply({
        reply: 'Sponsorship is something only you can answer.',
        answerDrafts: [{ questionId: qSponsor, text: 'No, I will not require sponsorship.', claimIds: [] }],
      }),
    ]);
    const r = await ask('Help me answer question 2');
    expect(r.reply?.content.text).toMatch(/did not draft an answer for question 2/);
    expect(r.reply?.content.text).toMatch(/answer it yourself/);
    expect(r.reply?.content.answerDrafts?.[0]).toMatchObject({ outcome: 'sensitive' });
    const q = (await svc.copilot.questions.list(demo, appA)).find((x) => x.id === qSponsor)!;
    expect(q.answer).toBeNull();
    expect(q.revisions).toBe(0);
  });

  it('saves an ordinary draft as needs_confirmation, never approved, with only known claim ids', async () => {
    script = scriptedModel([
      reply({
        reply: 'Here is a draft for question 1.',
        answerDrafts: [
          {
            questionId: qRag,
            text: 'I built a document question-answering service.',
            claimIds: [confirmedIds[0], proposedId, '00000000-0000-4000-8000-000000000000'],
          },
        ],
      }),
    ]);
    const r = await ask('Help me answer question 1');
    expect(r.reply?.content.answerDrafts?.[0]).toMatchObject({
      outcome: 'saved',
      status: 'needs_confirmation',
    });
    const q = (await svc.copilot.questions.list(demo, appA)).find((x) => x.id === qRag)!;
    expect(q.answer).toMatchObject({ origin: 'model', storedStatus: 'needs_confirmation' });
    expect(q.answer?.approvedAt).toBeNull();
    expect(q.answer?.claimIds).toEqual([confirmedIds[0]]);
    // An unconfirmed claim cannot be cited.
    expect(q.answer?.claimIds).not.toContain(proposedId);
  });

  it('keeps an over-limit draft flagged invalid and does not truncate it', async () => {
    const long =
      'I care about this team and its mission and want to contribute my experience every day. '.repeat(3);
    expect(long.length).toBeGreaterThan(60);
    script = scriptedModel([
      reply({
        reply: 'Draft for question 3.',
        answerDrafts: [{ questionId: qWhy, text: long, claimIds: [] }],
      }),
    ]);
    const r = await ask('Help me answer question 3');
    expect(r.reply?.content.answerDrafts?.[0]).toMatchObject({
      outcome: 'saved',
      status: 'invalid',
      valid: false,
    });
    expect(r.reply?.content.text).toMatch(/breaks the stated limits/);
    const q = (await svc.copilot.questions.list(demo, appA)).find((x) => x.id === qWhy)!;
    expect(q.answer?.value).toBe(long.trim());
    expect(q.answer?.status).toBe('invalid');
  });

  it('never overwrites an answer the user confirmed, and ignores questions of other applications', async () => {
    const mine = await svc.copilot.questions.save(demo, qRag, {
      value: 'My own confirmed words about retrieval systems.',
      confirm: true,
    });
    expect(mine.answer?.storedStatus).toBe('ready');
    const foreign = await svc.copilot.questions.add(demo, appB, { text: 'Tell us about your brand work.' });
    script = scriptedModel([
      reply({
        reply: 'Looking at both.',
        answerDrafts: [
          { questionId: qRag, text: 'Replacement text.', claimIds: [] },
          { questionId: foreign.id, text: 'Foreign draft.', claimIds: [] },
        ],
      }),
    ]);
    const r = await ask('Rewrite question 1');
    expect(r.reply?.content.text).toMatch(/already has an answer you confirmed/);
    expect(r.reply?.content.text).toMatch(/not part of this application/);
    const after = (await svc.copilot.questions.list(demo, appA)).find((x) => x.id === qRag)!;
    expect(after.answer?.value).toBe('My own confirmed words about retrieval systems.');
    const foreignAfter = (await svc.copilot.questions.list(demo, appB)).find((x) => x.id === foreign.id)!;
    expect(foreignAfter.answer).toBeNull();
  });
});

describe('document edits', () => {
  it('turns a supported edit into a pending copilot proposal and never edits the document', async () => {
    const before = await svc.documents.get(demo, resumeId);
    script = scriptedModel([
      reply({
        reply: 'I suggest a small wording change.',
        documentEdits: [
          {
            blockRef,
            text: `${blockText} Focused on evidence-led delivery.`,
            rationale: 'Uses the cited claim.',
            claimIds: [confirmedIds[0]],
          },
        ],
      }),
    ]);
    const r = await ask('Tighten my resume for this role');
    expect(r.reply?.content.proposalIds).toHaveLength(1);
    expect(r.reply?.content.text).toMatch(/waiting for your review/);
    const list = await svc.documents.listProposals(demo, resumeId);
    const p = list.find((x) => x.id === r.reply?.content.proposalIds?.[0])!;
    expect(p).toMatchObject({ status: 'pending', origin: 'copilot' });
    const after = await svc.documents.get(demo, resumeId);
    expect(after.draftHash).toBe(before.draftHash);
    // The prompt offers block refs, not internal ids.
    expect(promptOf()).toContain(`[${blockRef}]`);
    expect(promptOf()).not.toContain(blockId);
  });

  it('rejects unknown or unconfirmed claims, invented numbers and unknown block refs', async () => {
    const before = (await svc.documents.listProposals(demo, resumeId)).length;
    script = scriptedModel([
      reply({
        reply: 'Several ideas.',
        documentEdits: [
          {
            blockRef,
            text: `${blockText} Extra A.`,
            rationale: 'x',
            claimIds: ['00000000-0000-4000-8000-000000000000'],
          },
          { blockRef, text: `${blockText} Extra B.`, rationale: 'x', claimIds: [proposedId] },
          { blockRef: 'b9999', text: 'Nothing here.', rationale: 'x', claimIds: [confirmedIds[0]] },
        ],
      }),
    ]);
    const r1 = await ask('Rewrite everything');
    expect(r1.reply?.content.proposalIds).toBeUndefined();
    expect(r1.reply?.content.text).toMatch(/not a confirmed fact/);
    expect(r1.reply?.content.text).toMatch(/does not exist/);

    script = scriptedModel([
      reply({
        reply: 'Adding a number.',
        documentEdits: [
          {
            blockRef,
            text: `${blockText} Improved results by 99%.`,
            rationale: 'x',
            claimIds: [confirmedIds[0]],
          },
        ],
      }),
    ]);
    const r2 = await ask('Add a metric');
    expect(r2.reply?.content.proposalIds).toBeUndefined();
    expect(r2.reply?.content.text).toMatch(/number/);
    expect((await svc.documents.listProposals(demo, resumeId)).length).toBe(before);
  });

  it('does not propose edits against the master resume when the application has none', async () => {
    script = scriptedModel([
      reply({
        reply: 'Try this.',
        documentEdits: [{ blockRef: 'b1', text: 'Changed.', rationale: 'x', claimIds: [confirmedIds[0]] }],
      }),
    ]);
    const r = await ask('Edit my resume', appB);
    expect(r.reply?.content.proposalIds).toBeUndefined();
    expect(r.reply?.content.text).toMatch(/no tailored resume yet/);
  });
});

describe('access and failures', () => {
  it('respects candidate scope and read-only roles', async () => {
    const scoped: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await expect(svc.advisor.conversation(scoped, appA)).rejects.toMatchObject({ code: 'not_found' });
    await expect(ask('hi', appA, scoped)).rejects.toMatchObject({ code: 'not_found' });
    const viewer: Actor = { ...demo, role: 'viewer' };
    await expect(ask('hi', appA, viewer)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('stores a notice and keeps the history readable when the provider fails', async () => {
    script = scriptedModel([new Error('upstream exploded')]);
    const r = await ask('Will this fail?');
    expect(r.reply).toBeNull();
    expect(r.notice?.role).toBe('system');
    const view = await svc.advisor.conversation(demo, appA);
    expect(view.messages.at(-1)?.role).toBe('system');
    expect(view.messages.some((m) => m.role === 'assistant')).toBe(true);
  });

  it('stores a clear notice when no provider is configured', async () => {
    const { s, actor } = await boot(false);
    const app = (await s.jobs.listApplications(actor, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
    const r = await s.advisor.postMessage(actor, app, { content: 'Hello?' });
    expect(r.reply).toBeNull();
    expect(r.notice?.content).toMatchObject({ kind: 'notice', code: 'no_provider' });
    expect(r.notice?.content.text).toMatch(/No AI provider is configured/);
    const view = await s.advisor.conversation(actor, app);
    expect(view.messages.map((m) => m.role)).toEqual(['user', 'system']);
    expect(view.provider.ready).toBe(false);
  });
});

describe('advisor skills', () => {
  it('loads the offer-triage skill when the candidate asks whether to apply', async () => {
    script = scriptedModel([
      reply({ reply: 'Fit 3/5: the main requirement is covered, Kubernetes is not.' }),
    ]);
    await ask('Should I apply to this offer?');
    expect(promptOf()).toContain('offer-triage');
  });

  it('allows a 1-5 fit judgment with reasons but still forbids chances and ATS scores', () => {
    const c = getOperationContract('application_advice')!;
    expect(c.instructions).toMatch(/1-5 fit judgment/);
    expect(c.instructions).toMatch(/never a percentage or a probability/i);
    expect(c.instructions).toMatch(/ATS/);
  });
});
