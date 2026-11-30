import { DomainError } from '@resume-studio/domain';
import { route } from '@/server/api';

/** Diff, permission/license changes, audit and test status of a version before it is pinned. Changes nothing. */
export const GET = route(async ({ req, actor, services, params }) => {
  const versionId = req.nextUrl.searchParams.get('versionId');
  if (!versionId) throw new DomainError('bad_request', 'Choose the version to preview.');
  return services.skills.updatePreview(actor, params.id!, versionId);
});
