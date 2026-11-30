import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => {
  const url = new URL(req.url);
  return {
    items: await services.runs.list(actor, {
      candidateId: url.searchParams.get('candidateId') ?? undefined,
      limit: Number(url.searchParams.get('limit') ?? '50') || 50,
    }),
  };
});

/** Creates a durable run; the worker executes it. Body: candidateId, request, operation | workflowVersionId, ... */
export const POST = route(async ({ req, actor, services }) =>
  services.runs.create(actor, (await readJson(req)) as never),
);
