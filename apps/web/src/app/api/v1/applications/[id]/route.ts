import { DomainError } from '@resume-studio/domain';
import { ifMatchRevision, readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => {
  const application = await services.jobs.getApplication(actor, params.id!);
  const job = await services.jobs.get(actor, application.jobId, {
    snapshotId: application.jobSnapshotId ?? undefined,
  });
  return { application, job };
});

/** Body: { status, revision } (revision may also come from If-Match). */
export const PATCH = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { status?: string; revision?: number };
  const revision = body.revision ?? ifMatchRevision(req);
  if (!revision) throw new DomainError('bad_request', 'A base revision (If-Match) is required.');
  return services.jobs.setApplicationStatus(actor, params.id!, { status: body.status as never, revision });
});
