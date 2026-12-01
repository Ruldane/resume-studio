import { readJson, route } from '@/server/api';

/**
 * "Add this skill": the user states a skill they really have for one requirement. It is added to their own Profile
 * (user-declared, confirmed like any Profile edit) and matching is re-run. Body: { requirementId, name, experienceId?,
 * how?, level?, years? }.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const { requirementId, ...input } = (await readJson(req)) as { requirementId?: string } & Record<
    string,
    unknown
  >;
  return services.applicationInsight.addSkill(actor, params.id!, String(requirementId ?? ''), input as never);
});
