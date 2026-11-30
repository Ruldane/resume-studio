import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.evidence.getClaim(actor, params.claimId!),
);

/** Edit wording / label. Body: `{ revision, valueText?, entityLabel? }`. */
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.evidence.edit(actor, params.claimId!, (await readJson(req)) as never),
);
