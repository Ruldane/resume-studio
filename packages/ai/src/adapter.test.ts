import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createModelAdapter, extractJson, resolveEndpoint, testCapabilities } from './adapter';
import { classifyError, ProviderError, parseRetryAfterMs, retryDelayMs } from './errors';
import {
  chatCompletion,
  chatCompletionStream,
  hangingModel,
  httpError,
  scriptedFetch,
  scriptedModel,
  TEST_COMPAT_CONFIG,
} from './testing';
import type { ProviderConfig } from './types';

const Schema = z.object({ title: z.string(), score: z.number().int().min(0).max(10) });
const KEY = TEST_COMPAT_CONFIG.apiKey as string;

const withModel = (m: ReturnType<typeof scriptedModel>['model'], cfg: Partial<ProviderConfig> = {}) =>
  createModelAdapter({ ...TEST_COMPAT_CONFIG, ...cfg }, { modelFactory: () => m });

describe('structured output (mock model, no network)', () => {
  it('states every length/count limit of the schema explicitly, in the prompt and in the repair prompt', async () => {
    const Limited = z.object({
      positioning: z.string().max(800),
      themes: z.array(z.object({ label: z.string().max(120) })).max(6),
    });
    const tooLong = JSON.stringify({ positioning: 'x'.repeat(900), themes: [] });
    const { fetch, log } = scriptedFetch([chatCompletion(tooLong), chatCompletion(tooLong)]);
    const adapter = createModelAdapter(TEST_COMPAT_CONFIG, { fetch });
    await adapter.generateStructured({ prompt: 'plan' }, Limited).catch(() => undefined);
    expect(log.bodies[0]).toContain('positioning: at most 800 characters');
    expect(log.bodies[0]).toContain('themes: at most 6 items');
    expect(log.bodies[0]).toContain('themes[].label: at most 120 characters');
    expect(log.bodies[1]).toMatch(/Shorten any field that exceeds its limit/);
  });

  it('returns schema-validated output on the first call', async () => {
    const m = scriptedModel(['{"title":"Platform engineer","score":7}']);
    const r = await withModel(m.model).generateStructured({ prompt: 'rate' }, Schema);
    expect(r.value).toEqual({ title: 'Platform engineer', score: 7 });
    expect(r.calls).toBe(1);
    expect(r.repairs).toBe(0);
    expect(r.usage.inputTokens).toBe(10);
  });

  it('accepts JSON wrapped in a code fence without spending a repair call', async () => {
    const m = scriptedModel(['Here you go:\n```json\n{"title":"A","score":3}\n```']);
    const r = await withModel(m.model).generateStructured({ prompt: 'rate' }, Schema);
    expect(r.value.score).toBe(3);
    expect(r.calls).toBe(1);
  });

  it('repairs once when the first output violates the schema, and shows the model its invalid reply', async () => {
    const m = scriptedModel(['{"title":"A","score":42}', '{"title":"A","score":9}']);
    const r = await withModel(m.model).generateStructured({ prompt: 'rate' }, Schema);
    expect(r.value.score).toBe(9);
    expect(r.calls).toBe(2);
    expect(r.repairs).toBe(1);
    const second = m.prompts()[1] ?? '';
    expect(second).toContain('score');
    expect(second).toContain('previous invalid reply');
  });

  it('is bounded: still invalid after the repair attempt -> invalid_output (never a third call, never coerced)', async () => {
    const m = scriptedModel([
      '{"title":"A","score":42}',
      '{"title":"A","score":"high"}',
      '{"title":"A","score":1}',
    ]);
    const err = await withModel(m.model)
      .generateStructured({ prompt: 'rate' }, Schema)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe('invalid_output');
    expect(err.extra.attempts).toBe(2);
    expect(m.calls()).toBe(2);
  });

  it('does not repair provider failures: an auth error is thrown as-is after one call', async () => {
    const m = scriptedModel([new ProviderError('invalid_key')]);
    const err = await withModel(m.model)
      .generateStructured({ prompt: 'x' }, Schema)
      .catch((e) => e);
    expect(err.kind).toBe('invalid_key');
    expect(m.calls()).toBe(1);
  });

  it('extractJson handles fences and prose', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":[1,2]} Hope that helps.')).toEqual({ a: [1, 2] });
    expect(() => extractJson('no json here')).toThrow();
  });
});

