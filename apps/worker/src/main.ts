import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { getDb } from '@resume-studio/db';
import { closeRenderer } from '@resume-studio/renderer';
import { createServices, envFromProcess, safeErrorMessage } from '@resume-studio/services';
import { runWorkerLoop } from './loop';

/** Load the repository-root .env (Node built-in loader), like the CLI scripts. */
function loadEnv() {
  for (const dir of [process.cwd(), resolve(process.cwd(), '..'), resolve(process.cwd(), '../..')]) {
    const file = resolve(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
  }
}

const log = (message: string, meta: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), service: 'worker', message, ...meta }));

async function main() {
  loadEnv();
  const concurrency = Math.max(1, Number.parseInt(process.env.WORKER_CONCURRENCY ?? '2', 10) || 2);
  const pollMs = Math.max(250, Number.parseInt(process.env.WORKER_POLL_MS ?? '1000', 10) || 1000);
  const graceMs = Math.max(
    1_000,
    Number.parseInt(process.env.WORKER_SHUTDOWN_GRACE_MS ?? '25000', 10) || 25_000,
  );
  const workerId = `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;

  const { db, close } = await getDb();
  // The skill registry is wired in by the application container; the worker uses the same factory.
  const services = createServices(db, envFromProcess());

  const ctl = new AbortController();
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log('worker.stopping', { signal });
    ctl.abort();
    // Hard stop if a step does not hand its task back in time (the lease then simply expires).
    setTimeout(() => {
      log('worker.forced_exit');
      process.exit(1);
    }, graceMs).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  // Workflow steps and spoken-interview tasks (transcription, fact extraction) share the durable queue. The order
  // alternates so neither kind starves the other; each claim only takes tasks of its own kinds.
  let turn = 0;
  const processAny = async (slot: string, opts: { signal: AbortSignal }) => {
    const voiceFirst = turn++ % 2 === 1;
    const first = voiceFirst ? services.voice : services.runs;
    const second = voiceFirst ? services.runs : services.voice;
    return (await first.processOne(slot, opts)) ?? (await second.processOne(slot, opts));
  };

  log('worker.started', { workerId, concurrency, pollMs });
  try {
    await runWorkerLoop({
      workerId,
      concurrency,
      pollMs,
      signal: ctl.signal,
      processOne: processAny,
      log,
    });
  } finally {
    await closeRenderer().catch(() => {});
    await close().catch(() => {});
    log('worker.stopped');
  }
}

main().catch((e) => {
  console.error(
    JSON.stringify({
      service: 'worker',
      message: 'fatal',
      error: safeErrorMessage(e),
    }),
  );
  process.exit(1);
});
