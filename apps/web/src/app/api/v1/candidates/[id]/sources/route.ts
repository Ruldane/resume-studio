import { DomainError } from '@resume-studio/domain';
import { MAX_UPLOAD_BYTES } from '@resume-studio/services';
import { readFormCapped, readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.evidence.listSources(actor, params.id!),
}));

/**
 * Import a source. JSON bodies: `{ mode: 'text', kind?, title, text }` or `{ mode: 'github', url }`.
 * Multipart bodies: `file` (pdf/docx/txt/md, 10 MB max), optional `title`, `origin` (linkedin | resume).
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const id = params.id!;
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('multipart/form-data')) {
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
    if (!(file instanceof File)) throw new DomainError('bad_request', 'Choose a file to upload.');
    if (file.size > MAX_UPLOAD_BYTES)
      throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
    const title = form.get('title');
    const origin = form.get('origin');
    return services.evidence.importFile(actor, id, {
      filename: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      title: typeof title === 'string' && title.trim() ? title : undefined,
      origin: origin === 'linkedin' ? 'linkedin' : 'resume',
    });
  }
  const body = (await readJson(req)) as { mode?: string };
  if (body.mode === 'github') return services.evidence.importGithub(actor, id, body as never);
  if (body.mode === 'text') return services.evidence.importText(actor, id, body as never);
  throw new DomainError('bad_request', 'Choose a source type: text, github or a file upload.');
});
