import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services }) =>
  services.workflows.validate(actor, (await readJson(req)) as never),
);
