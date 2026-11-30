import { readJson, route } from '@/server/api';

/** Stores the user message and starts a run (202-style: the reply arrives through GET /conversations/:id). */
export const POST = route(async ({ req, actor, services, params }) => {
  const result = await services.conversations.postMessage(actor, params.id!, (await readJson(req)) as never);
  return Response.json(result, { status: result.run ? 202 : 200 });
});
