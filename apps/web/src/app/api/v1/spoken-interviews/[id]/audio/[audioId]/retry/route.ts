import { route } from '@/server/api';

/** Re-queues a failed audio part. */
export const POST = route(async ({ actor, services, params }) =>
  services.voice.retryAudio(actor, params.id!, params.audioId!),
);
