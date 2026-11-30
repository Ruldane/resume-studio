import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit';

describe('createRateLimiter', () => {
  it('allows bursts up to capacity then refills over time', () => {
    let now = 0;
    const rl = createRateLimiter({ capacity: 3, refillPerSec: 1, now: () => now });
    expect(rl.take('a').allowed).toBe(true);
    expect(rl.take('a').allowed).toBe(true);
    const third = rl.take('a');
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);
    const denied = rl.take('a');
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(1000);
    now = 500;
    expect(rl.take('a').allowed).toBe(false);
    now = 1000;
    expect(rl.take('a').allowed).toBe(true);
    now = 100_000;
    expect(rl.take('a').remaining).toBe(2);
  });

  it('isolates keys', () => {
    const rl = createRateLimiter({ capacity: 1, refillPerSec: 0.1, now: () => 0 });
    expect(rl.take('user:1').allowed).toBe(true);
    expect(rl.take('user:1').allowed).toBe(false);
    expect(rl.take('user:2').allowed).toBe(true);
  });

  it('supports weighted costs and reset', () => {
    const rl = createRateLimiter({ capacity: 10, refillPerSec: 1, now: () => 0 });
    expect(rl.take('k', 7).allowed).toBe(true);
    const r = rl.take('k', 5);
    expect(r.allowed).toBe(false);
    expect(r.retryAfterMs).toBe(2000);
    expect(rl.take('k', 11).allowed).toBe(false);
    rl.reset('k');
    expect(rl.take('k', 10).allowed).toBe(true);
  });

  it('bounds memory by evicting the oldest idle keys', () => {
    let now = 0;
    const rl = createRateLimiter({ capacity: 1, refillPerSec: 1, maxKeys: 2, now: () => now });
    rl.take('a');
    now = 1;
    rl.take('b');
    now = 2;
    rl.take('c');
    expect(rl.size()).toBe(2);
  });

  it('validates configuration', () => {
    expect(() => createRateLimiter({ capacity: 0, refillPerSec: 1 })).toThrow();
    expect(() => createRateLimiter({ capacity: 1, refillPerSec: -1 })).toThrow();
    const rl = createRateLimiter({ capacity: 1, refillPerSec: 1 });
    expect(() => rl.take('a', 0)).toThrow();
  });
});
