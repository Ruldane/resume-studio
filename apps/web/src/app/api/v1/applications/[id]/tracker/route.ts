import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

/** Status, applied date and status history of the application. */
export const GET = route(async ({ actor, services, params }) =>
  services.copilot.tracker.get(actor, params.id!),
);

/**
 * Body: { action: 'mark_applied', confirm: true, appliedOn?: 'YYYY-MM-DD' } (a signed-in user, explicit confirmation) or
 * { action: 'set_status', status } for any other transition. Nothing is ever submitted automatically.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as {
    action?: string;
    confirm?: boolean;
    status?: string;
    appliedOn?: string;
  };
  if (body.action === 'mark_applied')
    return services.copilot.tracker.markApplied(actor, params.id!, {
      confirm: body.confirm === true,
      ...(typeof body.appliedOn === 'string' && body.appliedOn && { appliedOn: body.appliedOn }),
    });
  if (body.action === 'set_status')
    return services.copilot.tracker.setStatus(actor, params.id!, String(body.status ?? ''));
  throw new DomainError('bad_request', 'Unknown tracker action.');
});
