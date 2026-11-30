import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => {
  const url = new URL(req.url);
  return {
    items: await services.conversations.list(actor, {
      candidateId: url.searchParams.get('candidateId') ?? '',
      applicationId: url.searchParams.get('applicationId') ?? undefined,
      archived: url.searchParams.get('archived') === 'true',
    }),
  };
});

export const POST = route(async ({ req, actor, services }) =>
  services.conversations.create(actor, (await readJson(req)) as never),
);
