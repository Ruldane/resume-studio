import { route } from '@/server/api';

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

export const GET = route(async ({ actor, services, params }) => {
  const { artifact, bytes } = await services.documents.downloadArtifact(actor, params.id!);
  return new Response(Buffer.from(bytes), {
    headers: {
      'content-type': TYPES[artifact.fileType] ?? 'application/octet-stream',
      'content-disposition': `attachment; filename="${artifact.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'private, no-store',
    },
  });
});
