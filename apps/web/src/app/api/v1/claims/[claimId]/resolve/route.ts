import { route } from '@/server/api';

/** Keep this claim, confirm it and supersede the claims it conflicts with. */
export const POST = route(async ({ actor, services, params }) =>
  services.evidence.resolveConflict(actor, params.claimId!),
);
