import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.documents.listProposals(actor, params.id!),
}));
export const POST = route(async ({ req, actor, services, params }) =>
  services.documents.createProposal(actor, params.id!, (await readJson(req)) as never),
);
