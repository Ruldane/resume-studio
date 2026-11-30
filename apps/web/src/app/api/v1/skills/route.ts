import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => {
  const u = req.nextUrl.searchParams;
  return {
    items: await services.skills.list(actor, {
      status: (u.get('status') as never) ?? undefined,
      origin: (u.get('origin') as never) ?? undefined,
      packId: u.get('packId') ?? undefined,
      q: u.get('q') ?? undefined,
    }),
  };
});

/** Create a local skill draft from SKILL.md text (and optional reference files). */
export const POST = route(async ({ req, actor, services }) =>
  services.skills.createCustom(actor, (await readJson(req)) as never),
);