describe('streaming', () => {
  it('streams deltas then a finish event with usage (mock model)', async () => {
    const m = scriptedModel(['Hello streaming world, this is a test.']);
    const events = [];
    for await (const ev of withModel(m.model).stream({ prompt: 'hi' })) events.push(ev);
    const deltas = events.filter((e) => e.type === 'delta');
    expect(deltas.length).toBeGreaterThan(1);
    const fin = events.at(-1);
    expect(fin?.type).toBe('finish');
    if (fin?.type === 'finish') {
      expect(fin.text).toBe('Hello streaming world, this is a test.');
      expect(fin.usage.inputTokens).toBe(10);
    }
  });

  it('parses a real SSE response through the OpenAI-compatible SDK stack', async () => {
    const { fetch } = scriptedFetch([chatCompletionStream(['Hel', 'lo ', 'there'])]);
    const adapter = createModelAdapter(TEST_COMPAT_CONFIG, { fetch });
    let text = '';
    for await (const ev of adapter.stream({ prompt: 'hi' })) if (ev.type === 'delta') text += ev.text;
    expect(text).toBe('Hello there');
  });

  it('classifies a mid-request provider failure as a typed error', async () => {
    const { fetch } = scriptedFetch([httpError(429, 'slow down', { 'retry-after': '3' })]);
    const adapter = createModelAdapter(TEST_COMPAT_CONFIG, { fetch });
    const err = await (async () => {
      for await (const _ of adapter.stream({ prompt: 'hi' })) {
        /* drain */
      }
    })().catch((e) => e);
    expect(err.kind).toBe('rate_limited');
    expect(err.retryAfterMs).toBe(3000);
  });
});

