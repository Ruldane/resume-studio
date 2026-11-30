/**
 * In-memory token bucket rate limiter keyed by string (per user, per token, per IP...). Single-process only: for
 * multi-instance deployments back it with a shared store. Memory is bounded by `maxKeys` (oldest-touched evicted).
 */

export interface RateLimiterOptions {
  /** Maximum burst (bucket size). Must be > 0. */
  capacity: number;
  /** Tokens added per second. Must be >= 0. */
  refillPerSec: number;
  /** Maximum tracked keys before least-recently-used eviction. Default 10 000. */
  maxKeys?: number;
  /** Clock in milliseconds (injectable for tests). Default Date.now. */
  now?: () => number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Whole tokens left after this call. */
  remaining: number;
  /** When denied: milliseconds until enough tokens are available (Infinity if never). 0 when allowed. */
  retryAfterMs: number;
}

export interface RateLimiter {
  take(key: string, cost?: number): RateLimitResult;
  reset(key: string): void;
  size(): number;
}

interface Bucket {
  tokens: number;
  updated: number;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { capacity, refillPerSec } = options;
  if (!(Number.isFinite(capacity) && capacity > 0))
    throw new RangeError('capacity must be a positive number');
  if (!(Number.isFinite(refillPerSec) && refillPerSec >= 0))
    throw new RangeError('refillPerSec must be >= 0');
  const maxKeys = options.maxKeys ?? 10_000;
  if (!(Number.isInteger(maxKeys) && maxKeys > 0)) throw new RangeError('maxKeys must be a positive integer');
  const now = options.now ?? Date.now;
  // Map preserves insertion order; re-inserting on access gives LRU ordering.
  const buckets = new Map<string, Bucket>();

  const refill = (b: Bucket, t: number) => {
    const elapsed = Math.max(0, t - b.updated) / 1000;
    b.tokens = Math.min(capacity, b.tokens + elapsed * refillPerSec);
    b.updated = t;
  };

  return {
    take(key, cost = 1) {
      if (!(Number.isFinite(cost) && cost > 0)) throw new RangeError('cost must be a positive number');
      const t = now();
      let b = buckets.get(key);
      if (b) {
        buckets.delete(key);
        refill(b, t);
      } else {
        b = { tokens: capacity, updated: t };
        while (buckets.size >= maxKeys) {
          const oldest = buckets.keys().next().value as string;
          buckets.delete(oldest);
        }
      }
      buckets.set(key, b);
      // Small epsilon absorbs floating point drift from fractional refills.
      if (b.tokens + 1e-9 >= cost) {
        b.tokens = Math.max(0, b.tokens - cost);
        return { allowed: true, remaining: Math.floor(b.tokens + 1e-9), retryAfterMs: 0 };
      }
      const retryAfterMs =
        cost > capacity || refillPerSec === 0
          ? Number.POSITIVE_INFINITY
          : Math.ceil(((cost - b.tokens) / refillPerSec) * 1000);
      return { allowed: false, remaining: Math.floor(b.tokens + 1e-9), retryAfterMs };
    },
    reset(key) {
      buckets.delete(key);
    },
    size() {
      return buckets.size;
    },
  };
}
