import { DomainError } from '@resume-studio/domain';
import { route } from '@/server/api';

export const GET = route(async ({ req, actor, services, params }) => {
  const from = req.nextUrl.searchParams.get('from');
  const to = req.nextUrl.searchParams.get('to');
  if (!from || !to) throw new DomainError('bad_request', 'Choose two versions to compare.');
  return services.skills.diffVersions(actor, params.id!, from, to);
});
