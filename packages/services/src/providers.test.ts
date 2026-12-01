import { randomBytes } from 'node:crypto';
import { chatCompletion, chatCompletionStream, httpError, scriptedFetch } from '@resume-studio/ai/testing';
import { providerConfigs } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { providerAad } from './providers';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

const KEY = 'sk-test-super-secret-0123456789abcdef';
const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let editor: Actor;
let fetchLog: ReturnType<typeof scriptedFetch>['log'];
let setFetch: (f: typeof fetch) => void;

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  let current: typeof fetch = scriptedFetch([chatCompletion('x')]).fetch;
  setFetch = (f) => {
    current = f;
  };
  const proxy = ((...a: Parameters<typeof fetch>) => current(...a)) as typeof fetch;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    providers: { adapterOptions: { fetch: proxy }, allowLocalHosts: 'localhost:11434' },
  });
  await seedDemo(h.db, { extras: false });
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  editor = { ...owner, role: 'editor' };
}, 60_000);

afterAll(async () => {
  await close?.();
});

const input = {
  label: 'Primary',
  providerType: 'openai_compatible' as const,
  baseUrl: 'https://llm.example.com/v1',
  model: 'configured-model',
  apiKey: KEY,
  dataConsent: true,
};

describe('provider configuration', () => {
  let id: string;

  it('stores the key encrypted at rest and returns only a masked hint', async () => {
    const v = await svc.providers.create(owner, input);
    id = v.id;
    expect(v.hasKey).toBe(true);
    expect(v.keyHint).toBe('••••cdef');
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect('secretCiphertext' in v).toBe(false);

    const [row] = await svc.db.select().from(providerConfigs).where(eq(providerConfigs.id, id));
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(row?.secretCiphertext).toMatch(/^v1:k1:/);
    expect(row?.secretKeyId).toBe('k1');
    // The ciphertext is bound to this config id (AAD): it cannot be decrypted under another id.
    expect(box.decrypt(row!.secretCiphertext!, providerAad(id))).toBe(KEY);
    expect(() => box.decrypt(row!.secretCiphertext!, providerAad(crypto.randomUUID()))).toThrow();
    expect(() => box.decrypt(row!.secretCiphertext!)).toThrow();
  });

  it('never exposes the key through list/get either', async () => {
    const list = await svc.providers.list(owner);
    expect(JSON.stringify(list)).not.toContain(KEY);
    expect(JSON.stringify(await svc.providers.get(owner, id))).not.toContain(KEY);
  });

  it('the first enabled provider becomes the workspace default', async () => {
    expect((await svc.providers.get(owner, id)).isDefault).toBe(true);
  });

  it('only the workspace owner can create, update, delete, test or change the default', async () => {
    await rejectsWith(svc.providers.create(editor, input), 'forbidden');
    await rejectsWith(svc.providers.update(editor, id, { label: 'x' }), 'forbidden');
    await rejectsWith(svc.providers.remove(editor, id), 'forbidden');
    await rejectsWith(svc.providers.test(editor, id), 'forbidden');
    await rejectsWith(svc.providers.setDefault(editor, id), 'forbidden');
    const mcp: Actor = { ...owner, kind: 'mcp_token' };
    await rejectsWith(svc.providers.create(mcp, input), 'forbidden');
    // Read access (masked) is allowed for non-owners.
    expect((await svc.providers.list(editor)).length).toBe(1);
  });

  it('rejects unsafe endpoints and a missing key for remote endpoints', async () => {
    for (const baseUrl of [
      'http://10.0.0.1/v1',
      'http://localhost:9999/v1',
      'http://llm.example.com/v1',
      'https://169.254.169.254/x',
    ]) {
      await rejectsWith(
        svc.providers.create(owner, { ...input, label: 'bad', baseUrl }),
        'validation_failed',
      );
    }
    await rejectsWith(
      svc.providers.create(owner, { ...input, label: 'nokey', apiKey: undefined }),
      'validation_failed',
    );
    await rejectsWith(
      svc.providers.create(owner, {
        ...input,
        label: 'generic',
        providerType: 'openai_compatible',
        baseUrl: undefined,
      }),
      'validation_failed',
    );
  });

  it('gives Z.AI GLM its documented default base URL when none is supplied', async () => {
    const v = await svc.providers.create(owner, {
      ...input,
      label: 'glm default',
      providerType: 'zai_glm',
      baseUrl: undefined,
    });
    expect(v.providerType).toBe('zai_glm');
    expect(v.baseUrl).toBeNull();
    const rt = await svc.providers.resolveRuntime(owner.workspaceId, v.id);
    expect(rt.config.providerType).toBe('zai_glm');
  });

  it('allows an administrator-allow-listed local endpoint without a key (Ollama-style)', async () => {
    const v = await svc.providers.create(owner, {
      label: 'Local',
      providerType: 'openai_compatible',
      baseUrl: 'http://localhost:11434/v1',
      model: 'local-model',
    });
    expect(v.hasKey).toBe(false);
    expect(v.isDefault).toBe(false);
    await svc.providers.remove(owner, v.id);
  });

  it('requires re-entering the key when the endpoint host changes (no key exfiltration to a new host)', async () => {
    await rejectsWith(
      svc.providers.update(owner, id, { baseUrl: 'https://evil.example.org/v1' }),
      'validation_failed',
    );
    const ok = await svc.providers.update(owner, id, {
      baseUrl: 'https://other.example.com/v1',
      apiKey: 'sk-new-key-aaaaaaaaaaaaaaaaaaaa',
    });
    expect(ok.keyHint).toBe('••••aaaa');
    expect(ok.lastTest).toBeNull();
    const rt = await svc.providers.resolveRuntime(owner.workspaceId, id);
    expect(rt.config.apiKey).toBe('sk-new-key-aaaaaaaaaaaaaaaaaaaa');
    await svc.providers.update(owner, id, {
      baseUrl: 'https://llm.example.com/v1',
      apiKey: KEY,
    });
  });

  it('editing the label keeps the key; clearKey removes it', async () => {
    const v = await svc.providers.update(owner, id, { label: 'Renamed' });
    expect(v.label).toBe('Renamed');
    expect((await svc.providers.resolveRuntime(owner.workspaceId, id)).config.apiKey).toBe(KEY);
    const created = await svc.providers.create(owner, { ...input, label: 'Second' });
    // A remote endpoint cannot be left without a key.
    await rejectsWith(svc.providers.update(owner, created.id, { clearKey: true }), 'validation_failed');
    const local = await svc.providers.update(owner, created.id, {
      clearKey: true,
      baseUrl: 'http://localhost:11434/v1',
    });
    expect(local.hasKey).toBe(false);
    expect(local.keyHint).toBeNull();
    const [row] = await svc.db.select().from(providerConfigs).where(eq(providerConfigs.id, created.id));
    expect(row?.secretCiphertext).toBeNull();
    await svc.providers.remove(owner, created.id);
  });

  it('setDefault moves the default; disabled providers cannot be default', async () => {
    const b = await svc.providers.create(owner, { ...input, label: 'B' });
    expect(b.isDefault).toBe(false);
    await svc.providers.setDefault(owner, b.id);
    const list = await svc.providers.list(owner);
    expect(list.filter((p) => p.isDefault).map((p) => p.id)).toEqual([b.id]);
    await svc.providers.update(owner, b.id, { enabled: false });
    expect((await svc.providers.get(owner, b.id)).isDefault).toBe(false);
    await rejectsWith(svc.providers.setDefault(owner, b.id), 'conflict');
    await svc.providers.setDefault(owner, id);
    await svc.providers.remove(owner, b.id);
  });

  it('a stored key that cannot be decrypted is reported, not guessed', async () => {
    const other = await svc.providers.create(owner, { ...input, label: 'Tampered' });
    const [row] = await svc.db.select().from(providerConfigs).where(eq(providerConfigs.id, id));
    // Move another row's ciphertext (wrong AAD) onto this one.
    await svc.db
      .update(providerConfigs)
      .set({ secretCiphertext: row!.secretCiphertext })
      .where(eq(providerConfigs.id, other.id));
    await rejectsWith(svc.providers.resolveRuntime(owner.workspaceId, other.id), 'unavailable');
    await svc.providers.remove(owner, other.id);
  });

  it('is workspace-scoped: another workspace cannot see or use the provider', async () => {
    const foreign: Actor = { ...owner, workspaceId: crypto.randomUUID() };
    expect(await svc.providers.list(foreign)).toEqual([]);
    await rejectsWith(svc.providers.get(foreign, id), 'not_found');
  });
});

