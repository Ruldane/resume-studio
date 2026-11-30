import { readJson, route } from '@/server/api';

/**
 * AI Skill Builder: { description } -> a disabled local DRAFT with deterministic test results.
 * Nothing is published, enabled or bound; scripts are recorded as proposals only.
 */
export const POST = route(async ({ req, actor, services }) =>
  services.skillBuilder.build(actor, (await readJson(req)) as { description: string }),
);
