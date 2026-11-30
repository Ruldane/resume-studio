import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => services.skills.publish(actor, params.id!));