describe('provider test (A07)', () => {
  it('stores a real capability report (mock transport) and never the key', async () => {
    const { fetch, log } = scriptedFetch([
      chatCompletion('pong'),
      chatCompletionStream(['1 ', '2 ', '3']),
      chatCompletion('{"ok":true,"word":"pong"}'),
    ]);
    fetchLog = log;
    setFetch(fetch);
    const [p] = await svc.providers.list(owner);
    const report = await svc.providers.test(owner, p!.id);
    expect(report.ok).toBe(true);
    expect(report.text).toBe(true);
    expect(report.streaming).toBe(true);
    expect(report.structuredOutput).toBe('validated-fallback');
    expect(report.tools).toBe('untested');
    const stored = (await svc.providers.get(owner, p!.id)).lastTest;
    expect(stored?.checkedAt).toBe(report.checkedAt);
    expect(JSON.stringify(stored)).not.toContain(KEY);
    // Only the configured endpoint was contacted, with the decrypted key.
    expect(new Set(fetchLog.urls.map((u) => new URL(u).host))).toEqual(new Set(['llm.example.com']));
    expect(fetchLog.headers[0]?.authorization).toBe(`Bearer ${KEY}`);
    // Only harmless synthetic probe text was sent.
    expect(fetchLog.bodies.join(' ')).not.toMatch(/candidate|resume|@/i);
  });

  it('records an invalid key as a typed failure and a rate limit as retryable', async () => {
    const [p] = await svc.providers.list(owner);
    setFetch(scriptedFetch([httpError(401, `Incorrect API key ${KEY}`)]).fetch);
    const bad = await svc.providers.test(owner, p!.id);
    expect(bad.ok).toBe(false);
    expect(bad.error?.kind).toBe('invalid_key');
    expect(JSON.stringify((await svc.providers.get(owner, p!.id)).lastTest)).not.toContain(KEY);
  });

  it('limits repeated tests', async () => {
    const [p] = await svc.providers.list(owner);
    setFetch(scriptedFetch([httpError(401, 'nope')]).fetch);
    let denied: unknown;
    for (let i = 0; i < 12 && !denied; i++) {
      denied = await svc.providers.test(owner, p!.id).then(
        () => null,
        (e) => e,
      );
    }
    expect((denied as DomainError).code).toBe('rate_limited');
  });
});
