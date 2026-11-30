import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services, params }) => {
  const { versionId, granted } = (await readJson(req)) as { versionId: string; granted: string[] };
  return services.skills.setGrants(actor, params.id!, versionId, granted);
});
