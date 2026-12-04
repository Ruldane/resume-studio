import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

/** State of the application letter: document, basis, staleness, grounding findings, provider readiness. */
export const GET = route(async ({ actor, services, params }) =>
  services.copilot.letter.get(actor, params.id!),
);

/**
 * Body: { action: 'ensure' } | { action: 'generate', tone?, targetWords?, language? (default English), motivation?, facts? }
 *     | { action: 'fact', text } | { action: 'confirm_context' }.
 * `generate` returns a PENDING proposal on the letter document (it never edits the text); without a configured
 * provider it fails with 503 `unavailable`.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { action?: string; text?: string } & Record<string, unknown>;
  switch (body.action ?? 'generate') {
    case 'ensure':
      return services.copilot.letter.ensure(actor, params.id!);
    case 'generate':
      return services.copilot.letter.generate(actor, params.id!, body as never);
    case 'fact':
      return services.copilot.letter.addFact(actor, params.id!, body.text as string);
    case 'confirm_context':
      return services.copilot.letter.confirmContext(actor, params.id!);
    default:
      throw new DomainError('bad_request', 'Unknown letter action.');
  }
});
