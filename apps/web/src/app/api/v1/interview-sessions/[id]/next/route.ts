import { readJson, route } from '@/server/api';

/** Retry the next question after a failure. Body: { providerId? }. Returns { next, done }. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.interviewSessions.next(
    actor,
    params.id!,
    ((await readJson(req).catch(() => ({}))) ?? {}) as never,
  ),
);
