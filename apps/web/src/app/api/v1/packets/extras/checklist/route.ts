import { DomainError } from '@resume-studio/domain';
import { z } from 'zod';
import { route } from '@/server/api';

/** Internal, user-only checklist (md or pdf). Never part of the employer ZIP. */
export const GET = route(async ({ req, actor, services }) => {
  const q = req.nextUrl.searchParams;
  const id = z.uuid().safeParse(q.get('applicationId'));
  if (!id.success) throw new DomainError('bad_request', 'Choose an application.');
  const format = q.get('format') === 'pdf' ? 'pdf' : 'md';
  const r = await services.packetExtras.internalChecklist(actor, id.data, format);
  return new Response(Buffer.from(r.bytes), {
    headers: {
      'content-type': r.contentType,
      'content-disposition': `attachment; filename="${r.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'private, no-store',
    },
  });
});
