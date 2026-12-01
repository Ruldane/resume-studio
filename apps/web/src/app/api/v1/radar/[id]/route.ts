import { DomainError } from '@resume-studio/domain';
import { ifMatchRevision, readJson, route } from '@/server/api';

/** The set and its postings (oldest capture first). */
export const GET = route(async ({ actor, services, params }) => services.radar.get(actor, params.id!));

/** Body: { name, revision? } (revision may also come from If-Match). */
export const PATCH = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { name?: string; revision?: number };
  if (typeof body.name !== 'string') throw new DomainError('validation_failed', 'name is required.');
  return services.radar.rename(actor, params.id!, {
    name: body.name,
    revision: body.revision ?? ifMatchRevision(req) ?? undefined,
  });
});

export const DELETE = route(async ({ actor, services, params }) => {
  await services.radar.delete(actor, params.id!);
  return { ok: true };
});
