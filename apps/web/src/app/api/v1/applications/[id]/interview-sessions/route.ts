import { readJson, route } from '@/server/api';

/** Practice interviews for this application, plus whether an AI provider is ready: { candidateId, provider, items }. */
export const GET = route(async ({ actor, services, params }) =>
  services.interviewSessions.list(actor, params.id!),
);

/** Body: { language: 'en' | 'fr', length?: 3..12, focus?: 'mixed' | 'weak_points' | 'technical' | 'behavioural', providerId? }. Returns the session with its first question. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.interviewSessions.start(actor, params.id!, (await readJson(req)) as never),
);
