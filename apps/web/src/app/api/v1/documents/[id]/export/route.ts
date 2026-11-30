import { ExportFormat } from '@resume-studio/services';
import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = z.object({
  format: ExportFormat,
  final: z.boolean().default(false),
  company: z.string().max(80).optional(),
  role: z.string().max(80).optional(),
});

export const POST = route(async ({ req, actor, services, params }) => {
  const body = Body.parse(await readJson(req));
  const r = await services.documents.export(actor, params.id!, body);
  return {
    artifactId: r.artifact.id,
    filename: r.artifact.filename,
    approval: r.artifact.approval,
    report: r.report,
    downloadUrl: `/api/v1/artifacts/${r.artifact.id}/download`,
  };
});
