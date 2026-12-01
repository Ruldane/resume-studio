import { readJson, route } from '@/server/api';

/** Body: { acknowledgeUntranscribed? }. Saves the transcript as one source with a span per segment. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.voice.finalize(actor, params.id!, (await readJson(req)) as never),
);
