import { readJson, route } from '@/server/api';

/** Workspace model budget: caps (daily/monthly calls and tokens) and current UTC-window usage. */
export const GET = route(async ({ actor, services }) => services.budget.get(actor));

/** Owner only. Omitted fields keep their value; `null` lifts a cap. */
export const PUT = route(async ({ req, actor, services }) => {
  await services.budget.update(actor, (await readJson(req)) as never);
  return services.budget.get(actor);
});
