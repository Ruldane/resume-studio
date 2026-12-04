import { DomainError } from '@resume-studio/domain';
import type { RoutePolicyName } from '@resume-studio/security';

/** Framework-free HTTP guards (no `server-only`), so they can be unit tested. */

/**
 * Client key for unauthenticated limits. X-Forwarded-For is attacker-controlled unless a trusted reverse proxy sets
 * it, so it is only honoured when TRUST_PROXY=true; otherwise all anonymous callers share one conservative bucket.
 */
export function clientKey(req: Request): string {
  if (process.env.TRUST_PROXY === 'true') {
    const fwd = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const real = req.headers.get('x-real-ip')?.trim();
    const ip = fwd || real;
    if (ip && ip.length <= 64) return `ip:${ip}`;
  }
  return 'ip:direct';
}

/**
 * Central, auditable map of which state-changing endpoints are rate limited and under which policy. Keeping it in one
 * table (instead of per-route options) means a new route that costs money, fetches URLs or accepts uploads is
 * reviewed here. Policies are defined in @resume-studio/security.
 */
export const PATH_LIMITS: ReadonlyArray<{ method: string; pattern: RegExp; policy: RoutePolicyName }> = [
  { method: 'POST', pattern: /^\/api\/v1\/auth\/(login|setup|demo|register)$/, policy: 'auth' },
  // Password change verifies the current password: throttle guessing with a stolen session.
  { method: 'POST', pattern: /^\/api\/v1\/auth\/password$/, policy: 'auth' },
  { method: 'POST', pattern: /^\/api\/v1\/candidates\/[^/]+\/sources$/, policy: 'upload' },
  { method: 'POST', pattern: /^\/api\/v1\/questions\/import-image$/, policy: 'upload' },
  // Profile documents: uploads, and a URL that is fetched on this explicit action.
  { method: 'POST', pattern: /^\/api\/v1\/candidates\/[^/]+\/context-documents$/, policy: 'upload' },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/candidates\/[^/]+\/context-documents\/[^/]+\/extract$/,
    policy: 'model_work',
  },
  { method: 'POST', pattern: /^\/api\/v1\/candidates\/[^/]+\/proof-projects$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/proof-projects\/[^/]+\/repository$/, policy: 'outbound_fetch' },
  { method: 'POST', pattern: /^\/api\/v1\/applications\/[^/]+\/committee$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/design\/reconstruct$/, policy: 'upload' },
  { method: 'POST', pattern: /^\/api\/v1\/jobs$/, policy: 'outbound_fetch' },
  { method: 'POST', pattern: /^\/api\/v1\/radar\/[^/]+\/import$/, policy: 'outbound_fetch' },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/spoken-interviews\/[^/]+\/audio(\/[^/]+\/retry)?$/,
    policy: 'transcription',
  },
  { method: 'POST', pattern: /^\/api\/v1\/spoken-interviews\/[^/]+\/extract$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/skills\/import(\/preview)?$/, policy: 'outbound_fetch' },
  { method: 'POST', pattern: /^\/api\/v1\/skills\/packs\/[^/]+$/, policy: 'outbound_fetch' },
  { method: 'POST', pattern: /^\/api\/v1\/providers\/[^/]+\/test$/, policy: 'integration_test' },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/mcp\/connections\/[^/]+\/(test|call)$/,
    policy: 'integration_test',
  },
  // Tremplin: a connection test, and the two actions that call the user's own Tremplin server.
  { method: 'POST', pattern: /^\/api\/v1\/candidates\/[^/]+\/tremplin\/test$/, policy: 'integration_test' },
  { method: 'POST', pattern: /^\/api\/v1\/candidates\/[^/]+\/tremplin\/sync$/, policy: 'outbound_fetch' },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/applications\/[^/]+\/tremplin\/plan-gap$/,
    policy: 'outbound_fetch',
  },
  { method: 'POST', pattern: /^\/api\/v1\/runs$/, policy: 'model_work' },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/applications\/[^/]+\/(tailor|letter|answers)$/,
    policy: 'model_work',
  },
  { method: 'POST', pattern: /^\/api\/v1\/questions\/[^/]+\/answer$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/conversations\/[^/]+\/messages$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/applications\/[^/]+\/advisor$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/skills\/(generate|[^/]+\/test)$/, policy: 'model_work' },
  { method: 'POST', pattern: /^\/api\/v1\/interview\/(prep|follow-up)$/, policy: 'model_work' },
  {
    method: 'POST',
    pattern:
      /^\/api\/v1\/(applications\/[^/]+\/interview-sessions|interview-sessions\/[^/]+\/(answer|next|end))$/,
    policy: 'model_work',
  },
];

export function policyFor(method: string, pathname: string): RoutePolicyName | undefined {
  return PATH_LIMITS.find((l) => l.method === method && l.pattern.test(pathname))?.policy;
}

/**
 * Reads a request body with a hard byte cap while streaming, so a missing or lying Content-Length (chunked uploads)
 * cannot make the server buffer an unbounded body in memory.
 */
export async function readBodyCapped(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > maxBytes) throw new DomainError('payload_too_large', 'Request body is too large.');
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new DomainError('payload_too_large', 'Request body is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Multipart form with the same streaming cap (the caller supplies the cap including form overhead). */
export async function readFormCapped(req: Request, maxBytes: number): Promise<FormData> {
  const bytes = await readBodyCapped(req, maxBytes);
  try {
    return await new Response(bytes as unknown as BodyInit, {
      headers: { 'content-type': req.headers.get('content-type') ?? '' },
    }).formData();
  } catch {
    throw new DomainError('bad_request', 'The upload could not be read.');
  }
}
