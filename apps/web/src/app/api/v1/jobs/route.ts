import { DomainError } from '@resume-studio/domain';
import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({ items: await services.jobs.list(actor) }));

/** Body: { text, title?, company?, location? } for pasted text, or { url } to import one job page. */
export const POST = route(async ({ req, actor, services }) => {
  const body = (await readJson(req)) as { url?: string; text?: string };
  if (body.url && !body.text) return services.jobs.createFromUrl(actor, { url: body.url });
  if (body.text !== undefined && !body.url)
    return services.jobs.createFromText(actor, body as { text: string });
  throw new DomainError('validation_failed', 'Provide either pasted job text or a job URL.');
});
