import { route } from '@/server/api';

const num = (v: string | null) => (v === null || v === '' ? undefined : Number(v));

/** Deterministic analysis (no model calls). Query: strongThreshold? (0.5–1), minMustHaves? (1–20). */
export const GET = route(async ({ req, actor, services, params }) => {
  const q = req.nextUrl.searchParams;
  return services.radar.analyze(actor, params.id!, {
    strongThreshold: num(q.get('strongThreshold')),
    minMustHaves: num(q.get('minMustHaves')),
  });
});
