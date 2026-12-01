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
  /** Whether `cost` tokens are currently available, without consuming any. */
  peek(key: string, cost?: number): boolean;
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
    peek(key, cost = 1) {
      const b = buckets.get(key);
      if (!b) return cost <= capacity;
      const elapsed = Math.max(0, now() - b.updated) / 1000;
      return Math.min(capacity, b.tokens + elapsed * refillPerSec) + 1e-9 >= cost;
    },
    reset(key) {
      buckets.delete(key);
    },
    size() {
      return buckets.size;
    },
  };
}

// ───────────────────────────── named route policies ─────────────────────────────

/**
 * Named limiter policies used by the HTTP layer (one place to read and tune them). Each policy is a token bucket:
 * `capacity` is the burst, `perMinute` the sustained rate. Keys are chosen by the caller (user id, token id or client).
 * Single-process memory: with several web instances the effective limit is per instance.
 */
export const ROUTE_LIMIT_POLICIES = {
  /** Login, setup and demo entry, keyed by client address. */
  auth: { capacity: 20, perMinute: 6 },
  /** Login attempts keyed by account email (wrong-password brute force). Reset on success. */
  login_account: { capacity: 8, perMinute: 4 },
  /** File uploads and other large bodies. */
  upload: { capacity: 20, perMinute: 6 },
  /** Routes that make the server fetch a remote URL (job pages, GitHub). */
  outbound_fetch: { capacity: 30, perMinute: 12 },
  /** Provider/MCP connection tests and external tool calls (cost and SSRF surface). */
  integration_test: { capacity: 10, perMinute: 4 },
  /** Starting model runs, copilot drafts and skill generation (cost). */
  model_work: { capacity: 40, perMinute: 20 },
  /** Spoken-interview audio uploads and retries (they queue CPU-heavy transcription work). */
  transcription: { capacity: 12, perMinute: 6 },
  /** Failed MCP bearer authentication, keyed by client address. */
  mcp_auth_failure: { capacity: 20, perMinute: 6 },
} as const;

export type RoutePolicyName = keyof typeof ROUTE_LIMIT_POLICIES;

export interface RouteLimiterSet {
  take(policy: RoutePolicyName, key: string): RateLimitResult;
  peek(policy: RoutePolicyName, key: string): boolean;
  reset(policy: RoutePolicyName, key: string): void;
}

export function createRouteLimiters(now?: () => number): RouteLimiterSet {
  const limiters = new Map<RoutePolicyName, RateLimiter>();
  const get = (policy: RoutePolicyName) => {
    let l = limiters.get(policy);
    if (!l) {
      const p = ROUTE_LIMIT_POLICIES[policy];
      l = createRateLimiter({ capacity: p.capacity, refillPerSec: p.perMinute / 60, now });
      limiters.set(policy, l);
    }
    return l;
  };
  return {
    take: (policy, key) => get(policy).take(key),
    peek: (policy, key) => get(policy).peek(key),
    reset: (policy, key) => get(policy).reset(key),
  };
}
