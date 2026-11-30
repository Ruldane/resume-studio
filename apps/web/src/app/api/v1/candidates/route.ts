import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({ items: await services.candidates.list(actor) }));
export const POST = route(async ({ req, actor, services }) =>
  services.candidates.create(actor, (await readJson(req)) as never),
);
