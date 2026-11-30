import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { listBlocks } from '@resume-studio/documents';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const closers: Array<() => Promise<void>> = [];
let svc: Services;
let demo: Actor;
let script: ScriptedModel;
let docId: string;
let docRevision: number;
let blockId: string;
let blockText: string;
let claimId: string;
let applicationId: string;

async function boot(withProvider: boolean) {
  const h = await createTestDb();
  closers.push(h.close);
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  const s = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    runs: { adapterOptions: { modelFactory: () => script.model }, heartbeatMs: 25 },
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

async function drain(max = 10) {
  for (let i = 0; i < max; i++) if (!(await svc.runs.processOne('w1'))) break;
}

beforeAll(async () => {
  ({ s: svc, actor: demo } = await boot(true));
  const docs = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_ID });
  const d = await svc.documents.get(demo, docs.find((x) => x.kind === 'resume')!.id);
  docId = d.id;
  docRevision = d.draftRevision;
  const target = listBlocks(d.content).find(
    (b) => !b.effectiveLocked && b.block.text.length > 20 && !/\d/.test(b.block.text),
  )!;
  blockId = target.block.id;
  blockText = target.block.text;
  claimId = (await svc.evidence.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 5 }))
    .items[0]!.id;
  applicationId = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
}, 120_000);
afterAll(async () => {
  for (const c of closers) await c();
});
beforeEach(() => {
  script = scriptedModel(['Your backend experience is well supported by the confirmed claims.']);
});

describe('persistent copilot chat', () => {
  it('stores the user message, runs on the candidate context only, stores the reply once', async () => {
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID });
    const sent = await svc.conversations.postMessage(demo, conv.id, {
      content: 'What does my evidence say about backend work?',
    });
    expect(sent.run?.id).toBeTruthy();
    expect(sent.notice).toBeNull();

    const mid = await svc.conversations.get(demo, conv.id);
    expect(mid.pending).toMatchObject({ runId: sent.run?.id });
    expect(mid.messages.map((m) => m.role)).toEqual(['user']);

    await drain();
    const done = await svc.conversations.get(demo, conv.id);
    const again = await svc.conversations.get(demo, conv.id);
    expect(done.pending).toBeNull();
    expect(done.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(again.messages).toHaveLength(2);
    expect(done.messages[1]?.content.text).toContain('backend experience');
    expect(done.messages[1]).toMatchObject({ runId: sent.run?.id, provider: 'Mock provider · mock-model-a' });
    expect(done.conversation.title).toMatch(/^What does my evidence/);

    // Only the selected candidate's context reached the model.
    const prompt = script.prompts().join('\n');
    const others = (await svc.candidates.list(demo)).filter((c) => c.id !== DEMO_CANDIDATE_ID);
    expect(others.length).toBeGreaterThan(0);
    for (const o of others) expect(prompt).not.toContain(o.displayName);
  });

  it('refuses a second message while a reply is pending, then continues with history as context', async () => {
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID });
    await svc.conversations.postMessage(demo, conv.id, { content: 'First question' });
    await expect(svc.conversations.postMessage(demo, conv.id, { content: 'Second' })).rejects.toMatchObject({
      code: 'conflict',
    });
    await drain();
    await svc.conversations.postMessage(demo, conv.id, { content: 'Follow-up question' });
    await drain();
    expect(script.prompts().at(-1)).toContain('First question');
    const { messages } = await svc.conversations.get(demo, conv.id);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
  });

  it('records cancelled runs as a visible system message', async () => {
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID });
    const sent = await svc.conversations.postMessage(demo, conv.id, { content: 'Cancel me' });
    await svc.runs.cancel(demo, sent.run?.id as string);
    const { messages, pending } = await svc.conversations.get(demo, conv.id);
    expect(pending).toBeNull();
    expect(messages.at(-1)).toMatchObject({ role: 'system', content: { kind: 'run_error' } });
  });

  it('keeps conversations inside candidate scope and workspace', async () => {
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID });
    const scoped: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_B_ID] };
    await expect(svc.conversations.get(scoped, conv.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(svc.conversations.postMessage(scoped, conv.id, { content: 'hi' })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(svc.conversations.create(scoped, { candidateId: DEMO_CANDIDATE_ID })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(
      svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_B_ID, applicationId }),
    ).rejects.toMatchObject({ code: 'not_found' });
    const viewer: Actor = { ...demo, role: 'viewer' };
    await expect(svc.conversations.postMessage(viewer, conv.id, { content: 'hi' })).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('explains unavailable shortcuts without starting a run', async () => {
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID });
    const a = await svc.conversations.postMessage(demo, conv.id, { content: '/letter for this job' });
    expect(a.run).toBeNull();
    expect(a.notice?.content).toMatchObject({ kind: 'notice', code: 'shortcut_unavailable' });
    const b = await svc.conversations.postMessage(demo, conv.id, { content: '/analyze' });
    expect(b.notice?.content.code).toBe('needs_application');
    const c = await svc.conversations.postMessage(demo, conv.id, { content: '/edit tighten' });
    expect(c.notice?.content.code).toBe('needs_document');
  });

  it('turns an /edit into a pending proposal and never touches the document', async () => {
    script = scriptedModel([
      JSON.stringify({
        summary: 'Tighten wording',
        edits: [
          {
            blockId,
            text: `${blockText} Focused on evidence-led delivery.`,
            rationale: 'Uses the claim.',
            claimIds: [claimId],
          },
        ],
      }),
    ]);
    const conv = await svc.conversations.create(demo, { candidateId: DEMO_CANDIDATE_ID, applicationId });
    const sent = await svc.conversations.postMessage(demo, conv.id, {
      content: '/edit make this block tighter',
      documentId: docId,
    });
    expect(sent.run).not.toBeNull();
    await drain();
    const { messages } = await svc.conversations.get(demo, conv.id);
    const reply = messages.at(-1)!;
    expect(reply.role).toBe('assistant');
    expect(reply.content.proposalIds).toHaveLength(1);
    const after = await svc.documents.get(demo, docId);
    expect(after.draftRevision).toBe(docRevision);
    const prop = (await svc.documents.listProposals(demo, docId)).find(
      (p) => p.id === reply.content.proposalIds?.[0],
    );
    expect(prop?.status).toBe('pending');
  });

  it('stays readable with a notice when no provider is configured', async () => {
    const { s, actor } = await boot(false);
    const conv = await s.conversations.create(actor, { candidateId: DEMO_CANDIDATE_ID });
    const sent = await s.conversations.postMessage(actor, conv.id, { content: 'Hello copilot' });
    expect(sent.run).toBeNull();
    expect(sent.notice?.content).toMatchObject({ kind: 'notice', code: 'no_provider' });
    expect(sent.notice?.content.text).toMatch(/MCP/);
    const got = await s.conversations.get(actor, conv.id);
    expect(got.messages.map((m) => m.role)).toEqual(['user', 'system']);
    const renamed = await s.conversations.update(actor, conv.id, { title: 'Notes', archived: true });
    expect(renamed).toMatchObject({ title: 'Notes', archived: true });
    await expect(s.conversations.postMessage(actor, conv.id, { content: 'x' })).rejects.toMatchObject({
      code: 'conflict',
    });
  }, 120_000);
});
