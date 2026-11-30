import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.workflows.get(actor, params.id!));
