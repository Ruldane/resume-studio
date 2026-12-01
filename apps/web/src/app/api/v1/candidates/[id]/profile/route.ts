import { ifMatchRevisionFrom, readJson, route } from '@/server/api';

const withEtag = (view: { revision: number }) =>
  Response.json(view, { headers: { etag: `"${view.revision}"`, 'cache-control': 'private, no-store' } });

/** The candidate's own profile (header, links, experience, education, skills, certifications, projects, languages). */
export const GET = route(async ({ actor, services, params }) =>
  withEtag(await services.profile.get(actor, params.id!)),
);

/**
 * Atomic edit. Body: `{ ops: [...] }` (header / upsert / patch / delete / reorder; see `ProfileOp`) and the revision
 * in the `If-Match` header (0 for a profile that was never saved). 409 `stale_revision` when it changed elsewhere.
 */
export const PATCH = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { ops?: unknown; revision?: unknown };
  const revision = ifMatchRevisionFrom(req, body.revision);
  return withEtag(await services.profile.apply(actor, params.id!, { revision, ops: body.ops as never }));
});
