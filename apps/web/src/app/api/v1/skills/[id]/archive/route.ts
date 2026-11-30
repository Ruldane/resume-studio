import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) => services.skills.archive(actor, params.id!));
