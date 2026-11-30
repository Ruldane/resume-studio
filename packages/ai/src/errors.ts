/**
 * Typed provider error classification (SPEC §8.1, A07). Vendor/SDK errors are mapped to a small closed set so the
 * run engine and UI can decide on retry, user action or failure without parsing messages. Messages are redacted:
 * they never contain keys, request bodies or the raw response body.
 */
import { redactSecrets } from '@resume-studio/security';
import {
  APICallError,
  JSONParseError,
  LoadAPIKeyError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  NoSuchModelError,
  RetryError,
  StreamProviderError,
  TypeValidationError,
} from 'ai';

export const PROVIDER_ERROR_KINDS = [
  'invalid_key',
  'rate_limited',
  'quota_exceeded',
  'model_not_found',
  'timeout',
  'network',
  'content_filtered',
  'invalid_output',
  'aborted',
  'bad_request',
  'server_error',
  'unsafe_endpoint',
  'unknown',
] as const;
export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

const RETRYABLE: ReadonlySet<ProviderErrorKind> = new Set([
  'rate_limited',
  'timeout',
  'network',
  'server_error',
]);

const USER_MESSAGES: Record<ProviderErrorKind, string> = {
  invalid_key:
    'The provider rejected the API key (unauthorised or forbidden). Check the key and its permissions.',
  rate_limited: 'The provider rate limit was reached.',
  quota_exceeded:
    'The provider account has no remaining balance or quota. Add credit or change the plan, then test again.',
  model_not_found:
    'The provider does not know this model ID. Check the model name configured for this provider.',
  timeout: 'The provider did not answer in time.',
  network: 'The provider could not be reached.',
  content_filtered: 'The provider declined or filtered this request.',
  invalid_output: 'The model output did not satisfy the required schema.',
  aborted: 'The request was cancelled.',
  bad_request: 'The provider rejected the request as invalid.',
  server_error: 'The provider reported a server error.',
  unsafe_endpoint: 'The provider endpoint is not allowed.',
  unknown: 'The provider call failed.',
};

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  constructor(
    readonly kind: ProviderErrorKind,
    message?: string,
    readonly extra: {
      statusCode?: number;
      retryAfterMs?: number;
      /** Redacted, truncated provider detail for diagnostics (never the request). */
      detail?: string;
      attempts?: number;
    } = {},
  ) {
    super(message ?? USER_MESSAGES[kind]);
  }
  get retryable() {
    return RETRYABLE.has(this.kind);
  }
  get statusCode() {
    return this.extra.statusCode;
  }
  get retryAfterMs() {
    return this.extra.retryAfterMs;
  }
  toJSON() {
    return {
      kind: this.kind,
      message: this.message,
      retryable: this.retryable,
      ...(this.extra.statusCode !== undefined && { statusCode: this.extra.statusCode }),
      ...(this.extra.retryAfterMs !== undefined && { retryAfterMs: this.extra.retryAfterMs }),
      ...(this.extra.detail && { detail: this.extra.detail }),
    };
  }
}

export interface ClassifyContext {
  /** Fires when our own timeout elapsed. */
  timeoutSignal?: AbortSignal;
  /** The caller's cancellation signal. */
  callerSignal?: AbortSignal;
}

const MAX_DETAIL = 300;

function safeDetail(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const flat = redactSecrets(text).replace(/\s+/g, ' ').trim();
  return flat ? flat.slice(0, MAX_DETAIL) : undefined;
}

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return undefined;
}

/** Parses `retry-after-ms` and `retry-after` (seconds or HTTP date). Returns undefined when absent/invalid. */
export function parseRetryAfterMs(headers: Record<string, string> | undefined, nowMs = Date.now()) {
  const ms = header(headers, 'retry-after-ms');
  if (ms !== undefined && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.round(Number(ms));
  const ra = header(headers, 'retry-after');
  if (ra === undefined) return undefined;
  const t = ra.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 1000);
  const date = Date.parse(t);
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}

const CONTENT_FILTER_RE =
  /content[_ -]?(filter|policy)|contentfilter|moderation|safety system|responsible[_ ]?ai/i;
const MODEL_MISSING_RE =
  /model[_ ]?not[_ ]?found|(model|deployment)[^.]{0,80}(does not exist|not exist|not found|unknown|invalid|not supported)|no such model/i;
/** Empty balance / exhausted quota (OpenAI insufficient_quota, Anthropic credit balance, Z.AI code 1113). */
const QUOTA_RE =
  /insufficient[_ ]?(quota|balance|funds)|credit balance is too low|no resource package|"code":"1113"|recharge|billing (hard )?limit|exceeded your current quota/i;
