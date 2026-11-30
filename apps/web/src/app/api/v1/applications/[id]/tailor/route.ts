import { readJson, route } from '@/server/api';

/**
 * Forks the candidate master into this application's resume (or reuses it) and starts the tailor workflow.
 * Body: { mode?, pagePreference?, reviewDepth? }. Without a provider: 200 { documentId, runId: null, reason: 'no_provider' }.
 */
export const POST = route(async ({ req, actor, services, params }) =>
  services.tailor.tailor(actor, params.id!, (await readJson(req)) as never),
);
