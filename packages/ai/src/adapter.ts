/**
 * Provider adapters behind one internal contract (SPEC §8.1). The AI SDK is an implementation detail: callers
 * only see ModelAdapter, ProviderError and CapabilityReport. There is deliberately no fallback logic anywhere
 * in this file: a failing provider returns a typed error and the caller decides (A07: no silent fallback).
 */
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { RUN_LIMITS, untrustedBlock } from '@resume-studio/domain';
import { assertSafeUrl, isAllowedLocalProviderEndpoint, redactObject } from '@resume-studio/security';
import { type LanguageModel, Output, generateText as sdkGenerateText, streamText as sdkStreamText } from 'ai';
import { z } from 'zod';
import { classifyError, ProviderError } from './errors';
import type {
  AdapterOptions,
  CapabilityReport,
  ModelAdapter,
  ModelEvent,
  ModelRequest,
  ProbeResult,
  ProviderConfig,
  StructuredResult,
  TextResult,
  TokenUsage,
} from './types';

// ───────────────────────────── endpoint policy ─────────────────────────────

const DEFAULT_HOSTS = {
  openai: 'api.openai.com',
  anthropic: 'api.anthropic.com',
} as const;

/**
 * Vendor-documented OpenAI-compatible endpoints for the providers reached through `@ai-sdk/openai-compatible`.
 * These are constants, not user input; a user-supplied override still goes through the SSRF policy below.
 */
const COMPAT_DEFAULTS = {
  zai_glm: 'https://api.z.ai/api/paas/v4',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
} as const;

export interface ResolvedEndpoint {
  baseUrl: string | undefined;
  host: string;
  local: boolean;
}

/**
 * Validates the configured endpoint (administrator-supplied, but still untrusted input):
 * - an allow-listed local endpoint (ALLOW_LOCAL_PROVIDER_HOSTS) is accepted as-is;
 * - everything else must pass the SSRF URL policy and use https.
 * Job pages, skills or model output can never reach this path: only provider configuration does.
 */
export function resolveEndpoint(config: ProviderConfig, allowLocalHosts?: string): ResolvedEndpoint {
  const raw = config.baseUrl?.trim();
  if (!raw) {
    if (config.providerType === 'openai' || config.providerType === 'anthropic') {
      return { baseUrl: undefined, host: DEFAULT_HOSTS[config.providerType], local: false };
    }
    if (
      config.providerType === 'gemini' ||
      config.providerType === 'openrouter' ||
      config.providerType === 'zai_glm'
    ) {
      const def = COMPAT_DEFAULTS[config.providerType];
      return { baseUrl: def, host: new URL(def).host, local: false };
    }
    if (config.providerType === 'ollama') {
      const def = COMPAT_DEFAULTS.ollama;
      if (!isAllowedLocalProviderEndpoint(def, allowLocalHosts)) {
        throw new ProviderError(
          'unsafe_endpoint',
          'Ollama is a local provider: the administrator must list its host:port (default localhost:11434) in ALLOW_LOCAL_PROVIDER_HOSTS.',
        );
      }
      return { baseUrl: def, host: new URL(def).host, local: true };
    }
    throw new ProviderError('unsafe_endpoint', 'A base URL is required for this provider type.');
  }
  if (isAllowedLocalProviderEndpoint(raw, allowLocalHosts)) {
    return { baseUrl: raw.replace(/\/+$/, ''), host: new URL(raw).host, local: true };
  }
  let url: URL;
  try {
    url = assertSafeUrl(raw);
  } catch (e) {
    throw new ProviderError(
      'unsafe_endpoint',
      `The base URL is not allowed: ${(e as Error).message}. Private or local hosts must be added to ALLOW_LOCAL_PROVIDER_HOSTS by the administrator.`,
    );
  }
  if (url.protocol !== 'https:') {
    throw new ProviderError('unsafe_endpoint', 'Remote provider endpoints must use https.');
  }
  return { baseUrl: raw.replace(/\/+$/, ''), host: url.host, local: false };
}

