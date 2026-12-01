import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.proofProjects.list(actor, params.id!),
);

/**
 * Plans a weekend proof-of-work project. Body: `{ applicationId, requirementId }` or `{ skill }`, optional `regenerate`.
 * Returns the stored plan when there is one. Answers 202 `model_task_pending` when an external agent drafts it.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as Record<string, unknown>;
  return services.proofProjects.plan(actor, { ...body, candidateId: params.id! } as never);
});
