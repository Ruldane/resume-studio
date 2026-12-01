import 'server-only';
import { randomUUID } from 'node:crypto';
import { DomainError, HTTP_STATUS } from '@resume-studio/domain';
import { createRouteLimiters, type RoutePolicyName, safeErrorMessage } from '@resume-studio/security';
import { type Actor, SESSION_COOKIE, type Services } from '@resume-studio/services';
import { type NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { clientKey, policyFor, readBodyCapped } from './http-guards';
import { getServices } from './services';

export { clientKey, PATH_LIMITS, policyFor, readBodyCapped, readFormCapped } from './http-guards';

const MAX_JSON_BYTES = 2 * 1024 * 1024;

/** Process-wide limiter state (per instance). Policies live in @resume-studio/security. */
const limiters = createRouteLimiters();

export function enforceLimit(policy: RoutePolicyName, key: string) {
  const r = limiters.take(policy, key);
  if (!r.allowed) {
    throw new DomainError(
      'rate_limited',
      'Too many requests. Wait a moment and try again.',
      { retryAfterMs: r.retryAfterMs, policy },
      true,
    );
  }
}

export interface ApiContext {
  req: NextRequest;
  actor: Actor;
  services: Services;
  params: Record<string, string>;
  requestId: string;
}

type Handler = (ctx: ApiContext) => Promise<unknown>;
type RouteCtx = { params: Promise<Record<string, string>> };

function errorResponse(
  requestId: string,
  code: keyof typeof HTTP_STATUS,
  message: string,
  details?: unknown,
  retryable = false,
) {
  const retryAfterMs = (details as { retryAfterMs?: unknown } | undefined)?.retryAfterMs;
  const headers: Record<string, string> = { 'x-request-id': requestId, 'cache-control': 'no-store' };
  if (code === 'rate_limited' && typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)) {
    headers['retry-after'] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
  }
  return NextResponse.json(
    { error: { code, message, requestId, ...(details !== undefined && { details }), retryable } },
    { status: HTTP_STATUS[code], headers },
  );
}

/** Same-origin check for state-changing requests (CSRF defence in addition to SameSite=Lax cookies). */
function sameOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin) return req.headers.get('sec-fetch-site') !== 'cross-site';
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

/**
 * Bundlers can load a workspace package once per layer, so `instanceof` alone may miss a DomainError thrown by
 * a service; also accept an Error named DomainError whose code is a known API error code.
 */
function asDomainError(err: unknown): DomainError | null {
  if (err instanceof DomainError) return err;
  if (!(err instanceof Error) || err.name !== 'DomainError') return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && Object.hasOwn(HTTP_STATUS, code) ? (err as DomainError) : null;
}

export function toErrorResponse(err: unknown, requestId: string) {
  const de = asDomainError(err);
  if (de?.code === 'model_task_pending') {
    // Not an error: the work waits for an external agent (Claude Code, Codex) to fulfil model tasks over MCP.
    const taskIds = (de.details as { taskIds?: unknown } | undefined)?.taskIds;
    return NextResponse.json(
      { status: 'model_task_pending', taskIds: Array.isArray(taskIds) ? taskIds : [], message: de.message },
      { status: 202, headers: { 'x-request-id': requestId, 'cache-control': 'no-store' } },
    );
  }
  if (de) return errorResponse(requestId, de.code, de.message, de.details, de.retryable);
  if (err instanceof ZodError) {
    return errorResponse(
      requestId,
      'validation_failed',
      'Some fields are not valid.',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  // Never leak internals; the request id links to server logs.
  // ORM errors embed SQL and bound parameters (CV text, hashes): log only a redacted driver reason.
  console.error(`[${requestId}]`, safeErrorMessage(err));
  return errorResponse(
    requestId,
    'internal',
    'Something went wrong. Reference the request id if you report it.',
    undefined,
    true,
  );
}

export interface RouteOptions {
  auth?: boolean;
  /** Named rate-limit policy, keyed by the signed-in actor (or the client address for anonymous routes). */
  limit?: RoutePolicyName;
}

export function route(handler: Handler, opts: RouteOptions = {}) {
  return async (req: NextRequest, rctx: RouteCtx) => {
    const requestId = randomUUID();
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
        return errorResponse(requestId, 'forbidden', 'Cross-site request refused.');
      }
      const policy = opts.limit ?? policyFor(req.method, req.nextUrl.pathname);
      if (policy && opts.auth === false) enforceLimit(policy, clientKey(req));
      const services = await getServices();
      const params = (await rctx.params) ?? {};
      let actor: Actor | null = null;
      if (opts.auth !== false) {
        actor = await services.auth.resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
        if (!actor) return errorResponse(requestId, 'unauthenticated', 'Sign in to continue.');
        if (policy) enforceLimit(policy, `${policy}:${actor.id}`);
      }
      const result = await handler({ req, actor: actor as Actor, services, params, requestId });
      if (result instanceof Response) {
        result.headers.set('x-request-id', requestId);
        if (!result.headers.has('cache-control')) result.headers.set('cache-control', 'private, no-store');
        return result;
      }
      return NextResponse.json(result ?? { ok: true }, {
        headers: { 'x-request-id': requestId, 'cache-control': 'private, no-store' },
      });
    } catch (err) {
      return toErrorResponse(err, requestId);
    }
  };
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const text = new TextDecoder().decode(await readBodyCapped(req, MAX_JSON_BYTES));
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('bad_request', 'Request body must be valid JSON.');
  }
}

export function ifMatchRevision(req: NextRequest): number | undefined {
  const v = req.headers.get('if-match')?.replace(/"/g, '');
  const n = v ? Number(v) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Like {@link ifMatchRevision} but accepts 0 (an entity that has never been saved, e.g. a new profile). */
export function ifMatchRevisionFrom(req: NextRequest, bodyRevision?: unknown): number {
  const v = req.headers.get('if-match')?.replace(/"/g, '');
  const n =
    bodyRevision !== undefined ? Number(bodyRevision) : v !== undefined && v !== '' ? Number(v) : Number.NaN;
  if (!Number.isInteger(n) || n < 0) {
    throw new DomainError('bad_request', 'Send the revision you last read in the If-Match header.');
  }
  return n;
}
