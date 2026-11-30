import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

/** Answer revisions, newest first. */
export const GET = route(async ({ actor, services, params }) => ({
  items: await services.copilot.questions.revisions(actor, params.id!),
}));

/**
 * Body: { action: 'save', value, confirm? } the own value of the user (sensitive facts stay `needs_confirmation`
 * until `confirm: true`) | { action: 'draft', instruction? } model draft, refused for sensitive questions
 * | { action: 'confirm' } | { action: 'approve' } | { action: 'bank_use', entryId }.
 * Always returns the updated question view with live counts and status.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { action?: string; entryId?: string } & Record<string, unknown>;
  const q = services.copilot.questions;
  switch (body.action) {
    case 'save':
      return q.save(actor, params.id!, body as never);
    case 'draft':
      return q.draft(actor, params.id!, body as never);
    case 'confirm':
      return q.confirm(actor, params.id!);
    case 'approve':
      return q.approve(actor, params.id!);
    case 'bank_use':
      return services.copilot.bank.use(actor, params.id!, String(body.entryId ?? ''));
    default:
      throw new DomainError('bad_request', 'Unknown answer action.');
  }
});
