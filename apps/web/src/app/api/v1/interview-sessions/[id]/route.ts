import { route } from '@/server/api';

/** Transcript: session, turns with evaluations, the pending question, skipped sensitive topics and the debrief. */
export const GET = route(async ({ actor, services, params }) =>
  services.interviewSessions.get(actor, params.id!),
);
