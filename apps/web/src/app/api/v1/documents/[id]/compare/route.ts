import { DomainError } from '@resume-studio/domain';
import { route } from '@/server/api';

export const GET = route(async ({ req, actor, services, params }) => {
  const from = req.nextUrl.searchParams.get('from');
  if (!from) throw new DomainError('bad_request', 'Choose a version to compare from.');
  return services.documents.compareVersions(
    actor,
    params.id!,
    from,
    req.nextUrl.searchParams.get('to') ?? undefined,
  );
});
