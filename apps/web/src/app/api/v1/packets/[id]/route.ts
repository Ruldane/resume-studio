import { route } from '@/server/api';

/** Downloads a built packet ZIP. `?manifest=1` returns the internal manifest (ids, hashes) as JSON instead. */
export const GET = route(async ({ req, actor, services, params }) => {
  const { packet, manifest, bytes } = await services.copilot.packet.download(actor, params.id!);
  if (new URL(req.url).searchParams.get('manifest') === '1') return { packet, manifest };
  return new Response(Buffer.from(bytes), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${packet.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'private, no-store',
    },
  });
});
