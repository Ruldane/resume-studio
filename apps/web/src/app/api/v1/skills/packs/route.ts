import { route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({ items: await services.skills.listPacks(actor) }));