// ───────────────────────────── model construction ─────────────────────────────

function buildModel(
  config: ProviderConfig,
  endpoint: ResolvedEndpoint,
  options: AdapterOptions,
): LanguageModel {
  if (options.modelFactory) return options.modelFactory(config);
  const apiKey = config.apiKey?.trim() || undefined;
  // Never fall back to a key from the server environment: the SDKs would silently read OPENAI_API_KEY etc.
  if (!apiKey && !endpoint.local) {
    throw new ProviderError('invalid_key', 'No API key is configured for this provider.');
  }
  switch (config.providerType) {
    case 'openai':
      return createOpenAI({ apiKey, baseURL: endpoint.baseUrl, fetch: options.fetch })(config.model);
    case 'anthropic':
      return createAnthropic({ apiKey, baseURL: endpoint.baseUrl, fetch: options.fetch })(config.model);
    case 'zai_glm':
    case 'openai_compatible':
    case 'ollama':
    case 'gemini':
    case 'openrouter':
      return createOpenAICompatible({
        name: config.providerType,
        baseURL: endpoint.baseUrl as string,
        apiKey,
        fetch: options.fetch,
        includeUsage: true,
        supportsStructuredOutputs: config.supportsStructuredOutputs === true,
      })(config.model);
  }
}

function providerOptions(config: ProviderConfig) {
  // OpenAI's Responses API stores responses by default; candidate data must not be retained there.
  return config.providerType === 'openai' ? { openai: { store: false } } : undefined;
}

// ───────────────────────────── helpers ─────────────────────────────

function toUsage(u: unknown): TokenUsage {
  const x = (u ?? {}) as { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  const out: TokenUsage = {};
  if (typeof x.inputTokens === 'number') out.inputTokens = x.inputTokens;
  if (typeof x.outputTokens === 'number') out.outputTokens = x.outputTokens;
  if (typeof x.totalTokens === 'number') out.totalTokens = x.totalTokens;
  else if (out.inputTokens !== undefined || out.outputTokens !== undefined) {
    out.totalTokens = (out.inputTokens ?? 0) + (out.outputTokens ?? 0);
  }
  return out;
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const sum = (x?: number, y?: number) =>
    x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0);
  const out: TokenUsage = {};
  const i = sum(a.inputTokens, b.inputTokens);
  const o = sum(a.outputTokens, b.outputTokens);
  const t = sum(a.totalTokens, b.totalTokens);
  if (i !== undefined) out.inputTokens = i;
  if (o !== undefined) out.outputTokens = o;
  if (t !== undefined) out.totalTokens = t;
  return out;
}

function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const timeoutSignal = AbortSignal.timeout(ms);
  return { signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal, timeoutSignal };
}

/** Extracts a JSON value from model text: tolerates code fences and leading/trailing prose. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const first = trimmed.search(/[{[]/);
  if (first > 0) candidates.push(trimmed.slice(first));
  for (const c of candidates) {
    for (const end of [c.length, c.lastIndexOf('}') + 1, c.lastIndexOf(']') + 1]) {
      if (end <= 0) continue;
      try {
        return JSON.parse(c.slice(0, end));
      } catch {
        // try next candidate
      }
    }
  }
  throw new SyntaxError('No JSON value found in the model output.');
}

function schemaHint(schema: z.ZodType): string | null {
  try {
    return JSON.stringify(z.toJSONSchema(schema));
  } catch {
    return null;
  }
}

type JsonSchemaNode = {
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  maxLength?: number;
  maxItems?: number;
};

/**
 * Plain-language list of the schema's length/count limits. Models often ignore maxLength buried in a JSON
 * Schema, so the limits are restated explicitly (and again in the repair prompt).
 */
