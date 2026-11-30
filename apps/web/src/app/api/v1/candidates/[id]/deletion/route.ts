import { route } from '@/server/api';

/**
 * Step 1 of permanent deletion (owner only): a dry run that returns what would be removed and a single-use
 * confirmation token (15 minutes). Nothing is deleted here. Step 2 is `DELETE /api/v1/candidates/{id}`.
 */
export const POST = route(async ({ actor, services, params }) =>
  services.privacy.requestDeletion(actor, params.id!),
);
