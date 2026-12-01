import { readJson, route } from '@/server/api';

/** Body: { abandon?: boolean, providerId? }. Ends the session; unless abandoned, returns it with the debrief. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.interviewSessions.end(actor, params.id!, ((await readJson(req).catch(() => ({}))) ?? {}) as never),
);
