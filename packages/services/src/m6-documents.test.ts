/**
 * M6 documents/design half: design atelier presets, live style preview, comparison contact sheet, reconstruction from
 * an uploaded PDF (A15), packet extras (A25), interview preparation and follow-up drafts (SPEC §17). Synthetic data,
 * scripted mock model, real renderer, real PGlite.
 */
import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { sectionLayoutOf } from '@resume-studio/documents';
import { DomainError, type ResumeDocument } from '@resume-studio/domain';
import { closeRenderer, renderPdf } from '@resume-studio/renderer';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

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
  appId = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  masterId = (await svc.documents.findMaster(demo, DEMO_CANDIDATE_ID))!.id;
}, 120_000);

afterAll(async () => {
  await closeRenderer();
  await close?.();
});

const addProvider = () =>
  svc.providers.create(demo, {
    label: 'Mock provider',
    providerType: 'openai_compatible',
    baseUrl: 'https://llm.example.com/v1',
    model: 'mock-model-a',
    apiKey: 'sk-test-0123456789abcdef',
    dataConsent: true,
  });

// ───────────────────────────── career tools without a provider ─────────────────────────────

describe('career tools: provider missing', () => {
  it('reports a clear unavailable notice and writes nothing', async () => {
    const e = await rejectsWith(svc.career.interviewPrep(demo, appId), 'unavailable');
    expect(e.message).toMatch(/provider/i);
    await rejectsWith(svc.career.followUp(demo, appId, { kind: 'thank_you' }), 'unavailable');
    expect(await svc.career.list(demo, appId)).toEqual([]);
  });
});

// ───────────────────────────── design atelier ─────────────────────────────

describe('design presets and live preview', () => {
  it('saves, updates by name, lists and deletes workspace presets, validating the style', async () => {
    const master = await svc.documents.get(demo, masterId);
    const style = { ...master.content.style, accentColor: '#9A4A2A', templateId: 'index' as const };
    const saved = await svc.design.savePreset(demo, { name: 'Warm index', style });
    expect(saved.id).toBeTruthy();
    const again = await svc.design.savePreset(demo, {
      name: 'warm index',
      style: { ...style, fontSizePt: 11 },
    });
    expect(again.id).toBe(saved.id);
    const list = await svc.design.listPresets(demo);
    expect(list).toHaveLength(1);
    expect(list[0]!.style.fontSizePt).toBe(11);
    await expect(
      svc.design.savePreset(demo, { name: 'Bad', style: { ...style, fontSizePt: 40 } as never }),
    ).rejects.toThrow();
    await svc.design.deletePreset(demo, saved.id);
    expect(await svc.design.listPresets(demo)).toEqual([]);
    await rejectsWith(svc.design.deletePreset(demo, saved.id), 'not_found');
    const viewer: Actor = { ...demo, role: 'viewer' };
    await rejectsWith(svc.design.savePreset(viewer, { name: 'x', style }), 'forbidden');
  });

  it('previews an override style without saving it and lists the token changes', async () => {
    const before = await svc.documents.get(demo, masterId);
    const r = await svc.design.previewStyle(demo, masterId, {
      ...before.content.style,
      templateId: 'contour',
      columns: 2,
      fontSizePt: 9,
    });
    expect(r.pages).toBeGreaterThanOrEqual(1);
    expect(r.html).toContain('rs-tpl-contour');
    expect(r.warnings.join(' ')).toMatch(/two-column/i);
    expect(r.changes.map((c) => c.token)).toEqual(
      expect.arrayContaining(['templateId', 'columns', 'fontSizePt']),
    );
    const after = await svc.documents.get(demo, masterId);
    expect(after.draftHash).toBe(before.draftHash);
    await rejectsWith(svc.design.previewStyle(demo, masterId, { fontSizePt: 99 }), 'validation_failed');
  }, 60_000);
});

describe('section order and visibility preview', () => {
  it('previews a hidden and reordered section layout without saving it', async () => {
    const master = await svc.documents.get(demo, masterId);
    const content = master.content as ResumeDocument;
    const layout = sectionLayoutOf(content);
    const target = content.sections.find((s) => s.id === layout[layout.length - 1]!.id)!;
    const full = await svc.design.previewStyle(demo, masterId, content.style);
    expect(full.html).toContain(target.label);
    const hidden = await svc.design.previewStyle(
      demo,
      masterId,
      content.style,
      layout.map((l) => ({ ...l, hidden: l.id === target.id })),
    );
    expect(hidden.html).not.toContain(`>${target.label}<`);
    expect((await svc.documents.get(demo, masterId)).draftHash).toBe(master.draftHash);
  }, 60_000);
});

