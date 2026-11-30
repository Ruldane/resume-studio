import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services, params }) => {
  const { revision } = (await readJson(req)) as { revision: number };
  return services.documents.approve(actor, params.id!, Number(revision));
});
