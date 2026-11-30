import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = z.object({ applicationId: z.uuid() });

/** One PDF: the approved resume followed by the approved letter. Blocked until both are approved and consistent. */
export const POST = route(async ({ req, actor, services }) => {
  const { applicationId } = Body.parse(await readJson(req));
  const r = await services.packetExtras.combinedPdf(actor, applicationId);
  return new Response(Buffer.from(r.bytes), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${r.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'private, no-store',
      'x-pages': String(r.pages),
    },
  });
});
