import { route } from '@/server/api';

export const GET = route(async ({ req, actor, services, params }) =>
  services.jobs.get(actor, params.id!, {
    snapshotId: req.nextUrl.searchParams.get('snapshotId') ?? undefined,
  }),
);
