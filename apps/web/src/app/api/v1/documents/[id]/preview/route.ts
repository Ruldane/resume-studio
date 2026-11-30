import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.documents.preview(actor, params.id!),
);
