import { route } from '@/server/api';

/** Removes the posting from the radar set (orphaned job text is deleted). Existing applications are kept. */
export const DELETE = route(async ({ actor, services, params }) => {
  await services.radar.removeJob(actor, params.id!, params.jobId!);
  return { ok: true };
});
