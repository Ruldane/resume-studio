import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

/** Body: `{ decision: 'confirm' | 'reject' | 'dispute' | 'reopen', revision? }`. */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { decision?: string; revision?: number };
  if (!body.decision) throw new DomainError('bad_request', 'A decision is required.');
  return services.evidence.decide(actor, params.claimId!, body.decision as never, {
    revision: body.revision,
  });
});
