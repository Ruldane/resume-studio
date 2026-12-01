import { readJson, route } from '@/server/api';

/**
 * Decides the facts read from documents in one place. Body: `{ action: 'confirm' | 'reject', claimIds?: string[],
 * all?: boolean, documentId?: string }`. Confirming re-runs matching for the open applications and returns what changed.
 */
export const POST = route(async ({ req, actor, services, params }) =>
  services.profileDocuments.review(actor, params.id!, (await readJson(req)) as never),
);
