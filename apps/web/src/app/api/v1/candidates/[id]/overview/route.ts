import { route } from '@/server/api';

/** Read-only activity overview: profile card, pipeline counts, attention items, recent activity, companies. */
export const GET = route(async ({ actor, services, params }) =>
  Response.json(await services.overview.get(actor, params.id!), {
    headers: { 'cache-control': 'private, no-store' },
  }),
);
