import { readJson, route } from '@/server/api';

/** Save a new immutable version with { nodes, policy?, activate? }. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.workflows.saveVersion(actor, params.id!, (await readJson(req)) as never),
);
