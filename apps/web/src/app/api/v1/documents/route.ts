import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => {
  const u = req.nextUrl.searchParams;
  return {
    items: await services.documents.list(actor, {
      candidateId: u.get('candidateId') ?? undefined,
      applicationId: u.get('applicationId') ?? undefined,
    }),
  };
});
export const POST = route(async ({ req, actor, services }) =>
  services.documents.create(actor, (await readJson(req)) as never),
);
