import { route } from '@/server/api';

/** Run with steps and events. `?after=<seq>` returns only newer events (polling / reconnect replay). */
export const GET = route(async ({ req, actor, services, params }) => {
  const after = Number(new URL(req.url).searchParams.get('after') ?? '0');
  return services.runs.get(actor, params.id!, { afterSeq: Number.isFinite(after) && after > 0 ? after : 0 });
});
