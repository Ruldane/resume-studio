/**
 * Worker polling loop. Each slot claims one task at a time; claims are leased and heartbeated by the run engine, so
 * several slots (and several worker processes) can poll the same PostgreSQL queue safely.
 *
 * Shutdown: aborting the signal stops claiming immediately. A step still running receives the same signal, so its
 * provider call is aborted and the task is handed back untouched (the engine resumes it on the next claim);
 * a step that is already committing finishes its transaction.
 */

import { safeErrorMessage } from '@resume-studio/services';

export interface WorkerLoopOptions {
  workerId: string;
  concurrency: number;
  pollMs: number;
  signal: AbortSignal;
  /** Claims and executes at most one task; null when the queue is empty. */
  processOne: (slotId: string, opts: { signal: AbortSignal }) => Promise<unknown>;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function runWorkerLoop(opts: WorkerLoopOptions): Promise<void> {
  const log = opts.log ?? (() => {});
  const slots = Math.max(1, Math.min(32, Math.floor(opts.concurrency)));
  let backoff = 500;
  const loops = Array.from({ length: slots }, async (_, i) => {
    const slotId = `${opts.workerId}#${i + 1}`;
    while (!opts.signal.aborted) {
      try {
        const result = await opts.processOne(slotId, { signal: opts.signal });
        if (result === null || result === undefined) {
          backoff = 500;
          await sleep(opts.pollMs, opts.signal);
        }
      } catch (e) {
        // Never log the error object itself: it could carry provider detail, and ORM errors embed bound parameters.
        log('worker.error', {
          slot: slotId,
          message: safeErrorMessage(e, 200),
        });
        await sleep(backoff, opts.signal);
        backoff = Math.min(backoff * 2, 15_000);
      }
    }
  });
  await Promise.all(loops);
}
