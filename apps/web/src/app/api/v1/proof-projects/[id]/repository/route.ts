import { readJson, route } from '@/server/api';

/**
 * Links the GitHub repository the candidate built (`{ url }`) through the existing public-API import, or reads the linked one
 * again (empty body). Nothing is credited until the candidate confirms.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { url?: string };
  return body.url
    ? services.proofProjects.linkRepository(actor, params.id!, { url: body.url })
    : services.proofProjects.refreshRepository(actor, params.id!);
});
