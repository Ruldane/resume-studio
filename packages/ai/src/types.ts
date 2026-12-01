import type { z } from 'zod';
import type { ProviderError } from './errors';

/** Provider families with a direct adapter. Model IDs are always user configuration, never hardcoded. */
export const PROVIDER_TYPES = [
  'openai',
  'anthropic',
  'zai_glm',
  'openai_compatible',
  'ollama',
  'gemini',
  'openrouter',
] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const PROVIDER_LABELS: Record<ProviderType, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  zai_glm: 'Z.AI GLM (OpenAI-compatible)',
  openai_compatible: 'OpenAI-compatible API',
  ollama: 'Ollama (local, OpenAI-compatible)',
  gemini: 'Google Gemini (OpenAI-compatible)',
  openrouter: 'OpenRouter',
};

/** A provider configuration with the secret already decrypted. Never log, serialise or persist this object. */
export interface ProviderConfig {
  providerType: ProviderType;
  /** Required for `zai_glm` and `openai_compatible`; optional proxy override for OpenAI/Anthropic. */
  baseUrl?: string | null;
  /** User-configured model ID. */
  model: string;
  apiKey?: string | null;
  /** Per-call timeout; defaults to RUN_LIMITS.modelCallTimeoutMs. */
  timeoutMs?: number;
  maxOutputTokens?: number;
  temperature?: number;
  /** OpenAI-compatible endpoints only: set when the endpoint supports JSON-schema structured output. */
  supportsStructuredOutputs?: boolean;
  /** Informational context window, supplied by the user (never guessed). */
  contextLimit?: number;
  /** User-declared (not verified) image input support; gates consented screenshot import. */
  supportsVision?: boolean;
}

export interface ModelImage {
  data: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
}

export interface ModelRequest {
  system?: string;
  prompt: string;
  /** Image inputs (vision). Only sent by callers that checked consent and the provider's declared vision support. */
  images?: ModelImage[];
  maxOutputTokens?: number;
  temperature?: number;
  /**
   * Descriptive metadata for external-agent execution (contract id such as `letter_draft@1`, a human purpose).
   * Provider adapters ignore it; it is never sent to a provider.
   */
  task?: { contract?: string; purpose?: string };
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface TextResult {
  text: string;
  usage: TokenUsage;
  finishReason: string;
  latencyMs: number;
  model: string;
}

export interface StructuredResult<T> {
  value: T;
  usage: TokenUsage;
  /** Model calls made (1 + repair attempts). */
  calls: number;
  repairs: number;
  latencyMs: number;
  model: string;
}

export type ModelEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'finish';
      text: string;
      usage: TokenUsage;
      finishReason: string;
      latencyMs: number;
      firstChunkMs?: number;
    };

export type ProbeStatus = 'pass' | 'fail' | 'skipped';
export interface ProbeResult {
  status: ProbeStatus;
  latencyMs?: number;
  error?: { kind: string; message: string };
  note?: string;
}

/**
 * Result of real minimal calls against the configured endpoint. Untested capabilities are reported as
 * `'untested'`, never assumed (SPEC §8.1: test actual capabilities rather than claiming parity).
 */
export interface CapabilityReport {
  providerType: ProviderType;
  model: string;
  /** Hostname only; never the full URL with path or credentials. */
  endpointHost: string;
  checkedAt: string;
  /** True when at least text generation worked. */
  ok: boolean;
  text: boolean;
  streaming: boolean;
  structuredOutput: 'native' | 'validated-fallback' | 'unsupported' | 'untested';
  /** Tool calling is brokered by the host, so it is not probed on the model. */
  tools: 'untested';
  vision: 'untested';
  /** Whether the provider reported token usage on a real call. */
  usage: boolean;
  contextLimit?: number;
  probes: { text: ProbeResult; streaming: ProbeResult; structured: ProbeResult };
  notes: string[];
  error?: { kind: string; message: string; retryAfterMs?: number };
}

export interface AdapterOptions {
  /** Custom fetch (tests, proxies). Providers use it for every request. */
  fetch?: typeof fetch;
  /** Admin allowlist of `host:port` entries for local providers (ALLOW_LOCAL_PROVIDER_HOSTS). */
  allowLocalHosts?: string;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  modelFactory?: (config: ProviderConfig) => import('ai').LanguageModel;
  /** Bounded repair attempts for structured output (default 1). */
  maxRepairs?: number;
  /** Receives redacted diagnostic records. Never receives prompts or keys. */
  log?: (record: Record<string, unknown>) => void;
  now?: () => number;
}

export interface ModelAdapter {
  readonly providerType: ProviderType;
  readonly model: string;
  /** Real minimal calls: text, streaming, structured output. */
  test(signal?: AbortSignal): Promise<CapabilityReport>;
  stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelEvent, void, void>;
  generateText(request: ModelRequest, signal?: AbortSignal): Promise<TextResult>;
  generateStructured<T>(
    request: ModelRequest,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<StructuredResult<T>>;
}

export type { ProviderError };
