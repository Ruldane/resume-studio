import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.skills.listBindings(actor, { skillId: params.id! }),
}));

/** Bind to workspace, candidate, career profile, application or workflow. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.skills.bind(actor, params.id!, (await readJson(req)) as never),
);
