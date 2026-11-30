import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.skills.getVersion(actor, params.id!, params.versionId!),
);
