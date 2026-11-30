import { route } from '@/server/api';

/** Stored audit of every skill in a pack at its pinned source ref (no network, nothing is re-imported). */
export const GET = route(async ({ actor, services, params }) => services.skills.packAudit(actor, params.id!));
