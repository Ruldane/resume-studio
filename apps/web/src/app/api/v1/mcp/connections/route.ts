import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({
  items: await services.mcpConnections.list(actor),
}));

export const POST = route(async ({ req, actor, services }) =>
  services.mcpConnections.create(actor, (await readJson(req)) as never),
);
