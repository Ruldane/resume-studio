import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.mcpConnections.get(actor, params.id!),
);

export const PATCH = route(async ({ req, actor, services, params }) =>
  services.mcpConnections.update(actor, params.id!, (await readJson(req)) as never),
);

export const DELETE = route(async ({ actor, services, params }) =>
  services.mcpConnections.remove(actor, params.id!),
);
