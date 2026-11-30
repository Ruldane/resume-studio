import { route } from '@/server/api';

/** Deterministic review plus stored model reviews. Optional ?applicationId= scopes keyword coverage. */
export const GET = route(async ({ req, actor, services, params }) => {
  const applicationId = req.nextUrl.searchParams.get('applicationId') ?? undefined;
  return services.review.review(actor, params.id!, applicationId ? { applicationId } : {});
});
