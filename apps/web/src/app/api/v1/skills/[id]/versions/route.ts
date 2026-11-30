import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.skills.listVersions(actor, params.id!),
}));
