import { createTestDb } from '@resume-studio/db/testing';
import { DomainError, type ResumeDocument } from '@resume-studio/domain';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  return e as DomainError;
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('auth', () => {
  it('requires setup until a private owner exists, then refuses a second setup', async () => {
    expect(await svc.auth.needsSetup()).toBe(true);
    await svc.auth.setupOwner({
      email: 'owner@example.test',
      password: 'correct horse battery',
      displayName: 'Owner',
      workspaceName: 'Private',
    });
    expect(await svc.auth.needsSetup()).toBe(false);
    await rejectsWith(
      svc.auth.setupOwner({
        email: 'x@example.test',
        password: 'another long password',
        displayName: 'X',
        workspaceName: 'X',
      }),
      'forbidden',
    );
  });

  it('logs in with the right password only and resolves/clears the session', async () => {
    await rejectsWith(
      svc.auth.login({ email: 'owner@example.test', password: 'wrong password' }),
      'unauthenticated',
    );
    await rejectsWith(
      svc.auth.login({ email: 'nobody@example.test', password: 'whatever' }),
      'unauthenticated',
    );
    const s = await svc.auth.login({ email: 'OWNER@example.test', password: 'correct horse battery' });
    const actor = await svc.auth.resolveSession(s.token);
    expect(actor).toMatchObject({ kind: 'user', role: 'owner', isDemo: false });
    await svc.auth.logout(s.token);
    expect(await svc.auth.resolveSession(s.token)).toBeNull();
    expect(await svc.auth.resolveSession('forged-token')).toBeNull();
  });

  it('keeps the private workspace and the demo workspace separate', async () => {
    const s = await svc.auth.login({ email: 'owner@example.test', password: 'correct horse battery' });
    const owner = (await svc.auth.resolveSession(s.token))!;
    expect(await svc.candidates.list(owner)).toEqual([]);
    await rejectsWith(svc.candidates.get(owner, DEMO_CANDIDATE_ID), 'not_found');
  });
});

describe('candidate isolation (A03)', () => {
  it('a candidate-scoped actor cannot read another candidate or their documents', async () => {
    const scoped: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_ID] };
    await rejectsWith(svc.candidates.get(scoped, DEMO_CANDIDATE_B_ID), 'not_found');
    const docsB = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_B_ID });
    expect(docsB.length).toBeGreaterThan(0);
    await rejectsWith(svc.documents.get(scoped, docsB[0]!.id), 'not_found');
    const visible = await svc.documents.list(scoped);
    expect(visible.every((d) => d.candidateId === DEMO_CANDIDATE_ID)).toBe(true);
  });

  it('refuses to save one candidate’s content into another candidate’s document', async () => {
    const [docA] = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_ID });
    const [docB] = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_B_ID });
    const a = await svc.documents.get(demo, docA!.id);
    const b = await svc.documents.get(demo, docB!.id);
    await rejectsWith(
      svc.documents.saveDraft(demo, b.id, { content: a.content, revision: b.draftRevision }),
      'forbidden',
    );
  });
});

describe('document drafts, versions and the approval gate', () => {
  let docId: string;
  let base: ResumeDocument;
  let rev: number;

  beforeAll(async () => {
    const [d] = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_ID });
    const full = await svc.documents.get(demo, d!.id);
    docId = full.id;
    base = full.content as ResumeDocument;
    rev = full.draftRevision;
  });

  it('autosaves with optimistic concurrency and rejects a stale revision', async () => {
    const next = structuredClone(base);
    next.summary[0]!.text = `${next.summary[0]!.text} (edited)`;
    const saved = await svc.documents.saveDraft(demo, docId, { content: next, revision: rev });
    expect(saved.draftRevision).toBe(rev + 1);
    await rejectsWith(
      svc.documents.saveDraft(demo, docId, { content: base, revision: rev }),
      'stale_revision',
    );
    rev = saved.draftRevision;
  });

  it('restoring a version creates a new revision instead of rewriting history', async () => {
    const versions = await svc.documents.listVersions(demo, docId);
    const v1 = versions.at(-1)!;
    const restored = await svc.documents.restore(demo, docId, v1.id);
    expect(restored.draftRevision).toBe(rev + 1);
    expect((restored.content as ResumeDocument).summary[0]!.text).toBe(base.summary[0]!.text);
    expect((await svc.documents.listVersions(demo, docId)).length).toBeGreaterThan(versions.length - 1);
    rev = restored.draftRevision;
  });

  it('blocks approval while a draft prompt remains, before anything is rendered', async () => {
    const next = structuredClone(base);
    next.summary[0]!.text = '[Draft prompt] Describe your strongest relevant project.';
    const saved = await svc.documents.saveDraft(demo, docId, { content: next, revision: rev });
    rev = saved.draftRevision;
    const e = await rejectsWith(svc.documents.approve(demo, docId, rev), 'policy_blocked');
    expect(JSON.stringify(e.details)).toContain('draft_prompt_remaining');
  });

  it('blocks a final export of an unapproved draft', async () => {
    await rejectsWith(svc.documents.export(demo, docId, { format: 'txt', final: true }), 'policy_blocked');
  });

  it('exports a plain-text draft artifact with a sanitised filename and stores it', async () => {
    const out = await svc.documents.export(demo, docId, { format: 'txt', final: false });
    expect(out.artifact.approval).toBe('draft');
    expect(out.artifact.filename).toMatch(/^Avery_Lindqvist_.*\.txt$/);
    const dl = await svc.documents.downloadArtifact(demo, out.artifact.id);
    expect(new TextDecoder().decode(dl.bytes)).toContain('Avery Lindqvist');
  });

  it('applies an accepted proposal atomically and refuses a stale one', async () => {
    const cur = await svc.documents.get(demo, docId);
    const content = cur.content as ResumeDocument;
    const blk = content.sections[0]!.entries[0]!.bullets[0]!;
    const { blockHash } = await import('@resume-studio/documents');
    const p = await svc.documents.createProposal(demo, docId, {
      baseRevision: cur.draftRevision,
      origin: 'user',
      summary: 'Tighten first point',
      operations: [
        {
          op: 'replaceText',
          blockId: blk.id,
          oldHash: blockHash(blk),
          text: 'Designed a document question-answering service.',
          rationale: 'Shorter lead.',
        },
      ],
    });
    const stale = await svc.documents.createProposal(demo, docId, {
      baseRevision: cur.draftRevision,
      origin: 'user',
      summary: 'Conflicting edit',
      operations: [
        {
          op: 'replaceText',
          blockId: blk.id,
          oldHash: blockHash(blk),
          text: 'Something else.',
          rationale: 'Conflicting.',
        },
      ],
    });
    const r = await svc.documents.resolveProposal(demo, p.id, {
      accept: [0],
      baseRevision: cur.draftRevision,
    });
    expect(r.status).toBe('applied');
    expect((r.document.content as ResumeDocument).sections[0]!.entries[0]!.bullets[0]!.text).toBe(
      'Designed a document question-answering service.',
    );
    await rejectsWith(
      svc.documents.resolveProposal(demo, stale.id, { accept: [0], baseRevision: cur.draftRevision }),
      'stale_revision',
    );
    // Rejecting never changes the document, so a stale (or outdated) proposal can always be dismissed.
    const after = await svc.documents.get(demo, docId);
    const rej = await svc.documents.resolveProposal(demo, stale.id, {
      accept: [],
      baseRevision: after.draftRevision,
    });
    expect(rej.status).toBe('rejected');
    expect((await svc.documents.get(demo, docId)).draftRevision).toBe(after.draftRevision);
  });
});
