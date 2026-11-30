import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.documents.getVersion(actor, params.id!, params.versionId!),
);