describe('comparison contact sheet', () => {
  it('compares versions and template variants with facts, deltas and no score', async () => {
    const v1 = await svc.documents.saveVersion(demo, masterId, 'Before edit');
    const sheet = await svc.design.contactSheet(demo, masterId, {
      variants: [
        { source: { type: 'current' } },
        { source: { type: 'template', templateId: 'index' } },
        { source: { type: 'template', templateId: 'contour' } },
        { source: { type: 'version', versionId: v1.id } },
      ],
    });
    expect(sheet.entries).toHaveLength(4);
    const [cur, idx, contour, ver] = sheet.entries;
    expect(cur!.delta).toBeNull();
    for (const e of sheet.entries) {
      expect(e.html).toContain('class="rs-page"');
      expect(e.pages).toBeGreaterThanOrEqual(1);
      expect(e.parse.expectedTokenCount).toBeGreaterThan(50);
      expect(e.parse.recall).toBeGreaterThanOrEqual(0.98);
      expect(e.evidence.blocks).toBeGreaterThan(0);
    }
    // Template variants change style only: same content, same word count, listed token changes.
    expect(idx!.delta).toMatchObject({ sameContentAsFirst: true, words: 0 });
    expect(idx!.delta!.styleChanges.map((c) => c.token)).toContain('templateId');
    expect(idx!.wordDiff).toBeNull();
    expect(contour!.designWarnings.join(' ')).toMatch(/two-column/i);
    // The saved version equals the current draft here, with a word diff link.
    expect(ver!.wordDiff).toContain(`/documents/${masterId}/compare?from=${v1.id}`);
    expect(JSON.stringify(sheet)).not.toMatch(/"score"|probability|pass rate/i);
    // 2 to 4 variants only.
    await expect(
      svc.design.contactSheet(demo, masterId, { variants: [{ source: { type: 'current' } }] }),
    ).rejects.toThrow();
  }, 120_000);
});

describe('design reconstruction from an uploaded PDF', () => {
  async function originalPdf() {
    const master = await svc.documents.get(demo, masterId);
    const content = structuredClone(master.content) as ResumeDocument;
    content.style = {
      ...content.style,
      paper: 'Letter',
      fontSizePt: 11,
      accentColor: '#9A4A2A',
      headerAlign: 'left',
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
    };
    return (await renderPdf(content)).bytes;
  }

  it('requires consent, accepts PDFs only and stores nothing when refused', async () => {
    const bytes = await originalPdf();
    await rejectsWith(
      svc.design.reconstruct(demo, DEMO_CANDIDATE_ID, { filename: 'cv.pdf', bytes, consent: false }),
      'policy_blocked',
    );
    await rejectsWith(
      svc.design.reconstruct(demo, DEMO_CANDIDATE_ID, {
        filename: 'cv.docx',
        bytes: new TextEncoder().encode('PK\u0003\u0004 not a pdf'),
        consent: true,
      }),
      'unsupported_media_type',
    );
    const sources = (await svc.evidence.listSources(demo, DEMO_CANDIDATE_ID)).filter(
      (s) => s.kind === 'design_reference',
    );
    expect(sources).toHaveLength(0);
  }, 60_000);

  it('stores the file as a source, reports what was not reconstructed and proposes a style (never applies it)', async () => {
    const bytes = await originalPdf();
    const before = await svc.documents.get(demo, masterId);
    const r = await svc.design.reconstruct(demo, DEMO_CANDIDATE_ID, {
      filename: 'My old resume.pdf',
      bytes,
      consent: true,
      documentId: masterId,
      baseRevision: before.draftRevision,
    });
    expect(r.report.proposedStyle).toMatchObject({ paper: 'Letter', fontSizePt: 11 });
    expect(r.report.proposedStyle.accentColor?.toUpperCase()).toBe('#9A4A2A');
    expect(r.report.unsupported.length).toBeGreaterThan(0);
    expect(r.styleChanges.map((c) => c.token)).toEqual(expect.arrayContaining(['paper', 'fontSizePt']));
    expect(r.proposalId).toBeTruthy();

    // A pending setStyle proposal exists; the document itself is unchanged.
    const p = await svc.documents.getProposal(demo, r.proposalId!);
    expect(p.status).toBe('pending');
    expect((p.operations as Array<{ op: string }>)[0]!.op).toBe('setStyle');
    const after = await svc.documents.get(demo, masterId);
    expect(after.draftHash).toBe(before.draftHash);
    expect(after.content.style.paper).toBe(before.content.style.paper);

    // The original file is stored unchanged as a design_reference source; the same file is not stored twice.
    const sources = (await svc.evidence.listSources(demo, DEMO_CANDIDATE_ID)).filter(
      (s) => s.kind === 'design_reference',
    );
    expect(sources).toHaveLength(1);
    const again = await svc.design.reconstruct(demo, DEMO_CANDIDATE_ID, {
      filename: 'My old resume.pdf',
      bytes,
      consent: true,
    });
    expect(again.sourceId).toBe(r.sourceId);
    expect(
      (await svc.evidence.listSources(demo, DEMO_CANDIDATE_ID)).filter((s) => s.kind === 'design_reference'),
    ).toHaveLength(1);

    // Accepting the proposal in the review tray applies the style.
    const resolved = await svc.documents.resolveProposal(demo, r.proposalId!, {
      accept: [0],
      baseRevision: before.draftRevision,
    });
    expect(resolved.status).not.toBe('stale');
    expect((await svc.documents.get(demo, masterId)).content.style.paper).toBe('Letter');
  }, 120_000);

  it('never mixes candidates: another candidate cannot propose onto this document', async () => {
    const bytes = await originalPdf();
    const doc = await svc.documents.get(demo, masterId);
    const e = await rejectsWith(
      svc.design.reconstruct(demo, DEMO_CANDIDATE_B_ID, {
        filename: 'cv.pdf',
        bytes,
        consent: true,
        documentId: masterId,
        baseRevision: doc.draftRevision,
      }),
      'not_found',
    );
    expect(e.message).toMatch(/not found/i);
    const scopedB: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.design.previewStyle(scopedB, masterId, doc.content.style), 'not_found');
  }, 60_000);
});

