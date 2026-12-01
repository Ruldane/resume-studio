import { readJson, route } from '@/server/api';

/** Explicitly creates an application from a radar job. Body: { profileId? }. Idempotent: `created: false` if one exists. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.radar.createApplication(actor, params.id!, params.jobId!, (await readJson(req)) as never),
);