export function schemaLimitLines(schema: z.ZodType): string[] {
  let root: JsonSchemaNode;
  try {
    root = z.toJSONSchema(schema) as JsonSchemaNode;
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (node: JsonSchemaNode | undefined, path: string, depth: number) => {
    if (!node || depth > 8 || out.length >= 40) return;
    if (typeof node.maxLength === 'number')
      out.push(`${path || '(value)'}: at most ${node.maxLength} characters`);
    if (typeof node.maxItems === 'number') out.push(`${path || '(value)'}: at most ${node.maxItems} items`);
    for (const [k, child] of Object.entries(node.properties ?? {}))
      walk(child, path ? `${path}.${k}` : k, depth + 1);
    if (node.items) walk(node.items, `${path}[]`, depth + 1);
    for (const alt of node.anyOf ?? []) walk(alt, path, depth + 1);
  };
  walk(root, '', 0);
  return out;
}

function limitsBlock(schema: z.ZodType): string | null {
  const lines = schemaLimitLines(schema);
  return lines.length
    ? `Hard limits (count characters and stay well under them; prefer concise wording over truncation):\n${lines.map((l) => `- ${l}`).join('\n')}`
    : null;
}

function issueSummary(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .slice(0, 8)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ')
      .slice(0, 800);
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 400);
}

const STRUCTURED_RULE =
  'Return only one JSON value that conforms to the JSON Schema below. No prose, no code fences, no comments. Do not add fields that are not in the schema.';

// ───────────────────────────── adapter ─────────────────────────────

