import { readJson, route } from '@/server/api';

/** Answers (or skips) a waiting human step. Body: { nodeId, answer? , skip? }. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.runs.answer(actor, params.id!, (await readJson(req)) as never),
);
