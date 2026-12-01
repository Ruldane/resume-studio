import { route } from '@/server/api';

/** The candidate confirms the skill from the linked repository (needs commits; not a fork). Re-runs matching. */
export const POST = route(async ({ actor, services, params }) =>
  services.proofProjects.confirmEvidence(actor, params.id!),
);
