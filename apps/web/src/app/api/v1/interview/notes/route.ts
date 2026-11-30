import { DomainError } from '@resume-studio/domain';
import { z } from 'zod';
import { route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => {
  const q = req.nextUrl.searchParams;
  const applicationId = z.uuid().safeParse(q.get('applicationId'));
  if (!applicationId.success) throw new DomainError('bad_request', 'Choose an application.');
  const kind = q.get('kind');
  return {
    items: await services.career.list(
      actor,
      applicationId.data,
      kind === 'interview_prep' || kind === 'follow_up' ? kind : undefined,
    ),
  };
});
