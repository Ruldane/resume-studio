import { readJson, route } from '@/server/api';

/** Passes of the simulated hiring committee for this application (newest first) and any task waiting for an agent. */
export const GET = route(async ({ actor, services, params }) =>
  services.hiringCommittee.list(actor, params.id!),
);

/**
 * Runs a pass: three reviewers and a debate, at most four model calls, budget-checked first. Advice only.
 * Answers 202 `model_task_pending` when the reviewers must be answered by an external agent; run it again to continue.
 */
export const POST = route(async ({ req, actor, services, params }) =>
  services.hiringCommittee.run(actor, params.id!, (await readJson(req).catch(() => ({}))) as never),
);
