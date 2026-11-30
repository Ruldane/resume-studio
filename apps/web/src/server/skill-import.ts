import 'server-only';
import { DomainError } from '@resume-studio/domain';
import { type ImportSource, MAX_SKILL_ZIP_BYTES } from '@resume-studio/services';
import type { NextRequest } from 'next/server';
import { readFormCapped, readJson } from './api';

export interface ImportRequest {
  source: ImportSource;
  select?: string[];
  expectedArchiveSha256?: string;
}

function parseSelect(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new DomainError('bad_request', 'The skill selection is not valid.');
    }
  }
  if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== 'string' || v.length > 400))
    throw new DomainError('bad_request', 'The skill selection is not valid.');
  return parsed as string[];
}

/**
 * Reads an import/preview request. Multipart: `file` (ZIP, 20 MB max), optional `select` (JSON array of skill
 * directories) and `expectedArchiveSha256`. JSON: `{ kind: 'markdown' | 'github' | 'curated', ... }`.
 */
export async function readImportRequest(req: NextRequest): Promise<ImportRequest> {
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('multipart/form-data')) {
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > MAX_SKILL_ZIP_BYTES + 256 * 1024)
      throw new DomainError('payload_too_large', 'Skill archives can be at most 20 MB.');
    let form: FormData;
    try {
      form = await readFormCapped(req, MAX_SKILL_ZIP_BYTES + 256 * 1024);
    } catch {
      throw new DomainError('bad_request', 'The upload could not be read.');
    }
    const file = form.get('file');
    if (!(file instanceof File)) throw new DomainError('bad_request', 'Choose a ZIP file to upload.');
    if (file.size > MAX_SKILL_ZIP_BYTES)
      throw new DomainError('payload_too_large', 'Skill archives can be at most 20 MB.');
    const select = parseSelect(form.get('select'));
    const expected = form.get('expectedArchiveSha256');
    return {
      source: { kind: 'zip', bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name },
      ...(select ? { select } : {}),
      ...(typeof expected === 'string' && expected ? { expectedArchiveSha256: expected } : {}),
    };
  }
  const body = (await readJson(req)) as Record<string, unknown>;
  const select = parseSelect(body.select);
  const common = {
    ...(select ? { select } : {}),
    ...(typeof body.expectedArchiveSha256 === 'string' && body.expectedArchiveSha256
      ? { expectedArchiveSha256: body.expectedArchiveSha256 }
      : {}),
  };
  if (body.kind === 'markdown' && typeof body.text === 'string')
    return { source: { kind: 'markdown', text: body.text }, ...common };
  if (body.kind === 'github' && typeof body.url === 'string')
    return {
      source: {
        kind: 'github',
        url: body.url,
        ...(typeof body.ref === 'string' && body.ref ? { ref: body.ref } : {}),
      },
      ...common,
    };
  if (body.kind === 'curated' && typeof body.id === 'string')
    return { source: { kind: 'curated', id: body.id }, ...common };
  throw new DomainError(
    'bad_request',
    'Choose a source: ZIP file, SKILL.md text, GitHub URL or a curated pack.',
  );
}
