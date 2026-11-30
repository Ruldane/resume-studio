import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.evidence.listConflicts(actor, params.id!),
);