// ───────────────────────────── interview prep and follow-up drafts ─────────────────────────────

describe('interview preparation (grounded in confirmed claims only)', () => {
  let ragClaim: string;
  let evalClaim: string;

  it('keeps grounded talking points, drops ungrounded ones and states gaps instead of inventing', async () => {
    await addProvider();
    const claims = (await svc.jobs.candidateContext(demo, appId)).claims;
    ragClaim = claims.find((c) => /document question-answering service/.test(c.valueText))!.id;
    evalClaim = claims.find((c) => /offline evaluation harness/.test(c.valueText))!.id;
    script = scriptedModel([
      JSON.stringify({
        summary: 'Likely questions follow the retrieval and evaluation requirements.',
        questions: [
          {
            question: 'Walk me through the document question-answering service you built.',
            category: 'technical',
            why: 'The posting asks for production retrieval experience.',
            requirementIds: ['not-a-real-requirement'],
            talkingPoints: [
              { text: 'Designed and built a document question-answering service.', claimIds: [ragClaim] },
              { text: 'Served 9,999,999 daily users with zero downtime.', claimIds: [ragClaim] },
              {
                text: 'Led a team of fifteen engineers.',
                claimIds: ['00000000-0000-4000-8000-0000000000aa'],
              },
            ],
            starPrompt: 'What was the hardest retrieval failure and how did you detect it?',
            gapNote: '',
          },
          {
            question: 'Describe your Kubernetes operations experience.',
            category: 'gap',
            why: 'The posting mentions orchestration.',
            requirementIds: [],
            talkingPoints: [],
            starPrompt: '',
            gapNote: '',
          },
          {
            question: 'How do you evaluate retrieval quality?',
            category: 'technical',
            why: 'Evaluation is a stated requirement.',
            requirementIds: [],
            talkingPoints: [{ text: 'Introduced an offline evaluation harness.', claimIds: [evalClaim] }],
            starPrompt: '',
            gapNote: '',
          },
        ],
        gapsToPrepare: ['Kubernetes is not in the confirmed evidence.'],
      }),
    ]);
    const note = await svc.career.interviewPrep(demo, appId, { focus: 'panel with the engineering lead' });
    expect(note.kind).toBe('interview_prep');
    expect(note.status).toBe('draft');
    const body = note.body as {
      questions: Array<{
        talkingPoints: Array<{ text: string; claimIds: string[] }>;
        gapNote: string;
        requirementIds: string[];
      }>;
      droppedTalkingPoints: number;
    };
    const q0 = body.questions[0]!;
    expect(q0.talkingPoints.map((t) => t.text)).toEqual([
      'Designed and built a document question-answering service.',
    ]);
    expect(q0.requirementIds).toEqual([]); // unknown requirement ids are dropped
    expect(body.droppedTalkingPoints).toBe(2);
    expect(body.questions[1]!.talkingPoints).toEqual([]);
    expect(body.questions[1]!.gapNote).toMatch(/no confirmed evidence/i);
    expect(body.questions[2]!.talkingPoints[0]!.claimIds).toEqual([evalClaim]);
    expect(note.grounding.map((f) => f.code)).toEqual(
      expect.arrayContaining(['uncited_talking_point', 'ungrounded_number']),
    );
    // The prompt carried only this candidate's confirmed claims and the job, never another candidate.
    expect(script.prompts()[0]).toContain(ragClaim);
    // The built-in story-bank skill guides this operation like it guides a workflow step.
    expect(script.prompts()[0]).toContain('interview-story-bank');
    expect(script.prompts()[0]).not.toMatch(/Marguerite|\bcandidate b\b/i); // skill text says "candidate built"
    // Stored as a draft note and listed.
    const listed = await svc.career.list(demo, appId, 'interview_prep');
    expect(listed.map((n) => n.id)).toEqual([note.id]);
    expect(listed[0]!.stale).toBe(false);
  }, 60_000);

  it('is scoped: a token limited to another candidate cannot read or generate', async () => {
    const scopedB: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await rejectsWith(svc.career.interviewPrep(scopedB, appId), 'not_found');
    await rejectsWith(svc.career.list(scopedB, appId), 'not_found');
    const note = (await svc.career.list(demo, appId))[0]!;
    await rejectsWith(svc.career.get(scopedB, note.id), 'not_found');
    await rejectsWith(svc.career.interviewPrep({ ...demo, role: 'viewer' }, appId), 'forbidden');
  });
});

