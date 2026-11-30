import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.documents.listVersions(actor, params.id!),
}));
export const POST = route(async ({ req, actor, services, params }) => {
  const { label } = (await readJson(req)) as { label?: string };
  return services.documents.saveVersion(actor, params.id!, label);
});
