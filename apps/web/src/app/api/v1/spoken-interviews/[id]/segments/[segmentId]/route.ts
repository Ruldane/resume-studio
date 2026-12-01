import { readJson, route } from '@/server/api';

/** Body: { text }. Corrects a segment before the interview is saved as evidence. */
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.voice.editSegment(actor, params.id!, params.segmentId!, (await readJson(req)) as never),
);

export const DELETE = route(async ({ actor, services, params }) =>
  services.voice.deleteSegment(actor, params.id!, params.segmentId!),
);
