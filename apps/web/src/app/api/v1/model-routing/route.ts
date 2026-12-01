import { readJson, route } from '@/server/api';

/** AI routing (ADR-0011): workspace mode and the target of each task class. Any member reads; owners change it. */
export const GET = route(async ({ actor, services }) => services.modelRouting.get(actor));

export const PATCH = route(async ({ req, actor, services }) =>
  services.modelRouting.update(actor, (await readJson(req)) as never),
);
