# ADR-0004: PostgreSQL-backed durable task queue

Status: accepted (M3). Referenced from `packages/db/src/schema.ts` and `packages/services/src/run-queue.ts`.

## Context
SPEC §4.1 allows pg-boss "or equivalent" and forbids a mandatory Redis. Runs must survive worker crashes, resume without
duplicate writes, and be cancellable.

## Decision
A small `tasks` table with `FOR UPDATE SKIP LOCKED` claims, leases with heartbeats, an attempt counter and an idempotency
key. Finishing a task happens in the same transaction as the step's own writes and requires the caller to still hold the
lease, so a superseded worker cannot commit. A task past `max_attempts` is marked exhausted instead of being retried
forever. The worker polls (`WORKER_POLL_MS`) with `WORKER_CONCURRENCY` slots per process and drains on SIGTERM for
`WORKER_SHUTDOWN_GRACE_MS`.

## Consequences
- No extra service and no extra dependency; behaviour is inspectable with SQL.
- Polling latency (default 1 s) instead of LISTEN/NOTIFY; throughput is bounded by Postgres, which is adequate for the
  single-user to small-team scale this product targets.
- Run events are stored in the database, so event streams can resume from a sequence number.
