import { DomainError } from '@resume-studio/domain';
import { z } from 'zod';
import { route } from '@/server/api';

/** File names the employer ZIP would contain (and the optional combined PDF) before anything is built. */
export const GET = route(async ({ req, actor, services }) => {
  const q = req.nextUrl.searchParams;
  const id = z.uuid().safeParse(q.get('applicationId'));
  if (!id.success) throw new DomainError('bad_request', 'Choose an application.');
  const letter = q.get('letter');
  return services.packetExtras.namingPreview(actor, id.data, {
    includeLetter: letter === null ? undefined : letter !== '0',
    combinedPdf: q.get('combined') === '1',
  });
});
