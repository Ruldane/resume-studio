import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.copilot.questions.get(actor, params.id!),
);

/** Body: { type?, required?, limits?, options?, includeInPacket? }. */
export const PATCH = route(async ({ req, actor, services, params }) =>
  services.copilot.questions.update(actor, params.id!, (await readJson(req)) as never),
);

export const DELETE = route(async ({ actor, services, params }) =>
  services.copilot.questions.remove(actor, params.id!),
);
