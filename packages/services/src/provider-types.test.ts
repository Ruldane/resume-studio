import { randomBytes } from 'node:crypto';
import { chatCompletion, chatCompletionStream, scriptedFetch } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { createSecretBox } from '@resume-studio/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let fetchLog: ReturnType<typeof scriptedFetch>['log'];

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  const sf = scriptedFetch([
    chatCompletion('pong'),
    chatCompletionStream(['1 2', ' 3']),
    chatCompletion('{"ok":true,"word":"pong"}'),
  ]);
  fetchLog = sf.log;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    providers: { allowLocalHosts: 'localhost:11434', adapterOptions: { fetch: sf.fetch } },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('Ollama, Gemini and OpenRouter providers (service level)', () => {
  it('Gemini and OpenRouter need a key; Ollama needs none but only on an allow-listed local host', async () => {
    for (const providerType of ['gemini', 'openrouter'] as const) {
      await expect(
        svc.providers.create(owner, { label: providerType, providerType, model: 'm' }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
      const ok = await svc.providers.create(owner, {
        label: providerType,
        providerType,
        model: 'm',
        apiKey: 'key-0123456789',
      });
      expect(ok.providerType).toBe(providerType);
      expect(ok.keyHint).toBeTruthy();
    }
    const ollama = await svc.providers.create(owner, {
      label: 'Local Ollama',
      providerType: 'ollama',
      model: 'llama-configured',
      settings: { supportsVision: true },
    });
    expect(ollama.hasKey).toBe(false);
    expect(ollama.settings.supportsVision).toBe(true);
    await expect(
      svc.providers.create(owner, {
        label: 'Elsewhere',
        providerType: 'ollama',
        model: 'm',
        baseUrl: 'http://127.0.0.1:9999/v1',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('the capability test runs against the local endpoint, keeps vision untested and never calls a real provider', async () => {
    const [ollama] = (await svc.providers.list(owner)).filter((p) => p.providerType === 'ollama');
    const report = await svc.providers.test(owner, ollama!.id);
    expect(report.ok).toBe(true);
    expect(report.vision).toBe('untested');
    expect(report.structuredOutput).toBe('validated-fallback');
    expect(fetchLog.urls.every((u) => u.startsWith('http://localhost:11434/v1/'))).toBe(true);
  });
});
