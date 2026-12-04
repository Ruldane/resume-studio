/**
 * M5 application copilot (A17, A18, A19, A25) with the scripted mock model. Synthetic, fictional data only; no live
 * provider. Everything except the model text is the real pipeline (PGlite, real renderer, real ZIP).
 */
import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError, type ResumeDocument } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';
import { listZipEntries } from './zip';

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let appId: string;
let masterId: string;

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  return e as DomainError;
}

const NOW = new Date('2026-11-30T12:00:00Z');

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  script = scriptedModel(['{}']);
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    copilot: { adapterOptions: { modelFactory: () => script.model }, now: () => NOW },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
  await svc.providers.create(demo, {
    label: 'Mock provider',
    providerType: 'openai_compatible',
    baseUrl: 'https://llm.example.com/v1',
    model: 'mock-model-a',
    apiKey: 'sk-test-0123456789abcdef',
    dataConsent: true,
  });
  appId = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  masterId = (await svc.documents.findMaster(demo, DEMO_CANDIDATE_ID))!.id;
}, 120_000);

afterAll(async () => {
  await close?.();
});

// ───────────────────────────── demo data coherence ─────────────────────────────

describe('coherent demo seed', () => {
  it('derives the evidence from the master resume, confirms it and links blocks to confirmed claims', async () => {
    const master = await svc.documents.get(demo, masterId);
    const resume = master.content as ResumeDocument;
    const exp = resume.sections.find((s) => s.kind === 'experience')!;
    const confirmed = new Set(
      (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 })).items.map(
        (c) => c.id,
      ),
    );
    expect(confirmed.size).toBeGreaterThan(30);
    for (const e of exp.entries) {
      expect(e.claimIds.length, e.title).toBeGreaterThan(0);
      for (const b of e.bullets) expect(b.claimIds.length, b.text.slice(0, 40)).toBe(1);
    }
    const linked = resume.sections.flatMap((s) =>
      s.entries.flatMap((e) => [
        ...e.claimIds,
        ...[...e.bullets, ...e.description].flatMap((b) => b.claimIds),
      ]),
    );
    expect(linked.length).toBeGreaterThan(25);
    for (const id of linked) expect(confirmed.has(id), id).toBe(true);
  });

  it('keeps the LinkedIn start-month conflict and some proposed claims for the evidence review', async () => {
    const conflicts = await svc.evidence.listConflicts(demo, DEMO_CANDIDATE_ID);
    expect(
      conflicts.groups.some((g) => g.predicate === 'employed_at' && /Harbourline/.test(g.entityLabel)),
    ).toBe(true);
    const proposed = await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, {
      status: 'proposed',
      limit: 100,
    });
    expect(proposed.items.length).toBeGreaterThanOrEqual(3);
  });
});

// ───────────────────────────── questions (A18) ─────────────────────────────

const PASTE = `1. Describe your production RAG experience (500 characters)
2. Will you require visa sponsorship now or in the future?
3. Why do you want to work at Lumenvale Analytics? (max 800 characters)`;

