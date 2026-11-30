import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.providers.get(actor, params.id!));
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.providers.update(actor, params.id!, (await readJson(req)) as never),
);
export const DELETE = route(async ({ actor, services, params }) =>
  services.providers.remove(actor, params.id!),
);
