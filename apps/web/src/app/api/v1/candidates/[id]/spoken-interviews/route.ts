import { readJson, route } from '@/server/api';

/** Interviews of one candidate plus what this server can do (transcriber, extraction, limits). */
export const GET = route(async ({ actor, services, params }) => ({
  items: await services.voice.list(actor, params.id!),
  capabilities: await services.voice.capabilities(actor),
}));

/** Body: { language: 'en' | 'fr', consent: true, title?, acknowledgeRemote? }. Without consent: 403. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.voice.create(actor, params.id!, (await readJson(req)) as never),
);
