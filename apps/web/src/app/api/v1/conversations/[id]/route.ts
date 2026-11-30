import { readJson, route } from '@/server/api';

/** Conversation, messages and the run still in flight. Settles finished runs into stored replies. */
export const GET = route(async ({ actor, services, params }) =>
  services.conversations.get(actor, params.id!),
);

export const PATCH = route(async ({ req, actor, services, params }) =>
  services.conversations.update(actor, params.id!, (await readJson(req)) as never),
);
