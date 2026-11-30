import { z } from 'zod';

export const Id = z.uuid();
export type Id = z.infer<typeof Id>;

/** Stable, opaque block/entry/section identifier inside documents (not a DB row id). */
export const LocalId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'Local ids use letters, digits, "_" or "-"');
export type LocalId = z.infer<typeof LocalId>;

export const Locale = z.enum(['en-US', 'en-GB', 'en-CA']);
export type Locale = z.infer<typeof Locale>;

function hasProtocol(v: string, protocols: string[]) {
  try {
    return protocols.includes(new URL(v).protocol);
  } catch {
    return false;
  }
}

export const HttpUrl = z
  .string()
  .max(2048)
  .refine((v) => hasProtocol(v, ['https:', 'http:']), 'Must be an http(s) URL');

export const LinkUrl = z
  .string()
  .max(2048)
  .refine(
    (v) => hasProtocol(v, ['https:', 'http:', 'mailto:', 'tel:']),
    'Links must use https, http, mailto or tel',
  );

const PRECISION_FIELDS = {
  unknown: [] as const,
  year: ['year'] as const,
  month: ['year', 'month'] as const,
  day: ['year', 'month', 'day'] as const,
};

/** Partial date that never invents precision (§5.2: an unknown day stays unknown). */
export const PartialDate = z
  .object({
    precision: z.enum(['day', 'month', 'year', 'unknown']),
    year: z.number().int().min(1900).max(2200).optional(),
    month: z.number().int().min(1).max(12).optional(),
    day: z.number().int().min(1).max(31).optional(),
  })
  .superRefine((d, ctx) => {
    const need: readonly string[] = PRECISION_FIELDS[d.precision];
    for (const k of need) {
      if (d[k as 'year'] === undefined) {
        ctx.addIssue({ code: 'custom', message: `${k} is required for ${d.precision} precision` });
      }
    }
    const extra = (['year', 'month', 'day'] as const).filter((k) => !need.includes(k) && d[k] !== undefined);
    if (extra.length) {
      ctx.addIssue({ code: 'custom', message: `Fields ${extra.join(', ')} exceed ${d.precision} precision` });
    }
  });
export type PartialDate = z.infer<typeof PartialDate>;

export const ApiErrorCode = z.enum([
  'bad_request',
  'validation_failed',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'stale_revision',
  'rate_limited',
  'payload_too_large',
  'unsupported_media_type',
  'policy_blocked',
  'provider_error',
  'budget_exceeded',
  'unavailable',
  'internal',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export class DomainError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const HTTP_STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400,
  validation_failed: 422,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  stale_revision: 409,
  rate_limited: 429,
  payload_too_large: 413,
  unsupported_media_type: 415,
  policy_blocked: 422,
  provider_error: 502,
  budget_exceeded: 402,
  unavailable: 503,
  internal: 500,
};
