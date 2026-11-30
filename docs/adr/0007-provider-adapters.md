# ADR-0007: Provider adapters behind one interface

Status: accepted (M3, extended in M6 and M7).

## Decision
- `packages/ai` exposes `ModelAdapter` (`generateText`, `generateStructured`, streaming, capability test) over the Vercel
  AI SDK 7 (`@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`). Provider types: `openai`, `anthropic`,
  `zai_glm`, `openai_compatible`, `ollama`, `gemini`, `openrouter`. Model ids are configured per provider and never
  hardcoded.
- Structured output is validated with Zod and repaired a bounded number of times. There is **no automatic fallback to
  another provider**; the provider and model are frozen into each run.
- Keys are entered in the UI, encrypted with AES-256-GCM (ADR-0009) and never read from the server environment by the
  adapters. `store: false` is sent to OpenAI so responses are not retained there.
- Sending candidate data needs per-provider consent (`dataConsent`).
- Remote endpoints must be https; local endpoints only through `ALLOW_LOCAL_PROVIDER_HOSTS`. Since M7 every request
  re-checks the resolved address and forbids redirects, and workspace budgets are checked before each call.

## Live verification
Anthropic `claude-haiku-5-5` only (capability test, tailoring run, letter and question drafts on synthetic demo data).
Z.AI: key valid, account without balance (error 1113). OpenAI, Gemini, OpenRouter and Ollama have not been exercised live.
The per-request address check added in M7 was not re-run against a live provider.
