import { route } from '@/server/api';

/** Lists the tools the stored token can see. A connection problem is an `ok: false` answer, not an HTTP error. */
export const POST = route(async ({ actor, services, params }) => services.tremplin.test(actor, params.id!));
