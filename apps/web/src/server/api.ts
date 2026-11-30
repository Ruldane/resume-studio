import 'server-only';
import { randomUUID } from 'node:crypto';
import { DomainError, HTTP_STATUS } from '@resume-studio/domain';
import { type Actor, SESSION_COOKIE, type Services } from '@resume-studio/services';
import { type NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { getServices } from './services';

const MAX_JSON_BYTES = 2 * 1024 * 1024;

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
  return NextResponse.json(
    { error: { code, message, requestId, ...(details !== undefined && { details }), retryable } },
    { status: HTTP_STATUS[code], headers: { 'x-request-id': requestId } },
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
  console.error(`[${requestId}]`, err instanceof Error ? err.message : 'unknown error');
  return errorResponse(
    requestId,
    'internal',
    'Something went wrong. Reference the request id if you report it.',
    undefined,
    true,
  );
}

export function route(handler: Handler, opts: { auth?: boolean } = {}) {
  return async (req: NextRequest, rctx: RouteCtx) => {
    const requestId = randomUUID();
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
        return errorResponse(requestId, 'forbidden', 'Cross-site request refused.');
      }
      const services = await getServices();
      const params = (await rctx.params) ?? {};
      let actor: Actor | null = null;
      if (opts.auth !== false) {
        actor = await services.auth.resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
        if (!actor) return errorResponse(requestId, 'unauthenticated', 'Sign in to continue.');
      }
      const result = await handler({ req, actor: actor as Actor, services, params, requestId });
      if (result instanceof Response) {
        result.headers.set('x-request-id', requestId);
        return result;
      }
      return NextResponse.json(result ?? { ok: true }, { headers: { 'x-request-id': requestId } });
    } catch (err) {
      return toErrorResponse(err, requestId);
    }
  };
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_JSON_BYTES) throw new DomainError('payload_too_large', 'Request body is too large.');
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw new DomainError('payload_too_large', 'Request body is too large.');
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
