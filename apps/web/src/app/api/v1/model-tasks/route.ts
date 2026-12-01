import { route } from '@/server/api';

/** Model tasks routed to an external agent (ADR-0011). `?status=all` includes recently finished tasks. */
export const GET = route(async ({ req, actor, services }) => {
  const q = req.nextUrl.searchParams;
  const items = await services.modelTasks.list(actor, {
    status: q.get('status') === 'all' ? 'all' : 'open',
    candidateId: q.get('candidateId') ?? undefined,
  });
  return { items };
});
