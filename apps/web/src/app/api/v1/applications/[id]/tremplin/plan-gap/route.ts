import { route } from '@/server/api';

/**
 * Writes this application's posting into the candidate's own Tremplin and asks it to plan the missing skills.
 * Returns `proposed` or `gap_pending` (Tremplin's analysis is still running). Nothing is sent to an employer.
 */
export const POST = route(async ({ actor, services, params }) =>
  services.tremplin.planGap(actor, params.id!),
);
