import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services, params }) => {
  const { versionId } = (await readJson(req)) as { versionId: string };
  return services.skills.pinVersion(actor, params.id!, versionId);
});
