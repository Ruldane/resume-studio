import { describe, expect, it } from 'vitest';
import { createModelAdapter, resolveEndpoint, testCapabilities } from './adapter';
import { classifyError, ProviderError } from './errors';
import { chatCompletion, chatCompletionStream, httpError, scriptedFetch } from './testing';
import { PROVIDER_LABELS, PROVIDER_TYPES } from './types';

describe('Ollama / Gemini / OpenRouter provider types', () => {
  it('are registered with labels', () => {
    for (const t of ['ollama', 'gemini', 'openrouter'] as const) {
      expect(PROVIDER_TYPES).toContain(t);
      expect(PROVIDER_LABELS[t]).toBeTruthy();
    }
  });

  it('Gemini and OpenRouter have a documented default host; an override must pass the SSRF policy', () => {
    expect(resolveEndpoint({ providerType: 'gemini', model: 'm', apiKey: 'k' }).host).toBe(
      'generativelanguage.googleapis.com',
    );
    expect(resolveEndpoint({ providerType: 'openrouter', model: 'm', apiKey: 'k' }).host).toBe(
      'openrouter.ai',
    );
    expect(() =>
      resolveEndpoint({ providerType: 'openrouter', model: 'm', apiKey: 'k', baseUrl: 'http://10.0.0.1/v1' }),
    ).toThrow(ProviderError);
  });

  it('Ollama is local: refused unless ALLOW_LOCAL_PROVIDER_HOSTS lists the host, accepted (no key) when it does', async () => {
    const cfg = { providerType: 'ollama' as const, model: 'llama-configured', apiKey: null };
    expect(() => resolveEndpoint(cfg)).toThrow(/ALLOW_LOCAL_PROVIDER_HOSTS/);
    expect(() => resolveEndpoint(cfg, 'localhost:9999')).toThrow(ProviderError);
    const ep = resolveEndpoint(cfg, 'localhost:11434');
    expect(ep).toMatchObject({ local: true, host: 'localhost:11434' });
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    const r = await createModelAdapter(cfg, { fetch, allowLocalHosts: 'localhost:11434' }).generateText({
      prompt: 'x',
    });
    expect(r.text).toBe('pong');
    expect(log.urls[0]).toBe('http://localhost:11434/v1/chat/completions');
    expect(log.headers[0]?.authorization).toBeUndefined();
    expect(JSON.parse(log.bodies[0] as string).model).toBe('llama-configured');
  });

  it('Ollama accepts a custom allow-listed endpoint', () => {
    const ep = resolveEndpoint(
      { providerType: 'ollama', model: 'm', baseUrl: 'http://127.0.0.1:12345/v1' },
      '127.0.0.1:12345',
    );
    expect(ep.local).toBe(true);
  });

  it('Gemini / OpenRouter require an API key and send it only to the default host', async () => {
    for (const [type, host] of [
      ['gemini', 'generativelanguage.googleapis.com'],
      ['openrouter', 'openrouter.ai'],
    ] as const) {
      expect(() => createModelAdapter({ providerType: type, model: 'm' })).toThrow(ProviderError);
      const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
      await createModelAdapter(
        { providerType: type, model: 'cfg-model', apiKey: 'key-0123456789' },
        { fetch },
      ).generateText({ prompt: 'x' });
      expect(log.urls[0]).toContain(host);
      expect(log.headers[0]?.authorization).toBe('Bearer key-0123456789');
      expect(JSON.parse(log.bodies[0] as string).model).toBe('cfg-model');
    }
  });

  it('classifies quota / auth / missing-model errors for the new providers (OpenRouter 402, Gemini 429 quota)', async () => {
    const cases: [number, string, string][] = [
      [402, 'Insufficient credits', 'quota_exceeded'],
      [429, 'You exceeded your current quota, please check your plan', 'quota_exceeded'],
      [401, 'No auth credentials found', 'invalid_key'],
      [404, 'No endpoints found for x', 'model_not_found'],
    ];
    for (const [status, body, kind] of cases) {
      const { fetch } = scriptedFetch([httpError(status, body)]);
      const err = await createModelAdapter(
        { providerType: 'openrouter', model: 'm', apiKey: 'key-0123456789' },
        { fetch },
      )
        .generateText({ prompt: 'x' })
        .catch((e) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe(kind);
    }
    expect(classifyError(new Error('boom')).kind).toBe('unknown');
  });

  it('capability test reports vision as untested and structured output as validated-fallback (not native)', async () => {
    const { fetch } = scriptedFetch([
      chatCompletion('pong'),
      chatCompletionStream(['1 2', ' 3']),
      chatCompletion('{"ok":true,"word":"pong"}'),
    ]);
    const report = await testCapabilities(
      { providerType: 'ollama', model: 'm', baseUrl: 'http://localhost:11434/v1' },
      { fetch, allowLocalHosts: 'localhost:11434' },
    );
    expect(report.ok).toBe(true);
    expect(report.vision).toBe('untested');
    expect(report.structuredOutput).toBe('validated-fallback');
    expect(report.endpointHost).toBe('localhost:11434');
  });
});

describe('image input (vision) request shape', () => {
  it('sends the image as a content part only when the caller supplies images', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('What is your name?')]);
    const adapter = createModelAdapter(
      { providerType: 'openrouter', model: 'm', apiKey: 'key-0123456789' },
      { fetch },
    );
    await adapter.generateText({
      prompt: 'Transcribe the questions.',
      images: [{ data: new Uint8Array([137, 80, 78, 71]), mediaType: 'image/png' }],
    });
    expect(log.bodies[0]).toContain('image_url');
    await adapter.generateText({ prompt: 'plain' });
    expect(log.bodies[1]).not.toContain('image_url');
  });
});
