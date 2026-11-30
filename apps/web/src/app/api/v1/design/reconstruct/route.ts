import { DomainError } from '@resume-studio/domain';
import { MAX_UPLOAD_BYTES } from '@resume-studio/services';
import { readFormCapped, route } from '@/server/api';

/**
 * Multipart: `file` (PDF, 10 MB max), `candidateId`, `consent` ("true"), optional `documentId` + `baseRevision`.
 * Stores the file as a candidate source, returns the reconstruction report and, with a document, a pending setStyle
 * proposal for the review tray. The document is never changed here.
 */
export const POST = route(async ({ req, actor, services }) => {
  const type = req.headers.get('content-type') ?? '';
  if (!type.startsWith('multipart/form-data'))
    throw new DomainError('bad_request', 'Upload the PDF as multipart form data.');
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_UPLOAD_BYTES + 256 * 1024)
    throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
  let form: FormData;
  try {
    form = await readFormCapped(req, MAX_UPLOAD_BYTES + 256 * 1024);
  } catch {
    throw new DomainError('bad_request', 'The upload could not be read.');
  }
  const file = form.get('file');
  if (!(file instanceof File)) throw new DomainError('bad_request', 'Choose a PDF to upload.');
  if (file.size > MAX_UPLOAD_BYTES) throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
  const candidateId = form.get('candidateId');
  if (typeof candidateId !== 'string') throw new DomainError('bad_request', 'Choose a candidate.');
  const documentId = form.get('documentId');
  const baseRevision = Number(form.get('baseRevision'));
  return services.design.reconstruct(actor, candidateId, {
    filename: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
    consent: form.get('consent') === 'true',
    documentId: typeof documentId === 'string' && documentId ? documentId : undefined,
    baseRevision: Number.isInteger(baseRevision) && baseRevision > 0 ? baseRevision : undefined,
  });
});
