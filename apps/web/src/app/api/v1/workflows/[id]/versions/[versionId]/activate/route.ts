import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) =>
  services.workflows.activate(actor, params.id!, params.versionId!),
);
