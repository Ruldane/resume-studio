import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.candidates.listProfiles(actor, params.id!),
}));
export const POST = route(async ({ req, actor, services, params }) =>
  services.candidates.createProfile(actor, params.id!, (await readJson(req)) as never),
);
