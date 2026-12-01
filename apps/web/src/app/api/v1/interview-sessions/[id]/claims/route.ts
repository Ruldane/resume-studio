import { readJson, route } from '@/server/api';

/** Body: { items: [{ position, index }] }. Creates PROPOSED claims from statements no confirmed fact supports. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.interviewSessions.proposeFacts(actor, params.id!, (await readJson(req)) as never),
);
