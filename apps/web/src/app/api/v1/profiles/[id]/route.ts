import { readJson, route } from '@/server/api';

export const PATCH = route(async ({ req, actor, services, params }) =>
  services.candidates.updateProfile(actor, params.id!, (await readJson(req)) as never),
);
export const DELETE = route(async ({ actor, services, params }) => {
  await services.candidates.archiveProfile(actor, params.id!);
  return { ok: true };
});