export function createModelAdapter(config: ProviderConfig, options: AdapterOptions = {}): ModelAdapter {
  const endpoint = resolveEndpoint(config, options.allowLocalHosts);
  const model = buildModel(config, endpoint, options);
  const now = options.now ?? Date.now;
  const timeoutMs = config.timeoutMs ?? RUN_LIMITS.modelCallTimeoutMs;
  const maxRepairs = Math.max(0, Math.min(2, options.maxRepairs ?? 1));
  const log = (record: Record<string, unknown>) =>
    options.log?.(redactObject(record) as Record<string, unknown>);
  const secret = config.apiKey?.trim();
  /** Providers sometimes echo the key in error bodies; scrub the literal key from anything we surface. */
  const classify = (e: unknown, ctx: Parameters<typeof classifyError>[1]): ProviderError => {
    const err = classifyError(e, ctx);
    if (!secret || !err.extra.detail?.includes(secret)) return err;
    return new ProviderError(err.kind, err.message, {
      ...err.extra,
      detail: err.extra.detail.replaceAll(secret, '[REDACTED]'),
    });
  };

  const common = (req: ModelRequest) => ({
    model,
    system: req.system,
    ...(req.images?.length
      ? {
          messages: [
            {
              role: 'user' as const,
              content: [
                { type: 'text' as const, text: req.prompt },
                ...req.images.map((img) => ({
                  type: 'image' as const,
                  image: img.data,
                  mediaType: img.mediaType,
                })),
              ],
            },
          ],
        }
      : { prompt: req.prompt }),
    maxOutputTokens: req.maxOutputTokens ?? config.maxOutputTokens,
    temperature: req.temperature ?? config.temperature,
    maxRetries: 0, // retries belong to the durable run engine (jitter, retry-after, bounded attempts)
    providerOptions: providerOptions(config),
  });

  async function runText(
    req: ModelRequest,
    signal: AbortSignal | undefined,
    structuredSchema?: z.ZodType,
  ): Promise<{
    text: string;
    usage: TokenUsage;
    finishReason: string;
    latencyMs: number;
    output?: unknown;
    raw?: string;
  }> {
    const started = now();
    const { signal: s, timeoutSignal } = withTimeout(signal, timeoutMs);
    try {
      const result = await sdkGenerateText({
        ...common(req),
        abortSignal: s,
        ...(structuredSchema && { output: Output.object({ schema: structuredSchema }) }),
      } as Parameters<typeof sdkGenerateText>[0]);
      const finishReason = String(result.finishReason);
      if (finishReason === 'content-filter') throw new ProviderError('content_filtered');
      let output: unknown;
      if (structuredSchema) {
        try {
          output = (result as { output?: unknown }).output;
        } catch {
          output = undefined; // the lenient parser below sees the raw text
        }
      }
      return {
        text: result.text,
        usage: toUsage(result.totalUsage ?? result.usage),
        finishReason,
        latencyMs: now() - started,
        output,
      };
    } catch (e) {
      const err = classify(e, { timeoutSignal, callerSignal: signal });
      // Keep the raw text so a bounded repair attempt can see what the model produced.
      const text = (e as { text?: unknown } | null)?.text;
      if (typeof text === 'string') (err as { rawText?: string }).rawText = text;
      log({
        event: 'provider.call.failed',
        providerType: config.providerType,
        model: config.model,
        kind: err.kind,
      });
      throw err;
    }
  }

  const adapter: ModelAdapter = {
    providerType: config.providerType,
    model: config.model,

    async generateText(req, signal): Promise<TextResult> {
      const r = await runText(req, signal);
      log({
        event: 'provider.call',
        providerType: config.providerType,
        model: config.model,
        ms: r.latencyMs,
      });
      return {
        text: r.text,
        usage: r.usage,
        finishReason: r.finishReason,
        latencyMs: r.latencyMs,
        model: config.model,
      };
    },

    async *stream(req, signal): AsyncGenerator<ModelEvent, void, void> {
      const started = now();
      const { signal: s, timeoutSignal } = withTimeout(signal, timeoutMs);
      let text = '';
      let firstChunkMs: number | undefined;
      let usage: TokenUsage = {};
      let finishReason = 'other';
      try {
        const result = sdkStreamText({
          ...common(req),
          abortSignal: s,
          onError: () => {
            /* surfaced through fullStream */
          },
        } as Parameters<typeof sdkStreamText>[0]);
        for await (const part of result.fullStream) {
          if (part.type === 'text-delta') {
            firstChunkMs ??= now() - started;
            text += part.text;
            yield { type: 'delta', text: part.text };
          } else if (part.type === 'error') {
            throw part.error;
          } else if (part.type === 'abort') {
            throw new ProviderError('aborted');
          } else if (part.type === 'finish') {
            usage = toUsage(part.totalUsage);
            finishReason = String(part.finishReason);
          }
        }
        if (finishReason === 'content-filter') throw new ProviderError('content_filtered');
      } catch (e) {
        throw classify(e, { timeoutSignal, callerSignal: signal });
      }
      yield { type: 'finish', text, usage, finishReason, latencyMs: now() - started, firstChunkMs };
    },

    async generateStructured<T>(req: ModelRequest, schema: z.ZodType<T>, signal?: AbortSignal) {
      const hint = schemaHint(schema);
      const limits = limitsBlock(schema);
      const system = [req.system, hint ? `${STRUCTURED_RULE}\nJSON Schema: ${hint}` : STRUCTURED_RULE, limits]
        .filter(Boolean)
        .join('\n\n');
      const base: ModelRequest = { ...req, system };
      const started = now();
      let usage: TokenUsage = {};
      let calls = 0;
      let lastText = '';
      let lastIssue = 'The output was not valid JSON for the schema.';

      // Attempt 1: SDK structured-output mode (native where the provider supports it), then lenient JSON parsing.
      try {
        calls++;
        const r = await runText(base, signal, schema);
        usage = addUsage(usage, r.usage);
        lastText = r.text;
        const parsed = schema.safeParse(r.output);
        if (r.output !== undefined && parsed.success) {
          return finish(parsed.data, usage, calls, 0);
        }
        const fallback = tryParse(schema, r.text);
        if (fallback.ok) return finish(fallback.value, usage, calls, 0);
        lastIssue = fallback.issue;
      } catch (e) {
        const err = e instanceof ProviderError ? e : classify(e, { callerSignal: signal });
        if (err.kind !== 'invalid_output') throw err;
        lastText = (err as { rawText?: string }).rawText ?? '';
        const fallback = lastText
          ? tryParse(schema, lastText)
          : { ok: false as const, issue: err.extra.detail ?? lastIssue };
        if (fallback.ok) return finish(fallback.value, usage, calls, 0);
        lastIssue = fallback.issue;
      }

      // Bounded repair: show the model its own invalid output and the validation issues. No coercion.
      for (let repair = 1; repair <= maxRepairs; repair++) {
        const repairPrompt = [
          req.prompt,
          'Your previous reply did not satisfy the required schema.',
          `Validation issues: ${lastIssue}`,
          untrustedBlock('previous invalid reply', lastText.slice(0, 6000)),
          'Reply again with only the corrected JSON value. Do not invent information to satisfy the schema; use null or empty values where the schema allows and the source does not say.',
          'Shorten any field that exceeds its limit by rewording it more concisely; keep the facts.',
          limits ?? '',
        ].join('\n\n');
        calls++;
        const r = await runText({ ...base, prompt: repairPrompt }, signal);
        usage = addUsage(usage, r.usage);
        lastText = r.text;
        const parsed = tryParse(schema, r.text);
        if (parsed.ok) return finish(parsed.value, usage, calls, repair);
        lastIssue = parsed.issue;
      }
      throw new ProviderError(
        'invalid_output',
        'The model output did not satisfy the required schema after a repair attempt.',
        {
          detail: lastIssue.slice(0, 300),
          attempts: calls,
        },
      );

      function finish(value: T, u: TokenUsage, c: number, repairs: number): StructuredResult<T> {
        log({
          event: 'provider.structured',
          providerType: config.providerType,
          model: config.model,
          calls: c,
          repairs,
        });
        return { value, usage: u, calls: c, repairs, latencyMs: now() - started, model: config.model };
      }
    },

    async test(signal) {
      return runCapabilityProbes(adapter, config, endpoint, now, signal);
    },
  };
  return adapter;
}

