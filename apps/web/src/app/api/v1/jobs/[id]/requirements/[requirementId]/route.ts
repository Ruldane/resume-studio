import { readJson, route } from '@/server/api';

export const PATCH = route(async ({ req, actor, services, params }) =>
  services.jobs.updateRequirement(actor, params.requirementId!, (await readJson(req)) as never),
);

export const DELETE = route(async ({ actor, services, params }) => {
  await services.jobs.deleteRequirement(actor, params.requirementId!);
  return { ok: true };
});
