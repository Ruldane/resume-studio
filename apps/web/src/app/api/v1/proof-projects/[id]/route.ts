import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.proofProjects.get(actor, params.id!),
);

/** Drops the plan (nothing the candidate confirmed is touched). */
export const DELETE = route(async ({ actor, services, params }) =>
  services.proofProjects.drop(actor, params.id!),
);
