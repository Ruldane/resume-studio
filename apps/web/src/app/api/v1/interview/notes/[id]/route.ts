import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.career.get(actor, params.id!));
export const DELETE = route(async ({ actor, services, params }) => services.career.remove(actor, params.id!));
