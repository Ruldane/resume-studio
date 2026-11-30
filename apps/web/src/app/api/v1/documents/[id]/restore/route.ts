import { readJson, route } from '@/server/api';

export const POST = route(async ({ req, actor, services, params }) => {
  const { versionId } = (await readJson(req)) as { versionId: string };
  const d = await services.documents.restore(actor, params.id!, versionId);
  return { id: d.id, draftRevision: d.draftRevision, content: d.content };
});
