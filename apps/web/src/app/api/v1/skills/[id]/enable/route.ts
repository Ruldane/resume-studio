import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => services.skills.enable(actor, params.id!));
