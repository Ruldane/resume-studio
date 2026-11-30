import { route } from '@/server/api';

export const GET = route(async ({ services }) => ({ items: await services.skills.curatedCatalog() }));
