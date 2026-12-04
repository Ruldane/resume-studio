import { route } from '@/server/api';

/** Imports the Tremplin learning record as an evidence source; claims are PROPOSED and re-running adds no duplicates. */
export const POST = route(async ({ actor, services, params }) => services.tremplin.sync(actor, params.id!));
