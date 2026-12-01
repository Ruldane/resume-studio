import { readJson, route } from '@/server/api';

/** Body: { segmentId, predicate, entityLabel, valueText }. Creates a PROPOSED claim linked to that segment. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.voice.createClaimFromSegment(actor, params.id!, (await readJson(req)) as never),
);
