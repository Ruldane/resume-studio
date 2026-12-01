import { route } from '@/server/api';

/** Offer overview card: posting facts, summary from the posting text and the skills matrix. Deterministic. */
export const GET = route(async ({ actor, services, params }) =>
  services.applicationInsight.offerCard(actor, params.id!),
);
