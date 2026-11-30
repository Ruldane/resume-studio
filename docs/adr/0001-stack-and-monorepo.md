# ADR-0001: Stack and monorepo layout

Status: accepted (M0/M1). Verified versions are those in the `package.json` files and `pnpm-lock.yaml`.

## Context
SPEC §4 asks for a TypeScript monorepo with a Next.js App Router web app, PostgreSQL, a worker, and decoupled domain,
services, provider, renderer and UI layers.

## Decision
- pnpm workspaces (`apps/web`, `apps/worker`, `packages/*`), Node 24.11.1 (`.nvmrc`, `engines`), TypeScript 6, strict.
- Web: Next.js 16 (App Router, Node runtime), React 19, Tailwind, Radix primitives, TanStack Query.
- Database: PostgreSQL 17 with Drizzle ORM 0.45 and generated SQL migrations in `packages/db/drizzle`.
- Tests: Vitest 5 (unit and integration, PGlite), Playwright (E2E, run against a running server). Lint and format: Biome.
- Dependency direction: domain (Zod schemas, policy) <- db, security <- services (use cases, authorization) <- web routes,
  worker, MCP server. Provider SDKs live only in `packages/ai`; Chromium only in `packages/renderer`.
- One Docker image runs web, worker and the migrate/seed task; Compose chooses the command.

## Consequences
- Business logic is in `packages/services` and takes an `Actor` on every call, so routes, the worker and MCP share one
  authorization path.
- The worker runs TypeScript through `tsx`; the image therefore ships sources and the full workspace.
- pnpm 12 cannot be unpacked by corepack; the Dockerfile and CI install it with npm.
