import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => services.skills.get(actor, params.id!));

/** Save the draft of a local skill with { markdown, references? }. Imported and built-in skills must be forked. */
export const PUT = route(async ({ req, actor, services, params }) =>
  services.skills.saveDraft(actor, params.id!, (await readJson(req)) as never),
);
