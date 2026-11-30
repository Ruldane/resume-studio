/**
 * PostgreSQL-backed durable task queue (ADR-0004): SKIP LOCKED claims, leases with heartbeats and an attempt
 * counter. A worker that dies simply stops heartbeating; once its lease expires any worker can reclaim the task.
 * All writes that finish a task must go through `complete(...)` inside the same transaction as the work's own
 * writes, and require the caller to still hold the lease, so a superseded worker can never commit.
 */
import { type Db, type DbOrTx, tasks } from '@resume-studio/db';
import { and, asc, eq, lt, lte, or, sql } from 'drizzle-orm';

export type TaskRow = typeof tasks.$inferSelect;

export interface EnqueueInput {
  workspaceId: string;
  kind: string;
  payload: Record<string, unknown>;
  /** Unique: enqueueing the same key twice is a no-op (idempotent scheduling). */
  idempotencyKey: string;
  runAt?: Date;
  maxAttempts?: number;
}

export interface ClaimResult {
  task: TaskRow;
  /** True when this task has already been attempted more often than allowed (crash loop): do not execute it. */
  exhausted: boolean;
}

export class LeaseLostError extends Error {
  override readonly name = 'LeaseLostError';
  constructor() {
    super('The task lease was lost; the work was not committed.');
  }
}

export function createTaskQueue(db: Db, clock: () => Date = () => new Date()) {
  return {
    /** Idempotent insert. Returns true when a new task was created. */
    async enqueue(tx: DbOrTx, input: EnqueueInput): Promise<boolean> {
      const rows = await tx
        .insert(tasks)
        .values({
          workspaceId: input.workspaceId,
          kind: input.kind,
          payload: input.payload,
          idempotencyKey: input.idempotencyKey,
          runAt: input.runAt ?? clock(),
          maxAttempts: input.maxAttempts ?? 3,
        })
        .onConflictDoNothing({ target: tasks.idempotencyKey })
        .returning({ id: tasks.id });
      return rows.length > 0;
    },

    /**
     * Claims the next ready task (queued and due, or running with an expired lease). `FOR UPDATE SKIP LOCKED` lets
     * several workers poll concurrently without blocking or double-claiming.
     */
    async claim(workerId: string, opts: { leaseMs: number; kinds?: string[] }): Promise<ClaimResult | null> {
      const now = clock();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(tasks)
          .where(
            and(
              or(
                and(eq(tasks.state, 'queued'), lte(tasks.runAt, now)),
                and(eq(tasks.state, 'running'), lt(tasks.lockedUntil, now)),
              ),
              opts.kinds?.length ? or(...opts.kinds.map((k) => eq(tasks.kind, k))) : undefined,
            ),
          )
          .orderBy(asc(tasks.runAt), asc(tasks.createdAt))
          .limit(1)
          .for('update', { skipLocked: true });
        if (!row) return null;
        const attempts = row.attempts + 1;
        const exhausted = attempts > row.maxAttempts;
        const [claimed] = await tx
          .update(tasks)
          .set({
            state: 'running',
            lockedBy: workerId,
            lockedUntil: new Date(now.getTime() + opts.leaseMs),
            attempts,
            updatedAt: now,
          })
          .where(eq(tasks.id, row.id))
          .returning();
        return { task: claimed!, exhausted };
      });
    },

    /** Extends the lease. Returns false when the lease is no longer ours (expired and reclaimed, or cancelled). */
    async heartbeat(taskId: string, workerId: string, leaseMs: number): Promise<boolean> {
      const now = clock();
      const rows = await db
        .update(tasks)
        .set({ lockedUntil: new Date(now.getTime() + leaseMs), updatedAt: now })
        .where(and(eq(tasks.id, taskId), eq(tasks.lockedBy, workerId), eq(tasks.state, 'running')))
        .returning({ id: tasks.id });
      return rows.length > 0;
    },

    /** Within the work's own transaction: proves we still hold the lease (row lock) or aborts the transaction. */
    async assertLease(tx: DbOrTx, taskId: string, workerId: string): Promise<void> {
      const [row] = await tx
        .select({ lockedBy: tasks.lockedBy, state: tasks.state })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .for('update');
      if (row?.state !== 'running' || row.lockedBy !== workerId) throw new LeaseLostError();
    },

    /** Marks a task done inside the work transaction (call after assertLease). */
    async complete(tx: DbOrTx, taskId: string, result?: unknown): Promise<void> {
      await tx
        .update(tasks)
        .set({ state: 'done', result: result ?? null, lockedUntil: null, updatedAt: clock() })
        .where(eq(tasks.id, taskId));
    },

    async failTask(tx: DbOrTx, taskId: string, error: string): Promise<void> {
      await tx
        .update(tasks)
        .set({ state: 'failed', lastError: error.slice(0, 500), lockedUntil: null, updatedAt: clock() })
        .where(eq(tasks.id, taskId));
    },

    /** Gives a claimed task back (graceful shutdown): it becomes immediately claimable again. */
    async release(taskId: string, workerId: string): Promise<void> {
      await db
        .update(tasks)
        .set({
          state: 'queued',
          lockedBy: null,
          lockedUntil: null,
          // A graceful hand-back is not a crash: do not count it against the attempt budget.
          attempts: sql`greatest(${tasks.attempts} - 1, 0)`,
          runAt: clock(),
          updatedAt: clock(),
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.lockedBy, workerId), eq(tasks.state, 'running')));
    },
  };
}

export type TaskQueue = ReturnType<typeof createTaskQueue>;
