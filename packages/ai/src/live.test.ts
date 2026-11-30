/**
 * Live provider smoke tests. They run only when the matching environment variables exist, send only harmless
 * synthetic probe text, and never print keys or responses. Mock-based tests elsewhere are contract tests, not proof of
 * live compatibility (SPEC §19).
 *
 *   LIVE_OPENAI_API_KEY / LIVE_OPENAI_MODEL
 *   LIVE_ANTHROPIC_API_KEY / LIVE_ANTHROPIC_MODEL
 *   LIVE_GLM_API_KEY / LIVE_GLM_MODEL / LIVE_GLM_BASE_URL
 *   LIVE_COMPAT_API_KEY / LIVE_COMPAT_MODEL / LIVE_COMPAT_BASE_URL
 */
import { describe, expect, it } from 'vitest';
import { testCapabilities } from './adapter';
import type { ProviderConfig } from './types';

const env = process.env;

const CASES: Array<{ name: string; config: ProviderConfig | null }> = [
  {
    name: 'OpenAI',
    config:
      env.LIVE_OPENAI_API_KEY && env.LIVE_OPENAI_MODEL
        ? { providerType: 'openai', model: env.LIVE_OPENAI_MODEL, apiKey: env.LIVE_OPENAI_API_KEY }
        : null,
  },
  {
    name: 'Anthropic',
    config:
      env.LIVE_ANTHROPIC_API_KEY && env.LIVE_ANTHROPIC_MODEL
        ? { providerType: 'anthropic', model: env.LIVE_ANTHROPIC_MODEL, apiKey: env.LIVE_ANTHROPIC_API_KEY }
        : null,
  },
  {
    name: 'Z.AI GLM',
    config:
      env.LIVE_GLM_API_KEY && env.LIVE_GLM_MODEL && env.LIVE_GLM_BASE_URL
        ? {
            providerType: 'zai_glm',
            model: env.LIVE_GLM_MODEL,
            apiKey: env.LIVE_GLM_API_KEY,
            baseUrl: env.LIVE_GLM_BASE_URL,
          }
        : null,
  },
  {
    name: 'OpenAI-compatible',
    config:
      env.LIVE_COMPAT_API_KEY && env.LIVE_COMPAT_MODEL && env.LIVE_COMPAT_BASE_URL
        ? {
            providerType: 'openai_compatible',
            model: env.LIVE_COMPAT_MODEL,
            apiKey: env.LIVE_COMPAT_API_KEY,
            baseUrl: env.LIVE_COMPAT_BASE_URL,
          }
        : null,
  },
];

describe.each(CASES)('live provider: $name', ({ config }) => {
  it.skipIf(!config)(
    'passes the text and streaming probes and reports structured output honestly',
    async () => {
      const report = await testCapabilities(config as ProviderConfig);
      expect(report.error?.kind, 'provider error kind').toBeUndefined();
      expect(report.text).toBe(true);
      expect(report.streaming).toBe(true);
      expect(['native', 'validated-fallback', 'unsupported']).toContain(report.structuredOutput);
      expect(JSON.stringify(report)).not.toContain((config as ProviderConfig).apiKey as string);
    },
    120_000,
  );
});