describe('follow-up drafts (copy only, never sent)', () => {
  it('drafts a thank-you from the details the user typed, with a host-owned greeting', async () => {
    script = scriptedModel([
      JSON.stringify({
        subject: 'Thank you for the conversation',
        paragraphs: [
          {
            text: 'Thank you for speaking with me about the Applied AI Engineer role at Lumenvale Analytics.',
            claimIds: [],
          },
          { text: 'I enjoyed discussing the evaluation pipeline you mentioned.', claimIds: [] },
        ],
        openQuestions: [],
      }),
    ]);
    const note = await svc.career.followUp(demo, appId, {
      kind: 'thank_you',
      recipientName: 'Jordan Reyes',
      details: 'We discussed the evaluation pipeline on Tuesday.',
    });
    const body = note.body as { greeting: string; notSent: boolean; signature: string; subject: string };
    expect(body.greeting).toBe('Hello Jordan Reyes,');
    expect(body.notSent).toBe(true);
    expect(body.signature.length).toBeGreaterThan(1);
    expect(note.hasBlockers).toBe(false);
    expect(script.prompts()[0]).toContain('We discussed the evaluation pipeline on Tuesday.');
    expect(script.prompts()[0]).toContain('follow-up-writer');
    expect(JSON.stringify(body)).not.toMatch(/sent at|scheduled/i);
  }, 60_000);

  it('flags invented facts and placeholders as blockers and uses a neutral greeting without a recipient', async () => {
    script = scriptedModel([
      JSON.stringify({
        subject: 'Following up',
        paragraphs: [
          { text: 'As we agreed, I will start on 14 January with a 40% raise [confirm].', claimIds: [] },
        ],
        openQuestions: ['What did you discuss?'],
      }),
    ]);
    const note = await svc.career.followUp(demo, appId, { kind: 'follow_up' });
    expect((note.body as { greeting: string }).greeting).toBe('Hello,');
    expect(note.hasBlockers).toBe(true);
    expect(note.grounding.map((f) => f.code)).toEqual(
      expect.arrayContaining(['ungrounded_number', 'placeholder_left']),
    );
    const all = await svc.career.list(demo, appId, 'follow_up');
    expect(all).toHaveLength(2);
    await svc.career.remove(demo, note.id);
    expect(await svc.career.list(demo, appId, 'follow_up')).toHaveLength(1);
    await rejectsWith(svc.career.get(demo, note.id), 'not_found');
  }, 60_000);
});

