import { route } from '@/server/api';
import { readImportRequest } from '@/server/skill-import';

/** Preview an import without writing anything: discovered skills, license, scripts, permissions and findings. */
export const POST = route(async ({ req, actor, services }) => {
  const { source } = await readImportRequest(req);
  return services.skills.previewImport(actor, source);
});