describe('error classification through the real SDK stack (scripted fetch)', () => {
  const run = (response: Response | Error, cfg: Partial<ProviderConfig> = {}) => {
    const { fetch, log } = scriptedFetch([response]);
    const adapter = createModelAdapter({ ...TEST_COMPAT_CONFIG, ...cfg }, { fetch });
    return { p: adapter.generateText({ prompt: 'hi' }).catch((e) => e), log };
  };

  it('401 -> invalid_key, with a safe message that never contains the key', async () => {
    const { p } = run(httpError(401, `Incorrect API key provided: ${KEY}`));
    const err = (await p) as ProviderError;
    expect(err.kind).toBe('invalid_key');
    expect(err.retryable).toBe(false);
    expect(JSON.stringify(err.toJSON())).not.toContain(KEY);
    expect(err.message).not.toContain(KEY);
  });

  it('429 with Retry-After -> rate_limited, retryable, retryAfterMs from the header', async () => {
    const { p } = run(httpError(429, 'Rate limit reached', { 'retry-after': '12' }));
    const err = (await p) as ProviderError;
    expect(err.kind).toBe('rate_limited');
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBe(12_000);
  });

  it('429/402 for an empty balance or exhausted quota -> quota_exceeded, not retryable', async () => {
    for (const [status, body] of [
      [
        429,
        '{"error":{"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}}',
      ],
      [429, '{"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}'],
      [400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}'],
      [402, 'Payment required'],
    ] as const) {
      const err = (await run(httpError(status, body)).p) as ProviderError;
      expect(err.kind, body).toBe('quota_exceeded');
      expect(err.retryable).toBe(false);
    }
  });

  it('404 -> model_not_found; 400 with a missing-model message -> model_not_found', async () => {
    expect(((await run(httpError(404, 'The model `nope` does not exist')).p) as ProviderError).kind).toBe(
      'model_not_found',
    );
    expect(
      ((await run(httpError(400, 'model gpt-x does not exist or is not supported')).p) as ProviderError).kind,
    ).toBe('model_not_found');
  });

  it('400 content-filter -> content_filtered; 500 -> server_error (retryable); other 400 -> bad_request', async () => {
    expect(
      (
        (await run(httpError(400, 'blocked by content_filter policy', {}, 'content_filter'))
          .p) as ProviderError
      ).kind,
    ).toBe('content_filtered');
    const s = (await run(httpError(503, 'overloaded')).p) as ProviderError;
    expect(s.kind).toBe('server_error');
    expect(s.retryable).toBe(true);
    expect(((await run(httpError(400, 'unsupported parameter')).p) as ProviderError).kind).toBe(
      'bad_request',
    );
  });

  it('transport failure -> network', async () => {
    const err = (await run(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
      .p) as ProviderError;
    expect(err.kind).toBe('network');
    expect(err.retryable).toBe(true);
  });

  it('works for the OpenAI and Anthropic adapters too (401 / 429)', async () => {
    for (const providerType of ['openai', 'anthropic'] as const) {
      const a = run(httpError(401, 'bad key'), { providerType, baseUrl: null, model: 'm' });
      expect(((await a.p) as ProviderError).kind).toBe('invalid_key');
      const b = run(httpError(429, 'rate', { 'retry-after': '1' }), {
        providerType,
        baseUrl: null,
        model: 'm',
      });
      expect(((await b.p) as ProviderError).kind).toBe('rate_limited');
    }
  });

  it('timeout -> timeout; caller abort -> aborted', async () => {
    const t = createModelAdapter(
      { ...TEST_COMPAT_CONFIG, timeoutMs: 30 },
      { modelFactory: () => hangingModel() },
    );
    expect(((await t.generateText({ prompt: 'x' }).catch((e) => e)) as ProviderError).kind).toBe('timeout');
    const ctl = new AbortController();
    const a = createModelAdapter(TEST_COMPAT_CONFIG, { modelFactory: () => hangingModel() });
    const pending = a.generateText({ prompt: 'x' }, ctl.signal).catch((e) => e);
    ctl.abort();
    expect(((await pending) as ProviderError).kind).toBe('aborted');
  });

  it('classifyError never throws for odd inputs', () => {
    expect(classifyError(null).kind).toBe('unknown');
    expect(classifyError('boom').kind).toBe('unknown');
  });
});

describe('no silent fallback, no ambient credentials', () => {
  it('a failing provider is reported as failed: exactly one request to the configured endpoint, nothing else', async () => {
    const { fetch, log } = scriptedFetch([httpError(503, 'down'), chatCompletion('SHOULD NOT BE USED')]);
    const adapter = createModelAdapter(TEST_COMPAT_CONFIG, { fetch });
    const err = await adapter.generateText({ prompt: 'hi' }).catch((e) => e);
    expect(err.kind).toBe('server_error');
    expect(log.urls).toHaveLength(1);
    expect(new URL(log.urls[0] as string).host).toBe('llm.example.com');
  });

  it('does not read a key from the server environment', async () => {
    const prev = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-from-environment-0000000000';
    try {
      const { fetch, log } = scriptedFetch([chatCompletion('x')]);
      expect(() =>
        createModelAdapter({ providerType: 'openai', model: 'm', apiKey: null }, { fetch }),
      ).toThrow(ProviderError);
      expect(log.urls).toHaveLength(0);
    } finally {
      if (prev === undefined) Reflect.deleteProperty(process.env, 'OPENAI_API_KEY');
      else process.env.OPENAI_API_KEY = prev;
    }
  });

  it('sends the configured key only to the configured endpoint', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    await createModelAdapter(TEST_COMPAT_CONFIG, { fetch }).generateText({ prompt: 'hi' });
    expect(log.headers[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(log.urls[0]).toMatch(/^https:\/\/llm\.example\.com\/v1\/chat\/completions/);
  });

  it('never hardcodes a model: the configured id is what is sent', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    await createModelAdapter({ ...TEST_COMPAT_CONFIG, model: 'my-custom-model-id' }, { fetch }).generateText({
      prompt: 'hi',
    });
    expect(JSON.parse(log.bodies[0] as string).model).toBe('my-custom-model-id');
  });
});

describe('endpoint policy', () => {
  it('rejects local/private/plain-http endpoints unless the administrator allow-listed them', () => {
    for (const baseUrl of [
      'http://localhost:11434/v1',
      'http://127.0.0.1:8080/v1',
      'http://169.254.169.254/v1',
      'http://10.0.0.5/v1',
      'http://llm.example.com/v1',
      'ftp://llm.example.com/v1',
    ]) {
      expect(() => resolveEndpoint({ ...TEST_COMPAT_CONFIG, baseUrl })).toThrow(ProviderError);
    }
    expect(() =>
      resolveEndpoint({ ...TEST_COMPAT_CONFIG, baseUrl: 'https://user:pw@llm.example.com/v1' }),
    ).toThrow();
  });

  it('accepts an allow-listed local endpoint (exact host:port) and no key is needed there', async () => {
    const cfg = { ...TEST_COMPAT_CONFIG, baseUrl: 'http://localhost:11434/v1', apiKey: null };
    expect(resolveEndpoint(cfg, 'localhost:11434').local).toBe(true);
    expect(() => resolveEndpoint(cfg, 'localhost:9999')).toThrow(ProviderError);
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    const r = await createModelAdapter(cfg, { fetch, allowLocalHosts: 'localhost:11434' }).generateText({
      prompt: 'x',
    });
    expect(r.text).toBe('pong');
    expect(log.headers[0]?.authorization).toBeUndefined();
  });

  it('requires a base URL for generic compatible providers; GLM, OpenAI and Anthropic have a default host', () => {
    expect(() => resolveEndpoint({ providerType: 'openai_compatible', model: 'm', apiKey: 'k' })).toThrow(
      ProviderError,
    );
    const glm = resolveEndpoint({ providerType: 'zai_glm', model: 'm', apiKey: 'k' });
    expect(glm).toMatchObject({ baseUrl: 'https://api.z.ai/api/paas/v4', host: 'api.z.ai', local: false });
    expect(resolveEndpoint({ providerType: 'openai', model: 'm', apiKey: 'k' }).host).toBe('api.openai.com');
    expect(resolveEndpoint({ providerType: 'anthropic', model: 'm', apiKey: 'k' }).host).toBe(
      'api.anthropic.com',
    );
  });

  it('a GLM provider without a base URL calls the documented Z.AI endpoint', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    const cfg: ProviderConfig = {
      providerType: 'zai_glm',
      model: 'glm-configured',
      apiKey: 'glm-key-0000000000000',
    };
    await createModelAdapter(cfg, { fetch }).generateText({ prompt: 'x' });
    expect(log.urls[0]).toBe('https://api.z.ai/api/paas/v4/chat/completions');
  });

  it('a GLM provider is just a configured OpenAI-compatible endpoint (base URL and model from config)', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('pong')]);
    const cfg: ProviderConfig = {
      providerType: 'zai_glm',
      baseUrl: 'https://glm.example.com/api/v4',
      model: 'glm-configured',
      apiKey: 'glm-key-0000000000000',
    };
    await createModelAdapter(cfg, { fetch }).generateText({ prompt: 'x' });
    expect(log.urls[0]).toContain('glm.example.com/api/v4/chat/completions');
    expect(JSON.parse(log.bodies[0] as string).model).toBe('glm-configured');
  });
});

