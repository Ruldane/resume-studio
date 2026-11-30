import { createHash } from 'node:crypto';
import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';

/** JSON with recursively sorted object keys; `undefined` members are dropped like JSON.stringify. */
export function stableStringify(value: unknown, space?: number): string {
  return JSON.stringify(sortDeep(value), null, space);
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : sortDeep(v)));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortDeep(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** sha256 of the canonical JSON (sorted keys) of the whole document: content and style. */
export function contentHash(doc: ResumeDocument | LetterDocument): string {
  return sha256Hex(stableStringify(doc));
}
