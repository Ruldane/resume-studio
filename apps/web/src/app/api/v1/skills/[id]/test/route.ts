import { readJson, route } from '@/server/api';

/** Deterministic checks plus a context preview. AI-run evaluation reports "unavailable" until configured. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.skills.test(actor, params.id!, (await readJson(req)) as never),
);