describe('testCapabilities (A07)', () => {
  it('reports real probe results and marks untestable capabilities as untested', async () => {
    const m = scriptedModel((['pong', '1 2 3', '{"ok":true,"word":"pong"}'] as const).slice());
    const r = await testCapabilities(TEST_COMPAT_CONFIG, { modelFactory: () => m.model });
    expect(r.ok).toBe(true);
    expect(r.text).toBe(true);
    expect(r.streaming).toBe(true);
    expect(r.usage).toBe(true);
    // OpenAI-compatible without supportsStructuredOutputs is validated JSON, never claimed native.
    expect(r.structuredOutput).toBe('validated-fallback');
    expect(r.tools).toBe('untested');
    expect(r.vision).toBe('untested');
    expect(r.probes.text.status).toBe('pass');
    expect(r.endpointHost).toBe('llm.example.com');
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it('claims native structured output only where the provider type/config supports it', async () => {
    const m = scriptedModel(['pong', '1 2 3', '{"ok":true,"word":"pong"}']);
    const r = await testCapabilities(
      { ...TEST_COMPAT_CONFIG, supportsStructuredOutputs: true },
      { modelFactory: () => m.model },
    );
    expect(r.structuredOutput).toBe('native');
  });

  it('an invalid key stops the test with a typed error and skips the other probes', async () => {
    const { fetch, log } = scriptedFetch([httpError(401, 'Incorrect API key')]);
    const r = await testCapabilities(TEST_COMPAT_CONFIG, { fetch });
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe('invalid_key');
    expect(r.probes.streaming.status).toBe('skipped');
    expect(r.probes.structured.status).toBe('skipped');
    expect(log.urls).toHaveLength(1);
  });

  it('a rate-limited provider is reported as rate_limited with the retry hint', async () => {
    const { fetch } = scriptedFetch([httpError(429, 'limit', { 'retry-after': '30' })]);
    const r = await testCapabilities(TEST_COMPAT_CONFIG, { fetch });
    expect(r.error?.kind).toBe('rate_limited');
    expect(r.error?.retryAfterMs).toBe(30_000);
  });

  it('structured failure is reported as unsupported without failing text/streaming', async () => {
    const m = scriptedModel(['pong', '1 2 3', 'not json at all', 'still not json']);
    const r = await testCapabilities(TEST_COMPAT_CONFIG, { modelFactory: () => m.model });
    expect(r.ok).toBe(true);
    expect(r.structuredOutput).toBe('unsupported');
    expect(r.probes.structured.status).toBe('fail');
  });

  it('a rejected endpoint is reported without any request', async () => {
    const { fetch, log } = scriptedFetch([chatCompletion('x')]);
    const r = await testCapabilities({ ...TEST_COMPAT_CONFIG, baseUrl: 'http://10.1.2.3/v1' }, { fetch });
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe('unsafe_endpoint');
    expect(log.urls).toHaveLength(0);
  });
});

describe('retry helpers', () => {
  it('parses retry-after seconds, ms and dates', () => {
    expect(parseRetryAfterMs({ 'Retry-After': '5' })).toBe(5000);
    expect(parseRetryAfterMs({ 'retry-after-ms': '250' })).toBe(250);
    expect(parseRetryAfterMs({ 'retry-after': new Date(10_000).toUTCString() }, 4_000)).toBe(6000);
    expect(parseRetryAfterMs({})).toBeUndefined();
    expect(parseRetryAfterMs({ 'retry-after': 'garbage' })).toBeUndefined();
  });

  it('retryDelayMs never retries sooner than retry-after and backs off with jitter otherwise', () => {
    const rl = new ProviderError('rate_limited', undefined, { retryAfterMs: 20_000 });
    expect(retryDelayMs(rl, 1, undefined, () => 0)).toBeGreaterThanOrEqual(20_000);
    const net = new ProviderError('network');
    const d1 = retryDelayMs(net, 1, { maxAttempts: 3, baseMs: 1000, maxMs: 60_000 }, () => 1);
    const d3 = retryDelayMs(net, 3, { maxAttempts: 3, baseMs: 1000, maxMs: 60_000 }, () => 1);
    expect(d3).toBeGreaterThan(d1);
    expect(retryDelayMs(net, 20, { maxAttempts: 3, baseMs: 1000, maxMs: 5000 }, () => 1)).toBeLessThanOrEqual(
      5000,
    );
  });
});
