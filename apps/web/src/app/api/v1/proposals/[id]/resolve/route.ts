import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services, params }) =>
  services.documents.resolveProposal(actor, params.id!, (await readJson(req)) as never),
);