const AUTH_RE = /authentication|invalid[_ ]?api[_ ]?key|unauthori[sz]ed|incorrect api key|invalid x-api-key/i;

function classifyHttp(status: number | undefined, body: string): ProviderErrorKind | undefined {
  if (status === undefined) return undefined;
  if (status === 402) return 'quota_exceeded';
  if ((status === 429 || status === 400 || status === 403) && QUOTA_RE.test(body)) return 'quota_exceeded';
  if (status === 401 || status === 403) return 'invalid_key';
  if (status === 429) return 'rate_limited';
  if (status === 404) return 'model_not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'server_error';
  if (status === 400 || status === 422 || status === 413) {
    if (CONTENT_FILTER_RE.test(body)) return 'content_filtered';
    if (MODEL_MISSING_RE.test(body)) return 'model_not_found';
    if (AUTH_RE.test(body)) return 'invalid_key';
    return 'bad_request';
  }
  return 'unknown';
}

const NETWORK_CODES =
  /ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|fetch failed/i;
const TIMEOUT_CODES =
  /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|timed? ?out/i;

function causeChain(err: unknown): unknown[] {
  const out: unknown[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 6 && cur; i++) {
    out.push(cur);
    cur = (cur as { cause?: unknown }).cause;
  }
  return out;
}

function errText(c: unknown): string {
  return `${(c as Error | undefined)?.message ?? ''} ${(c as { code?: string } | undefined)?.code ?? ''}`;
}

/** Maps any thrown value from the AI SDK or the transport to a {@link ProviderError}. Never throws. */
export function classifyError(err: unknown, ctx: ClassifyContext = {}): ProviderError {
  if (err instanceof ProviderError) return err;
  if (RetryError.isInstance(err)) return classifyError(err.lastError, ctx);

  if (ctx.callerSignal?.aborted) return new ProviderError('aborted');
  if (ctx.timeoutSignal?.aborted) return new ProviderError('timeout');

  if (APICallError.isInstance(err)) {
    const body = err.responseBody ?? '';
    const kind =
      classifyHttp(err.statusCode, `${body} ${err.message}`) ??
      (causeChain(err).some((c) => TIMEOUT_CODES.test(errText(c))) ? 'timeout' : 'network');
    return new ProviderError(kind, undefined, {
      statusCode: err.statusCode,
      ...(kind === 'rate_limited' && { retryAfterMs: parseRetryAfterMs(err.responseHeaders) }),
      detail: safeDetail(body || err.message),
    });
  }
  if (StreamProviderError.isInstance(err)) {
    const kind = classifyHttp(err.statusCode, `${err.message} ${err.type ?? ''} ${err.code ?? ''}`);
    return new ProviderError(kind ?? (err.isRetryable ? 'server_error' : 'unknown'), undefined, {
      statusCode: err.statusCode,
      detail: safeDetail(err.message),
    });
  }
  if (LoadAPIKeyError.isInstance(err)) {
    return new ProviderError('invalid_key', 'No API key is configured for this provider.');
  }
  if (NoSuchModelError.isInstance(err)) return new ProviderError('model_not_found');
  if (
    NoObjectGeneratedError.isInstance(err) ||
    NoOutputGeneratedError.isInstance(err) ||
    JSONParseError.isInstance(err) ||
    TypeValidationError.isInstance(err)
  ) {
    return new ProviderError('invalid_output', undefined, { detail: safeDetail(err.message) });
  }

  const name = (err as { name?: string } | null)?.name;
  if (name === 'AbortError') return new ProviderError('aborted');
  if (name === 'TimeoutError') return new ProviderError('timeout');
  for (const c of causeChain(err)) {
    const text = errText(c);
    if (TIMEOUT_CODES.test(text))
      return new ProviderError('timeout', undefined, { detail: safeDetail(text) });
    if (NETWORK_CODES.test(text))
      return new ProviderError('network', undefined, { detail: safeDetail(text) });
  }
  return new ProviderError('unknown', undefined, {
    detail: safeDetail(err instanceof Error ? err.message : String(err)),
  });
}

export interface RetryPolicy {
  /** Maximum attempts including the first. */
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, baseMs: 1_000, maxMs: 60_000 };

/**
 * Delay before retrying a retryable error: honours `retry-after` (never sooner), otherwise exponential backoff
 * with jitter. `random` is injectable for deterministic tests.
 */
export function retryDelayMs(
  error: ProviderError,
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  if (error.retryAfterMs !== undefined) {
    return Math.min(policy.maxMs * 4, Math.max(error.retryAfterMs, 0)) + Math.round(random() * 250);
  }
  const exp = Math.min(policy.maxMs, policy.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp * (0.5 + random() * 0.5));
}
