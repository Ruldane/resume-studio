import { readJson, route } from '@/server/api';

/** Masked provider views only: keys are never returned (SPEC §18). */
export const GET = route(async ({ actor, services }) => ({ items: await services.providers.list(actor) }));
export const POST = route(async ({ req, actor, services }) =>
  services.providers.create(actor, (await readJson(req)) as never),
);
