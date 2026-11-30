import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => services.runs.cancel(actor, params.id!));
