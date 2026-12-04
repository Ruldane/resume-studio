import { readJson, route } from '@/server/api';

/** One logged interview: read, change the fields named, delete. */
export const GET = route(async ({ actor, services, params }) => services.interviews.get(actor, params.id!));
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.interviews.update(actor, params.id!, (await readJson(req)) as Record<string, unknown>),
);
export const DELETE = route(async ({ actor, services, params }) =>
  services.interviews.remove(actor, params.id!),
);
