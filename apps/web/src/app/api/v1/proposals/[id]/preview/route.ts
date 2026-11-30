import { readJson, route } from '@/server/api';

/** Dry run of an accepted subset: { content, findings, ledger, conflicts }. Nothing is written. */
export const POST = route(async ({ req, actor, services, params }) =>
  services.review.previewProposal(actor, params.id!, (await readJson(req)) as never),
);
