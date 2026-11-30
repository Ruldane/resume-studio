import { randomBytes } from 'node:crypto';
import { type ScriptedModel, scriptedModel } from '@resume-studio/ai/testing';
import { questions } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { sniffImageType } from './question-import';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let applicationId: string;
let script: ScriptedModel;
let providerId: string;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
const b64 = PNG.toString('base64');
const EXTRACTED = JSON.stringify({
  unreadable: false,
  questions: [
    { text: 'Why do you want to work at Acme? (max 500 characters)', required: true },
    { text: 'Are you legally authorised to work in the EU?', required: true },
  ],
  notes: [],
});

const countQuestions = async () => (await svc.db.select().from(questions)).length;
const input = (extra: Record<string, unknown> = {}) => ({
  applicationId,
  consent: true,
  mediaType: 'image/png' as const,
  dataBase64: b64,
  ...extra,
});

async function setProvider(settings: { supportsVision?: boolean }, dataConsent = true) {
  await svc.providers.update(owner, providerId, { settings, dataConsent });
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    runs: { adapterOptions: { modelFactory: () => script.model } },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  providerId = (
    await svc.providers.create(owner, {
      label: 'Vision provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'm',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    })
  ).id;
  applicationId = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
}, 120_000);
afterAll(async () => {
  await close?.();
});
beforeEach(async () => {
  script = scriptedModel([EXTRACTED]);
  await setProvider({ supportsVision: true });
});

describe('consented screenshot import of application questions', () => {
  it('refuses without explicit consent: no provider call, nothing stored', async () => {
    const before = await countQuestions();
    await expect(svc.questionImport.extract(owner, input({ consent: false }))).rejects.toMatchObject({
      code: 'policy_blocked',
    });
    expect(script.calls()).toBe(0);
    expect(await countQuestions()).toBe(before);
  });

  it('refuses when the default provider does not declare vision support', async () => {
    await setProvider({ supportsVision: false });
    const before = await countQuestions();
    const err = await svc.questionImport.extract(owner, input()).catch((e) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).details).toMatchObject({ reason: 'no_vision' });
    expect(script.calls()).toBe(0);
    expect(await countQuestions()).toBe(before);
  });

  it('refuses when data sharing is off for the provider', async () => {
    await setProvider({ supportsVision: true }, false);
    await expect(svc.questionImport.extract(owner, input())).rejects.toMatchObject({
      code: 'policy_blocked',
    });
    expect(script.calls()).toBe(0);
  });

  it('rejects files that are not the declared image type (magic bytes) and oversized files', async () => {
    await expect(
      svc.questionImport.extract(
        owner,
        input({ dataBase64: Buffer.from('<html>not an image</html>').toString('base64') }),
      ),
    ).rejects.toMatchObject({ code: 'unsupported_media_type' });
    expect(sniffImageType(new Uint8Array(PNG))).toBe('image/png');
    const big = Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]).toString('base64');
    await expect(svc.questionImport.extract(owner, input({ dataBase64: big }))).rejects.toMatchObject({
      code: 'payload_too_large',
    });
    expect(script.calls()).toBe(0);
  });

  it('extracts the exact wording for confirmation and stores nothing', async () => {
    const before = await countQuestions();
    const r = await svc.questionImport.extract(owner, input());
    expect(r.stored).toBe(false);
    expect(r.questions.map((q) => q.text)).toEqual([
      'Why do you want to work at Acme? (max 500 characters)',
      'Are you legally authorised to work in the EU?',
    ]);
    expect(script.calls()).toBe(1);
    expect(script.prompts()[0]).toMatch(/file|image/i); // the image part was sent
    expect(await countQuestions()).toBe(before);
  });

  it('confirmed text goes through the same classify pipeline as pasted questions (limits, sensitivity)', async () => {
    const r = await svc.questionImport.extract(owner, input());
    const done = await svc.questionImport.confirm(owner, { applicationId, text: r.text });
    expect(done.created).toBe(2);
    const sponsorship = done.items.find((q) => /authorised/.test(q.originalText));
    expect(sponsorship).toBeTruthy();
    expect(sponsorship?.sensitivity).not.toBe('normal');
    const why = done.items.find((q) => /Why do you want/.test(q.originalText));
    expect(why?.limits?.maxChars).toBe(500);
  });

  it('reports an unreadable screenshot without storing anything', async () => {
    script = scriptedModel([JSON.stringify({ unreadable: true, questions: [], notes: ['blurry'] })]);
    const before = await countQuestions();
    const r = await svc.questionImport.extract(owner, input());
    expect(r.unreadable).toBe(true);
    expect(r.questions).toEqual([]);
    expect(await countQuestions()).toBe(before);
  });
});
