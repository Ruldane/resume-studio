# Architecture decisions

Index of the decision records in [`docs/adr/`](adr). Each record states what was decided and what it costs; none of
them claims more than the repository demonstrates.

| ADR | Decision | Status |
|---|---|---|
| [0001](adr/0001-stack-and-monorepo.md) | pnpm monorepo, Next.js 16, PostgreSQL 17 + Drizzle, Vitest/Playwright/Biome, one image for web, worker and tasks | accepted |
| [0002](adr/0002-auth-argon2id-node-crypto.md) | Local email/password with Argon2id from `node:crypto`, opaque hashed sessions, no auth library | accepted |
| [0003](adr/0003-postgres-and-pglite-tests.md) | PostgreSQL at runtime, PGlite for isolated tests, forward-only migrations | accepted |
| [0004](adr/0004-postgres-task-queue.md) | Durable run queue in PostgreSQL (`SKIP LOCKED`, leases), no Redis, no pg-boss | accepted |
| [0005](adr/0005-renderer-baseline.md) | Own Chromium HTML/CSS print renderer, `docx`, verified round-trip parsing | accepted |
| [0006](adr/0006-skills-registry.md) | Versioned, audited, pinned SKILL.md registry; scripts never run | accepted |
| [0007](adr/0007-provider-adapters.md) | One adapter interface over the AI SDK, no fallback, encrypted BYOK keys | accepted |
| [0008](adr/0008-mcp-server-and-client.md) | MCP server with scoped read-only tokens and proposal-only writes; consent-gated client | accepted |
| [0009](adr/0009-secrets-privacy-budgets.md) | AES-256-GCM secrets, candidate export and permanent deletion, workspace model budgets | accepted |

Decisions that SPEC left open and that were settled by defaults rather than a spike: no object-storage backend other than
the local filesystem (the interface exists), no vector search, no OCR, no telemetry. Revisit them through new ADRs.
