import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.jobs.getMatches(actor, params.id!));

/** Runs (or re-runs) matching. Optional body: { confirmedAbsentRequirementIds?, unconfirmAbsentRequirementIds? }. */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as {
    confirmedAbsentRequirementIds?: string[];
    unconfirmAbsentRequirementIds?: string[];
  };
  const summary = await services.jobs.matchApplication(actor, params.id!, body);
  return { summary, view: await services.jobs.getMatches(actor, params.id!) };
});
