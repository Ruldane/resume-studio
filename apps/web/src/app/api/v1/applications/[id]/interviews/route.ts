import { readJson, route } from '@/server/api';

/** Interview log of one application, by date. */
export const GET = route(async ({ actor, services, params }) => ({
  items: await services.interviews.list(actor, params.id!),
}));

/** Body: the interview fields, plus `moveStatus: false` to leave the application status alone. */
export const POST = route(async ({ req, actor, services, params }) => {
  const { moveStatus, ...fields } = (await readJson(req)) as Record<string, unknown> & {
    moveStatus?: unknown;
  };
  return services.interviews.create(actor, params.id!, fields, { moveStatus: moveStatus !== false });
});
