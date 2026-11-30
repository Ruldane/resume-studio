import { DomainError } from '@resume-studio/domain';
import { ifMatchRevision, readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.documents.get(actor, params.id!));

/** Autosave: body { content, revision } or If-Match header; or { title } to rename. */
export const PATCH = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { content?: unknown; revision?: number; title?: string };
  if (body.title !== undefined && body.content === undefined) {
    await services.documents.rename(actor, params.id!, body.title);
    return { ok: true };
  }
  const revision = body.revision ?? ifMatchRevision(req);
  if (!revision) throw new DomainError('bad_request', 'A base revision (If-Match) is required.');
  const saved = await services.documents.saveDraft(actor, params.id!, {
    content: body.content as never,
    revision,
  });
  return {
    id: saved.id,
    draftRevision: saved.draftRevision,
    draftHash: saved.draftHash,
    status: saved.status,
    updatedAt: saved.updatedAt,
  };
});
