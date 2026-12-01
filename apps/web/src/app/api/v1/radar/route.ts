import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

/** Query: candidateId (required). Radar sets are always scoped to one candidate. */
export const GET = route(async ({ req, actor, services }) => {
  const candidateId = req.nextUrl.searchParams.get('candidateId');
  if (!candidateId) throw new DomainError('validation_failed', 'candidateId is required.');
  return { items: await services.radar.list(actor, { candidateId }) };
});

/** Body: { candidateId, name, profileId? } */
export const POST = route(async ({ req, actor, services }) =>
  services.radar.create(actor, (await readJson(req)) as never),
);
