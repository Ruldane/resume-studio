import { ContactSheetInput } from '@resume-studio/services';
import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = ContactSheetInput.extend({ documentId: z.uuid() });

/**
 * Comparison contact sheet for 2 to 4 variants (current draft, saved versions, template variants or explicit
 * styles). Returns page HTML, page counts, parse recall with denominators and deltas. No score.
 */
export const POST = route(async ({ req, actor, services }) => {
  const body = Body.parse(await readJson(req));
  return services.design.contactSheet(actor, body.documentId, { variants: body.variants });
});
