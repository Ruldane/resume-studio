import { route } from '@/server/api';

export const GET = route(async ({ req, actor, services, params }) => {
  const limit = Number(req.nextUrl.searchParams.get('limit') ?? '');
  return services.jobs.candidateContext(
    actor,
    params.id!,
    Number.isInteger(limit) && limit > 0 ? { limit } : {},
  );
});
