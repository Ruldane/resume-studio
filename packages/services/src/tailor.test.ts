/**
 * A08 (M4): comprehensive tailoring from a detailed two-page base with the scripted mock model. Synthetic, fictional
 * data only. No live provider is involved; model output is scripted and everything else is the real pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { evidenceClaims, proposals } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { listBlocks } from '@resume-studio/documents';
import { DomainError, type ProposalOperation, type ResumeDocument } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';
import { resolveMaxPages } from './tailor';

const JOB = `Applied AI Engineer
Company: Lumenvale Analytics
Location: Remote (EU time zones)

About Lumenvale Analytics
We build retrieval-based assistants for synthetic customers.

Requirements
- Strong Python skills
- Experience with RAG pipelines
- Kubernetes in production
- PostgreSQL
- Docker

Nice to have
- Experience with FastAPI
`;

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let masterId: string;
let appId: string;
let appBId: string;

const claimByBlock = new Map<string, string>();
let kubernetesClaim: string;
let benchmarkClaim: string;
let pciBlockId: string;
let pciClaim: string;
let postgresBlockId: string;
let docId: string;
let runId: string;

const stripMd = (t: string) => t.replaceAll('**', '');

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

async function drain(max = 30) {
  const out: string[] = [];
  for (let i = 0; i < max; i++) {
    const r = await svc.runs.processOne('w1');
    if (!r) break;
    out.push(r.status);
  }
  return out;
}

async function addClaim(
  candidateId: string,
  entityKey: string,
  entityLabel: string,
  valueText: string,
): Promise<string> {
  const [row] = await svc.db
    .insert(evidenceClaims)
    .values({
      workspaceId: demo.workspaceId,
      candidateId,
      entityKey,
      entityLabel,
      predicate: 'used_skill',
      value: { text: valueText },
      valueText,
      assertionStatus: 'confirmed',
      verification: 'candidate_attested',
    })
    .returning({ id: evidenceClaims.id });
  return row!.id;
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    runs: {
      random: () => 0,
      leaseMs: 60_000,
      heartbeatMs: 25,
      adapterOptions: { modelFactory: () => script.model },
    },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;

  // Base: the demo master. The coherent demo seed already links every experience and project bullet to its confirmed
  // claim; only bullets without a seeded link get a claim added here.
  const master = (await svc.documents.findMaster(demo, DEMO_CANDIDATE_ID))!;
  masterId = master.id;
  const cur = await svc.documents.get(demo, masterId);
  const content = structuredClone(cur.content) as ResumeDocument;
  for (const s of content.sections.filter((x) => x.id === 'sec-experience' || x.id === 'sec-projects')) {
    for (const e of s.entries) {
      for (const b of e.bullets) {
        const id =
          b.claimIds[0] ?? (await addClaim(DEMO_CANDIDATE_ID, `exp:${e.id}`, e.title, stripMd(b.text)));
        b.claimIds = [id];
        claimByBlock.set(b.id, id);
      }
    }
  }
  const harb = content.sections[0]!.entries.find((e) => e.id === 'exp-harbourline')!;
  postgresBlockId = harb.bullets[0]!.id; // FastAPI + PostgreSQL + pgvector: supports a must-have
  const pci = content.sections[0]!.entries.find((e) => e.id === 'exp-ledgerly')!.bullets.at(-1)!;
  pciBlockId = pci.id;
  pciClaim = claimByBlock.get(pci.id)!;
  expect(pci.text).toMatch(/PCI DSS/);
  await svc.documents.saveDraft(demo, masterId, { content, revision: cur.draftRevision });

  // Supported detail the base does not show yet.
  kubernetesClaim = await addClaim(
    DEMO_CANDIDATE_ID,
    'exp:exp-harbourline',
    'Harbourline Freight',
    'Deployed the document question-answering service on Kubernetes with Helm charts and horizontal pod autoscaling',
  );
  benchmarkClaim = await addClaim(
    DEMO_CANDIDATE_ID,
    'project:benchmark',
    'Retrieval benchmark',
    'Built an open-source benchmark that compares retrieval pipelines across 12 datasets and runs pytest in CI',
  );

  const app = await svc.jobs.createApplication(demo, { candidateId: DEMO_CANDIDATE_ID, text: JOB });
  appId = app.id;
  const appB = await svc.jobs.createApplication(demo, { candidateId: DEMO_CANDIDATE_B_ID, text: JOB });
  appBId = appB.id;
}, 120_000);

afterAll(async () => {
  await close?.();
});

const strategyReply = () =>
  JSON.stringify({
    positioning: 'Backend engineer with production retrieval services, moving towards applied AI.',
    emphasis: [
      { theme: 'Retrieval services on Kubernetes', claimIds: [kubernetesClaim], requirementIds: [] },
    ],
    sectionOrder: [],
    omissions: [
      { claimId: pciClaim, what: 'PCI DSS evidence collection', reason: 'Not relevant to retrieval work.' },
    ],
    risks: [],
  });

const draftReply = () =>
  JSON.stringify({
    summary: 'Add the Kubernetes deployment and the benchmark project; drop one unrelated bullet.',
    operations: [
      {
        op: 'insertBlock',
        sectionId: 'sec-experience',
        entryId: 'exp-harbourline',
        field: 'bullets',
        afterBlockId: null,
        text: 'Deployed the document question-answering service on Kubernetes with Helm charts and horizontal pod autoscaling.',
        rationale: 'Supports the Kubernetes requirement with confirmed evidence.',
        claimIds: [kubernetesClaim],
      },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: {
          kind: 'project',
          title: 'Retrieval benchmark',
          bullets: [
            {
              text: 'Open-source benchmark comparing retrieval pipelines across 12 datasets, with pytest running in CI.',
              claimIds: [benchmarkClaim],
            },
          ],
        },
        rationale: 'Substantiated personal project relevant to RAG work.',
        claimIds: [benchmarkClaim],
      },
      { op: 'removeBlock', blockId: pciBlockId, rationale: 'Not relevant to retrieval work.' },
      // Dropped by the host: unknown claim, and a number the claim does not contain.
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
  });

describe('A08 comprehensive tailoring (scripted model)', () => {
  it('without a provider the document is still forked and no run starts', async () => {
    const r = await svc.tailor.tailor(demo, appId, { mode: 'comprehensive' });
    expect(r.runId).toBeNull();
    expect(r.reason).toBe('no_provider');
    docId = r.documentId;
    const doc = await svc.documents.get(demo, docId);
    expect(doc.baseDocumentId).toBe(masterId);
    expect(doc.applicationId).toBe(appId);
    expect(doc.isMaster).toBe(false);
    // The resume says which offer it is for, and a tailoring run cannot rewrite that line.
    expect((doc.draft as ResumeDocument).headline).toMatchObject({
      text: 'Application for Applied AI Engineer at Lumenvale Analytics',
      claimIds: [],
      locked: true,
    });
    const review = await svc.review.review(demo, docId);
    expect(review.notes.join(' ')).toMatch(/No AI provider is configured/);
    expect(review.modelReviews).toEqual([]);
  });

  it('runs the seeded workflow end to end: model output becomes a pending proposal only', async () => {
    await svc.providers.create(demo, {
      label: 'Mock provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'mock-model-a',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    });
    script = scriptedModel([strategyReply(), draftReply()]);
    const before = await svc.documents.get(demo, docId);
    const r = await svc.tailor.tailor(demo, appId, { mode: 'comprehensive', pagePreference: 2 });
    expect(r.documentId).toBe(docId); // reused, not forked again
    expect(r.runId).toBeTruthy();
    runId = r.runId!;
    const statuses = await drain();
    expect(statuses.every((s) => s === 'completed' || s === 'awaiting_input')).toBe(true);

    const { run, steps } = await svc.runs.get(demo, runId);
    expect(run.state).toBe('awaiting_input');
    const state = Object.fromEntries(steps.map((s) => [s.nodeId, s.state]));
    expect(state).toMatchObject({
      snapshot: 'completed',
      analyze_job: 'completed',
      match_evidence: 'completed',
      strategy: 'completed',
      draft: 'completed',
      hr_review: 'skipped',
      technical_review: 'skipped',
      completeness_review: 'skipped',
      ats_audit: 'completed',
      fact_check: 'completed',
      policy_check: 'completed',
      user_approval: 'awaiting_input',
    });
    expect(script.calls()).toBe(2);
    expect(script.prompts()[1]).toContain('Page limit: at most 2 pages');
    expect(script.prompts()[1]).toContain('sec-projects'); // document structure is visible to the drafter

    // The document is untouched; one pending proposal with the three verified operations.
    const after = await svc.documents.get(demo, docId);
    expect(after.draftHash).toBe(before.draftHash);
    const pending = (await svc.documents.listProposals(demo, docId)).filter((p) => p.status === 'pending');
    expect(pending).toHaveLength(1);
    const ops = pending[0]!.operations as ProposalOperation[];
    expect(ops.map((o) => o.op)).toEqual(['insertBlock', 'addEntry', 'removeBlock']);
    const draftStep = steps.find((s) => s.nodeId === 'draft')!.output as {
      accepted: number;
      rejected: Array<{ reason: string }>;
    };
    expect(draftStep.accepted).toBe(3);
    expect(draftStep.rejected.map((x) => x.reason)).toEqual(['unknown_claim']);
    const factStep = steps.find((s) => s.nodeId === 'fact_check')!.output as {
      passed: boolean;
      checked: number;
    };
    expect(factStep).toMatchObject({ passed: true, checked: 2 });
  });

  it('accepted proposals keep new supported detail; the ledger has an entry for every base claim; no forced one-page', async () => {
    const baseDoc = (await svc.documents.get(demo, masterId)).content;
    const basePages = (await svc.documents.preview(demo, masterId)).pages;
    const baseBlocks = listBlocks(baseDoc).length;
    expect(basePages).toBe(2); // the detailed base is a genuine two-page resume

    // Before acceptance the ledger shows the base fully retained.
    const initial = await svc.review.ledger(demo, docId);
    expect(initial.baseDocumentId).toBe(masterId);
    expect(initial.ledger?.entries.every((e) => e.status === 'retained')).toBe(true);

    const [p] = (await svc.documents.listProposals(demo, docId)).filter((x) => x.status === 'pending');
    const doc = await svc.documents.get(demo, docId);
    const res = await svc.documents.resolveProposal(demo, p!.id, {
      accept: [0, 1, 2],
      baseRevision: doc.draftRevision,
    });
    expect(res.status).toBe('applied');

    const tailored = (await svc.documents.get(demo, docId)).content as ResumeDocument;
    const texts = listBlocks(tailored).map((b) => b.block.text);
    expect(texts.some((t) => t.includes('Kubernetes with Helm charts'))).toBe(true);
    expect(
      tailored.sections
        .find((s) => s.id === 'sec-projects')
        ?.entries.some((e) => e.title === 'Retrieval benchmark'),
    ).toBe(true);
    expect(texts.some((t) => t.includes('PCI DSS'))).toBe(false);
    // Nothing else was cut to fit: every other base block is still there (+ the two additions).
    expect(listBlocks(tailored).length).toBe(baseBlocks - 1 + 2);
    const pages = (await svc.documents.preview(demo, docId)).pages;
    expect(pages).toBeGreaterThanOrEqual(basePages);

    const { ledger } = await svc.review.ledger(demo, docId);
    expect(ledger).not.toBeNull();
    const byClaim = new Map(ledger!.entries.map((e) => [e.claimId, e]));
    // every base claim has an entry
    for (const claimId of claimByBlock.values()) expect(byClaim.has(claimId), claimId).toBe(true);
    expect(byClaim.get(pciClaim)).toMatchObject({
      status: 'omitted_justified',
      justification: 'Not relevant to retrieval work.',
    });
    expect(byClaim.get(kubernetesClaim)?.status).toBe('added');
    expect(byClaim.get(benchmarkClaim)?.status).toBe('added');
    expect(byClaim.get(claimByBlock.get(postgresBlockId)!)?.status).toBe('retained');
    expect(ledger!.counts.omitted_justified).toBe(1);
    expect(ledger!.counts.omitted_needs_review).toBe(0);
    expect(ledger!.blockers).toEqual([]);
  });

  it('removing all support for a must-have is a ledger blocker, whatever the justification', async () => {
    const doc = await svc.documents.get(demo, docId);
    const { ledger: before } = await svc.review.ledger(demo, docId);
    const critical = new Set(before!.entries.filter((e) => e.critical).map((e) => e.claimId));
    expect(critical.has(claimByBlock.get(postgresBlockId)!)).toBe(true);
    const copy = structuredClone(doc.content) as ResumeDocument;
    for (const s of copy.sections)
      for (const e of s.entries) {
        e.bullets = e.bullets.filter((b) => !b.claimIds.some((c) => critical.has(c)));
        // The coherent seed also links entries (titles, skill groups) to confirmed claims: those are alternate coverage.
        e.claimIds = e.claimIds.filter((c) => !critical.has(c));
      }
    await svc.documents.saveDraft(demo, docId, { content: copy, revision: doc.draftRevision });
    const { ledger } = await svc.review.ledger(demo, docId);
    expect(ledger!.blockers.length).toBeGreaterThan(0);
    expect(ledger!.blockers.every((b) => b.code === 'critical_support_removed')).toBe(true);
    // restore the bullets for the following tests
    const again = await svc.documents.get(demo, docId);
    await svc.documents.saveDraft(demo, docId, { content: doc.content, revision: again.draftRevision });
  });

  it('review has measured facts, deterministic findings and no score or ATS probability', async () => {
    const review = await svc.review.review(demo, docId);
    expect(review.applicationId).toBe(appId);
    expect(review.documentId).toBe(docId);
    expect(Object.keys(review).sort()).toEqual(
      [
        'applicationId',
        'contentHash',
        'documentId',
        'findings',
        'generatedAt',
        'keywords',
        'modelReviews',
        'notes',
        'parse',
        'revision',
      ].sort(),
    );
    expect(JSON.stringify(review)).not.toMatch(/"(?:score|probability|passRate|atsScore)"/i);
    expect(review.parse).not.toBeNull();
    expect(review.parse!.pages).toBeGreaterThanOrEqual(1);
    expect(review.parse!.recall).toBeGreaterThan(0.9);
    expect(review.keywords).not.toBeNull();
    expect(review.keywords!.supportedTerms).toBeGreaterThan(0);
    expect(review.keywords!.presentTerms).toBeLessThanOrEqual(review.keywords!.supportedTerms);
    expect(review.keywords!.missingSupported).not.toContain('Kubernetes'); // the accepted bullet added it
    expect(
      review.findings.every((f) =>
        ['parse', 'english', 'completeness', 'factual', 'keywords', 'hr', 'technical'].includes(f.dimension),
      ),
    ).toBe(true);
    // every claim ref in the tailored document is a confirmed claim of this candidate
    expect(review.findings.filter((f) => f.dimension === 'factual' && f.severity === 'blocker')).toEqual([]);
    expect(review.notes.join(' ')).toMatch(/not a prediction/);
    expect(review.modelReviews).toEqual([]);
    expect(review.notes.join(' ')).toMatch(/Model review not run yet/);
  });

  it('factual review blocks a claim that is unconfirmed or belongs to another candidate', async () => {
    const foreign = await addClaim(
      DEMO_CANDIDATE_B_ID,
      'exp:other',
      'Other candidate',
      'Built an unrelated service',
    );
    const draft = await svc.documents.get(demo, docId);
    const copy = structuredClone(draft.content) as ResumeDocument;
    copy.sections[0]!.entries[0]!.bullets[1]!.claimIds = [foreign];
    copy.sections[0]!.entries[0]!.bullets[2]!.claimIds = ['99999999-9999-4999-8999-999999999999'];
    await svc.documents.saveDraft(demo, docId, { content: copy, revision: draft.draftRevision });
    const review = await svc.review.review(demo, docId);
    const codes = review.findings
      .filter((f) => f.severity === 'blocker' && f.dimension === 'factual')
      .map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['foreign_claim', 'unknown_claim']));
    const again = await svc.documents.get(demo, docId);
    await svc.documents.saveDraft(demo, docId, { content: draft.content, revision: again.draftRevision });
  });

  it('model review output is advisory: stored per dimension, severity clamped, never a blocker', async () => {
    script = scriptedModel([
      JSON.stringify({
        summary: 'Readable with one vague bullet.',
        findings: [
          {
            severity: 'blocker',
            code: 'vague_bullet',
            message: 'One bullet is vague.',
            suggestion: 'Name what was built.',
          },
        ],
      }),
    ]);
    await svc.runs.create(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      operation: 'hr_review',
      documentId: docId,
      applicationId: appId,
      request: 'Review the tailored resume as a recruiter.',
    });
    await drain();
    const review = await svc.review.review(demo, docId);
    expect(review.modelReviews).toHaveLength(1);
    expect(review.modelReviews[0]).toMatchObject({ dimension: 'hr' });
    expect(review.modelReviews[0]?.findings[0]).toMatchObject({
      dimension: 'hr',
      severity: 'warning',
      code: 'vague_bullet',
    });
    expect(review.notes.join(' ')).toMatch(/technical, completeness/);
  });
});

describe('proposal preview and isolation', () => {
  let previewProposalId: string;

  it('preview is a dry run: nothing is written and stale operations are reported as conflicts', async () => {
    // A fresh pending proposal with one replace and one removal on the tailored document.
    const doc = await svc.documents.get(demo, docId);
    const blocks = listBlocks(doc.content).filter((b) => claimByBlock.get(b.block.id));
    const [a, b] = blocks;
    const p = await svc.documents.createProposal(demo, docId, {
      baseRevision: doc.draftRevision,
      origin: 'external_agent',
      summary: 'Two edits',
      operations: [
        {
          op: 'removeBlock',
          blockId: a!.block.id,
          oldHash: (await import('@resume-studio/documents')).blockHash(a!.block),
          rationale: 'Dup',
          claimIds: [],
          requirementIds: [],
          risk: 'low',
        },
        {
          op: 'removeBlock',
          blockId: b!.block.id,
          oldHash: 'deadbeefdeadbeef',
          rationale: 'Stale hash',
          claimIds: [],
          requirementIds: [],
          risk: 'low',
        },
      ],
    });
    previewProposalId = p.id;
    const before = await svc.documents.get(demo, docId);
    const out = await svc.review.previewProposal(demo, p.id, { accept: [0, 1] });
    expect(out.conflicts).toEqual([{ index: 1, reason: expect.stringContaining('changed since') }]);
    expect(listBlocks(out.content).some((x) => x.block.id === a!.block.id)).toBe(false);
    expect(Array.isArray(out.findings)).toBe(true);
    expect(out.ledger).not.toBeNull();
    const after = await svc.documents.get(demo, docId);
    expect(after.draftHash).toBe(before.draftHash);
    expect(after.draftRevision).toBe(before.draftRevision);
    const [row] = await svc.db.select().from(proposals).where(eq(proposals.id, p.id));
    expect(row?.status).toBe('pending');
    expect(row?.resolvedAt).toBeNull();
  });

  it('refuses another candidate and another candidate application', async () => {
    const actorB: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.tailor.tailor(actorB, appId), 'not_found');
    await rejectsWith(svc.review.ledger(actorB, docId), 'not_found');
    await rejectsWith(svc.review.review(actorB, docId), 'not_found');
    await rejectsWith(svc.review.previewProposal(actorB, previewProposalId, { accept: [0] }), 'not_found');
    // an application of another candidate cannot be used to review this candidate's document
    await rejectsWith(svc.review.review(demo, docId, { applicationId: appBId }), 'not_found');
    // candidate B has no master resume to fork
    const forB = await svc.tailor.tailor({ ...demo, candidateScope: null }, appBId).then(
      (r) => r,
      (e: unknown) => e,
    );
    if (forB instanceof DomainError) expect(forB.code).toBe('validation_failed');
    else {
      const d = await svc.documents.get(demo, (forB as { documentId: string }).documentId);
      expect(d.candidateId).toBe(DEMO_CANDIDATE_B_ID);
      expect(d.baseDocumentId).not.toBe(masterId);
    }
  });
});

describe('hard page limit', () => {
  const longBullet =
    'Deployed the document question-answering service on Kubernetes with Helm charts and horizontal pod autoscaling.';
  /** A draft that only stays within the evidence but piles on bullets until the resume runs past two pages. */
  const bloatedDraft = () =>
    JSON.stringify({
      summary: 'Every supported detail, at length.',
      operations: Array.from({ length: 40 }, () => ({
        op: 'insertBlock',
        sectionId: 'sec-experience',
        entryId: 'exp-harbourline',
        field: 'bullets',
        afterBlockId: null,
        text: longBullet,
        rationale: 'Supported by confirmed evidence.',
        claimIds: [kubernetesClaim],
      })),
    });
  const freshApplication = async () =>
    (await svc.jobs.createApplication(demo, { candidateId: DEMO_CANDIDATE_ID, text: JOB })).id;

  beforeAll(async () => {
    // Earlier tests may leave queued runs (another candidate's tailoring): settle them before scripting replies.
    script = scriptedModel([]);
    await drain();
  });

  it('states the page count as a hard limit, two pages by default, none in academic mode', () => {
    expect(resolveMaxPages({})).toBe(2);
    expect(resolveMaxPages({ pagePreference: 1 })).toBe(1);
    expect(resolveMaxPages({ maxPages: 3, pagePreference: 1 })).toBe(3);
    expect(resolveMaxPages({ mode: 'academic' })).toBeNull();
    expect(resolveMaxPages({ mode: 'academic', maxPages: 4 })).toBe(4);
  });

  it('asks the drafter again with the measured page count until the draft fits', async () => {
    const id = await freshApplication();
    script = scriptedModel([strategyReply(), bloatedDraft(), draftReply()]);
    const r = await svc.tailor.tailor(demo, id, { mode: 'optimized' });
    await drain();
    expect(script.calls()).toBe(3);
    expect(script.prompts()[1]).toContain('Page limit: at most 2 pages');
    expect(script.prompts()[2]).toMatch(/lays out to \d+ pages; the hard limit is 2/);
    const pending = (await svc.documents.listProposals(demo, r.documentId)).filter(
      (p) => p.status === 'pending',
    );
    expect(pending).toHaveLength(1);
    expect((pending[0]!.operations as ProposalOperation[]).map((o) => o.op)).toEqual([
      'insertBlock',
      'addEntry',
      'removeBlock',
    ]);
    const { run } = await svc.runs.get(demo, r.runId!);
    expect(run.state).toBe('awaiting_input');
  });

  it('blocks the run at the policy gate when the draft still runs past the limit', async () => {
    const id = await freshApplication();
    script = scriptedModel([strategyReply(), bloatedDraft(), bloatedDraft(), bloatedDraft()]);
    const r = await svc.tailor.tailor(demo, id, { mode: 'optimized' });
    await drain();
    expect(script.calls()).toBe(4);
    const { steps } = await svc.runs.get(demo, r.runId!);
    const gate = steps.find((s) => s.nodeId === 'policy_check')!;
    expect(gate.state).not.toBe('completed');
    expect(JSON.stringify(gate)).toMatch(/page_limit/);
  });
});
