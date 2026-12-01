import { readJson, route } from '@/server/api';

/** Body: { text }. Typed or pasted transcript; one segment per paragraph. Works with no transcriber configured. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.voice.addTranscript(actor, params.id!, (await readJson(req)) as never),
);
