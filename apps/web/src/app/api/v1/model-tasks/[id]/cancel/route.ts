import { route } from '@/server/api';

/** Cancels a waiting model task; what waited for it stops visibly. */
export const POST = route(async ({ actor, services, params }) =>
  services.modelTasks.cancel(actor, params.id!),
);
