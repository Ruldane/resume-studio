import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services }) => ({ items: await services.mcpTokens.list(actor) }));

/** The plaintext token is in this response only; it is never stored or shown again. */
export const POST = route(async ({ req, actor, services }) => {
  const created = await services.mcpTokens.create(actor, (await readJson(req)) as never);
  return Response.json(created, { status: 201, headers: { 'cache-control': 'no-store' } });
});
