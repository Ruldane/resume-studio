import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => services.runs.resume(actor, params.id!));
