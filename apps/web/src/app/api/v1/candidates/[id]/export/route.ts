import { route } from '@/server/api';

/**
 * Portable export of ONE candidate's data (owner/editor/viewer users; never an MCP token).
 * `?format=zip` also includes the stored source files, artifacts and packets; the default is the JSON bundle.
 */
export const GET = route(async ({ req, actor, services, params }) => {
  const id = params.id!;
  const headers = (type: string, filename: string) => ({
    'content-type': type,
    'content-disposition': `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'cache-control': 'private, no-store',
  });
  if (req.nextUrl.searchParams.get('format') === 'zip') {
    const { bytes, filename } = await services.privacy.exportArchive(actor, id);
    return new Response(Buffer.from(bytes), { headers: headers('application/zip', filename) });
  }
  const { bundle, filename } = await services.privacy.exportBundle(actor, id);
  return new Response(JSON.stringify(bundle, null, 2), {
    headers: headers('application/json; charset=utf-8', filename),
  });
});
