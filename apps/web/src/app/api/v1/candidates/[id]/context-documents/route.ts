import { DomainError } from '@resume-studio/domain';
import { MAX_UPLOAD_BYTES, throwIfPending } from '@resume-studio/services';
import { readFormCapped, readJson, route } from '@/server/api';

/** Documents and context on the profile, with their status and the facts waiting for review. */
export const GET = route(async ({ actor, services, params }) =>
  services.profileDocuments.list(actor, params.id!),
);

/**
 * Add a document. JSON: `{ origin: 'url', url, ... }` (fetched here, on this explicit action) or
 * `{ origin: 'text', text, ... }`. Multipart: `file` (pdf, docx, txt, md; 10 MB). Optional: title, learningType, statement,
 * completedOn. Answers 202 `model_task_pending` when the extraction waits for an external agent; the document is stored.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const id = params.id!;
  const type = req.headers.get('content-type') ?? '';
  let result: Awaited<ReturnType<typeof services.profileDocuments.add>>;
  if (type.startsWith('multipart/form-data')) {
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > MAX_UPLOAD_BYTES + 256 * 1024)
      throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
    const form = await readFormCapped(req, MAX_UPLOAD_BYTES + 256 * 1024).catch(() => {
      throw new DomainError('bad_request', 'The upload could not be read.');
    });
    const file = form.get('file');
    if (!(file instanceof File)) throw new DomainError('bad_request', 'Choose a file to upload.');
    if (file.size > MAX_UPLOAD_BYTES)
      throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
    const str = (k: string) => {
      const v = form.get(k);
      return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    result = await services.profileDocuments.addFile(actor, id, {
      filename: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      title: str('title'),
      learningType: str('learningType') as never,
      statement: str('statement'),
      completedOn: str('completedOn'),
    });
  } else {
    result = await services.profileDocuments.add(actor, id, (await readJson(req)) as never);
  }
  throwIfPending(result);
  return result;
});
