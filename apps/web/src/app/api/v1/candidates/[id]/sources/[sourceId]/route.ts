import { route } from '@/server/api';

/** Source text (latest snapshot, or `?snapshot=<id>`) with its spans, for the source reader. */
export const GET = route(async ({ req, actor, services, params }) =>
  services.evidence.getSnapshot(
    actor,
    params.id!,
    params.sourceId!,
    req.nextUrl.searchParams.get('snapshot') ?? undefined,
  ),
);
