import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => {
  const d = await services.documents.createMaster(actor, params.id!);
  return { id: d.id };
});
