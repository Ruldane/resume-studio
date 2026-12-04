import { route } from '@/server/api';

/** Results from the status history: sent, answers, interviews, offers, rates, median days to an answer, follow-ups due. */
export const GET = route(async ({ actor, services, params }) =>
  Response.json(await services.results.get(actor, params.id!), {
    headers: { 'cache-control': 'private, no-store' },
  }),
);
