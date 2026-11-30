/**
 * Deterministic test doubles for provider calls (no network). Imported by tests only
 * (`@resume-studio/ai/testing`); not part of the runtime surface.
 */
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ProviderConfig } from './types';

// Expected in tests: the JSON-mode fallback warns that provider-side schemas are unsupported.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

export type ScriptedReply =
  | string
  | Error
  | ((callIndex: number, options: { prompt: unknown }) => string | Error);

export interface ScriptedModel {
  model: MockLanguageModelV4;
  /** Number of model calls (generate + stream). */
  calls(): number;
  /** The system+user text of every call, for prompt-assembly assertions. */
  prompts(): string[];
  /** Highest number of generate calls that were in flight at once (needs `delayMs` to be meaningful). */
  maxConcurrent(): number;
}

function promptText(options: { prompt?: unknown }): string {
  return JSON.stringify(options.prompt ?? '');
}

/**
 * A language model that answers with the scripted replies in order (the last reply repeats). A reply may be an Error
 * to simulate a provider failure. Streaming replays the same script as text chunks.
 */
export function scriptedModel(
  replies: ScriptedReply[],
  opts: { modelId?: string; delayMs?: number } = {},
): ScriptedModel {
  let n = 0;
  let inFlight = 0;
  let peak = 0;
  const seen: string[] = [];
  const next = (options: { prompt?: unknown }) => {
    seen.push(promptText(options));
    const idx = Math.min(n, replies.length - 1);
    const r = replies[idx]!;
    const value = typeof r === 'function' ? r(n, { prompt: options.prompt }) : r;
    n++;
    if (value instanceof Error) throw value;
    return value;
  };
  const model = new MockLanguageModelV4({
    modelId: opts.modelId ?? 'mock-model',
    doGenerate: async (options) => {
      const text = (() => {
        try {
          return next(options);
        } catch (e) {
          return e as Error;
        }
      })();
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      inFlight--;
      if (text instanceof Error) throw text;
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: usage(10, Math.max(1, Math.ceil(text.length / 4))),
        warnings: [],
      };
    },
    doStream: async (options) => {
      const text = next(options);
      const parts = text.match(/.{1,12}/gs) ?? [''];
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't1' },
            ...parts.map((p) => ({ type: 'text-delta' as const, id: 't1', delta: p })),
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: usage(10, parts.length),
            },
          ],
        }),
      };
    },
  });
  return { model, calls: () => n, prompts: () => seen, maxConcurrent: () => peak };
}

/** A model that never answers until its abort signal fires (cancellation / timeout tests). */
export function hangingModel(): MockLanguageModelV4 {
  const hang = (options: { abortSignal?: AbortSignal }) =>
    new Promise<never>((_, reject) => {
      const s = options.abortSignal;
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (s?.aborted) abort();
      s?.addEventListener('abort', abort, { once: true });
    });
  return new MockLanguageModelV4({
    modelId: 'mock-hang',
    doGenerate: hang as never,
    doStream: hang as never,
  });
}

export function chatCompletion(content: string, tokens = { prompt: 11, completion: 7 }): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'mock',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: tokens.prompt,
        completion_tokens: tokens.completion,
        total_tokens: tokens.prompt + tokens.completion,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

export function chatCompletionStream(parts: string[]): Response {
  const chunk = (delta: object, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const body = [
    chunk({ role: 'assistant', content: '' }),
    ...parts.map((p) => chunk({ content: p })),
    chunk({}, 'stop'),
    `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [], usage: { prompt_tokens: 5, completion_tokens: parts.length, total_tokens: 5 + parts.length } })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export function httpError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
  code?: string,
) {
  return new Response(JSON.stringify({ error: { message, type: 'test_error', ...(code && { code }) } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export interface FetchLog {
  urls: string[];
  /** Headers of each call, lower-cased. */
  headers: Array<Record<string, string>>;
  bodies: string[];
}

/** A fetch that answers with scripted responses and records every request (never touches the network). */
export function scriptedFetch(
  responses: Array<Response | Error | ((req: { url: string; body: string }) => Response | Error)>,
): { fetch: typeof fetch; log: FetchLog } {
  const log: FetchLog = { urls: [], headers: [], bodies: [] };
  let n = 0;
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? init.body : '';
    log.urls.push(url);
    log.bodies.push(body);
    const h: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      h[k.toLowerCase()] = v;
    });
    log.headers.push(h);
    const r = responses[Math.min(n, responses.length - 1)]!;
    n++;
    const value = typeof r === 'function' ? r({ url, body }) : r;
    if (value instanceof Error) throw value;
    return value.clone();
  }) as typeof fetch;
  return { fetch: fn, log };
}

export const TEST_COMPAT_CONFIG: ProviderConfig = {
  providerType: 'openai_compatible',
  baseUrl: 'https://llm.example.com/v1',
  model: 'test-model',
  apiKey: 'test-key-0000000000000000',
};