describe('application questions and answers (A18)', () => {
  let qRag: string;
  let qSponsor: string;
  let qWhy: string;

  it('pastes a list, preserves order and wording, classifies type, limits and sensitivity', async () => {
    const r = await svc.copilot.questions.paste(demo, appId, { text: PASTE });
    expect(r.created).toBe(3);
    const list = r.items;
    expect(list.map((q) => q.order)).toEqual([0, 1, 2]);
    expect(list[0]!.originalText).toBe('Describe your production RAG experience (500 characters)');
    expect(list[0]).toMatchObject({ type: 'technical', modelDraftable: true });
    expect(list[0]!.limits?.maxChars).toBe(500);
    expect(list[0]!.limits?.countMode).toBe('codepoints');
    expect(list[1]).toMatchObject({
      type: 'work_authorization',
      modelDraftable: false,
      requiresConfirmation: true,
    });
    expect(list[1]!.sensitivity).not.toBe('normal');
    expect(list[2]).toMatchObject({ type: 'motivation' });
    expect(list[2]!.limits?.maxChars).toBe(800);
    [qRag, qSponsor, qWhy] = list.map((q) => q.id) as [string, string, string];
    // pasting again keeps one copy
    const again = await svc.copilot.questions.paste(demo, appId, { text: PASTE });
    expect(again.created).toBe(0);
    expect(again.items).toHaveLength(3);
  });

  it('never lets a model draft a sensitive fact, and makes no model call for it', async () => {
    script = scriptedModel(['{"value":"No"}']);
    const e = await rejectsWith(svc.copilot.questions.draft(demo, qSponsor), 'policy_blocked');
    expect(e.message).toMatch(/never drafts it/);
    expect(script.calls()).toBe(0);
  });

  it('drafts within the limit with one bounded rewrite, never truncating, and flags missing facts', async () => {
    const claims = (await svc.jobs.candidateContext(demo, appId)).claims;
    const quarry = claims.find((c) => /pluggable retrievers/.test(c.valueText))!;
    const tooLong = `${'I built a retrieval evaluation toolkit and measured recall across several datasets. '.repeat(8)}`;
    const fits =
      'I built Quarry, a personal open-source toolkit that measures retrieval recall and answer grounding, with pluggable BM25, pgvector and hybrid retrievers. It is documented with a public benchmark.';
    script = scriptedModel([
      JSON.stringify({
        value: tooLong,
        claimIds: [quarry.id],
        rationale: 'Uses the Quarry claim.',
        missingFacts: [],
      }),
      JSON.stringify({
        value: fits,
        claimIds: [quarry.id, '00000000-0000-4000-8000-000000000999'],
        rationale: 'Shortened; scope kept personal.',
        missingFacts: ['Was the project deployed in production?'],
      }),
    ]);
    const q = await svc.copilot.questions.draft(demo, qRag);
    expect(script.calls()).toBe(2);
    expect(script.prompts()[1]).toMatch(/previous draft was rejected/);
    expect(q.answer!.value).toBe(fits);
    expect(q.answer!.validation.valid).toBe(true);
    expect(q.answer!.validation.counts.chars).toBeLessThanOrEqual(500);
    expect(q.answer!.validation.counts.remainingChars).toBe(500 - fits.length);
    expect(q.answer!.status).toBe('needs_confirmation');
    expect(q.answer!.missingFacts).toEqual(['Was the project deployed in production?']);
    expect(q.answer!.claimIds).toEqual([quarry.id]); // the invented claim id was dropped
    // not approvable until the user confirms
    await rejectsWith(svc.copilot.questions.approve(demo, qRag), 'policy_blocked');
    const confirmed = await svc.copilot.questions.confirm(demo, qRag);
    expect(confirmed.answer!.status).toBe('ready');
    const approved = await svc.copilot.questions.approve(demo, qRag);
    expect(approved.answer!.status).toBe('approved');
    expect(approved.revisions).toBe(3);
  });

  it('keeps an over-limit draft as invalid text (no automatic truncation) and blocks approval', async () => {
    const long = 'Why this role matters to me is a question I would answer at length. '.repeat(20);
    script = scriptedModel([
      JSON.stringify({ value: long, claimIds: [], rationale: 'Long.', missingFacts: [] }),
    ]);
    const q = await svc.copilot.questions.draft(demo, qWhy);
    expect(script.calls()).toBe(2); // one bounded rewrite, then stop
    expect(q.answer!.value).toBe(long);
    expect(q.answer!.status).toBe('invalid');
    expect(q.answer!.validation.errors[0]!.code).toBe('max_chars');
    const e = await rejectsWith(svc.copilot.questions.approve(demo, qWhy), 'policy_blocked');
    expect((e.details as { errors: unknown[] }).errors.length).toBeGreaterThan(0);
  });

  it('sensitive answers need the user own value and explicit confirmation', async () => {
    const q1 = await svc.copilot.questions.save(demo, qSponsor, { value: false });
    expect(q1.answer!.status).toBe('needs_confirmation');
    expect(q1.answer!.origin).toBe('user');
    await rejectsWith(svc.copilot.questions.approve(demo, qSponsor), 'policy_blocked');
    const q2 = await svc.copilot.questions.save(demo, qSponsor, { value: false, confirm: true });
    expect(q2.answer!.status).toBe('ready');
    const q3 = await svc.copilot.questions.approve(demo, qSponsor);
    expect(q3.answer!.status).toBe('approved');
  });

  it('flags answers that contradict the resume project scope and blocks approval', async () => {
    const saved = await svc.copilot.questions.save(demo, qWhy, {
      value: 'I run Quarry in production for customers and want to bring that to Lumenvale Analytics.',
    });
    expect(saved.answer!.status).toBe('ready');
    const e = await rejectsWith(svc.copilot.questions.approve(demo, qWhy), 'policy_blocked');
    expect(JSON.stringify(e.details)).toMatch(/scope_conflict/);
    const check = await svc.copilot.consistency.check(demo, appId);
    expect(check.findings.some((f) => f.code === 'scope_conflict' && f.subject === 'Answer 3')).toBe(true);
    // fix it truthfully
    await svc.copilot.questions.save(demo, qWhy, {
      value: 'I want to bring my retrieval evaluation work to a team that builds retrieval assistants.',
    });
    const ok = await svc.copilot.questions.approve(demo, qWhy);
    expect(ok.answer!.status).toBe('approved');
  });

  it('copies approved answers in question order with headings and no internal ids', async () => {
    const r = await svc.copilot.questions.copyApproved(demo, appId);
    expect(r.count).toBe(3);
    expect(r.text.indexOf('1. Describe')).toBeLessThan(r.text.indexOf('2. Will you'));
    expect(r.text).toMatch(/\n\nNo\n/);
    expect(r.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('keeps the answer bank per candidate: reusable, consistency-checked, never across candidates', async () => {
    const entry = await svc.copilot.bank.promote(demo, qRag);
    expect(entry.sensitive).toBe(false);
    expect(entry.candidateId).toBe(DEMO_CANDIDATE_ID);
    const sponsorEntry = await svc.copilot.bank.promote(demo, qSponsor).catch((e) => e);
    // a boolean answer is not a text answer: it is not banked
    expect(sponsorEntry).toBeInstanceOf(DomainError);
    // a second application of the same candidate sees it as a suggestion
    const app2 = await svc.jobs.createApplication(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      text: 'Backend Engineer\nCompany: Example Freight\nRequirements\n- Python\n',
    });
    const added = await svc.copilot.questions.add(demo, app2.id, {
      text: 'Describe your production RAG experience (500 characters)',
    });
    const suggestions = await svc.copilot.bank.suggest(demo, added.id);
    expect(suggestions.map((s) => s.id)).toContain(entry.id);
    const used = await svc.copilot.bank.use(demo, added.id, entry.id);
    expect(used.answer!.origin).toBe('bank');
    // another candidate never sees it
    const bActor: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.copilot.bank.suggest(bActor, added.id), 'not_found');
    const appB = await svc.jobs.createApplication(demo, {
      candidateId: DEMO_CANDIDATE_B_ID,
      text: 'Marketing Lead\nCompany: Example Retail\nRequirements\n- Email\n',
    });
    const qB = await svc.copilot.questions.add(demo, appB.id, {
      text: 'Describe your production RAG experience (500 characters)',
    });
    expect(await svc.copilot.bank.suggest(demo, qB.id)).toEqual([]);
    await rejectsWith(svc.copilot.questions.get(bActor, added.id), 'not_found');
    await rejectsWith(svc.copilot.questions.list(bActor, app2.id), 'not_found');
  });
});

// ───────────────────────────── cover letter (A17) ─────────────────────────────

const strategy = (claimIds: string[]) =>
  JSON.stringify({
    angle: 'Backend engineer whose retrieval work matches the role.',
    arguments: [
      { point: 'Built a document question-answering service.', claimIds: claimIds.slice(0, 1) },
      { point: 'Introduced an evaluation harness.', claimIds: claimIds.slice(1, 2) },
    ],
    companyFacts: [{ fact: 'Builds retrieval-based assistants.', source: 'job', sourceNote: 'Job posting' }],
    motivation: { status: 'missing', note: 'No motivation supplied.' },
    questionsForCandidate: ['Why does the Lumenvale team interest you?'],
  });

const GOOD_PARAGRAPHS = [
  'I am applying for the Applied AI Engineer role at Lumenvale Analytics, which builds retrieval-based assistants.',
  'At Harbourline Freight I designed and built a document question-answering service over 40,000 shipping contracts using FastAPI, PostgreSQL with pgvector and a hybrid BM25 + vector retriever.',
  'I also introduced an offline evaluation harness that runs in CI and blocks regressions before release.',
];

describe('cover letter (A17)', () => {
  let letterId: string;
  let evidenceIds: string[];

  it('generates a pending proposal from strategy and draft contracts; never overwrites existing text', async () => {
    const claims = (await svc.jobs.candidateContext(demo, appId)).claims;
    evidenceIds = [
      claims.find((c) => /document question-answering service/.test(c.valueText))!.id,
      claims.find((c) => /offline evaluation harness/.test(c.valueText))!.id,
    ];
    script = scriptedModel([
      strategy(evidenceIds),
      JSON.stringify({
        summary: 'Three paragraphs: role, retrieval service, evaluation.',
        paragraphs: [
          { text: GOOD_PARAGRAPHS[0], claimIds: [] },
          { text: GOOD_PARAGRAPHS[1], claimIds: [evidenceIds[0]] },
          { text: GOOD_PARAGRAPHS[2], claimIds: [evidenceIds[1]] },
        ],
        usedCandidateMotivation: false,
        openQuestions: ['Why does the Lumenvale team interest you?'],
      }),
    ]);
    const before = await svc.copilot.letter.ensure(demo, appId);
    letterId = before.documentId;
    const doc0 = await svc.documents.get(demo, letterId);
    const result = await svc.copilot.letter.generate(demo, appId, { tone: 'direct' });
    expect(script.calls()).toBe(2);
    expect(script.prompts()[0]).toMatch(/Lumenvale/);
    // English unless another language is asked for, in both the strategy and the draft.
    expect(script.prompts()[0]).toContain('Language: write the letter in English.');
    expect(script.prompts()[1]).toContain('Language: write the letter in English.');
    expect(result.findings).toEqual([]);
    expect(result.openQuestions).toContain('Why does the Lumenvale team interest you?');
    // the draft body is untouched; the text is a pending proposal
    const doc1 = await svc.documents.get(demo, letterId);
    expect(doc1.draftHash).toBe(doc0.draftHash);
    const proposals = await svc.documents.listProposals(demo, letterId);
    expect(proposals.filter((p) => p.status === 'pending')).toHaveLength(1);
    expect(proposals[0]!.origin).toBe('copilot');
    const state = await svc.copilot.letter.get(demo, appId);
    expect(state.pendingProposals).toBe(1);
    expect(state.basis?.contracts).toEqual(['letter_strategy@1', 'letter_draft@1']);
    expect(state.stale).toBe(false);
    // accept: the letter now holds the text; history shows a new version
    const p = proposals[0]!;
    const ops = p.operations as unknown[];
    await svc.documents.resolveProposal(demo, p.id, {
      accept: ops.map((_, i) => i),
      baseRevision: doc1.draftRevision,
    });
    const doc2 = await svc.documents.get(demo, letterId);
    const text = (doc2.content as { body: Array<{ text: string }> }).body.map((b) => b.text).join(' ');
    expect(text).toContain('40,000 shipping contracts');
    expect((await svc.documents.listVersions(demo, letterId)).length).toBeGreaterThanOrEqual(2);
    const txt = await svc.documents.export(demo, letterId, { format: 'txt', final: false });
    expect(txt.artifact.filename).toMatch(/Cover_Letter_DRAFT/);
  });

  it('reports invented numbers, organisations, recruiter names and unconfirmed enthusiasm as blockers', async () => {
    script = scriptedModel([
      strategy(evidenceIds),
      JSON.stringify({
        summary: 'Invented details.',
        paragraphs: [
          {
            text: 'I have always admired Zenith Robotics and grew revenue by 300% after Jordan Smith hired me.',
            claimIds: [evidenceIds[0]],
          },
        ],
        usedCandidateMotivation: false,
        openQuestions: [],
      }),
    ]);
    const r = await svc.copilot.letter.generate(demo, appId, { tone: 'warm', language: 'French' });
    expect(script.prompts()[1]).toContain('Language: write the letter in French.');
    const codes = r.findings.map((f) => f.code);
    expect(codes).toContain('ungrounded_number');
    expect(codes).toContain('ungrounded_name');
    expect(codes).toContain('unconfirmed_motivation');
    expect(r.findings.every((f) => f.severity === 'blocker' || f.severity === 'warning')).toBe(true);
    // still only a proposal, and the packet gate sees nothing invented because it was never applied
    const doc = await svc.documents.get(demo, letterId);
    expect(JSON.stringify(doc.content)).not.toContain('Zenith');
  });

  it('refuses a letter that cites no confirmed evidence, and ids outside this candidate', async () => {
    script = scriptedModel([
      strategy(['00000000-0000-4000-8000-000000000999']),
      JSON.stringify({
        summary: 'No evidence.',
        paragraphs: [{ text: 'Hello.', claimIds: ['00000000-0000-4000-8000-000000000999'] }],
        usedCandidateMotivation: false,
        openQuestions: [],
      }),
    ]);
    await rejectsWith(svc.copilot.letter.generate(demo, appId, {}), 'policy_blocked');
  });

  it('a user-confirmed fact makes a recipient name legitimate; an unknown salutation name is a blocker', async () => {
    const doc = await svc.documents.get(demo, letterId);
    const content = structuredClone(doc.content) as { salutation: string };
    content.salutation = 'Dear Ms. Priya Raman,';
    await svc.documents.saveDraft(demo, letterId, { content: content as never, revision: doc.draftRevision });
    let state = await svc.copilot.letter.get(demo, appId);
    expect(state.findings.map((f) => f.code)).toContain('unconfirmed_recipient');
    await svc.copilot.letter.addFact(demo, appId, 'The recruiter is Priya Raman.');
    state = await svc.copilot.letter.get(demo, appId);
    expect(state.findings.map((f) => f.code)).not.toContain('unconfirmed_recipient');
    // restore a generic salutation
    const cur = await svc.documents.get(demo, letterId);
    const c2 = structuredClone(cur.content) as { salutation: string };
    c2.salutation = 'Dear Hiring Team,';
    await svc.documents.saveDraft(demo, letterId, { content: c2 as never, revision: cur.draftRevision });
  });
});

// ───────────────────────────── staleness, consistency and packet (A19, A25) ─────────────────────────────

describe('stale artifacts, consistency and packet (A19, A25)', () => {
  const approveAll = async () => {
    const letterId = (await svc.copilot.letter.get(demo, appId)).document!.id;
    for (const id of [masterId, letterId]) {
      const d = await svc.documents.get(demo, id);
      await svc.documents.approve(demo, id, d.draftRevision);
    }
    return letterId;
  };

  it('blocks the packet while anything is unapproved', async () => {
    const pre = await svc.copilot.packet.preflight(demo, appId);
    expect(pre.blocked).toBe(true);
    expect(pre.items.find((i) => i.kind === 'resume')!.state).toBe('unapproved');
    const e = await rejectsWith(svc.copilot.packet.build(demo, appId), 'policy_blocked');
    expect((e.details as { reasons: string[] }).reasons.length).toBeGreaterThan(0);
  }, 60_000);

  it('builds the employer ZIP from exact approved versions with safe names and no internal data', async () => {
    const letterId = await approveAll();
    const pre = await svc.copilot.packet.preflight(demo, appId);
    expect(pre.reasons).toEqual([]);
    expect(pre.items.map((i) => i.state).every((s) => s === 'approved')).toBe(true);
    const { packet, bytes } = await svc.copilot.packet.build(demo, appId);
    const names = listZipEntries(bytes).map((e) => e.name);
    expect(names.length).toBe(6); // resume pdf+docx, letter pdf+docx, answers txt+md
    expect(names.filter((n) => /Resume_v\d+\.(pdf|docx)$/.test(n))).toHaveLength(2);
    expect(names.filter((n) => /Cover_Letter_v\d+\.(pdf|docx)$/.test(n))).toHaveLength(2);
    expect(names.filter((n) => /Application_Answers_v\d+\.(txt|md)$/.test(n))).toHaveLength(2);
    for (const n of names) {
      expect(n).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(n).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(n).not.toMatch(/manifest|claim|source|provenance/i);
    }
    // the manifest is internal: stored, not zipped
    const dl = await svc.copilot.packet.download(demo, packet.id);
    expect((dl.manifest as { files: unknown[] }).files.length).toBe(6);
    expect(JSON.stringify(dl.manifest)).toContain(letterId);
    expect(Buffer.from(dl.bytes).equals(Buffer.from(bytes))).toBe(true);
    // unsubmitted until the user says so
    const t = await svc.copilot.tracker.get(demo, appId);
    expect(t.status).toBe('ready');
    expect(t.appliedAt).toBeNull();
  }, 120_000);

  it('a resume scope change marks the letter and answers stale, reports it and blocks the packet', async () => {
    const m = await svc.documents.get(demo, masterId);
    const content = structuredClone(m.content) as ResumeDocument;
    const proj = content.sections.find((s) => s.kind === 'projects')!.entries[0]!;
    proj.bullets[2]!.text =
      'Documentation includes a reproducible benchmark on a public dataset; deployed as a production service for two customers.';
    await svc.documents.saveDraft(demo, masterId, { content, revision: m.draftRevision });

    const letter = await svc.copilot.letter.get(demo, appId);
    expect(letter.stale).toBe(true);
    expect(letter.staleReasons.join(' ')).toMatch(/resume changed/i);
    const qs = await svc.copilot.questions.list(demo, appId);
    expect(qs.filter((q) => q.answer?.stale).length).toBeGreaterThan(0);

    const pre = await svc.copilot.packet.preflight(demo, appId);
    expect(pre.blocked).toBe(true);
    expect(pre.items.find((i) => i.kind === 'resume')!.state).toBe('unapproved'); // edited after approval
    expect(pre.items.find((i) => i.kind === 'letter')!.state).toBe('stale');
    expect(pre.items.some((i) => i.kind === 'answer' && i.state === 'stale')).toBe(true);
    expect(pre.findings.some((f) => f.code === 'letter_stale')).toBe(true);
    await rejectsWith(svc.copilot.packet.build(demo, appId), 'policy_blocked');
  }, 60_000);

  it('re-approving the resume and re-confirming dependents clears the block; marking applied is explicit', async () => {
    const m = await svc.documents.get(demo, masterId);
    await svc.documents.approve(demo, masterId, m.draftRevision);
    await svc.copilot.letter.confirmContext(demo, appId);
    const letterId = (await svc.copilot.letter.get(demo, appId)).document!.id;
    const l = await svc.documents.get(demo, letterId);
    await svc.documents.approve(demo, letterId, l.draftRevision);
    for (const q of await svc.copilot.questions.list(demo, appId))
      await svc.copilot.questions.approve(demo, q.id);
    const pre = await svc.copilot.packet.preflight(demo, appId);
    expect(pre.reasons).toEqual([]);
    const second = await svc.copilot.packet.build(demo, appId);
    expect(second.packet.version).toBe(2);
    expect((await svc.copilot.packet.list(demo, appId)).map((p) => p.version)).toEqual([2, 1]);

    await rejectsWith(svc.copilot.tracker.markApplied(demo, appId, { confirm: false }), 'validation_failed');
    await rejectsWith(svc.copilot.tracker.setStatus(demo, appId, 'applied'), 'policy_blocked');
    const applied = await svc.copilot.tracker.markApplied(demo, appId, { confirm: true });
    expect(applied.status).toBe('applied');
    expect(applied.appliedAt).not.toBeNull();
    expect(applied.history.map((h) => h.status)).toEqual(
      expect.arrayContaining(['saved', 'ready', 'applied']),
    );

    // What was sent is frozen at that moment: the resume, the letter and the answers, as text.
    expect(applied.submissions).toHaveLength(1);
    const sent = applied.submissions[0]!;
    expect(sent.submittedAt).toBe(applied.appliedAt);
    expect(sent.resume?.text.length).toBeGreaterThan(200);
    expect(sent.letter?.text).toContain('40,000 shipping contracts');
    expect(sent.answers.length).toBeGreaterThan(0);
    expect(sent.answers[0]).toEqual({ question: expect.any(String), answer: expect.any(String) });
    // Later edits leave the record untouched.
    const letterDoc = await svc.documents.get(demo, letterId);
    const edited = structuredClone(letterDoc.content) as { body: Array<{ text: string }> };
    edited.body[0]!.text = 'Rewritten after sending.';
    await svc.documents.saveDraft(demo, letterId, {
      content: edited as never,
      revision: letterDoc.draftRevision,
    });
    const again = await svc.copilot.tracker.get(demo, appId);
    expect(again.submissions[0]?.letter?.text).toContain('40,000 shipping contracts');
    expect(again.submissions[0]?.letter?.text).not.toContain('Rewritten after sending.');
  }, 120_000);

  it('another candidate scope cannot read, build or download this application packet', async () => {
    const bActor: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.copilot.packet.preflight(bActor, appId), 'not_found');
    const [p] = await svc.copilot.packet.list(demo, appId);
    await rejectsWith(svc.copilot.packet.download(bActor, p!.id), 'not_found');
    await rejectsWith(svc.copilot.letter.generate(bActor, appId, {}), 'not_found');
    // The record of what was sent stays with its candidate.
    await rejectsWith(svc.copilot.tracker.get(bActor, appId), 'not_found');
  });
});

describe('without an AI provider', () => {
  it('reports the missing provider instead of drafting, while manual answers still work', async () => {
    const h = await createTestDb();
    try {
      const s2 = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
      await seedDemo(h.db);
      const a2 = (await s2.auth.resolveSession((await s2.auth.enterDemo()).token))!;
      const app = (await s2.jobs.listApplications(a2, { candidateId: DEMO_CANDIDATE_ID }))[0]!;
      const letter = await s2.copilot.letter.get(a2, app.id);
      expect(letter.providerReady).toBe(false);
      await rejectsWith(s2.copilot.letter.generate(a2, app.id, {}), 'unavailable');
      const q = await s2.copilot.questions.add(a2, app.id, {
        text: 'Why do you want to work here? (300 characters)',
      });
      await rejectsWith(s2.copilot.questions.draft(a2, q.id), 'unavailable');
      const saved = await s2.copilot.questions.save(a2, q.id, {
        value: 'Because I like retrieval problems.',
      });
      expect(saved.answer!.status).toBe('ready');
    } finally {
      await h.close();
    }
  }, 60_000);
});
