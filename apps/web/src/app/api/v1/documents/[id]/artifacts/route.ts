import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.documents.listArtifacts(actor, params.id!),
}));
