import { readJson, route } from '@/server/api';

/**
 * Offer advisor: the conversation bound to this application (created on first use) with its messages, the
 * default provider's readiness and whether a reply is being produced.
 */
export const GET = route(async ({ actor, services, params }) =>
  services.advisor.conversation(actor, params.id!),
);

/**
 * Body: { content, providerId? }. Stores the message, produces the reply synchronously and returns
 * { message, reply, notice }: `notice` is set (and `reply` null) when no reply could be produced.
 */
export const POST = route(async ({ req, actor, services, params }) =>
  services.advisor.postMessage(actor, params.id!, (await readJson(req)) as never),
);
