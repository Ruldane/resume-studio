import { route } from '@/server/api';

/** Deletes the stored audio but keeps the transcript, its source and claims. */
export const POST = route(async ({ actor, services, params }) =>
  services.voice.purgeAudio(actor, params.id!),
);