function tryParse<T>(
  schema: z.ZodType<T>,
  text: string,
): { ok: true; value: T } | { ok: false; issue: string } {
  let json: unknown;
  try {
    json = extractJson(text);
  } catch (e) {
    return { ok: false, issue: (e as Error).message };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issue: issueSummary(parsed.error) };
}

// ───────────────────────────── capability test ─────────────────────────────

const ProbeSchema = z.object({ ok: z.boolean(), word: z.string() });

function errorOf(e: unknown): { kind: string; message: string; retryAfterMs?: number } {
  const err = e instanceof ProviderError ? e : classifyError(e);
  return {
    kind: err.kind,
    message: err.message,
    ...(err.retryAfterMs !== undefined && { retryAfterMs: err.retryAfterMs }),
  };
}

/**
 * Real minimal calls with harmless non-personal text: plain text, streaming, tiny structured schema. Auth,
 * model-not-found, rate-limit or network failures on the first call stop the test and are reported verbatim
 * as typed errors; later probes are 'skipped', never assumed to pass.
 */
export async function runCapabilityProbes(
  adapter: Pick<ModelAdapter, 'generateText' | 'stream' | 'generateStructured'>,
  config: ProviderConfig,
  endpoint: ResolvedEndpoint,
  now: () => number,
  signal?: AbortSignal,
): Promise<CapabilityReport> {
  const notes: string[] = [];
  const skipped: ProbeResult = { status: 'skipped' };
  const report: CapabilityReport = {
    providerType: config.providerType,
    model: config.model,
    endpointHost: endpoint.host,
    checkedAt: new Date().toISOString(),
    ok: false,
    text: false,
    streaming: false,
    structuredOutput: 'untested',
    tools: 'untested',
    vision: 'untested',
    usage: false,
    ...(config.contextLimit !== undefined && { contextLimit: config.contextLimit }),
    probes: { text: skipped, streaming: skipped, structured: skipped },
    notes,
  };

  // 1. text
  const t0 = now();
  try {
    const r = await adapter.generateText(
      {
        system: 'You are a connectivity probe. Answer in one short line.',
        prompt: 'Reply with the single word: pong',
        maxOutputTokens: 32,
      },
      signal,
    );
    report.text = r.text.trim().length > 0;
    report.usage = r.usage.inputTokens !== undefined || r.usage.outputTokens !== undefined;
    report.probes.text = report.text
      ? { status: 'pass', latencyMs: now() - t0 }
      : {
          status: 'fail',
          latencyMs: now() - t0,
          error: { kind: 'invalid_output', message: 'The model returned empty text.' },
        };
    if (!report.usage) notes.push('The provider did not report token usage; usage will show as unknown.');
  } catch (e) {
    const error = errorOf(e);
    report.probes.text = { status: 'fail', latencyMs: now() - t0, error };
    report.error = error;
    notes.push('Text generation failed, so the remaining probes were skipped.');
    return report;
  }
  report.ok = report.text;
  if (!report.text) {
    report.error = { kind: 'invalid_output', message: 'The model returned empty text.' };
    return report;
  }

  // 2. streaming
  const t1 = now();
  try {
    let deltas = 0;
    let finished = false;
    for await (const ev of adapter.stream(
      { prompt: 'Count from 1 to 3, separated by spaces.', maxOutputTokens: 48 },
      signal,
    )) {
      if (ev.type === 'delta') deltas++;
      else finished = true;
    }
    report.streaming = finished && deltas > 0;
    report.probes.streaming = report.streaming
      ? { status: 'pass', latencyMs: now() - t1, note: `${deltas} chunk${deltas === 1 ? '' : 's'}` }
      : {
          status: 'fail',
          latencyMs: now() - t1,
          error: { kind: 'invalid_output', message: 'No streamed text chunks were received.' },
        };
  } catch (e) {
    report.probes.streaming = { status: 'fail', latencyMs: now() - t1, error: errorOf(e) };
    notes.push('Streaming failed: runs will use non-streaming calls with this provider.');
  }

  // 3. structured output (SDK structured mode, then validated JSON with one bounded repair)
  const t2 = now();
  try {
    const r = await adapter.generateStructured(
      { prompt: 'Return ok=true and word="pong".', maxOutputTokens: 80 },
      ProbeSchema,
      signal,
    );
    const nativeCapable =
      config.providerType === 'openai' ||
      config.providerType === 'anthropic' ||
      config.supportsStructuredOutputs === true;
    report.structuredOutput = nativeCapable && r.repairs === 0 ? 'native' : 'validated-fallback';
    report.probes.structured = {
      status: 'pass',
      latencyMs: now() - t2,
      note: r.repairs ? `needed ${r.repairs} repair attempt` : undefined,
    };
    if (!nativeCapable) {
      notes.push(
        'Structured output is JSON-validated by the host, not enforced by the provider. Outputs are schema-checked with one bounded repair.',
      );
    }
  } catch (e) {
    const error = errorOf(e);
    report.structuredOutput =
      error.kind === 'invalid_output' || error.kind === 'bad_request' ? 'unsupported' : 'untested';
    report.probes.structured = { status: 'fail', latencyMs: now() - t2, error };
    notes.push(
      'Structured output did not validate: steps that need a schema will pause or fail rather than guess.',
    );
  }
  notes.push(
    'Tool calling and vision were not tested: tools are brokered by the host and vision is not used.',
  );
  return report;
}

/** Convenience: build an adapter and run the capability test. Never throws; configuration errors are reported. */
export async function testCapabilities(
  config: ProviderConfig,
  options: AdapterOptions = {},
  signal?: AbortSignal,
): Promise<CapabilityReport> {
  let adapter: ModelAdapter;
  try {
    adapter = createModelAdapter(config, options);
  } catch (e) {
    const error = errorOf(e);
    return {
      providerType: config.providerType,
      model: config.model,
      endpointHost: safeHost(config.baseUrl),
      checkedAt: new Date().toISOString(),
      ok: false,
      text: false,
      streaming: false,
      structuredOutput: 'untested',
      tools: 'untested',
      vision: 'untested',
      usage: false,
      probes: {
        text: { status: 'fail', error },
        streaming: { status: 'skipped' },
        structured: { status: 'skipped' },
      },
      notes: ['The configuration was rejected before any request was made.'],
      error,
    };
  }
  return adapter.test(signal);
}

function safeHost(url: string | null | undefined): string {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
}
