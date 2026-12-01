import { readJson, route } from '@/server/api';

/** Body: { answer, providerId? }. Returns { turn, next, notice, done }; nothing is stored if the evaluation fails. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.interviewSessions.answer(actor, params.id!, (await readJson(req)) as never),
);
