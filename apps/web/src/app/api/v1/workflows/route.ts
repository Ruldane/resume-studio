import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({ items: await services.workflows.list(actor) }));
export const POST = route(async ({ req, actor, services }) =>
  services.workflows.create(actor, (await readJson(req)) as never),
);
