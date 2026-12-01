import { route } from '@/server/api';

/** Session, audio parts (no storage keys), segments and the claims linked to its spans. */
export const GET = route(async ({ actor, services, params }) => services.voice.get(actor, params.id!));

/** Discards an interview that was never saved as evidence, including its audio. */
export const DELETE = route(async ({ actor, services, params }) =>
  services.voice.deleteSession(actor, params.id!),
);
