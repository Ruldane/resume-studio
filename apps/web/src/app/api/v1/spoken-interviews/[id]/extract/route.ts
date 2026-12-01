import { route } from '@/server/api';

/** Queues fact extraction again. Proposals only; nothing is confirmed. 503 when no model provider is usable. */
export const POST = route(async ({ actor, services, params }) =>
  services.voice.requestExtraction(actor, params.id!),
);
