import { describe, expect, it } from 'vitest';
import { runWorkerLoop } from './loop';

describe('worker loop', () => {
  it('stops claiming when the signal aborts and passes the signal to in-flight work', async () => {
    const ctl = new AbortController();
    const seen: string[] = [];
    let inflightAborted = false;
    const done = runWorkerLoop({
      workerId: 'w',
      concurrency: 2,
      pollMs: 5,
      signal: ctl.signal,
      processOne: async (slot, { signal }) => {
        seen.push(slot);
        if (seen.length === 2) {
          // an "in-flight step" that notices shutdown
          await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
          inflightAborted = true;
        }
        return null;
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    ctl.abort();
    await done;
    expect(inflightAborted).toBe(true);
    const callsAtStop = seen.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.length).toBe(callsAtStop); // nothing claimed after shutdown
    expect(new Set(seen)).toEqual(new Set(['w#1', 'w#2']));
  });

  it('survives errors with backoff and keeps polling', async () => {
    const ctl = new AbortController();
    let n = 0;
    const logs: string[] = [];
    const done = runWorkerLoop({
      workerId: 'w',
      concurrency: 1,
      pollMs: 5,
      signal: ctl.signal,
      log: (m) => logs.push(m),
      processOne: async () => {
        n++;
        if (n === 1) throw new Error('db hiccup');
        if (n >= 3) ctl.abort();
        return null;
      },
    });
    await done;
    expect(logs).toContain('worker.error');
    expect(n).toBeGreaterThanOrEqual(3);
  });
});
