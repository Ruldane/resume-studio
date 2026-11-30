import { route } from '@/server/api';
import { readImportRequest } from '@/server/skill-import';

/** Import selected skills. Nothing is enabled by import; risky skills are quarantined. */
export const POST = route(async ({ req, actor, services }) => {
  const { source, ...opts } = await readImportRequest(req);
  return services.skills.importSkills(actor, source, opts);
});
