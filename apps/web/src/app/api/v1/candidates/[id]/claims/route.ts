import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services, params }) => {
  const sp = req.nextUrl.searchParams;
  const num = (k: string) => (sp.get(k) !== null && sp.get(k) !== '' ? Number(sp.get(k)) : undefined);
  return services.evidence.listClaims(actor, params.id!, {
    status: (sp.get('status') ?? undefined) as never,
    predicate: sp.get('predicate') ?? undefined,
    q: sp.get('q') ?? undefined,
    sourceId: sp.get('sourceId') ?? undefined,
    limit: num('limit'),
    offset: num('offset'),
  });
});

export const POST = route(async ({ req, actor, services, params }) =>
  services.evidence.createClaim(actor, params.id!, (await readJson(req)) as never),
);
