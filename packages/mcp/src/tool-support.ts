/** Shared helpers for the studio tool files (inputs, paging, file results). */
import { DomainError } from '@resume-studio/domain';
import { z } from 'zod';

export const MAX_LIMIT = 100;
/** A whole file up to this size is returned in one result; larger files are read in chunks (`offset`). */
export const MAX_INLINE_BYTES = 1_500_000;
/** Largest chunk of one result. */
export const MAX_CHUNK_BYTES = 750_000;
/** Hard ceiling for a file read over MCP. */
export const MAX_FILE_BYTES = 40_000_000;

export const Revision = z.number().int().positive();

export const Cursor = z
  .string()
  .regex(/^\d{1,6}$/)
  .optional();
export const Limit = z.number().int().min(1).max(MAX_LIMIT).default(30);

export function page<T>(all: T[], limit: number, cursor?: string) {
  const start = Number(cursor ?? 0);
  return {
    items: all.slice(start, start + limit),
    nextCursor: start + limit < all.length ? String(start + limit) : null,
  };
}

/**
 * Returns file bytes as base64. A file within MAX_INLINE_BYTES comes back whole. Larger files (or an explicit `offset`)
 * come back in chunks of at most MAX_CHUNK_BYTES: call again with `nextOffset` until it is null.
 */
export function fileResult(
  bytes: Uint8Array,
  meta: Record<string, unknown>,
  opts: { offset?: number; length?: number } = {},
) {
  if (bytes.byteLength > MAX_FILE_BYTES)
    throw new DomainError(
      'payload_too_large',
      'This file is too large to read over MCP. Download it in the app.',
    );
  const total = bytes.byteLength;
  const whole = opts.offset === undefined && opts.length === undefined && total <= MAX_INLINE_BYTES;
  const offset = opts.offset ?? 0;
  if (offset > total) throw new DomainError('bad_request', 'The offset is past the end of the file.');
  const length = whole ? total : Math.min(opts.length ?? MAX_CHUNK_BYTES, MAX_CHUNK_BYTES, total - offset);
  const end = offset + length;
  return {
    ...meta,
    sizeBytes: total,
    offset,
    length,
    nextOffset: end < total ? end : null,
    contentBase64: Buffer.from(bytes.subarray(offset, end)).toString('base64'),
  };
}

export const FileWindow = {
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Byte offset to start from (use nextOffset of the previous result).'),
  length: z.number().int().min(1).max(MAX_CHUNK_BYTES).optional(),
};

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Text that came from outside (postings, documents, transcripts), capped and labelled by the caller. */
export const cap = (s: string | null | undefined, n: number) => (s ?? '').slice(0, n);
