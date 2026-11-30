import { readJson, route } from '@/server/api';

/** Enable or disable a whole pack with { enabled }. Quarantined skills and mandatory gates are skipped. */
export const POST = route(async ({ req, actor, services, params }) => {
  const { enabled } = (await readJson(req)) as { enabled?: boolean };
  return services.skills.setPackEnabled(actor, params.id!, enabled === true);
});
