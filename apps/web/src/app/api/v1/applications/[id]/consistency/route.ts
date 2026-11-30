import { route } from '@/server/api';

/** Deterministic consistency, grounding and staleness findings: { findings, blockers, checkedAt }. */
export const GET = route(async ({ actor, services, params }) =>
  services.copilot.consistency.check(actor, params.id!),
);
