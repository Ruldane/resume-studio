import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = z.object({
  documentId: z.uuid(),
  style: z.unknown(),
  /** Optional section order and visibility to preview together with the style. */
  sections: z
    .array(z.object({ id: z.string().min(1).max(80), hidden: z.boolean() }))
    .max(40)
    .optional(),
});

/** Paged preview of a document with an unsaved style override. Persists nothing. */
export const POST = route(async ({ req, actor, services }) => {
  const body = Body.parse(await readJson(req));
  return services.design.previewStyle(actor, body.documentId, body.style, body.sections);
});
