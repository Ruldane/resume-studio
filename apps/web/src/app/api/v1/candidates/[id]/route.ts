import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.candidates.get(actor, params.id!));
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.candidates.update(actor, params.id!, (await readJson(req)) as never),
);