// ───────────────────────────── packet extras (A25) ─────────────────────────────

describe('packet extras', () => {
  it('previews file names before building, keeping the internal checklist out of the ZIP list', async () => {
    const r = await svc.packetExtras.namingPreview(demo, appId, { combinedPdf: false });
    expect(r.zipName).toMatch(/^[A-Za-z0-9_.-]+_Application_Packet_v1\.zip$/);
    const resume = r.files.filter((f) => f.kind === 'resume');
    expect(resume.map((f) => f.format).sort()).toEqual(['docx', 'pdf']);
    for (const f of r.files) {
      expect(f.name).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(f.name).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
    expect(r.internalOnly[0]!.name).toMatch(/INTERNAL_checklist/);
    expect(r.files.map((f) => f.name)).not.toContain(r.internalOnly[0]!.name);
  }, 60_000);

  it('produces an internal checklist as Markdown and PDF with an internal-only notice', async () => {
    const md = await svc.packetExtras.internalChecklist(demo, appId, 'md');
    expect(md.filename).toMatch(/INTERNAL_checklist.*\.md$/);
    const text = new TextDecoder().decode(md.bytes);
    expect(text).toContain('INTERNAL');
    expect(text).toMatch(/Approvals/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4/); // no internal ids
    const pdf = await svc.packetExtras.internalChecklist(demo, appId, 'pdf');
    expect(new TextDecoder('latin1').decode(pdf.bytes.slice(0, 5))).toBe('%PDF-');
    expect(pdf.contentType).toBe('application/pdf');
  }, 60_000);

  it('refuses a combined PDF until the resume and letter are both approved', async () => {
    await rejectsWith(svc.packetExtras.combinedPdf(demo, appId), 'policy_blocked');
  }, 60_000);
});

describe('packet extras: combined resume + letter PDF', () => {
  it('merges the approved resume and letter, and the ZIP can include it; the checklist stays out', async () => {
    const ensured = await svc.copilot.letter.ensure(demo, appId);
    const letterId = ensured.documentId;
    const cur = await svc.documents.get(demo, letterId);
    const content = structuredClone(cur.content) as {
      body: Array<{ id: string; kind: string; text: string; claimIds: string[] }>;
      salutation: string;
    };
    content.salutation = 'Dear Hiring Team,';
    content.body = [
      {
        id: 'lp1',
        kind: 'paragraph',
        text: 'I am applying for the Applied AI Engineer role at Lumenvale Analytics, which builds retrieval-based assistants.',
        claimIds: [],
      },
      {
        id: 'lp2',
        kind: 'paragraph',
        text: 'At Harbourline Freight I designed and built a document question-answering service using FastAPI, PostgreSQL with pgvector and a hybrid BM25 + vector retriever.',
        claimIds: [],
      },
    ];
    await svc.documents.saveDraft(demo, letterId, { content: content as never, revision: cur.draftRevision });
    for (const id of [masterId, letterId]) {
      const d = await svc.documents.get(demo, id);
      await svc.documents.approve(demo, id, d.draftRevision);
    }
    const pre = await svc.copilot.packet.preflight(demo, appId);
    expect(pre.reasons).toEqual([]);

    const merged = await svc.packetExtras.combinedPdf(demo, appId);
    expect(merged.filename).toMatch(/_Application_v\d+\.pdf$/);
    expect(merged.pages).toBeGreaterThanOrEqual(2);
    expect(new TextDecoder('latin1').decode(merged.bytes.slice(0, 5))).toBe('%PDF-');
    const preview = await svc.packetExtras.namingPreview(demo, appId, { combinedPdf: true });
    expect(preview.files.some((f) => f.kind === 'combined')).toBe(true);

    const { bytes } = await svc.copilot.packet.build(demo, appId, { combinedPdf: true });
    const { listZipEntries } = await import('./zip');
    const names = listZipEntries(bytes).map((e) => e.name);
    expect(names.some((n) => /_Application_v1\.pdf$/.test(n))).toBe(true);
    expect(names.some((n) => /INTERNAL|checklist/i.test(n))).toBe(false);
  }, 180_000);
});
