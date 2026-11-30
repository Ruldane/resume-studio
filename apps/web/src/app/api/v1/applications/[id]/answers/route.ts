import { route } from '@/server/api';

/** Approved answers in question order as one pasteable text: { count, text }. */
export const GET = route(async ({ actor, services, params }) =>
  services.copilot.questions.copyApproved(actor, params.id!),
);
