import { route } from '@/server/api';

/** Polling for the "waiting for your external agent" notice: follows an operation to its next task or its outcome. */
export const GET = route(async ({ req, actor, services }) => {
  const ids = (req.nextUrl.searchParams.get('ids') ?? '').split(',').filter(Boolean);
  return services.modelTasks.progress(actor, ids);
});
