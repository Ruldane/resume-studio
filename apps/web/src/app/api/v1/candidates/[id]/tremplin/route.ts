import { readJson, route } from '@/server/api';

/** The candidate's link to their own Tremplin account. The token is write-only: only a mask is ever returned. */
export const GET = route(async ({ actor, services, params }) => services.tremplin.getLink(actor, params.id!));

/** Body `{ url?, hostHeader?, appUrl?, token? }`. An omitted token keeps the stored one. */
export const PUT = route(async ({ req, actor, services, params }) =>
  services.tremplin.saveLink(actor, params.id!, (await readJson(req)) as never),
);

export const DELETE = route(async ({ actor, services, params }) =>
  services.tremplin.deleteLink(actor, params.id!),
);
